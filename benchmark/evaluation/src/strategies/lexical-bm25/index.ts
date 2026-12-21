import {
    buildSchema,
    getNamedType,
    isEnumType,
    isInputObjectType,
    isInterfaceType,
    isLeafType,
    isObjectType,
    isUnionType,
    type GraphQLSchema,
} from 'graphql';
import type { StrategyInput, StrategyResult } from '../../core/types.ts';

interface Cfg {
    k1: number;
    b: number;
    nameWeight: number;
    parentWeight: number;
    returnWeight: number;
    argWeight: number;
    descWeight: number;
    typesTopK: number;
    seedFieldsTopK: number;
    fieldFloor: number;
    scalarsPerAnchor: number;
    scalarsPerChild: number;
    pathsPerType: number;
    pathRelevanceDiscount: number;
    maxHopFanout: number;
    memberFloor: number;
}

const DEFAULTS: Cfg = {
    k1: 1.2,
    b: 0.75,
    nameWeight: 3,
    parentWeight: 1,
    returnWeight: 1,
    argWeight: 1,
    descWeight: 1,
    typesTopK: 12,
    seedFieldsTopK: 30,
    fieldFloor: 0.35,
    scalarsPerAnchor: 40,
    scalarsPerChild: 6,
    pathsPerType: 2,
    pathRelevanceDiscount: 0.8,
    maxHopFanout: 12,
    memberFloor: 0.3,
};

function readCfg(raw: Record<string, unknown>): Cfg {
    const out = { ...DEFAULTS };
    for (const k of Object.keys(DEFAULTS) as (keyof Cfg)[]) {
        const v = raw?.[k];
        if (typeof v === 'number' && Number.isFinite(v)) out[k] = v;
    }
    return out;
}

const STOPWORDS = new Set(
    (
        'a an and are as at be by can could did do does for from get give has have how i ' +
        'in into is it its list me my of on or our please show that the their them then ' +
        'there these this those to us was we were what when where which who whose why will ' +
        'with would you your all any each every some find tell see want need also just only ' +
        'many much most more than about over across per'
    ).split(' '),
);

function stem(w: string): string {
    if (w.length > 4 && w.endsWith('ies')) return w.slice(0, -3) + 'y';
    if (w.length > 5 && w.endsWith('ing')) return w.slice(0, -3);
    if (w.length > 4 && w.endsWith('ed')) return w.slice(0, -2);
    if (w.length > 4 && w.endsWith('es') && /(ss|x|ch|sh)es$/.test(w)) return w.slice(0, -2);
    if (w.length > 3 && w.endsWith('s') && !w.endsWith('ss')) return w.slice(0, -1);
    return w;
}

const VIEWER_WORDS = new Set(['my', 'me', 'mine', 'i', 'myself']);

function queryTerms(text: string): string[] {
    const terms = tokenize(text);
    for (const w of text.toLowerCase().split(/[^a-z]+/)) {
        if (VIEWER_WORDS.has(w)) {
            terms.push('viewer');
            break;
        }
    }
    return terms;
}

function tokenize(text: string): string[] {
    const out: string[] = [];
    const spaced = text
        .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
        .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
        .toLowerCase();
    for (const raw of spaced.split(/[^a-z0-9]+/)) {
        if (raw.length < 2 || STOPWORDS.has(raw) || /^\d+$/.test(raw)) continue;
        out.push(stem(raw));
    }
    return out;
}

interface ArgInfo {
    name: string;
    key: string;
    namedType: string;
}

interface FieldInfo {
    coord: string;
    parent: string;
    name: string;
    returnType: string;
    isLeaf: boolean;
    args: ArgInfo[];
    doc: Map<string, number>;
    docLen: number;
}

interface Index {
    schema: GraphQLSchema;
    fields: FieldInfo[];
    fieldByCoord: Map<string, FieldInfo>;
    fieldsByType: Map<string, FieldInfo[]>;
    incoming: Map<string, FieldInfo[]>;
    hopsInto: Map<string, string[]>;
    df: Map<string, number>;
    avgLen: number;
    queryRoot: string | null;
}

const INDEX_CACHE = new Map<string, Index>();

function addTokens(doc: Map<string, number>, tokens: string[], weight: number): number {
    for (const t of tokens) doc.set(t, (doc.get(t) ?? 0) + weight);
    return tokens.length * weight;
}

