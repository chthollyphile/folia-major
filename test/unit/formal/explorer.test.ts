import { describe, expect, it, vi } from 'vitest';
import { explore, FormalViolation, type FormalModel } from '../../formal/explorer';
import { fillQueueModel, PLAIN, WITH_PRIORITY } from '../../formal/localMetadataFillQueueModel';
import { shardTests } from '../../../dev/testing/testOrder';
// 重放优化不能漏检重复状态的入边、改变最短反例或让不同活性检查共用被消耗的对象。

type State = { value: number };
const counter = (pureObservation: boolean): FormalModel<State, number> => ({
    name: 'counter',
    setup: () => ({ value: 0 }),
    actions: state => [
        { label: 'advance', run: () => { state.value = (state.value + 1) % 4; } },
        { label: 'stay', run: () => {} },
    ],
    observe: state => state.value,
    pureObservation,
    maxDepth: 4,
    invariants: {},
});

describe('formal replay', () => {
    it.each([
        { pure: false, reuse: false, expectedSetups: 17 },
        { pure: false, reuse: true, expectedSetups: 17 },
        { pure: true, reuse: false, expectedSetups: 17 },
        { pure: true, reuse: true, expectedSetups: 13 },
    ])('checks every edge and isolates drives (pure=$pure, reuse=$reuse)', async ({ pure, reuse, expectedSetups }) => {
        const model = counter(pure);
        const edges: string[] = [];
        const starts: number[] = [];
        let setups = 0;
        let teardowns = 0;
        const property = {
            drive: (state: State) => {
                starts.push(state.value);
                state.value = -1;
            },
            holds: (value: number) => value === -1 ? null : 'not settled',
        };
        const result = await explore({
            ...model,
            reuseForLiveness: reuse,
            setup: () => { setups += 1; return { value: 0 }; },
            teardown: () => { teardowns += 1; },
            transitions: {
                record: (before, label, after) => {
                    edges.push(`${before} ${label} ${after}`);
                    return null;
                },
            },
            eventually: { first: property, second: property },
        });
        expect(result).toEqual({ states: 4, transitions: 8, exhausted: true });
        expect(edges).toEqual(['0 advance 1', '0 stay 0', '1 advance 2', '1 stay 1',
            '2 advance 3', '2 stay 2', '3 advance 0', '3 stay 3']);
        expect(starts).toEqual([0, 0, 1, 1, 2, 2, 3, 3]);
        // 初始状态和 8 条边各一次。4 个状态各有两项活性检查，只有第一项可以省去重放。
        expect(setups).toBe(expectedSetups);
        expect(teardowns).toBe(setups);
    });

    it('reuses only verified self-loops, checking every sibling and disposing each instance once', async () => {
        const run = async (pure: boolean, enabled: boolean) => {
            const edges: string[] = [];
            const live = new Set<State>();
            let setups = 0;
            const result = await explore({
                ...counter(pure),
                setup: () => {
                    const state = { value: 0 };
                    setups += 1;
                    live.add(state);
                    return state;
                },
                teardown: state => { expect(live.delete(state)).toBe(true); },
                actions: state => [
                    { label: 'read', run: () => {} },
                    { label: 'read again', run: () => {} },
                    { label: 'advance', run: () => { state.value = (state.value + 1) % 4; } },
                    { label: 'stay', run: () => {} },
                ],
                // 故意把 advance 也标为候选。3 → 0 虽然到达已见状态，仍不能复用给 stay。
                isStutter: enabled ? () => true : undefined,
                transitions: {
                    record: (before, label, after) => { edges.push(`${before} ${label} ${after}`); return null; },
                },
            });
            expect(live.size).toBe(0);
            return { edges, result, setups };
        };
        const reference = await run(true, false);
        expect(reference.setups).toBe(17);
        expect(await run(false, true)).toEqual(reference);
        expect(await run(true, true)).toEqual({ ...reference, setups: 9 });
    });

    it('checks a failing self-loop and cleans up after a failing sibling', async () => {
        for (const failing of ['read', 'fail']) {
            const teardown = vi.fn();
            await expect(explore({
                ...counter(true),
                teardown,
                actions: () => [
                    { label: 'read', run: () => {} },
                    { label: 'fail', run: () => { throw new Error('failed action'); } },
                ],
                isStutter: () => true,
                transitions: { check: (_, label) => label === failing ? 'bad read' : null },
            })).rejects.toThrow(failing === 'read' ? 'bad read' : 'failed action');
            expect(teardown).toHaveBeenCalledTimes(2);
        }
    });

    it('reports the same liveness counterexample and tears down the consumed instance', async () => {
        for (const reuseForLiveness of [false, true]) {
            const live = new Set<State>();
            await expect(explore({
                ...counter(true),
                reuseForLiveness,
                setup: () => {
                    const state = { value: 0 };
                    live.add(state);
                    return state;
                },
                teardown: state => { live.delete(state); },
                eventually: {
                    stop: {
                        drive: state => { if (state.value !== 2) state.value = -1; },
                        holds: value => value === -1 ? null : 'stuck',
                    },
                },
            })).rejects.toMatchObject({
                name: FormalViolation.name, trace: ['advance', 'advance', '（自己跑完）'],
            });
            expect(live.size).toBe(0);
        }
    });

    it('enumerates each state once and replays shared operations on fresh systems', async () => {
        const compare = async (reusableActions: boolean) => {
            let enumerations = 0;
            const edges: string[] = [];
            const drives: number[] = [];
            const result = await explore({
                ...counter(true),
                reusableActions,
                actions: state => {
                    enumerations += 1;
                    const advance = { label: 'advance', run: async (target: State) => {
                        await Promise.resolve();
                        target.value = (target.value + 1) % 4;
                    } };
                    if (state.value !== 2) return [advance];
                    return [advance, { label: 'reset', run: target => { target.value = 0; } }];
                },
                transitions: {
                    log: (before, label, after) => { edges.push(`${before} ${label} ${after}`); return null; },
                },
                eventually: {
                    drain: {
                        drive: state => { drives.push(state.value); state.value = -1; },
                        holds: value => value === -1 ? null : 'drive failed',
                    },
                },
            });
            return { result, edges, drives, enumerations };
        };
        const reference = await compare(false);
        const fast = await compare(true);
        expect(fast).toEqual({ ...reference, enumerations: 4 });
        expect(fast.edges).toEqual(['0 advance 1', '1 advance 2', '2 advance 3', '2 reset 0', '3 advance 0']);
        expect(fast.drives).toEqual([0, 1, 2, 3]);
    });

    it('checks transitions before deduplication and returns the shortest failing trace', async () => {
        const model = counter(true);
        model.transitions = { rule: (before, label) => before === 1 && label === 'stay' ? 'bad' : null };
        await expect(explore(model)).rejects.toMatchObject({
            name: FormalViolation.name, trace: ['advance', 'stay'],
        });
    });

    it('keeps the state and depth limits', async () => {
        await expect(explore({ ...counter(true), maxDepth: 2 })).resolves.toEqual({ states: 3, transitions: 4, exhausted: false });
        await expect(explore({ ...counter(true), maxStates: 2 })).rejects.toThrow('状态数超过 2');
    });

    it('yields to the runner even when the model controls its own timers', async () => {
        vi.useFakeTimers();
        try {
            const loops = Array.from({ length: 2049 }, (_, index) => ({ label: String(index), run: () => {} }));
            await expect(explore({ ...counter(true), actions: () => loops })).resolves.toEqual({
                states: 1, transitions: loops.length, exhausted: true,
            });
            expect(vi.getTimerCount()).toBe(0);
        } finally {
            vi.useRealTimers();
        }
    });

    it('only elides intermediate observations when explicitly allowed', async () => {
        const calls: number[] = [];
        for (const pure of [false, true]) {
            let count = 0;
            await explore({ ...counter(pure), observe: state => { count += 1; return state.value; } });
            calls.push(count);
        }
        expect(calls).toEqual([29, 17]);
    });
});

