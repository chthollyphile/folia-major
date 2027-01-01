import { describe, expect, it, vi } from 'vitest';
import type * as StoreModule from '../../src/stores/useStatusMessageStore';
import type { StatusChannel, StatusMessage } from '../../src/types';
import { explore, FormalViolation, type FormalAction, type FormalModel } from './explorer';

// test/formal/statusMessageStore.model.test.ts
// 提示条堆栈（src/stores/useStatusMessageStore.ts）的有界穷举模型。两个播放加载操作 a、b 都在 playback-load 频道
// （b 是下一首：它一开始，a 就不再是想要的那次），各自开始、改字、完成、失败、取消，或者像真实的失败路径那样
// 经 sayStatusResult 在频道里说出失败、此后不再了结自己的加载器；其间别的四个频道各来一条（song-theme、volume、
// sleep-timer、queue-edit，加上播放频道和普通提示，栈能堆到 6 张以上，上限和挤出才有得查）、来一条没有频道的普通
// 提示、关掉 playback-load、关掉最上面那张、全清，以及延迟显示加载卡的计时器到点，这些动作的所有交错。
// 要保证的是（模块对外的承诺，见文件头）：
//   - key 不重复；关掉的卡的 key 不再给新卡（它可能还在退场动画里，同一个 key 会把它拉回来，计时已停）；
//     最多 5 张；每个频道最多一张；
//   - 了结过（完成、失败、取消、说出了结果）的加载器不再以 loading 留在栈里，也不会晚些再冒出来；
//   - 每一步里（store 的每次变化，不论经 setMessage、updateChannel 还是 updateActivity）：留下的卡相对次序不变，
//     新卡只压在最上面，满 5 张时挤掉的是最老的那张；同一频道的卡换内容时原地替换（key 不变），revision 加一，
//     内容没变的卡 revision 不变；
//   - 加载器到点时不盖掉频道里的错误卡；
//   - 取消只拿掉自己那张，别的卡原样不动；完成把自己那张原地变成结果，key 不变，不论它在栈里的哪一层；
//   - 放着不管，所有还在跑的操作都了结、计时器都放完以后，没有常驻的 loading 卡（说过失败的操作不会再来了结）。
// 变异检查：完成、失败、取消只看栈顶；频道不去重；新卡沿用频道名当 key；替换时 revision 不加；updateChannel 删掉再压栈；
// 加载器不避让错误卡；去掉 5 张上限；说结果时不收掉还在等的加载器——模型都要报错。

type Op = 'a' | 'b';
const OPS: Op[] = ['a', 'b'];
// said: its failure was said in the channel (sayStatusResult); it never settles its loader after that.
type Phase = 'idle' | 'running' | 'settled' | 'said';
const SAYS = [['theme', 'song-theme'], ['volume', 'volume'], ['sleep', 'sleep-timer'], ['queue', 'queue-edit']] as const;

interface System {
    store: typeof StoreModule;
    ops: Record<Op, { phase: Phase; message: StatusMessage | null }>;
    /** Keys of cards that have left the stack. */
    gone: Set<string>;
    /** The first action that broke a promise of every step (see `checkStep`). */
    broken: string | null;
    /** How the model says a result in a channel: the store's sayStatusResult, or a mutation's. */
    sayResult: (message: StatusMessage & { channel: StatusChannel }, loading: StatusMessage | null) => void;
}

interface Observed {
    cards: string[];
    phases: Record<Op, Phase>;
    timers: number;
    broken: string | null;
}

type Entry = StoreModule.StatusToastEntry;

/**
 * What every action's change of the stack keeps: the cards that stay keep their order, new ones go on top only, a full
 * stack loses its oldest card to a new one, a channel's card that stays is the same card (in place), and a card
 * whose message changed has its revision one up (one whose message did not, the same revision).
 */
