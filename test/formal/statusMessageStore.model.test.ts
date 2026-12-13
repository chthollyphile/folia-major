import { describe, expect, it, vi } from 'vitest';
import type * as StoreModule from '../../src/stores/useStatusMessageStore';
import type { StatusMessage } from '../../src/types';
import { explore, FormalViolation, type FormalAction, type FormalModel } from './explorer';

// test/formal/statusMessageStore.model.test.ts
// 提示条堆栈（src/stores/useStatusMessageStore.ts）的有界穷举模型。两个播放加载操作 a、b 都在 playback-load 频道
// （b 是下一首：它一开始，a 就不再是想要的那次），各自开始、改字、完成、失败、取消；其间别的频道来一条（song-theme）、
// 同频道来一条失败卡（照播放流程那样经 withStatusLoadingResult）、来一条没有频道的普通提示、关掉 playback-load、全清，
// 以及延迟显示加载卡的计时器到点，这些动作的所有交错。
// 要保证的是（模块对外的承诺，见文件头）：
//   - key 不重复；关掉的卡的 key 不再给新卡（它可能还在退场动画里，同一个 key 会把它拉回来，计时已停）；
//     最多 5 张；每个频道最多一张；
//   - 了结过（完成、失败、取消）的加载器不再以 loading 留在栈里，也不会晚些再冒出来；
//   - 取消只拿掉自己那张，别的卡原样不动；完成把自己那张原地变成结果，key 不变，不论它在栈里的哪一层；
//   - 放着不管，所有操作都了结、计时器都放完以后，没有常驻的 loading 卡。
// 变异检查：完成、失败、取消只看栈顶，频道不去重，或者新卡沿用频道名当 key，模型都要报错。

type Op = 'a' | 'b';
const OPS: Op[] = ['a', 'b'];
type Phase = 'idle' | 'running' | 'settled';

interface System {
    store: typeof StoreModule;
    ops: Record<Op, { phase: Phase; message: StatusMessage | null }>;
    /** Keys of cards that have left the stack. */
    gone: Set<string>;
}

interface Observed {
    cards: string[];
    phases: Record<Op, Phase>;
    timers: number;
}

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
});

const actions = (system: System): FormalAction<System>[] => {
    const { store } = system;
    const list: FormalAction<System>[] = [];
    for (const op of OPS) {
        const state = system.ops[op];
        if (state.phase === 'idle') {
            list.push({
                label: `begin ${op}`,
                run: () => {
                    // The next song (b) overtakes the song before it (a).
                    const isCurrent = op === 'a' ? () => system.ops.b.phase === 'idle' : undefined;
                    state.message = store.beginStatusLoading(`loading ${op}`, { channel: 'playback-load', isCurrent });
                    state.phase = 'running';
                },
            });
        } else if (state.phase === 'running') {
            const settle = (label: string, run: (message: StatusMessage) => void) => list.push({
                label: `${label} ${op}`,
                run: () => { run(state.message!); state.phase = 'settled'; },
            });
            settle('complete', message => store.completeStatusLoading(message, `done ${op}`));
            settle('fail', message => store.failStatusLoading(message, `failed ${op}`));
            settle('cancel', message => store.cancelStatusLoading(message));
            list.push({ label: `revise ${op}`, run: () => store.reviseStatusLoading(state.message, { text: `retrying ${op}` }) });
        }
    }
    list.push(
        { label: 'say theme', run: () => store.setStatusMessage({ type: 'info', text: 'theme', channel: 'song-theme' }) },
        { label: 'say failure', run: () => store.setStatusMessage(store.withStatusLoadingResult({ type: 'error', text: 'failure', persistent: true, channel: 'playback-load' })) },
        { label: 'say plain', run: () => store.setStatusMessage({ type: 'success', text: 'plain', nonce: Math.random() }) },
        { label: 'dismiss playback-load', run: () => store.dismissStatusChannel('playback-load') },
        { label: 'clear', run: () => store.setStatusMessage(null) },
    );
    if (vi.getTimerCount() > 0) list.push({ label: 'timer', run: () => { vi.advanceTimersToNextTimer(); } });
    return list;
};

const cardOf = (cards: string[], op: Op) => cards.findIndex(card => card.split('|')[3] === op);

type Mutation = 'none' | 'top-only' | 'no-channel-dedup' | 'channel-name-key';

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
                useStatusMessageStore.setState({ entries: named(state.entries) });
            }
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

const model = (mutation: Mutation): FormalModel<System, Observed> => ({
    name: `statusMessageStore${mutation === 'none' ? '' : `（变异：${mutation}）`}`,
    maxDepth: 10,
    setup: async () => {
        vi.useFakeTimers();
        vi.resetModules();
        const store = await import('../../src/stores/useStatusMessageStore');
        mutate(store, mutation);
        const gone = new Set<string>();
        store.useStatusMessageStore.subscribe((state, previous) => {
            const now = new Set(entriesOfState(state).map(entry => entry.key));
            for (const entry of entriesOfState(previous)) if (!now.has(entry.key)) gone.add(entry.key);
        });
        return { store, ops: { a: { phase: 'idle', message: null }, b: { phase: 'idle', message: null } }, gone };
    },
    teardown: () => {
        vi.clearAllTimers();
        vi.useRealTimers();
    },
    actions,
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
            const stuck = OPS.filter(op => phases[op] === 'settled' && cards.some(card => {
                const [, , activity, owner] = card.split('|');
                return owner === op && activity === 'loading';
            }));
            return stuck.length ? `${stuck.join('、')} 已了结，加载卡还在` : null;
        },
    },
    transitions: {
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

describe('formal: status message stack', () => {
    it('keeps one card per channel and activity, and ends every loader wherever it is', async () => {
        const result = await explore(model('none'));
        expect(result.exhausted).toBe(true);
    }, 120_000);

    // 只看栈顶：加载卡被别的频道压住以后完成不了，卡住不消失；频道不去重：同一频道连发堆成好几张。
    it.each([
        ['top-only', '都了结、时间走完后没有常驻的 loading 卡'],
        ['no-channel-dedup', '每个频道最多一张'],
        ['channel-name-key', '关掉的卡的 key 不再出现'],
    ] as const)('notices the regression %s', async (mutation, property) => {
        const caught = await explore(model(mutation)).then(() => null, (error: unknown) => error);
        expect(caught).toBeInstanceOf(FormalViolation);
        expect((caught as FormalViolation).message).toContain(property);
    }, 120_000);
});