it('distributes the longest models across shards without duplicating or dropping files', () => {
    const files = ['localMetadataFillQueue', 'localMetadataFillQueuePriority', 'statusMessageStore']
        .map(name => `test/formal/${name}.model.test.ts`);
    const all = [...files, 'test/unit/a.test.ts', 'test/unit/b.test.ts', 'test/unit/c.test.ts', 'test/unit/d.test.ts'];
    const shards = [1, 2, 3].map(index => {
        const root = `/checkout-${index}`;
        const specs = all.map(file => ({ moduleId: `${root}/${file}`, file }));
        return shardTests(root, index === 2 ? specs.reverse() : specs, index, 3).map(test => test.file);
    });
    expect(shards.flat().sort()).toEqual([...all].sort());
    expect(shards.map(shard => shard.filter(name => files.includes(name)).length)).toEqual([1, 1, 1]);
});

it.each([PLAIN, WITH_PRIORITY])('keeps the same ordered edges and progress for $name', async variant => {
    const run = async (reuse: boolean) => {
        const model = fillQueueModel(variant);
        const edges: string[] = [];
        let setups = 0;
        const result = await explore({
            ...model,
            maxDepth: 4,
            setup: () => { setups += 1; return model.setup(); },
            isStutter: reuse ? model.isStutter : undefined,
            transitions: {
                ...model.transitions,
                record: (before, label, after) => {
                    edges.push(JSON.stringify([before, before.progress, before.started, before.endedNow,
                        before.backoffReset, before.outOfTurn, label, after, after.progress,
                        after.started, after.endedNow, after.backoffReset, after.outOfTurn]));
                    return null;
                },
            },
        });
        return { edges, result, setups };
    };
    const reference = await run(false);
    const reduced = await run(true);
    expect(reduced.result).toEqual(reference.result);
    expect(reduced.edges).toEqual(reference.edges);
    expect(reduced.setups).toBeLessThan(reference.setups);
});
