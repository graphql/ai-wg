import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadQueries } from '../core/shared/loader.ts';

const LABELS = [
    'schemaId',
    'operation',
    'targetFields',
    'targetTypes',
    'mustInclude',
    'mustExclude',
    'shouldInclude',
] as const;

const SYNCED = ['sg-', 'lin-'];

test('every -kw twin has a base case and the same labels', async () => {
    const queries = await loadQueries();
    const byId = new Map(queries.map((q) => [q.id, q]));
    const twins = queries.filter(
        (q) => q.id.endsWith('-kw') && SYNCED.some((p) => q.id.startsWith(p)),
    );
    assert.ok(twins.length > 0);
    for (const twin of twins) {
        const base = byId.get(twin.id.slice(0, -3));
        assert.ok(base, `${twin.id} has no base case`);
        for (const key of LABELS)
            assert.deepEqual(twin[key] ?? null, base[key] ?? null, `${twin.id} ${key}`);
        assert.notEqual(twin.query, base.query, `${twin.id} should be phrased differently`);
    }
});
