import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { syncNow as SyncNow } from '../../src/services/sync/syncCoordinator';
import { explore, type FormalAction } from './explorer';

// test/formal/syncCoordinator.model.test.ts
// 手动 / 启动同步的协调器（src/services/sync/syncCoordinator.ts）里 syncNow 的有界穷举模型：发起一次同步（只同步主题、
// 只拉取并推送设置、全部都做）、最早那个还在路上的远端请求成功、它失败、同步配置被打开或关掉、
// 本地应用远端设置这一步变成会抛错或不抛错，这些动作的所有交错。
// 要保证的是：同一时刻最多一次同步在跑，跑着的时候再来的 syncNow 直接交回 null、不碰远端；“正在同步”的标记一定会放开
// （请求都有了结果之后，新的 syncNow 又能开始，成功和失败两条路都是）；状态只按 syncing → success | error 走，
// 没有请求在等时不会停在 syncing；失败的那次不报成功，失败之后不再发任何远端请求（包括推送设置）。
//
// 协调器的四个依赖（syncConfig、syncClient、syncRepository、settingsSnapshot）都换成这里的替身：远端请求交回一个由动作来
// 了结的 promise。每个动作之后等到微任务全部跑完再看结果。每一步模块做了什么（last）只给“每一步”的性质看，不算进状态的指纹。

type RemoteCall = 'state' | 'themes' | 'pull' | 'push';

const remote = vi.hoisted(() => {
    const state = {
        configured: true,
        /** 把拉到的远端设置应用到本地时抛不抛错：远端请求之外的另一个失败点。 */
        applyFails: false,
        /** 还没有结果的远端请求，最早的在前。 */
        pending: [] as Array<{ name: string; resolve: () => void; reject: () => void }>,
        /** 发出过的远端请求，按先后。 */
        calls: [] as string[],
        /** setSyncStatus 收到过的状态，按先后。 */
        statuses: [] as string[],
        /** 造一个远端请求的替身：记下它被调用，交回一个等动作来了结的 promise。 */
        deferred: (name: string, value: unknown) => () => new Promise<unknown>((resolve, reject) => {
            state.calls.push(name);
            state.pending.push({ name, resolve: () => resolve(value), reject: () => reject(new Error(`${name} failed`)) });
        }),
    };
    return state;
});

vi.mock('../../src/services/sync/syncConfig', () => ({
    getSyncConfig: () => ({ provider: 'sync-server', baseUrl: 'https://sync.test', token: 'test' }),
    isSyncConfigured: () => remote.configured,
    setSyncStatus: (patch: { state?: string }) => { if (patch.state) remote.statuses.push(patch.state); },
}));
vi.mock('../../src/services/sync/syncClient', () => ({
    getRemoteState: vi.fn(),
    testSyncConnection: vi.fn(),
}));
vi.mock('../../src/services/sync/syncRepository', () => ({
    fetchRemoteSyncState: remote.deferred('state', { settingsUpdatedAt: null }),
    pushMissingLocalThemesToRemote: remote.deferred('themes', {
        uploadedCount: 0, downloadedCount: 0, checkedLocalThemeCount: 0, diffBucketCount: 0, skippedRemoteThemeScan: false,
    }),
    fetchRemoteSettingsIfNewer: remote.deferred('pull', { data: {}, updatedAt: '2026-01-01T00:00:00.000Z' }),
    pushRemoteSettings: remote.deferred('push', true),
    listAllRemoteThemeRecords: vi.fn(),
    mergeLocalThemesIntoRecords: vi.fn(),
    pushSyncLibraryBundleToRemote: vi.fn(),
    saveSyncLibraryBundleToLocalCache: vi.fn(),
}));
vi.mock('../../src/services/sync/settingsSnapshot', () => ({
    applySyncedVisualSettings: () => { if (remote.applyFails) throw new Error('apply failed'); },
    buildSyncedSettingsRecord: () => ({ data: {}, updatedAt: '2026-01-01T00:00:00.000Z' }),
    readSyncableSettingsState: () => ({}),
}));

