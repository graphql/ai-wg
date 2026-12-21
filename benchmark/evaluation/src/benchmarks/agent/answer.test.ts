import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { answerMatches } from './answer.ts';

test('values swapped between keys do not match', () => {
    assert.equal(
        answerMatches({ additions: 308, deletions: 302 }, { additions: 302, deletions: 308 }),
        false,
    );
    assert.equal(answerMatches({ open: 3, closed: 7 }, { open: 7, closed: 3 }), false);
});

test('a value under a different key does not count', () => {
    assert.equal(answerMatches({ isArchived: true }, { isArchived: false, hasWiki: true }), false);
});

test('lists swapped between keys do not match', () => {
    assert.equal(
        answerMatches(
            { open: [{ id: 1 }], closed: [{ id: 2 }] },
            { open: [{ id: 2 }], closed: [{ id: 1 }] },
        ),
        false,
    );
});

test('values swapped between keys inside list items do not match', () => {
    assert.equal(
        answerMatches(
            { issues: [{ number: 1, comments: 4 }] },
            { issues: [{ number: 4, comments: 1 }] },
        ),
        false,
    );
});

test('an exactly equal answer matches', () => {
    assert.equal(
        answerMatches({ additions: 308, deletions: 302 }, { deletions: 302, additions: 308 }),
        true,
    );
});

test('extra fields in the answer are allowed', () => {
    assert.equal(
        answerMatches({ login: 'octocat' }, { login: 'octocat', name: 'The Octocat' }),
        true,
    );
});

test('object wrappers and nesting depth do not matter', () => {
    assert.equal(
        answerMatches(
            { pullRequest: { additions: 308, deletions: 302 } },
            { additions: 308, deletions: 302 },
        ),
        true,
    );
});

test('a bare list matches an object that only wraps that list', () => {
    assert.equal(
        answerMatches({ orders: [{ id: 'a' }, { id: 'b' }] }, [{ id: 'b' }, { id: 'a' }]),
        true,
    );
    assert.equal(answerMatches([{ id: 'a' }], { orders: [{ id: 'a' }] }), true);
});

test('lists are order and page size tolerant', () => {
    const expected = { repos: [{ name: 'a' }, { name: 'b' }] };
    assert.equal(
        answerMatches(expected, { repos: [{ name: 'b' }, { name: 'a' }, { name: 'c' }] }),
        true,
    );
    assert.equal(answerMatches(expected, { repos: [{ name: 'a' }] }), true);
    assert.equal(answerMatches(expected, { repos: [{ name: 'x' }] }), false);
});

test('an empty list never satisfies a non-empty one and the other way round', () => {
    assert.equal(answerMatches({ repos: [{ name: 'a' }] }, { repos: [] }), false);
    assert.equal(answerMatches({ repos: [] }, { repos: [{ name: 'a' }] }), false);
    assert.equal(answerMatches({ repos: [] }, { repos: [] }), true);
});

test('null gold values are ignored', () => {
    assert.equal(answerMatches({ name: 'a', bio: null }, { name: 'a' }), true);
});

test('equivalent date formats match', () => {
    assert.equal(
        answerMatches({ createdAt: '2024-06-18' }, { createdAt: '2024-06-18T00:00:00.000Z' }),
        true,
    );
});

test('numbers and strings stay distinct', () => {
    assert.equal(answerMatches({ count: 5 }, { count: '5' }), false);
});

test('every gold answer in the corpus matches itself', () => {
    const dir = join(import.meta.dirname, '../../queries/all-schemas');
    let checked = 0;
    for (const file of readdirSync(dir).filter((f) => f.endsWith('.yaml'))) {
        const doc = parse(readFileSync(join(dir, file), 'utf8'));
        for (const expected of [doc.answer, ...(doc.answers ?? [])]) {
            if (expected === undefined) continue;
            assert.equal(answerMatches(expected, structuredClone(expected)), true, file);
            checked++;
        }
    }
    assert.ok(checked >= 410);
});
