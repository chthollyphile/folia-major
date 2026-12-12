import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type * as NoticeModule from '../../src/components/external-sources/externalSourcesNotice';
import type * as InstallModule from '../../src/components/external-sources/externalSourceInstall';
import { explore, type FormalAction } from './explorer';

// test/formal/externalSourcesNotice.model.test.ts
// 外部音源提示（src/components/external-sources/externalSourcesNotice.ts）和它用的按音源去重的安装
// （src/components/external-sources/externalSourceInstall.ts）的有界穷举模型。两个音源排队：a 是“用过”的（有「移除」），
// b 是开箱引导里没装上的；动作是启动流程打开提示、提示里的三条路（移除、下载推荐模组、去模组市场）和关掉、「设置 → 音源」
// 那一行的安装（提示是模态的，只在提示没开着时能点）、社区模组确认答应或不答应，以及在路上的下载、清除各自以各种结果了结，
// 这些动作的所有交错。
// 要保证的是（模块对外的承诺，见两个文件的文件头）：
//   - 同一音源同时只下载一次，谁来要都并到正在进行的那次；running 和在路上的下载一致；
//   - 安装中、移除中按钮互斥：移除中别的回答都不起作用、也关不掉；安装中（包括别处发起的同一音源的安装）不能移除；
//   - 每个音源的回答一次运行里最多记一次；安装失败、社区模组没答应、清除被拒或失败都不记，之后关掉也不记；
//   - 从提示发起的安装装上了就记 installed，提示中途关掉也照常记，并用提示条说结果；只从音源页发起的不记；
//   - 清除成功或部分成功记 removed 并轮到下一个；
//   - 放着不管，在路上的下载和清除都了结后，不再有安装中、移除中的标记，也没有音源停在 running。
//
// 依赖都换成这里的替身：下载（模组市场的 install）和清除（clearSourceData）交回一个由动作来了结的 promise，社区模组确认、
// 打开模组、读持有情况都立即答。每个动作之后等到微任务和动态 import 都跑完再看结果。提示里哪些安装在等结果、关没关掉
// （模块里的 installingUnseen）由模型自己按规格记账，放进观察值。

type SourceId = 'a' | 'b';
const SOURCES: SourceId[] = ['a', 'b'];
const AWESOME: Record<SourceId, string> = { a: 'a-mod', b: 'b-mod' };

const world = vi.hoisted(() => ({
    /** 社区模组的原生确认答不答应。 */
    communityDeclines: false,
    /** 还在路上的下载，按先后。 */
    downloads: [] as Array<{ modId: string; settle: (ok: boolean) => void }>,
    /** 还在路上的清除，按先后。 */
    clears: [] as Array<{ sourceId: string; settle: (answer: { ok: boolean; error?: string }) => void }>,
    /** 装上了推荐模组的音源（之后读持有情况时它有一行）。 */
    held: new Set<string>(),
    /** 记下来的回答（externalSourcesNotice 的 ANSWERS_KEY）。 */
    stored: new Map<string, string>(),
    /** 每个音源的回答被写了几次。 */
    writes: {} as Record<string, number>,
    /** 最近一条提示条。 */
    toasts: [] as string[],
}));

const NOTICE_ANSWERS_KEY = 'folia_external_source_notices';

vi.mock('../../src/i18n/config', () => ({ default: { t: (key: string) => key } }));

vi.mock('../../src/stores/storagePrimitives', () => ({
    getStoredString: (key: string, fallback: string) => world.stored.get(key) ?? fallback,
    setStoredString: (key: string, value: string) => {
        if (key === NOTICE_ANSWERS_KEY) {
            const before = JSON.parse(world.stored.get(key) ?? '{}') as Record<string, string>;
            const after = JSON.parse(value) as Record<string, string>;
            for (const [sourceId, answer] of Object.entries(after)) {
                if (before[sourceId] !== answer || !(sourceId in before)) world.writes[sourceId] = (world.writes[sourceId] ?? 0) + 1;
            }
        }
        world.stored.set(key, value);
    },
    listStoredKeysStartingWith: () => [],
}));

vi.mock('../../src/stores/useDesktopSettingsStore', () => ({
    useDesktopSettingsStore: {
        getState: () => ({
            modSystemEnabled: true,
            handleToggleCommunityMods: async () => !world.communityDeclines,
        }),
    },
}));