function buildIndex(sdl: string, cfg: Cfg): Index {
    const cfgKey = [
        cfg.nameWeight,
        cfg.parentWeight,
        cfg.returnWeight,
        cfg.argWeight,
        cfg.descWeight,
        cfg.maxHopFanout,
    ].join(',');
    const cacheKey = `${sdl.length}:${sdl.slice(0, 200)}:${cfgKey}`;
    const hit = INDEX_CACHE.get(cacheKey);
    if (hit) return hit;

    const schema = buildSchema(sdl, { assumeValid: true });
    const fields: FieldInfo[] = [];
    const fieldsByType = new Map<string, FieldInfo[]>();
    const incoming = new Map<string, FieldInfo[]>();
    const hopsInto = new Map<string, string[]>();

    for (const t of Object.values(schema.getTypeMap())) {
        if (t.name.startsWith('__')) continue;
        if (!isObjectType(t) && !isInterfaceType(t)) continue;
        const list: FieldInfo[] = [];
        for (const f of Object.values(t.getFields())) {
            const named = getNamedType(f.type);
            const doc = new Map<string, number>();
            let len = 0;
            len += addTokens(doc, tokenize(f.name), cfg.nameWeight);
            len += addTokens(doc, tokenize(t.name), cfg.parentWeight);
            len += addTokens(doc, tokenize(named.name), cfg.returnWeight);
            const args: ArgInfo[] = f.args.map((a) => {
                len += addTokens(doc, tokenize(a.name), cfg.argWeight);
                return {
                    name: a.name,
                    key: `arg:${t.name}.${f.name}(${a.name})`,
                    namedType: getNamedType(a.type).name,
                };
            });
            if (f.description) len += addTokens(doc, tokenize(f.description), cfg.descWeight);
            const info: FieldInfo = {
                coord: `${t.name}.${f.name}`,
                parent: t.name,
                name: f.name,
                returnType: named.name,
                isLeaf: isLeafType(named),
                args,
                doc,
                docLen: len,
            };
            list.push(info);
            fields.push(info);
            if (!info.isLeaf) {
                const arr = incoming.get(info.returnType) ?? [];
                arr.push(info);
                incoming.set(info.returnType, arr);
            }
        }
        fieldsByType.set(t.name, list);
    }

    for (const t of Object.values(schema.getTypeMap())) {
        if (!isInterfaceType(t) && !isUnionType(t)) continue;
        const members = schema.getPossibleTypes(t);
        if (members.length > cfg.maxHopFanout) continue;
        for (const m of members) {
            const arr = hopsInto.get(m.name) ?? [];
            arr.push(t.name);
            hopsInto.set(m.name, arr);
        }
    }

    const df = new Map<string, number>();
    let total = 0;
    for (const f of fields) {
        total += f.docLen;
        for (const term of f.doc.keys()) df.set(term, (df.get(term) ?? 0) + 1);
    }

    const index: Index = {
        schema,
        fields,
        fieldByCoord: new Map(fields.map((f) => [f.coord, f])),
        fieldsByType,
        incoming,
        hopsInto,
        df,
        avgLen: fields.length ? total / fields.length : 1,
        queryRoot: schema.getQueryType()?.name ?? null,
    };
    INDEX_CACHE.set(cacheKey, index);
    return index;
}

function bm25Scores(idx: Index, terms: string[], cfg: Cfg): Map<string, number> {
    const n = idx.fields.length;
    const idf = new Map<string, number>();
    for (const t of new Set(terms)) {
        const d = idx.df.get(t) ?? 0;
        if (d > 0) idf.set(t, Math.log(1 + (n - d + 0.5) / (d + 0.5)));
    }
    const raw = new Map<string, number>();
    let max = 0;
    for (const f of idx.fields) {
        let s = 0;
        for (const [t, w] of idf) {
            const tf = f.doc.get(t);
            if (!tf) continue;
            s +=
                (w * tf * (cfg.k1 + 1)) /
                (tf + cfg.k1 * (1 - cfg.b + (cfg.b * f.docLen) / idx.avgLen));
        }
        if (s > 0) {
            raw.set(f.coord, s);
            if (s > max) max = s;
        }
    }
    const out = new Map<string, number>();
    for (const [c, s] of raw) out.set(c, s / max);
    return out;
}

function isWrapper(t: string): boolean {
    return t.endsWith('Connection') || t.endsWith('Edge') || t === 'PageInfo';
}

