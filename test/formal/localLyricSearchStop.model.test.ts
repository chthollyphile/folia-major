import { describe, expect, it, vi } from 'vitest';
import type { LocalSong } from '../../src/types';
import type { AutoMatchBestLyricOptions, AutoMatchOutcome } from '../../src/utils/lyrics/autoMatchBestLyric';
import { explore, type FormalAction } from './explorer';

// test/formal/localLyricSearchStop.model.test.ts
// 本地歌连续没搜到就停止自动搜歌词（src/services/localLyricSearchStop.ts）的有界穷举模型：真的播放匹配和预匹配
// （localLyricsMatch.ts 的 matchLocalSongLyrics、prematchLocalSongLyrics）、真的内存预匹配（lyricPrematch.ts）、
// 真的计数和解除（localLyricSearchStop.ts，含解除代数）。一首歌，动作是：预取发起预匹配、播放、在跑的某次搜索
// 命中 / 干净没搜到（none）/ 没联系上（unreached）/ 抛错、用户解除（匹配窗口里手动搜）、改歌名（搜的东西变了）。
// 要保证的是：网络原因（unreached、抛错）不计数也不清零；每一步计数最多加一（同一次搜索被预匹配和播放、或两次播放
// 拿到，只算一次）；只有播放计数，预匹配自己不写库；计数到上限后播放和预匹配都不再发搜索；解除之后计数为零，解除前开始的
// 搜索在解除后不计数；命中时计数清掉；放着不管时每次播放都会了结。
//
// 库换成内存里的一条记录，事务按先后排队（和 Dexie 同表读写事务一样一个接一个）；搜索换成替身，由动作来了结。
// 同时在跑的搜索最多 2 个、在等的播放最多 2 个；计数最大到 上限 + 在跑的搜索数，状态走得完（约 1600 个，深度 20 走尽）。

const SONG_ID = 'quiet';
const MAX_SEARCHES = 2;
const MAX_PLAYS = 2;
const LIMIT = 2;
type Outcome = AutoMatchOutcome | 'throw';

interface Search {
    origin: 'prematch' | 'play';
    title: string;
    /** 开始之后用户解除过：它的“没搜到”不能在解除后算数。 */
    beforeClear: boolean;
    /** 预匹配的这次有播放加入在等（播放没另发搜索）。 */
    joined: boolean;
    settle: (outcome: Outcome) => void;
}

const world = vi.hoisted(() => ({
    record: undefined as unknown as LocalSong,
    searches: [] as Array<{ origin: 'prematch' | 'play'; title: string; beforeClear: boolean; joined: boolean; settle: (outcome: AutoMatchOutcome | 'throw') => void }>,
    plays: 0,
    startedNow: 0,
    /** 预匹配拿着、还没被播放取走的结果（命中或干净没搜到）；它开始后用户解除过没有。 */
    held: null as null | { outcome: string; beforeClear: boolean },
    /** The search behind the prematch entry kept now (a later prematch replaces the entry, not the search). */
    entrySearch: null as null | { joined: boolean },
    tx: Promise.resolve() as Promise<unknown>,
}));

const clone = <T>(value: T): T => (value === undefined ? value : JSON.parse(JSON.stringify(value)) as T);
/** 一个接一个地跑，和 Dexie 同一张表上的读写事务一样。 */
const serially = <T>(work: () => Promise<T>): Promise<T> => {
    const run = world.tx.then(work, work);
    world.tx = run.catch(() => undefined);
    return run;
};

