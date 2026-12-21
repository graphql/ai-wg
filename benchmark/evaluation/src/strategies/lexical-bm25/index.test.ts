import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadQueries, loadSchemas } from '../../core/shared/loader.ts';
import { buildSlice } from '../../core/shared/slice.ts';
import { sliceMembers } from '../../benchmarks/strategies/metrics.ts';
import type { QueryDef, SchemaDef, SchemaSnapshot } from '../../core/types.ts';
import { run } from './index.ts';
import meta from './meta.json' with { type: 'json' };

const schemas = new Map((await loadSchemas()).map((s) => [s.id, s]));
const queries = await loadQueries();

function slice(schema: SchemaDef, q: QueryDef) {
    const r = run({
        snapshot: { schema } as SchemaSnapshot,
        query: { ...q, embedding: new Float32Array(0), embeddings: [] },
        config: meta.defaultConfig,
    });
    const sdl = buildSlice(schema.sdl, r.selectedCoords, {
        keptMembers: new Set(r.selectedMembers),
    });
    return { r, members: sliceMembers(sdl) };
}

test('covers every must of the singapore queries without embeddings', () => {
    const schema = schemas.get('singapore')!;
    const qs = queries.filter((q) => q.schemaId === 'singapore');
    assert.ok(qs.length > 0);
    for (const q of qs) {
        const { members } = slice(schema, q);
        const missing = q.mustInclude.filter((m) => !members.has(m));
        assert.deepEqual(missing, [], q.id);
    }
});

test('is deterministic', () => {
    const schema = schemas.get('github')!;
    const q = queries.find((x) => x.schemaId === 'github')!;
    assert.deepEqual(slice(schema, q).r, slice(schema, q).r);
});

test('starts from the real query root when it is not called Query', () => {
    const schema = schemas.get('shopify')!;
    const q = queries.find((x) => x.schemaId === 'shopify')!;
    const { r } = slice(schema, q);
    assert.ok(r.selectedCoords.some((c) => c.startsWith('QueryRoot.')));
});
