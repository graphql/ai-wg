/**
 * Regression tests for sentinel-rank handling in the rank-based benchmarks.
 *
 * The models, templates and type-templates benchmarks each carry an identical
 * copy of computeRankRowMetrics/computeSpaceMetrics (the "self-containment"
 * principle documented in each file). These tests run the same cases against
 * all three so a fix can't drift between copies.
 *
 * Targets absent from the ranking (e.g. a `targetTypes` entry naming an enum
 * or union — the type axis only indexes object/interface types, see
 * core/shared/snapshot.ts) get a sentinel rank of N+1. They must NEVER count
 * as top-K hits: when a reported K is >= N+1 — possible in small spaces like
 * the type axis of small schemas — `rank <= K` alone would count them.
 *
 * Run: npx tsx --test src/benchmarks/rank-metrics.test.ts
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { computeRankRowMetrics as modelsMetrics } from './models/metrics.ts';
import { computeRankRowMetrics as templatesMetrics } from './templates/metrics.ts';
import { computeRankRowMetrics as typeTemplatesMetrics } from './type-templates/metrics.ts';

const IMPLEMENTATIONS: ReadonlyArray<readonly [string, typeof modelsMetrics]> = [
    ['models', modelsMetrics],
    ['templates', templatesMetrics],
    ['type-templates', typeTemplatesMetrics],
];

type Compute = typeof modelsMetrics;

function typesSpace(
    compute: Compute,
    rankedTypes: Array<{ coord: string; cos: number }>,
    targetTypes: string[],
    reportedK: number[],
    headlineK: number,
) {
    return compute({
        rankedFields: [{ coord: 'Team.name', cos: 0.9 }],
        rankedTypes,
        targetFields: ['Team.name'],
        targetTypes,
        reportedK,
        headlineK,
    }).types;
}

const THREE_TYPES = [
    { coord: 'Team', cos: 0.9 },
    { coord: 'Issue', cos: 0.8 },
    { coord: 'Project', cos: 0.7 },
];

for (const [name, compute] of IMPLEMENTATIONS) {
    test(`${name}: unindexed target misses at every K, incl. K = sentinel rank`, () => {
        // 3-member space; reportedK includes 4 = N+1, the exact old sentinel.
        const m = typesSpace(compute, THREE_TYPES, ['Team', 'IssueState'], [4, 20, 50], 50);

        assert.equal(m.total, 2);
        assert.equal(m.hits, 1); // only Team is within headlineK
        for (const K of [4, 20, 50]) {
            assert.equal(m.recallAtK[K], 0.5, `recall@${K}`);
        }
        const missing = m.perRank.find((p) => p.coord === 'IssueState');
        assert.ok(missing);
        assert.equal(missing!.found, false);
        assert.equal(missing!.rank, 4); // sentinel stays N+1 — config-independent
        assert.equal(m.perRank.find((p) => p.coord === 'Team')!.found, true);
    });

    test(`${name}: headlineK is gated independently of reportedK`, () => {
        // Indexed target at rank 3: inside reportedK=100 but outside headlineK=2.
        const m = typesSpace(
            compute,
            [
                { coord: 'A', cos: 0.9 },
                { coord: 'B', cos: 0.8 },
                { coord: 'Team', cos: 0.7 },
            ],
            ['Team', 'IssueState'],
            [100],
            2,
        );
        assert.equal(m.recallAtK[100], 0.5); // Team hits, IssueState misses
        assert.equal(m.hits, 0); // Team's rank 3 > headlineK 2; IssueState never hits
    });

    test(`${name}: unindexed targets miss even when the space is empty`, () => {
        const m = typesSpace(compute, [], ['Team'], [20, 50], 50);
        assert.equal(m.hits, 0);
        assert.equal(m.recallAtK[20], 0);
        assert.equal(m.recallAtK[50], 0);
        assert.equal(m.perRank[0]!.found, false);
    });

    test(`${name}: indexed targets still hit at every K >= space size`, () => {
        const m = typesSpace(
            compute,
            [
                { coord: 'Team', cos: 0.9 },
                { coord: 'Issue', cos: 0.8 },
            ],
            ['Team', 'Issue'],
            [20, 50, 100, 200],
            50,
        );
        assert.equal(m.hits, 2);
        for (const K of [20, 50, 100, 200]) assert.equal(m.recallAtK[K], 1);
        assert.ok(m.perRank.every((p) => p.found));
    });
}