vi.mock('../../src/services/appDatabase', () => ({
    appDatabase: {
        transaction: (_mode: string, _tables: unknown, work: () => Promise<unknown>) => serially(work),
        local_music: {
            get: async (id: string) => (id === SONG_ID ? clone(world.record) : undefined),
            put: async (song: LocalSong) => { world.record = clone(song); },
            bulkGet: async (ids: string[]) => ids.map(id => (id === SONG_ID ? clone(world.record) : undefined)),
            bulkPut: async (songs: LocalSong[]) => { songs.forEach((song) => { world.record = clone(song); }); },
            filter: (keep: (song: LocalSong) => boolean) => ({ toArray: async () => [clone(world.record)].filter(keep) }),
        },
    },
}));
vi.mock('../../src/services/repositories/localSongRepository', () => ({ sanitizeLocalSongForStorage: (song: LocalSong) => song }));
vi.mock('../../src/services/db', () => ({ getLocalSong: async (id: string) => (id === SONG_ID ? clone(world.record) : undefined) }));
// 命中的写回：真函数在事务里读最新记录、合上补丁再写（localLibraryFieldPlanWrites.patchLocalSongLyricMatch）。
vi.mock('../../src/services/localLibraryFieldPlanWrites', () => ({
    patchLocalSongLyricMatch: (_songId: string, patch: Partial<LocalSong>) => serially(async () => {
        world.record = { ...world.record, ...clone(patch) };
        Object.keys(patch).forEach((key) => {
            if ((patch as Record<string, unknown>)[key] === undefined) delete (world.record as unknown as Record<string, unknown>)[key];
        });
        return world.record;
    }),
}));
vi.mock('../../src/services/localLibraryEntityRepository', () => ({
    getLocalLibraryCatalogSnapshot: async () => ({ entities: [], assignments: [] }),
}));
vi.mock('../../src/services/playbackAdapters', () => ({
    resolveLocalSongMetadata: () => ({ artists: [{ name: 'Artist' }], album: undefined }),
}));
vi.mock('../../src/services/onlineMusic/crossSource', () => ({
    participants: () => ({ ready: ['qq'], skipped: [] }),
    isParticipantReady: () => true,
    participantSkipReason: () => null,
}));
vi.mock('../../src/stores/useLyricSettingsStore', () => ({
    useLyricSettingsStore: { getState: () => ({ autoUseBestLyric: true, preferredAlternativeLyricSource: 'amll', localLyricsPriority: 'local' }) },
}));
vi.mock('../../src/stores/useLocalLibrarySettingsStore', () => ({
    useLocalLibrarySettingsStore: { getState: () => ({ autoMatchLyrics: true }) },
}));
vi.mock('../../src/services/localMusicEvents', () => ({ notifyLocalLyricSearchStopChanged: () => {} }));
vi.mock('../../src/utils/lyrics/autoMatchBestLyric', () => ({
    autoMatchBestLyric: (title: string, _artist: string, _ms: number, options: AutoMatchBestLyricOptions = {}) => new Promise((resolve, reject) => {
        world.startedNow += 1;
        world.searches.push({
            origin: options.fallbackPriority === 'prefetch' ? 'prematch' : 'play',
            title,
            beforeClear: false,
            joined: false,
            settle: (outcome) => {
                if (outcome === 'throw') {
                    reject(new Error('offline'));
                    return;
                }
                options.onOutcome?.(outcome);
                resolve(outcome === 'found'
                    ? { lyrics: { lines: [{ fullText: 'la', startTime: 0, endTime: 1, words: [] }], isWordByWord: true }, source: 'qq', id: 'm', song: { id: 'm', name: title, artists: [], album: { id: 0, name: '' }, durationMs: 1 } }
                    : null);
            },
        });
    }),
}));

const { matchLocalSongLyrics, prematchLocalSongLyrics } = await import('../../src/services/localLyricsMatch');
const { forgetLocalSongLyricSearchMisses } = await import('../../src/services/localLyricSearchStop');
const { clearLyricPrematches, lyricPrematchView } = await import('../../src/services/lyricPrematch');

interface System {
    drained?: boolean;
}

interface Observed {
    title: string;
    /** 存着的计数：记给哪个歌名、几次。 */
    misses: { title: string; count: number } | null;
    matched: boolean;
    entry: { title: string; state: string; taken: boolean } | null;
    searches: Array<Pick<Search, 'origin' | 'title' | 'beforeClear' | 'joined'>>;
    plays: number;
    held: { outcome: string; beforeClear: boolean } | null;
    startedNow?: number;
}

const quiesce = async () => {
    for (let round = 0; round < 4; round += 1) await new Promise<void>((resolve) => { setImmediate(resolve); });
};

const step = async (act: () => void | Promise<unknown>) => {
    world.startedNow = 0;
    void act();
    await quiesce();
    // 预匹配那份结果：在库里（view）还拿着就留着它的来历，不在了就忘掉。
    const entry = lyricPrematchView().find(view => view.songKey === `local:${SONG_ID}`);
    if (!entry || entry.state !== 'fulfilled' || entry.taken) world.held = null;
};

const setup = async (): Promise<System> => {
    clearLyricPrematches();
    world.searches = [];
    world.plays = 0;
    world.startedNow = 0;
    world.held = null;
    world.entrySearch = null;
    world.tx = Promise.resolve();
    world.record = {
        id: SONG_ID,
        fileName: 'q.mp3',
        filePath: 'L/q.mp3',
        title: 'x',
        titleOrigin: 'manual-match',
        importedMetadata: { title: 'q', titleSource: 'filename', artistNames: [] },
        duration: 1000,
        fileSize: 1,
        fileSignature: 'L/q.mp3|1|1',
        mimeType: 'audio/mpeg',
        addedAt: 1,
    } as LocalSong;
    return {};
};

