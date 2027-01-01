import { describe, expect, it, vi } from 'vitest';
import type { useWallHandoffStore as WallHandoffStore, WallHandoffDirection, WallHandoffMode, WallHandoffPhase, WallHandoffTiming } from '../../src/stores/useWallHandoffStore';
import { explore, type FormalAction } from './explorer';

// test/formal/wallHandoffStore.model.test.ts
// 两面墙翻牌交接的会话状态机（src/stores/useWallHandoffStore.ts）的有界穷举模型：开会话、两边报准备好、报有没有窗、
// 放弃、计时器到点，这些动作的所有交错。要保证的是：会话在就一定有一个计时器等着把它往下推（不会卡在半路），
// 会话不在就没有计时器留着；过期会话的回报什么都不改；阶段只往前走；放着不管一定会结束。

const TIMING: WallHandoffTiming = { waveMs: 780, fadeMs: 180, openMs: 400, closeTimeoutMs: 1200, waitTimeoutMs: 1600 };
const PHASE_RANK: Record<WallHandoffPhase, number> = { closing: 0, waiting: 0, flipping: 1, opening: 2 };

interface System {
    store: typeof WallHandoffStore;
    /** 开过的会话 id，最后一个是最近开的。 */
    ids: number[];
}

interface Observed {
    session: null | {
        direction: WallHandoffDirection;
        mode: WallHandoffMode;
        phase: WallHandoffPhase;
        homeReady: boolean;
        latticeReady: boolean;
        located: boolean;
        origin: { x: number; y: number } | null;
        seeThrough: boolean | null;
    };
    timers: number;
    /** 有没有一个已经不是当前会话的 id 可以拿来回报。 */
    stale: boolean;
}

const current = (system: System) => system.store.getState().session;
const staleId = (system: System) => [...system.ids].reverse().find(id => id !== current(system)?.id);

const actions = (system: System): FormalAction<System>[] => {
    const state = () => system.store.getState();
    const list: FormalAction<System>[] = [];
    for (const direction of ['to-lattice', 'from-lattice'] as const) {
        for (const mode of ['flip', 'fade'] as const) {
            list.push({
                label: `begin ${direction} ${mode}`,
                run: () => { system.ids.push(state().begin({ direction, mode, seeThrough: direction === 'to-lattice' ? false : null, timing: TIMING })); },
            });
        }
    }
    const session = current(system);
    if (session) {
        const { id } = session;
        list.push(
            { label: 'home ready', run: () => state().markHomeReady(id, { origin: { x: 1, y: 2 }, seeThrough: true }) },
            { label: 'home ready reduced', run: () => state().markHomeReady(id, { reduced: true }) },
            { label: 'lattice ready', run: () => state().markLatticeReady(id) },
            { label: 'see through', run: () => state().reportSeeThrough(id, true) },
            { label: 'abort', run: () => state().abort() },
        );
    }
    const stale = staleId(system);
    if (stale !== undefined) {
        list.push(
            { label: 'stale home ready', run: () => state().markHomeReady(stale, { reduced: true, seeThrough: true }) },
            { label: 'stale lattice ready', run: () => state().markLatticeReady(stale) },
            { label: 'stale see through', run: () => state().reportSeeThrough(stale, true) },
        );
    }
    if (vi.getTimerCount() > 0) list.push({ label: 'timer', run: () => { vi.advanceTimersToNextTimer(); } });
    return list;
};

const observe = (system: System): Observed => {
    const session = current(system);
    return {
        session: session && {
            direction: session.direction,
            mode: session.mode,
            phase: session.phase,
            homeReady: session.homeReady,
            latticeReady: session.latticeReady,
            located: session.origin !== null && session.startedAt !== null,
            origin: session.origin,
            seeThrough: session.seeThrough,
        },
        timers: vi.getTimerCount(),
        stale: staleId(system) !== undefined,
    };
};

describe('formal: wall handoff session', () => {
    it('never strands a session, ignores stale reports, and only moves forward', async () => {
        const result = await explore<System, Observed>({
            name: 'wallHandoffStore',
            maxDepth: 7,
            setup: async () => {
                vi.useFakeTimers();
                vi.resetModules();
                const { useWallHandoffStore } = await import('../../src/stores/useWallHandoffStore');
                return { store: useWallHandoffStore, ids: [] };
            },
            teardown: () => {
                vi.clearAllTimers();
                vi.useRealTimers();
            },
            actions,
            observe,
            invariants: {
                '会话在就有且只有一个计时器，会话不在就没有': ({ session, timers }) => (
                    timers === (session ? 1 : 0) ? null : `会话${session ? `在（${session.phase}）` : '不在'}，计时器 ${timers} 个`
                ),
                '阶段和方向对得上': ({ session }) => {
                    if (!session) return null;
                    if (session.phase === 'closing' && session.direction !== 'to-lattice') return 'closing 只属于进 Lattice';
                    if ((session.phase === 'waiting' || session.phase === 'opening') && session.direction !== 'from-lattice') return `${session.phase} 只属于回资料库墙`;
                    if (session.phase === 'opening' && session.mode !== 'flip') return '淡入淡出没有 opening 这一段';
                    return null;
                },
                '开翻之后起点和时刻都定下了': ({ session }) => (
                    session && PHASE_RANK[session.phase] > 0 && !session.located ? `${session.phase} 时还没有起点或开翻时刻` : null
                ),
                '回资料库墙要首页墙画好了才开翻': ({ session }) => (
                    session?.direction === 'from-lattice' && PHASE_RANK[session.phase] > 0 && !session.homeReady ? '首页墙没报画好就开翻了' : null
                ),
            },
            transitions: {
                '过期会话的回报什么都不改': (before, label, after) => (
                    label.startsWith('stale') && JSON.stringify(before) !== JSON.stringify(after) ? '过期 id 的回报改了当前状态' : null
                ),
                '同一次会话里阶段只往前走': (before, label, after) => {
                    if (label.startsWith('begin') || !before.session || !after.session) return null;
                    return PHASE_RANK[after.session.phase] < PHASE_RANK[before.session.phase] ? `${before.session.phase} → ${after.session.phase}` : null;
                },
                '同一次会话里方向不变，翻牌只会降级成淡入淡出': (before, label, after) => {
                    if (label.startsWith('begin') || !before.session || !after.session) return null;
                    if (before.session.direction !== after.session.direction) return '方向变了';
                    return before.session.mode === 'fade' && after.session.mode === 'flip' ? '淡入淡出变回了翻牌' : null;
                },
                '开翻之后起点不再变': (before, label, after) => {
                    if (label.startsWith('begin') || !before.session || !after.session || PHASE_RANK[before.session.phase] === 0) return null;
                    return JSON.stringify(before.session.origin) !== JSON.stringify(after.session.origin) ? '波次的起点在翻的途中变了' : null;
                },
                '没有会话时只有开会话能造出会话': (before, label, after) => (
                    !before.session && after.session && !label.startsWith('begin') ? `${label} 造出了会话` : null
                ),
            },
            eventually: {
                '放着不管一定会结束': {
                    drive: () => { vi.runAllTimers(); },
                    holds: ({ session, timers }) => (session || timers ? `停在 ${session?.phase ?? '无会话'}，计时器 ${timers} 个` : null),
                },
            },
        });
        // 状态空间是有限的：深度内必须走完，否则上面的结论只对短序列成立。
        expect(result.exhausted).toBe(true);
        expect(result.states).toBeGreaterThan(20);
    });
});