const VARIANTS = {
    themes: { syncThemes: true, applyRemoteSettings: false, pushSettings: false },
    settings: { syncThemes: false, applyRemoteSettings: true, pushSettings: true },
    all: { syncThemes: true, applyRemoteSettings: true, pushSettings: true },
} as const;
type Variant = keyof typeof VARIANTS;

/** 每种同步允许发的远端请求。 */
const ALLOWED: Record<Variant, RemoteCall[]> = {
    themes: ['state', 'themes'],
    settings: ['state', 'pull', 'push'],
    all: ['state', 'themes', 'pull', 'push'],
};

type Outcome = 'summary' | 'null' | 'pending';

interface Run {
    variant: Variant;
    outcome: Outcome;
}

/** 最后一个动作里模块做了什么。 */
interface Last {
    /** 这一步里 setSyncStatus 收到的状态。 */
    emitted: string[];
    /** 这一步里新发出的远端请求。 */
    calls: string[];
    /** 在跑的那次同步如果在这一步了结：交回的是结果还是 null。 */
    finished?: Outcome;
    /** 这一步发起的 syncNow 到这一步结束时怎么样了。 */
    started?: Outcome;
}

interface System {
    syncNow: typeof SyncNow;
    /** 被接受、还没交回结果的那次同步。按规格记：空闲且配置好时发起的才算被接受。 */
    run: Run | null;
    last: Last | null;
    /** 最近一次调用模块或了结远端请求的动作（改配置、改本地会不会抛错不碰模块，不算）。 */
    trail: string | null;
    /** 活性检查用：请求都了结之后的状态，和再发起一次有没有被接受。 */
    settledStatus?: string | null;
    probeAccepted?: boolean;
}

interface Observed {
    configured: boolean;
    applyFails: boolean;
    run: Variant | null;
    /** 还在路上的远端请求。 */
    pending: string[];
    status: string | null;
    /**
     * 最近一次调用模块的是哪个动作。账只记规格关心的事，模块里藏着的状态却可能被一次“按规格什么都不该变”的调用改掉；
     * 把它算进指纹，这样的调用之后的状态也会被展开一遍，而不是和调用之前并成同一个。
     */
    trail: string | null;
    /** 不可枚举，JSON.stringify 看不到。 */
    last?: Last | null;
}

/** 等到微任务全部跑完：下一个宏任务开始前，微任务队列一定是空的。 */
const quiesce = () => new Promise<void>((resolve) => { setImmediate(resolve); });

/** 做一个动作，等它引起的事都跑完，记下这一步里模块发了哪些请求、报了哪些状态。 */
const step = async (system: System, act: () => Run | undefined) => {
    const calls = remote.calls.length;
    const statuses = remote.statuses.length;
    const started = act();
    await quiesce();
    const last: Last = { emitted: remote.statuses.slice(statuses), calls: remote.calls.slice(calls) };
    if (started && started !== system.run) last.started = started.outcome;
    if (system.run && system.run.outcome !== 'pending') {
        last.finished = system.run.outcome;
        system.run = null;
    }
    system.last = last;
};

const start = (system: System, variant: Variant): Run => {
    const run: Run = { variant, outcome: 'pending' };
    void system.syncNow(VARIANTS[variant]).then((result) => { run.outcome = result ? 'summary' : 'null'; });
    return run;
};

const actions = (system: System): FormalAction<System>[] => {
    const list: FormalAction<System>[] = (Object.keys(VARIANTS) as Variant[]).map(variant => ({
        label: `sync ${variant}`,
        run: () => step(system, () => {
            const run = start(system, variant);
            if (!system.run && remote.configured) system.run = run;
            return run;
        }),
    }));
    if (remote.pending.length > 0) {
        list.push(
            { label: 'resolve', run: () => step(system, () => { remote.pending.shift()?.resolve(); return undefined; }) },
            { label: 'reject', run: () => step(system, () => { remote.pending.shift()?.reject(); return undefined; }) },
        );
    }
    list.push(
        { label: 'toggle configured', run: () => step(system, () => { remote.configured = !remote.configured; return undefined; }) },
        { label: 'toggle apply fails', run: () => step(system, () => { remote.applyFails = !remote.applyFails; return undefined; }) },
    );
    return list.map(action => (action.label.startsWith('toggle') ? action : {
        label: action.label,
        run: async (target) => {
            await action.run(target);
            target.trail = action.label;
        },
    }));
};