const titleOfInputs = (inputs: string): string => JSON.parse(inputs)[0] as string;

const observe = (): Observed => {
    const entry = lyricPrematchView().find(view => view.songKey === `local:${SONG_ID}`);
    const misses = world.record.lyricSearchMisses;
    const observed: Observed = {
        title: world.record.title,
        misses: misses ? { title: titleOfInputs(misses.inputs), count: misses.count } : null,
        matched: Boolean(world.record.matchedLyrics),
        // The prematch's fingerprint begins with the title it was made for (localLyricsMatch.ts).
        entry: entry ? { title: titleOfInputs(entry.fingerprint), state: entry.state, taken: entry.taken } : null,
        searches: world.searches.map(({ origin, title, beforeClear, joined }) => ({ origin, title, beforeClear, joined })),
        plays: world.plays,
        held: world.held ? { ...world.held } : null,
    };
    Object.defineProperty(observed, 'startedNow', { value: world.startedNow, enumerable: false });
    return observed;
};

const settle = (index: number, outcome: Outcome) => () => {
    const [search] = world.searches.splice(index, 1);
    const before = lyricPrematchView().find(view => view.songKey === `local:${SONG_ID}`);
    search.settle(outcome);
    // 没人在等的、库里当前那份预匹配了结：记下结果和它开始后有没有解除过。留不留给播放由预匹配库决定，
    // step() 看库里还有没有这份；没联系上的留下了就是错（见不变式）。
    if (search === world.entrySearch && before && !before.taken) {
        world.held = { outcome, beforeClear: search.beforeClear };
    }
};

const actions = (): FormalAction<System>[] => {
    const list: FormalAction<System>[] = [];
    if (world.searches.length < MAX_SEARCHES) {
        list.push({
            label: 'prematch',
            run: async () => {
                await step(() => prematchLocalSongLyrics(SONG_ID));
                if (world.startedNow === 1) world.entrySearch = world.searches[world.searches.length - 1];
            },
        });
        if (world.plays < MAX_PLAYS) {
            list.push({
                label: 'play',
                run: async () => {
                    const entry = lyricPrematchView().find(view => view.songKey === `local:${SONG_ID}`);
                    // The play joins it only if it searches at all (not stopped) and for the same title.
                    const pending = entry?.state === 'pending' && !entry.taken && !stopped(observe())
                        && titleOfInputs(entry.fingerprint) === world.record.title;
                    await step(() => {
                        world.plays += 1;
                        return matchLocalSongLyrics(clone(world.record)).finally(() => { world.plays -= 1; });
                    });
                    // No search of its own while the prematch was under way: it joined that search.
                    if (world.startedNow === 0 && pending && world.entrySearch) world.entrySearch.joined = true;
                },
            });
        }
    }
    world.searches.forEach((_search, index) => {
        (['found', 'none', 'unreached', 'throw'] as const).forEach(outcome => list.push({
            label: `search ${index} ${outcome}`,
            run: () => step(settle(index, outcome)),
        }));
    });
    list.push(
        {
            label: 'clear',
            run: () => step(() => {
                world.searches.forEach((search) => { search.beforeClear = true; });
                if (world.held) world.held.beforeClear = true;
                return forgetLocalSongLyricSearchMisses([SONG_ID]);
            }),
        },
        {
            label: 'retitle',
            run: () => step(() => serially(async () => {
                world.record = { ...world.record, title: world.record.title === 'x' ? 'y' : 'x' };
            })),
        },
    );
    return list;
};

const countFor = (observed: Observed, title: string): number => (observed.misses?.title === title ? observed.misses.count : 0);
const stopped = (observed: Observed): boolean => !observed.matched && countFor(observed, observed.title) >= LIMIT;
const sameMisses = (before: Observed, after: Observed) => JSON.stringify(before.misses) === JSON.stringify(after.misses);

const drain = (outcome: Outcome) => async (system: System) => {
    for (let guard = 0; guard < 20; guard += 1) {
        if (world.searches.length === 0) {
            system.drained = true;
            return;
        }
        await step(settle(0, outcome));
    }
};
const allPlaysEnded = (observed: Observed, system: System) => (
    !system.drained ? '没停下' : observed.plays > 0 ? `${observed.plays} 个播放还在等` : null
);