const checkStep = (before: Entry[], after: Entry[]): string | null => {
    const beforeKeys = before.map(entry => entry.key);
    const afterKeys = after.map(entry => entry.key);
    const kept = afterKeys.filter(key => beforeKeys.includes(key));
    const previous = beforeKeys.filter(key => afterKeys.includes(key));
    if (kept.length !== previous.length || kept.some((key, index) => key !== previous[index])) return `留下的卡换了次序：${beforeKeys.join('、')} → ${afterKeys.join('、')}`;
    const added = afterKeys.filter(key => !beforeKeys.includes(key));
    if (afterKeys.slice(afterKeys.length - added.length).some(key => !added.includes(key))) return `新卡没有压在最上面：${afterKeys.join('、')}`;
    if (added.length > 0 && before.length >= 5 && afterKeys.includes(beforeKeys[0])) return `满了还压新卡，最老的那张没被挤掉：${afterKeys.join('、')}`;
    for (const entry of before) {
        const channel = entry.message.channel;
        if (channel === undefined || afterKeys.includes(entry.key)) continue;
        const successor = after.find(candidate => candidate.message.channel === channel && added.includes(candidate.key));
        if (successor) return `频道 ${channel} 的卡没有原地替换：${entry.key} 关了，${successor.key} 压在最上面`;
    }
    for (const entry of after) {
        const was = before.find(candidate => candidate.key === entry.key);
        if (!was) continue;
        const expected = was.message === entry.message ? was.revision : was.revision + 1;
        if (entry.revision !== expected) return `${entry.key} 的 revision 是 ${entry.revision}，应当是 ${expected}`;
    }
    return null;
};

const opOf = (system: System, activityId: number | undefined): string => {
    if (activityId === undefined) return '';
    return OPS.find(op => system.ops[op].message?.activityId === activityId) ?? '?';
};

const entriesOfState = (state: ReturnType<typeof StoreModule.useStatusMessageStore.getState>) => (state.message === null ? [] : state.entries);
const entriesOf = (system: System) => entriesOfState(system.store.useStatusMessageStore.getState());