function payloadType(idx: Index, t: string): string {
    let cur = t;
    for (let i = 0; i < 3 && isWrapper(cur); i++) {
        const fields = idx.fieldsByType.get(cur) ?? [];
        const next =
            fields.find((f) => f.name === 'nodes') ??
            fields.find((f) => f.name === 'node') ??
            fields.find((f) => f.name === 'edges');
        if (!next) break;
        cur = next.returnType;
    }
    return cur;
}

function cheapestPaths(idx: Index, score: Map<string, number>, cfg: Cfg) {
    const dist = new Map<string, number>();
    const via = new Map<string, { field: FieldInfo | null; from: string }>();
    if (!idx.queryRoot) return { dist, via };
    const outgoing = new Map<string, Array<{ to: string; field: FieldInfo | null }>>();
    for (const f of idx.fields) {
        if (f.isLeaf) continue;
        const arr = outgoing.get(f.parent) ?? [];
        arr.push({ to: f.returnType, field: f });
        outgoing.set(f.parent, arr);
    }
    for (const [member, parents] of idx.hopsInto) {
        for (const p of parents) {
            const arr = outgoing.get(p) ?? [];
            arr.push({ to: member, field: null });
            outgoing.set(p, arr);
        }
    }
    dist.set(idx.queryRoot, 0);
    const done = new Set<string>();
    const frontier: Array<[number, string]> = [[0, idx.queryRoot]];
    while (frontier.length) {
        let bi = 0;
        for (let i = 1; i < frontier.length; i++) if (frontier[i]![0] < frontier[bi]![0]) bi = i;
        const [d, t] = frontier.splice(bi, 1)[0]!;
        if (done.has(t)) continue;
        done.add(t);
        for (const e of outgoing.get(t) ?? []) {
            const s = e.field ? (score.get(e.field.coord) ?? 0) : 0;
            const cost = e.field ? 1 - cfg.pathRelevanceDiscount * s : 0.25;
            const nd = d + cost;
            if (nd < (dist.get(e.to) ?? Infinity)) {
                dist.set(e.to, nd);
                via.set(e.to, { field: e.field, from: t });
                frontier.push([nd, e.to]);
            }
        }
    }
    return { dist, via };
}

function pathTo(
    type: string,
    via: Map<string, { field: FieldInfo | null; from: string }>,
    root: string,
): string[] {
    const out: string[] = [];
    const seen = new Set<string>();
    let cur = type;
    while (cur !== root && !seen.has(cur)) {
        seen.add(cur);
        const step = via.get(cur);
        if (!step) return [];
        if (step.field) out.push(step.field.coord);
        cur = step.from;
    }
    return out;
}

const DISPLAY_NAMES = ['id', 'name', 'title', 'login', 'email', 'number', 'state', 'status', 'url'];

function displayRank(f: FieldInfo, score: Map<string, number>): number {
    const lex = score.get(f.coord) ?? 0;
    const d = DISPLAY_NAMES.indexOf(f.name);
    return lex * 10 + (d >= 0 ? (DISPLAY_NAMES.length - d) / DISPLAY_NAMES.length : 0);
}