const observe = (system: System): Observed => {
    const observed: Observed = {
        configured: remote.configured,
        applyFails: remote.applyFails,
        run: system.run?.variant ?? null,
        pending: remote.pending.map(call => call.name),
        status: remote.statuses.at(-1) ?? null,
        trail: system.trail,
    };
    Object.defineProperty(observed, 'last', { value: system.last, enumerable: false });
    return observed;
};

/** 活性检查的收尾：把在路上的请求挨个了结，再看状态，然后在配置好的情况下再发起一次，看它有没有被接受。 */
const settleThenProbe = (settle: 'resolve' | 'reject') => async (system: System) => {
    while (remote.pending.length > 0) {
        remote.pending.shift()?.[settle]();
        await quiesce();
    }
    system.settledStatus = remote.statuses.at(-1) ?? null;
    remote.configured = true;
    const calls = remote.calls.length;
    start(system, 'themes');
    await quiesce();
    system.probeAccepted = remote.calls.length === calls + 1 && remote.calls.at(-1) === 'state' && remote.statuses.at(-1) === 'syncing';
};

const released = (_observed: Observed, system: System) => {
    if (system.settledStatus === 'syncing') return '请求都有了结果，状态还停在 syncing';
    return system.probeAccepted ? null : '请求都有了结果之后再发起同步，没有被接受';
};

const same = (first: string[], second: string[]) => first.length === second.length && first.every((value, index) => value === second[index]);
const isSync = (label: string) => label.startsWith('sync ');
/** 这一步是不是让在跑的同步失败：远端请求失败，或者拉到了远端设置而本地应用时抛错。 */
const fails = (before: Observed, label: string) => label === 'reject' || (label === 'resolve' && before.pending[0] === 'pull' && before.applyFails);