describe('formal: local lyric search stop', () => {
    it('counts each clean miss once, only at play, never for a failure or across a clear, and stops searching at the limit', async () => {
        const result = await explore<System, Observed>({
            name: 'localLyricSearchStop',
            maxDepth: 20,
            maxStates: 60000,
            setup,
            actions,
            observe,
            invariants: {
                '没联系上的预匹配不留给播放': (observed) => (
                    observed.held && (observed.held.outcome === 'unreached' || observed.held.outcome === 'throw')
                        ? `预匹配${observed.held.outcome === 'throw' ? '抛错' : '没联系上'}，结果却留着等播放来取`
                        : null
                ),
                '命中之后不留计数': (observed) => (observed.matched && observed.misses ? `命中了还存着 ${JSON.stringify(observed.misses)}` : null),
            },
            transitions: {
                '网络原因不计数也不清零': (before, label, after) => (
                    /^search \d (unreached|throw)$/.test(label) && !sameMisses(before, after)
                        ? `${label} 把计数从 ${JSON.stringify(before.misses)} 改成了 ${JSON.stringify(after.misses)}`
                        : null
                ),
                '每一步计数最多加一': (before, label, after) => {
                    if (!after.misses) return null;
                    const from = countFor(before, after.misses.title);
                    return after.misses.count > from + 1 ? `${label} 让计数从 ${from} 跳到 ${after.misses.count}` : null;
                },
                '预匹配自己不写库': (before, label, after) => {
                    const index = Number(/^search (\d) /.exec(label)?.[1] ?? -1);
                    const search = before.searches[index];
                    if (!search || search.origin !== 'prematch' || search.joined) return null;
                    return sameMisses(before, after) && before.matched === after.matched ? null : `没有播放在等的预匹配 ${label} 写了库`;
                },
                '停了之后播放和预匹配都不发搜索': (before, label, after) => (
                    (label === 'play' || label === 'prematch') && stopped(before) && (after.startedNow ?? 0) > 0
                        ? `计数 ${JSON.stringify(before.misses)} 已到上限，${label} 还发了搜索`
                        : null
                ),
                '没停时播放会搜（没有可取的预匹配时）': (before, label, after) => (
                    label === 'play' && !stopped(before) && !before.matched && before.entry === null && (after.startedNow ?? 0) !== 1
                        ? `没停、没有预匹配，播放却发了 ${after.startedNow ?? 0} 个搜索`
                        : null
                ),
                '有播放在等的干净没搜到一定计一次': (before, label, after) => {
                    if (before.matched) return null;
                    const index = Number(/^search (\d) none$/.exec(label)?.[1] ?? -1);
                    const search = before.searches[index];
                    // A search settled with a play waiting on it (its own, or one that joined the prematch).
                    const settled = search && (search.origin === 'play' || search.joined) && !search.beforeClear ? search.title : null;
                    // A play that took the prematch's clean miss from memory, with no search of its own.
                    const taken = label === 'play' && !stopped(before) && before.held?.outcome === 'none' && !before.held.beforeClear
                        && (after.startedNow ?? 0) === 0 && before.entry?.title === before.title
                        ? before.title
                        : null;
                    const title = settled ?? taken;
                    if (title === null) return null;
                    const from = countFor(before, title);
                    return countFor(after, title) === from + 1 ? null : `${label}：没搜到却没计数，${title} 的计数仍是 ${countFor(after, title)}`;
                },
                '解除之后计数为零': (_before, label, after) => (label === 'clear' && after.misses ? `解除后还存着 ${JSON.stringify(after.misses)}` : null),
                '解除前开始的搜索在解除后不计数': (before, label, after) => {
                    const index = Number(/^search (\d) none$/.exec(label)?.[1] ?? -1);
                    const stale = before.searches[index]?.beforeClear
                        || (label === 'play' && before.held?.outcome === 'none' && before.held.beforeClear && (after.startedNow ?? 0) === 0);
                    if (!stale) return null;
                    return countFor(after, after.misses?.title ?? '') > countFor(before, after.misses?.title ?? '')
                        ? `${label}：解除前开始的搜索把计数加到了 ${JSON.stringify(after.misses)}`
                        : null;
                },
            },
            eventually: {
                '放着不管、搜索都没搜到：每次播放都了结': { drive: drain('none'), holds: allPlaysEnded },
                '放着不管、搜索都没联系上：每次播放都了结': { drive: drain('unreached'), holds: allPlaysEnded },
            },
        });
        expect(result.exhausted).toBe(true);
    }, 900_000);
});