vi.mock('../../src/stores/useStatusMessageStore', () => ({
    setStatusMessage: (message: { type: string }) => { world.toasts.push(message.type); },
}));
vi.mock('../../src/stores/useSettingsModalStore', () => ({ openSettings: () => {} }));
vi.mock('../../src/stores/useOnlineProviderAccountStore', () => ({
    useOnlineProviderAccountStore: { getState: () => ({ chosenProviderId: '', setActiveProviderId: () => {} }) },
}));

vi.mock('../../src/mods/ipc', () => ({
    getSourceStates: async () => ({
        states: {},
        sources: [...world.held].map(sourceId => ({ sourceId, modId: `${sourceId}-mod`, tier: 'user', takeover: false })),
        externalSources: { a: { awesome: 'a-mod' } },
    }),
    listMods: async () => ({ mods: [...world.held].map(sourceId => ({ id: `${sourceId}-mod`, enabled: true, sources: [] })), startSkipped: false }),
    assignSourceClaim: async () => ({ ok: true }),
}));

vi.mock('../../src/mods/market/useModMarketStore', () => ({
    useModMarketStore: {
        getState: () => ({
            requestQuery: () => {},
            install: (modId: string) => new Promise<{ ok: boolean; error?: string }>((resolve) => {
                world.downloads.push({
                    modId,
                    settle: (ok) => {
                        if (ok) world.held.add(modId.replace(/-mod$/, ''));
                        resolve(ok ? { ok: true } : { ok: false, error: 'market-offline:ENOTFOUND' });
                    },
                });
            }),
        }),
    },
}));
vi.mock('../../src/mods/useModsStore', () => ({
    useModsStore: {
        getState: () => ({
            mods: SOURCES.map(sourceId => ({ id: `${sourceId}-mod`, enabled: false, sources: [] })),
            toggleMod: async () => ({ ok: true }),
            refresh: async () => {},
        }),
    },
}));
vi.mock('../../src/mods/market/modSwitch', () => ({ switchModOn: async () => ({ ok: true }) }));
vi.mock('../../src/mods/runtime/sourceSwitches', () => ({
    clearSourceData: (sourceId: string) => new Promise((resolve) => { world.clears.push({ sourceId, settle: resolve }); }),
}));

vi.mock('../../src/components/external-sources/externalSourceUsage', () => ({
    readExternalSourceTraces: async () => ({ pageStore: ['cookie'], recordedState: null }),
    hasUsedExternalSource: () => true,
}));

interface System {
    notice: typeof NoticeModule;
    install: typeof InstallModule;
    /** 规格的账：提示发起（或并进去）、还在等结果的安装，以及等的时候提示关没关掉。 */
    awaiting: Partial<Record<SourceId, 'seen' | 'unseen'>>;
    /** 这一步里新出现的提示条。 */
    lastToasts: string[];
}

interface Observed {
    items: string[];
    isOpen: boolean;
    installing: boolean;
    error: string | null;
    removing: boolean;
    removeError: string | null;
    status: string;
    running: string[];
    failed: string[];
    downloads: string[];
    clears: string[];
    held: string[];
    answers: Record<string, string>;
    writes: Record<string, number>;
    communityDeclines: boolean;
    awaiting: Partial<Record<SourceId, 'seen' | 'unseen'>>;
    /** 不可枚举，JSON.stringify 看不到。 */
    lastToasts?: string[];
}

/** 等到微任务和动态 import（替身模块已预先载入）都跑完。 */
const quiesce = async () => {
    for (let round = 0; round < 4; round += 1) await new Promise<void>((resolve) => { setImmediate(resolve); });
};

const answers = (): Record<string, string> => JSON.parse(world.stored.get(NOTICE_ANSWERS_KEY) ?? '{}') as Record<string, string>;

const step = async (system: System, act: () => void) => {
    const toasts = world.toasts.length;
    act();
    await quiesce();
    system.lastToasts = world.toasts.slice(toasts);
};

const first = (system: System) => system.notice.useExternalSourcesNoticeStore.getState().items.at(0) ?? null;