const keyKind = (system: System, key: string): string => {
    // The sequence after `#` only keeps keys apart; the model tells cards apart by what the key is for.
    const bare = key.replace(/#\d+$/, '');
    if (bare.startsWith('channel:')) return bare;
    if (bare.startsWith('activity:')) return `activity:${opOf(system, Number(bare.slice('activity:'.length)))}`;
    return 'toast';
};

const observe = (system: System): Observed => ({
    cards: entriesOf(system).map(({ key, message }) => [
        keyKind(system, key), message.channel ?? '-', message.activity ?? '-', opOf(system, message.activityId),
        message.type, message.text, message.persistent ? 'stays' : 'times',
        // Observed so that a card under a key that was closed before is a state of its own, not one already seen.
        system.gone.has(key) ? 'reused-key' : 'new-key',
    ].join('|')),
    phases: { a: system.ops.a.phase, b: system.ops.b.phase },
    timers: vi.getTimerCount(),
    broken: system.broken,
});

const actions = (source: System): FormalAction<System>[] => {
    const list: FormalAction<System>[] = [];
    for (const op of OPS) {
        const phase = source.ops[op].phase;
        if (phase === 'idle') {
            list.push({
                label: `begin ${op}`,
                run: system => {
                    // The next song (b) overtakes the song before it (a).
                    const isCurrent = op === 'a' ? () => system.ops.b.phase === 'idle' : undefined;
                    system.ops[op].message = system.store.beginStatusLoading(`loading ${op}`, { channel: 'playback-load', isCurrent });
                    system.ops[op].phase = 'running';
                },
            });
        } else if (phase === 'running') {
            const settle = (label: string, run: (store: typeof StoreModule, message: StatusMessage) => void) => list.push({
                label: `${label} ${op}`,
                run: system => {
                    run(system.store, system.ops[op].message!);
                    system.ops[op].phase = 'settled';
                },
            });
            settle('complete', (store, message) => store.completeStatusLoading(message, `done ${op}`));
            settle('fail', (store, message) => store.failStatusLoading(message, `failed ${op}`));
            settle('cancel', (store, message) => store.cancelStatusLoading(message));
            list.push({
                label: `revise ${op}`,
                run: system => system.store.reviseStatusLoading(system.ops[op].message, { text: `retrying ${op}` }),
            });
            // The real failure paths say the failure with their own loader and never settle it afterwards.
            list.push({
                label: `say failure ${op}`,
                run: system => {
                    system.sayResult({ type: 'error', text: `failure ${op}`, persistent: true, channel: 'playback-load' }, system.ops[op].message);
                    system.ops[op].phase = 'said';
                },
            });
        }
    }
    for (const [name, channel] of SAYS) {
        list.push({ label: `say ${name}`, run: system => system.store.setStatusMessage({ type: 'info', text: name, channel }) });
    }
    list.push(
        { label: 'say plain', run: system => system.store.setStatusMessage({ type: 'success', text: 'plain', nonce: Math.random() }) },
        { label: 'dismiss playback-load', run: system => system.store.dismissStatusChannel('playback-load') },
        { label: 'clear', run: system => system.store.setStatusMessage(null) },
    );
    if (entriesOf(source).length) list.push({
        label: 'dismiss top', run: system => system.store.dismissToast(entriesOf(system).at(-1)!.key),
    });
    if (vi.getTimerCount() > 0) list.push({ label: 'timer', run: () => { vi.advanceTimersToNextTimer(); } });
    // Replays use the current stack, including for every intermediate step and mutation.
    return list.map(action => ({
        label: action.label,
        run: async system => {
            const before = entriesOf(system);
            await action.run(system);
            const after = entriesOf(system);
            system.broken ??= checkStep(before, after);
            for (const entry of before) if (!after.some(card => card.key === entry.key)) system.gone.add(entry.key);
        },
    }));
};

const cardOf = (cards: string[], op: Op) => cards.findIndex(card => card.split('|')[3] === op);

type Mutation = 'none' | 'top-only' | 'no-channel-dedup' | 'channel-name-key' | 'no-revision' | 'channel-delete-push'
    | 'loader-over-error' | 'no-cap' | 'result-keeps-waiting-loader';

const rewrite = (store: typeof StoreModule, entries: Entry[]) => {
    store.useStatusMessageStore.setState({ entries, message: entries.at(-1)?.message ?? null });
};

/** Breaks the store the way a regression would, to show the model notices. */
const mutate = (store: typeof StoreModule, mutation: Mutation) => {
    const { useStatusMessageStore } = store;
    const real = useStatusMessageStore.getState();
    if (mutation === 'top-only') {
        useStatusMessageStore.setState({
            updateActivity: (activityId, update) => {
                if (useStatusMessageStore.getState().entries.at(-1)?.message.activityId !== activityId) return;
                real.updateActivity(activityId, update);
            },
        });
    }
    if (mutation === 'channel-name-key') {
        const named = (entries: StoreModule.StatusToastEntry[]) => entries.map(entry => (
            entry.message.channel === undefined ? entry : { ...entry, key: `channel:${entry.message.channel}` }));
        useStatusMessageStore.subscribe((state) => {
            if (state.entries.some(entry => entry.message.channel !== undefined && entry.key !== `channel:${entry.message.channel}`)) {
                rewrite(store, named(state.entries));
            }
        });
    }
    // Each wraps the store's own methods and rewrites what they leave, the way the regression would have left it.
    const rewriteAfter = (fix: (before: Entry[], after: Entry[]) => Entry[] | null) => {
        const wrap = <A extends unknown[]>(method: (...args: A) => void) => (...args: A) => {
            const before = entriesOfState(useStatusMessageStore.getState());
            method(...args);
            const fixed = fix(before, entriesOfState(useStatusMessageStore.getState()));
            if (fixed) rewrite(store, fixed);
        };
        useStatusMessageStore.setState({
            setMessage: wrap(real.setMessage),
            updateChannel: wrap(real.updateChannel),
            updateActivity: wrap(real.updateActivity),
        });
    };
    if (mutation === 'no-revision') {
        rewriteAfter((before, after) => (after.some(entry => entry.revision > 0) ? after.map(entry => ({ ...entry, revision: 0 })) : null));
    }
    if (mutation === 'no-cap') {
        // The card a full stack pushed off comes back under the new one.
        rewriteAfter((before, after) => {
            const added = after.some(entry => !before.some(was => was.key === entry.key));
            const oldest = before[0];
            return added && before.length >= 5 && oldest && !after.some(entry => entry.key === oldest.key) ? [oldest, ...after] : null;
        });
    }
    if (mutation === 'channel-delete-push') {
        useStatusMessageStore.setState({
            updateChannel: (channel, update) => {
                const current = entriesOfState(useStatusMessageStore.getState()).find(entry => entry.message.channel === channel)?.message ?? null;
                const next = update(current);
                if (!current || !next || next === current) return real.updateChannel(channel, () => next);
                real.updateChannel(channel, () => null);
                real.updateChannel(channel, () => next);
            },
        });
    }
    if (mutation === 'loader-over-error') {
        useStatusMessageStore.setState({
            updateChannel: (channel, update) => {
                const current = entriesOfState(useStatusMessageStore.getState()).find(entry => entry.message.channel === channel)?.message ?? null;
                const instead = current?.type === 'error' && update(current) === current ? update(null) : null;
                if (instead?.activity === 'loading') return real.updateChannel(channel, () => instead);
                real.updateChannel(channel, update);
            },
        });
    }
    if (mutation === 'no-channel-dedup') {
        let sequence = 0;
        const push = (message: StatusMessage) => useStatusMessageStore.setState(state => {
            const entries = [...(state.message === null ? [] : state.entries), { key: `pushed:${++sequence}`, message, revision: 0 }].slice(-5);
            return { entries, message: message };
        });
        useStatusMessageStore.setState({
            setMessage: next => {
                const message = typeof next === 'function' ? next(useStatusMessageStore.getState().message) : next;
                if (message?.channel !== undefined) push(message);
                else real.setMessage(next);
            },
            updateChannel: (channel, update) => {
                const current = useStatusMessageStore.getState().entries.find(entry => entry.message.channel === channel)?.message ?? null;
                const message = update(current);
                if (message && message !== current) push({ ...message, channel });
                else real.updateChannel(channel, update);
            },
        });
    }
};

const model = (mutation: Mutation, store: typeof StoreModule): FormalModel<System, Observed> => ({
    name: `statusMessageStore${mutation === 'none' ? '' : `（变异：${mutation}）`}`,
    maxDepth: 12,
    maxStates: 200_000,
    setup: () => {
        const system: System = {
            store,
            ops: { a: { phase: 'idle', message: null }, b: { phase: 'idle', message: null } },
            gone: new Set<string>(),
            broken: null,
            sayResult: mutation === 'result-keeps-waiting-loader'
                // How the failure paths said it before: the loader still waiting shows later.
                ? message => store.setStatusMessage(store.withStatusLoadingResult(message))
                : (message, loading) => store.sayStatusResult(message, loading),
        };
        return system;
    },
    teardown: () => {
        store.dropWaitingStatusLoaders();
        rewrite(store, []);
        vi.clearAllTimers();
    },
    actions,
    pureObservation: true,
    reusableActions: true,
    reuseForLiveness: true,
    observe,
    invariants: {
        'key 不重复': (_observed, system) => {
            const keys = entriesOf(system).map(entry => entry.key);
            return new Set(keys).size === keys.length ? null : `key 重复：${keys.join('、')}`;
        },
        '关掉的卡的 key 不再出现': ({ cards }) => {
            const back = cards.filter(card => card.endsWith('|reused-key'));
            return back.length ? `关掉过的 key 又给了新卡：${back.join('；')}` : null;
        },
        '最多 5 张': ({ cards }) => (cards.length <= 5 ? null : `${cards.length} 张`),
        '每个频道最多一张': (_observed, system) => {
            const channels = entriesOf(system).map(entry => entry.message.channel).filter(channel => channel !== undefined);
            return new Set(channels).size === channels.length ? null : `频道重复：${channels.join('、')}`;
        },
        '了结过的加载器不以 loading 留下': ({ cards, phases }) => {
            const stuck = OPS.filter(op => (phases[op] === 'settled' || phases[op] === 'said') && cards.some(card => {
                const [, , activity, owner] = card.split('|');
                return owner === op && activity === 'loading';
            }));
            return stuck.length ? `${stuck.join('、')} 已了结，加载卡还在` : null;
        },
        // Last: a state that breaks one of the promises above says so by that promise's name first.
        '每一步原地替换、revision 加一、新卡压在最上面': ({ broken }) => broken,
    },
    transitions: {
        '加载器不盖掉频道里的错误卡': (before, _label, after) => {
            const playback = (cards: string[]) => cards.find(card => card.split('|')[1] === 'playback-load')?.split('|');
            const was = playback(before.cards);
            const now = playback(after.cards);
            return was?.[4] === 'error' && now?.[2] === 'loading' ? `错误卡「${was[5]}」被加载卡「${now[5]}」盖掉` : null;
        },
        '取消只拿掉自己那张': (before, label, after) => {
            if (!label.startsWith('cancel ')) return null;
            const op = label.slice('cancel '.length) as Op;
            const at = cardOf(before.cards, op);
            const expected = at >= 0 && before.cards[at].split('|')[2] === 'loading'
                ? before.cards.filter((_, index) => index !== at)
                : before.cards;
            return JSON.stringify(expected) === JSON.stringify(after.cards) ? null : '取消动了别的卡，或者没拿掉自己那张';
        },
        '完成把自己那张原地变成结果': (before, label, after) => {
            if (!label.startsWith('complete ') && !label.startsWith('fail ')) return null;
            const op = label.split(' ')[1] as Op;
            const at = cardOf(before.cards, op);
            if (at < 0 || before.cards[at].split('|')[2] !== 'loading') {
                return JSON.stringify(before.cards) === JSON.stringify(after.cards) ? null : '没显示出来的加载器了结时动了栈';
            }
            const [beforeKey] = before.cards[at].split('|');
            const [afterKey, , activity, owner] = (after.cards[at] ?? '').split('|');
            const others = (cards: string[]) => cards.filter((_, index) => index !== at);
            if (afterKey !== beforeKey || owner !== op || activity === 'loading') return `第 ${at} 张没有原地变成结果：${after.cards[at]}`;
            return JSON.stringify(others(before.cards)) === JSON.stringify(others(after.cards)) ? null : '完成动了别的卡';
        },
    },
    eventually: {
        '都了结、时间走完后没有常驻的 loading 卡': {
            drive: (system) => {
                for (const op of OPS) {
                    if (system.ops[op].phase !== 'running') continue;
                    system.store.completeStatusLoading(system.ops[op].message, `done ${op}`);
                    system.ops[op].phase = 'settled';
                }
                vi.runAllTimers();
            },
            holds: ({ cards, timers }) => {
                if (timers > 0) return `还有 ${timers} 个计时器`;
                const stuck = cards.filter(card => card.split('|')[2] === 'loading' && card.split('|')[6] === 'stays');
                return stuck.length ? `留下了常驻的加载卡：${stuck.join('；')}` : null;
            },
        },
    },
});

// 每个变异只装一次，独占订阅和方法替换。路径间清空卡片与等待中的加载器。
// 单调递增的编号只用来区分卡片，keyKind 和 opOf 按本条路径的归属观察它们。
const checkStack = async (mutation: Mutation) => {
    vi.resetModules();
    const store = await import('../../src/stores/useStatusMessageStore');
    mutate(store, mutation);
    vi.useFakeTimers();
    try {
        return await explore(model(mutation, store));
    } finally {
        vi.useRealTimers();
    }
};

describe('formal: status message stack', () => {
    it('keeps one card per channel and activity, and ends every loader wherever it is', async () => {
        const result = await checkStack('none');
        console.info(`[formal] statusMessageStore: ${result.states} states, ${result.transitions} transitions`);
        expect(result.exhausted).toBe(true);
        // 动作重放优化前已穷尽的规模。缺少分支也可能提前穷尽。
        expect(result.states).toBeGreaterThanOrEqual(64_306);
        expect(result.transitions).toBeGreaterThanOrEqual(767_361);
    }, 900_000);

    // 只看栈顶：加载卡被别的频道压住以后完成不了，卡住不消失；频道不去重：同一频道连发堆成好几张。
    it.each([
        ['top-only', '都了结、时间走完后没有常驻的 loading 卡'],
        ['no-channel-dedup', '每个频道最多一张'],
        ['channel-name-key', '关掉的卡的 key 不再出现'],
        ['no-revision', 'revision 加一'],
        ['channel-delete-push', '原地替换'],
        ['loader-over-error', '加载器不盖掉频道里的错误卡'],
        ['no-cap', '最多 5 张'],
        ['result-keeps-waiting-loader', '都了结、时间走完后没有常驻的 loading 卡'],
    ] as const)('notices the regression %s', async (mutation, property) => {
        const caught = await checkStack(mutation).then(() => null, (error: unknown) => error);
        expect(caught).toBeInstanceOf(FormalViolation);
        expect((caught as FormalViolation).message).toContain(property);
    }, 900_000);
});