export function run(input: StrategyInput): StrategyResult {
    const cfg = readCfg(input.config);
    const idx = buildIndex(input.snapshot.schema.sdl, cfg);
    const text = [input.query.query, ...(input.query.queries ?? [])].join(' ');
    const terms = queryTerms(text);
    const termSet = new Set(terms);
    const score = bm25Scores(idx, terms, cfg);
    const root = idx.queryRoot;
    if (!root) return { selectedCoords: [], selectedMembers: [] };

    const coords = new Set<string>();
    const anchors = new Set<string>();

    const ranked = [...score.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
    const typeScore = new Map<string, number>();
    for (const [coord, s] of ranked) {
        const parent = coord.slice(0, coord.indexOf('.'));
        typeScore.set(parent, Math.max(typeScore.get(parent) ?? 0, s));
    }
    const typeRank = [...typeScore.entries()]
        .filter(([t]) => t !== root && !isWrapper(t) && idx.fieldsByType.has(t))
        .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
    for (const [t] of typeRank.slice(0, cfg.typesTopK)) anchors.add(t);

    for (const [coord, s] of ranked.slice(0, cfg.seedFieldsTopK)) {
        if (s < cfg.fieldFloor) break;
        coords.add(coord);
        const f = idx.fieldByCoord.get(coord)!;
        if (f.parent !== root && !isWrapper(f.parent)) anchors.add(f.parent);
    }

    for (const t of anchors) {
        const fields = idx.fieldsByType.get(t) ?? [];
        for (const f of fields)
            if ((score.get(f.coord) ?? 0) >= cfg.fieldFloor) coords.add(f.coord);
        const leaves = fields
            .filter((f) => f.isLeaf)
            .sort(
                (a, b) =>
                    displayRank(b, score) - displayRank(a, score) || a.name.localeCompare(b.name),
            )
            .slice(0, cfg.scalarsPerAnchor);
        for (const f of leaves) coords.add(f.coord);
    }

    const { dist, via } = cheapestPaths(idx, score, cfg);
    const targets = new Set<string>(anchors);
    for (const c of coords) targets.add(c.slice(0, c.indexOf('.')));
    for (const t of targets) {
        if (t === root || !dist.has(t)) continue;
        for (const c of pathTo(t, via, root)) coords.add(c);
        if (cfg.pathsPerType > 1) {
            const alts = (idx.incoming.get(t) ?? [])
                .filter((f) => dist.has(f.parent) && via.get(t)?.field?.coord !== f.coord)
                .map((f) => ({
                    f,
                    d:
                        dist.get(f.parent)! +
                        1 -
                        cfg.pathRelevanceDiscount * (score.get(f.coord) ?? 0),
                }))
                .sort((a, b) => a.d - b.d || a.f.coord.localeCompare(b.f.coord))
                .slice(0, cfg.pathsPerType - 1);
            for (const { f } of alts) {
                coords.add(f.coord);
                for (const c of pathTo(f.parent, via, root)) coords.add(c);
            }
        }
    }

    const selectedTypes = new Set<string>([root]);
    for (const c of coords) selectedTypes.add(c.slice(0, c.indexOf('.')));
    for (const f of idx.fields) {
        if (f.isLeaf || !selectedTypes.has(f.parent)) continue;
        if (anchors.has(payloadType(idx, f.returnType))) coords.add(f.coord);
    }

    for (const c of [...coords]) {
        const f = idx.fieldByCoord.get(c);
        if (!f || f.isLeaf) continue;
        const target = idx.fieldsByType.get(f.returnType);
        if (!target) continue;
        if (isWrapper(f.returnType)) {
            for (const g of target) {
                if (g.name === 'nodes' || g.name === 'edges' || g.name === 'node')
                    coords.add(g.coord);
                if (g.name === 'edges')
                    for (const h of idx.fieldsByType.get(g.returnType) ?? [])
                        if (h.name === 'node') coords.add(h.coord);
            }
            continue;
        }
        if (anchors.has(f.returnType)) continue;
        if (target.some((g) => coords.has(g.coord))) continue;
        const leaves = target
            .filter((g) => g.isLeaf)
            .sort(
                (a, b) =>
                    displayRank(b, score) - displayRank(a, score) || a.name.localeCompare(b.name),
            )
            .slice(0, cfg.scalarsPerChild);
        for (const g of leaves) coords.add(g.coord);
    }

    const members = new Set<string>();
    const memberHit = (tokens: string[]): number => {
        if (!tokens.length) return 0;
        let hit = 0;
        for (const t of tokens) if (termSet.has(t)) hit++;
        return hit / Math.min(tokens.length, 3);
    };
    for (const c of coords) {
        const f = idx.fieldByCoord.get(c);
        if (!f) continue;
        for (const a of f.args) {
            const t = idx.schema.getType(a.namedType);
            let keep = memberHit(tokenize(a.name)) >= cfg.memberFloor;
            if (t && isEnumType(t)) {
                for (const v of t.getValues()) {
                    if (memberHit(tokenize(v.name)) >= cfg.memberFloor) {
                        members.add(`enum:${t.name}.${v.name}`);
                        keep = true;
                    }
                }
            }
            if (t && isInputObjectType(t)) {
                for (const inf of Object.values(t.getFields())) {
                    if (memberHit(tokenize(inf.name)) >= cfg.memberFloor) {
                        members.add(`in:${t.name}.${inf.name}`);
                        keep = true;
                    }
                }
            }
            if (keep) members.add(a.key);
        }
    }

    return { selectedCoords: [...coords].sort(), selectedMembers: [...members].sort() };
}