/** 提示里点「下载推荐模组」：之后提示在等这个音源的结果（发起了，或并进了别处的那次）。 */
const installFromNotice = (system: System) => {
    const item = first(system);
    const wasInstalling = system.notice.useExternalSourcesNoticeStore.getState().installing;
    const wasRemoving = system.notice.useExternalSourcesNoticeStore.getState().removing;
    void system.notice.installFromExternalSourcesPrompt();
    if (item && !wasInstalling && !wasRemoving) system.awaiting[item.sourceId as SourceId] = 'seen';
};

/** 关掉提示：安装中关掉的那个音源，之后由安装自己记结果。 */
const closeNotice = (system: System) => {
    const state = system.notice.useExternalSourcesNoticeStore.getState();
    const item = state.items.at(0);
    system.notice.closeExternalSourcesPrompt();
    if (item && state.installing && !state.removing && system.awaiting[item.sourceId as SourceId]) {
        system.awaiting[item.sourceId as SourceId] = 'unseen';
    }
};

/** 「去模组市场找更多」：和关掉一样。 */
const openMarket = (system: System) => {
    system.notice.openExternalSourceMarket();
};

const settleDownload = (system: System, sourceId: SourceId, ok: boolean) => {
    const index = world.downloads.findIndex(download => download.modId === AWESOME[sourceId]);
    const [download] = world.downloads.splice(index, 1);
    download.settle(ok);
};

const actions = (system: System): FormalAction<System>[] => {
    const state = system.notice.useExternalSourcesNoticeStore.getState();
    const item = state.items.at(0) ?? null;
    const list: FormalAction<System>[] = [];
    if (item && !state.isOpen) {
        list.push({ label: 'open', run: s => step(s, () => s.notice.openExternalSourcesPrompt()) });
    }
    if (item && state.isOpen) {
        // 按钮在界面上会变灰，这里照样去按：模块自己的守法要挡住。
        list.push(
            { label: 'install', run: s => step(s, () => installFromNotice(s)) },
            { label: 'close', run: s => step(s, () => closeNotice(s)) },
            { label: 'market', run: s => step(s, () => openMarket(s)) },
        );
        if (item.reason === 'used') list.push({ label: 'remove', run: s => step(s, () => { void s.notice.removeFromExternalSourcesPrompt(); }) });
    }
    // 「设置 → 音源」那一行：提示是模态的，开着时点不到；装上了的音源不再有这一行。
    if (!state.isOpen) {
        for (const sourceId of SOURCES) {
            if (!world.held.has(sourceId)) {
                list.push({ label: `settings install ${sourceId}`, run: s => step(s, () => { void s.install.installExternalSourceMod({ sourceId, awesome: AWESOME[sourceId] }); }) });
            }
        }
    }
    for (const sourceId of SOURCES) {
        if (world.downloads.some(download => download.modId === AWESOME[sourceId])) {
            list.push(
                { label: `download ${sourceId} ok`, run: s => step(s, () => settleDownload(s, sourceId, true)) },
                { label: `download ${sourceId} fails`, run: s => step(s, () => settleDownload(s, sourceId, false)) },
            );
        }
    }
    if (world.clears.length > 0) {
        const answersByLabel: Record<string, { ok: boolean; error?: string }> = {
            'clear ok': { ok: true },
            'clear partial': { ok: false, error: 'clear-partial' },
            'clear declined': { ok: false, error: 'clear-declined' },
            'clear fails': { ok: false, error: 'source-not-found' },
        };
        for (const [label, answer] of Object.entries(answersByLabel)) {
            list.push({ label, run: s => step(s, () => { world.clears.shift()?.settle(answer); }) });
        }
    }
    list.push({ label: 'toggle community answer', run: s => step(s, () => { world.communityDeclines = !world.communityDeclines; }) });
    return list;
};

const observe = (system: System): Observed => {
    const state = system.notice.useExternalSourcesNoticeStore.getState();
    const installs = system.install.useExternalSourceInstalls.getState();
    const observed: Observed = {
        items: state.items.map(item => `${item.sourceId}:${item.reason}`),
        isOpen: state.isOpen,
        installing: state.installing,
        error: state.error,
        removing: state.removing,
        removeError: state.removeError,
        status: state.status,
        running: [...installs.running].sort(),
        failed: Object.keys(installs.failed).sort(),
        downloads: world.downloads.map(download => download.modId),
        clears: world.clears.map(clear => clear.sourceId),
        held: [...world.held].sort(),
        answers: answers(),
        writes: { ...world.writes },
        communityDeclines: world.communityDeclines,
        awaiting: { ...system.awaiting },
    };
    Object.defineProperty(observed, 'lastToasts', { value: system.lastToasts, enumerable: false });
    return observed;
};