describe('formal: sync coordinator', () => {
    beforeAll(() => {
        vi.spyOn(console, 'info').mockImplementation(() => {});
        vi.spyOn(console, 'error').mockImplementation(() => {});
    });
    afterAll(() => {
        vi.restoreAllMocks();
    });

    it('runs one sync at a time, always releases the in-progress flag, and never reports a failed run as a success', async () => {
        const result = await explore<System, Observed>({
            name: 'syncCoordinator',
            maxDepth: 14,
            setup: async () => {
                remote.configured = true;
                remote.applyFails = false;
                remote.pending.length = 0;
                remote.calls.length = 0;
                remote.statuses.length = 0;
                vi.resetModules();
                const { syncNow } = await import('../../src/services/sync/syncCoordinator');
                return { syncNow, run: null, last: null, trail: null };
            },
            actions,
            pureObservation: true,
            observe,
            invariants: {
                '同一时刻最多一个远端请求在路上': ({ pending }) => (pending.length > 1 ? `有 ${pending.length} 个请求在路上：${pending.join('、')}` : null),
                '同步在跑就有请求在等，没在跑就没有': ({ run, pending }) => (
                    (run === null) === (pending.length === 0) ? null : `同步${run ? `在跑（${run}）` : '没在跑'}，在路上的请求 ${pending.length} 个`
                ),
                '没有请求在等时状态不会停在 syncing': ({ status, pending }) => (
                    status === 'syncing' && pending.length === 0 ? '没有请求在等，状态还是 syncing' : null
                ),
            },
            transitions: {
                '已经有一次在跑时，再来的 syncNow 交回 null，不碰远端也不报状态': (before, label, after) => {
                    if (!isSync(label) || !before.run || !after.last) return null;
                    if (after.last.started !== 'null') return `${label} 没有交回 null（${after.last.started}）`;
                    if (after.last.calls.length > 0) return `${label} 发了远端请求：${after.last.calls.join('、')}`;
                    return after.last.emitted.length > 0 ? `${label} 报了状态：${after.last.emitted.join('、')}` : null;
                },
                '没配置好时 syncNow 什么都不做': (before, label, after) => {
                    if (!isSync(label) || before.run || before.configured || !after.last) return null;
                    return after.last.started === 'null' && after.last.calls.length === 0 && after.last.emitted.length === 0
                        ? null
                        : `${label} 交回 ${after.last.started}，请求 ${after.last.calls.length} 个，状态 ${after.last.emitted.length} 条`;
                },
                '空闲且配置好时 syncNow 一定开始': (before, label, after) => {
                    if (!isSync(label) || before.run || !before.configured || !after.last) return null;
                    return same(after.last.emitted, ['syncing']) && same(after.last.calls, ['state']) && after.run !== null
                        ? null
                        : `${label} 没有开始：状态 ${after.last.emitted.join('、') || '无'}，请求 ${after.last.calls.join('、') || '无'}`;
                },
                '状态只按 syncing → success | error 走': (before, label, after) => {
                    let status = before.status;
                    for (const next of after.last?.emitted ?? []) {
                        const ok = next === 'syncing' ? status !== 'syncing' : status === 'syncing' && (next === 'success' || next === 'error');
                        if (!ok) return `${label}：${status ?? '（无）'} 之后报了 ${next}`;
                        status = next;
                    }
                    return null;
                },
                '失败的那次不报成功，失败之后不再发任何远端请求': (before, label, after) => {
                    if (!fails(before, label) || !after.last) return null;
                    if (!same(after.last.emitted, ['error'])) return `失败后报的状态是 ${after.last.emitted.join('、') || '无'}`;
                    if (after.last.calls.length > 0) return `失败后又发了 ${after.last.calls.join('、')}`;
                    return after.last.finished === 'null' ? null : `失败后这次同步交回的是 ${after.last.finished ?? '（还没了结）'}`;
                },
                '请求成功后要么接着发下一个请求，要么报成功并交回结果': (before, label, after) => {
                    if (label !== 'resolve' || fails(before, label) || !after.last) return null;
                    if (after.run) {
                        return after.last.emitted.length === 0 && after.last.calls.length === 1
                            ? null
                            : `同步还在跑，这一步报了状态 ${after.last.emitted.join('、') || '无'}，发了 ${after.last.calls.length} 个请求`;
                    }
                    return same(after.last.emitted, ['success']) && after.last.calls.length === 0 && after.last.finished === 'summary'
                        ? null
                        : `同步了结，状态 ${after.last.emitted.join('、') || '无'}，交回 ${after.last.finished}`;
                },
                '只发这种同步该发的请求': (before, label, after) => {
                    const variant = after.run ?? before.run;
                    const stray = variant ? after.last?.calls.find(call => !ALLOWED[variant].includes(call as RemoteCall)) : after.last?.calls[0];
                    return stray ? `${label}：${variant ?? '没有同步在跑'}，却发了 ${stray}` : null;
                },
                '改配置不发请求也不报状态': (_before, label, after) => (
                    label.startsWith('toggle') && after.last && after.last.calls.length + after.last.emitted.length > 0 ? `${label} 引出了请求或状态` : null
                ),
            },
            eventually: {
                '请求都成功之后，新的 syncNow 又能开始': { drive: settleThenProbe('resolve'), holds: released },
                '请求都失败之后，新的 syncNow 又能开始': { drive: settleThenProbe('reject'), holds: released },
            },
        });
        // 状态空间是有限的：深度内必须走完，否则上面的结论只对短序列成立。
        expect(result.exhausted).toBe(true);
        expect(result.states).toBeGreaterThan(100);
    }, 30_000);
});