/** 下载的结果到了：提示在等它的那一份账结掉。 */
const settleAwaiting = (system: System) => {
    for (const sourceId of SOURCES) {
        if (system.awaiting[sourceId] && !world.downloads.some(download => download.modId === AWESOME[sourceId])
            && !system.install.useExternalSourceInstalls.getState().running.has(sourceId)) {
            delete system.awaiting[sourceId];
        }
    }
};

const noticeFields = (observed: Observed) => JSON.stringify([observed.items, observed.isOpen, observed.installing, observed.error, observed.removing, observed.removeError]);
const sourceOf = (label: string) => label.split(' ')[1] as SourceId;

describe('formal: external sources notice', () => {
    beforeAll(() => {
        vi.spyOn(console, 'info').mockImplementation(() => {});
        vi.spyOn(console, 'warn').mockImplementation(() => {});
    });
    afterAll(() => {
        vi.restoreAllMocks();
    });

    it('installs a source once at a time, keeps install and remove apart, records each answer once and never a failure', async () => {
        const result = await explore<System, Observed>({
            name: 'externalSourcesNotice',
            // 约一千个状态，14 步内走完；留两步余量。
            maxDepth: 16,
            maxStates: 60000,
            setup: async () => {
                world.communityDeclines = false;
                world.downloads.length = 0;
                world.clears.length = 0;
                world.held.clear();
                world.stored.clear();
                world.writes = {};
                world.toasts.length = 0;
                vi.resetModules();
                const notice = await import('../../src/components/external-sources/externalSourcesNotice');
                const install = await import('../../src/components/external-sources/externalSourceInstall');
                // The modules they load on demand, loaded now so a dynamic import settles within quiesce().
                await Promise.all([
                    import('../../src/mods/market/useModMarketStore'),
                    import('../../src/mods/useModsStore'),
                    import('../../src/mods/market/modSwitch'),
                    import('../../src/mods/runtime/sourceSwitches'),
                ]);
                await notice.loadExternalSourcesNotice();
                notice.reportExternalSourceInstallFailure('b', 'b-mod', 'market-offline:ENOTFOUND');
                return { notice, install, awaiting: {}, lastToasts: [] };
            },
            actions: system => actions(system).map(action => ({
                label: action.label,
                run: async (target) => {
                    await action.run(target);
                    settleAwaiting(target);
                },
            })),
            observe,
            invariants: {
                '同一音源同时最多一次下载': ({ downloads }) => (
                    new Set(downloads).size === downloads.length ? null : `在路上的下载：${downloads.join('、')}`
                ),
                'running 就是在路上的下载': ({ running, downloads }) => {
                    const downloading = downloads.map(modId => modId.replace(/-mod$/, '')).sort();
                    return JSON.stringify(running) === JSON.stringify(downloading) ? null : `running ${running.join('、') || '无'}，下载 ${downloading.join('、') || '无'}`;
                },
                '安装中与移除中不同时': ({ installing, removing }) => (installing && removing ? '安装中又在移除' : null),
                '提示在装就有它的下载在路上': ({ installing, items, running }) => (
                    installing && !running.includes(items[0]?.split(':')[0] ?? '') ? `提示在装 ${items[0]}，它没在 running 里` : null
                ),
                '移除中就有它的清除在路上': ({ removing, items, clears }) => (
                    removing && clears[0] !== items[0]?.split(':')[0] ? `提示在移除 ${items[0]}，在路上的清除是 ${clears.join('、') || '无'}` : null
                ),
                '不在一个音源装着的时候清除它': ({ clears, running }) => {
                    const both = clears.find(sourceId => running.includes(sourceId));
                    return both ? `${both} 在装，又在清除` : null;
                },
                '每个音源的回答最多记一次': ({ writes }) => {
                    const twice = Object.entries(writes).find(([, count]) => count > 1);
                    return twice ? `${twice[0]} 的回答记了 ${twice[1]} 次` : null;
                },
                '有排着的就是 owed，没有就是 none': ({ items, status }) => (
                    (items.length > 0 ? 'owed' : 'none') === status ? null : `排着 ${items.length} 个，status 是 ${status}`
                ),
            },
            transitions: {
                '移除中别的回答不起作用，也关不掉': (before, label, after) => {
                    if (!before.removing || !['install', 'close', 'market'].includes(label)) return null;
                    if (noticeFields(before) !== noticeFields(after)) return `${label} 改了提示`;
                    if (after.downloads.length > before.downloads.length) return `${label} 发起了下载`;
                    return JSON.stringify(before.answers) === JSON.stringify(after.answers) ? null : `${label} 记了回答`;
                },
                '安装中（不论谁发起的）不能移除': (before, label, after) => {
                    if (label !== 'remove') return null;
                    const sourceId = before.items[0]?.split(':')[0] ?? '';
                    if (!before.installing && !before.running.includes(sourceId)) return null;
                    if (after.clears.length > before.clears.length) return '安装中发起了清除';
                    return noticeFields(before) === noticeFields(after) ? null : 'remove 在安装中改了提示';
                },
                '安装中不能再回答别的（关掉除外）': (before, label, after) => {
                    if (!before.installing || !['install', 'market'].includes(label)) return null;
                    if (after.downloads.length > before.downloads.length) return `${label} 又发起了下载`;
                    return noticeFields(before) === noticeFields(after) ? null : `${label} 在安装中改了提示`;
                },
                '失败不记录': (before, label, after) => {
                    const failing = label.endsWith(' fails') || label === 'clear declined' || label === 'clear fails'
                        || (label === 'close' && (before.error !== null || before.removeError !== null))
                        || (label === 'install' && before.communityDeclines);
                    if (!failing) return null;
                    return JSON.stringify(before.answers) === JSON.stringify(after.answers) ? null : `${label} 之后记了 ${JSON.stringify(after.answers)}`;
                },
                '提示发起的安装装上了就记 installed（中途关掉也照常），并在关掉时用提示条说': (before, label, after) => {
                    if (!label.startsWith('download ') || !label.endsWith(' ok')) return null;
                    const sourceId = sourceOf(label);
                    const waiting = before.awaiting[sourceId];
                    if (!waiting) {
                        return before.answers[sourceId] === after.answers[sourceId] ? null : `只有音源页在装 ${sourceId}，却记了 ${after.answers[sourceId]}`;
                    }
                    if (after.answers[sourceId] !== 'installed') return `${sourceId} 装上了，记的是 ${after.answers[sourceId] ?? '（没记）'}`;
                    if (waiting === 'unseen' && !after.lastToasts?.includes('success')) return `${sourceId} 关掉提示后装上了，没有提示条`;
                    return null;
                },
                '关掉提示后装失败了用提示条说': (before, label, after) => {
                    if (!label.startsWith('download ') || !label.endsWith(' fails')) return null;
                    return before.awaiting[sourceOf(label)] === 'unseen' && !after.lastToasts?.includes('error') ? '关掉提示后装失败了，没有提示条' : null;
                },
                '清除成功或部分成功记 removed，轮到下一个': (before, label, after) => {
                    if (label !== 'clear ok' && label !== 'clear partial') return null;
                    const sourceId = before.clears[0];
                    if (after.answers[sourceId] !== 'removed') return `${sourceId} 清掉了，记的是 ${after.answers[sourceId] ?? '（没记）'}`;
                    return after.items[0]?.startsWith(`${sourceId}:`) ? `${sourceId} 清掉了还排在最前` : null;
                },
            },
            eventually: {
                '下载和清除都了结后，没有安装中、移除中，也没有音源停在 running': {
                    drive: async () => {
                        while (world.downloads.length > 0 || world.clears.length > 0) {
                            world.downloads.shift()?.settle(true);
                            world.clears.shift()?.settle({ ok: true });
                            await quiesce();
                        }
                    },
                    holds: ({ installing, removing, running }) => (
                        installing || removing || running.length > 0 ? `停在 installing=${installing} removing=${removing} running=${running.join('、')}` : null
                    ),
                },
            },
        });
        // 状态空间有限：深度内必须走完，否则上面的结论只对短序列成立。
        expect(result.exhausted).toBe(true);
        expect(result.states).toBeGreaterThan(500);
    }, 600_000);
});
