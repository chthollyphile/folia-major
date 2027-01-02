import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type * as LocalMetadataFill from '../../src/services/localMetadataFill';
import type { autoMatchedCoverLane as CoverLane } from '../../src/services/localMetadataCoverDownloads';
import type { useLocalLibrarySettingsStore as SettingsStore } from '../../src/stores/useLocalLibrarySettingsStore';
import type { LocalSong } from '../../src/types';
import { EMBEDDED_METADATA_VERSION } from '../../src/utils/localSongMetadata';
import { forgetOnlineMatch } from '../../src/utils/localSongFieldPlan';
import { explore, type FormalAction } from './explorer';

// test/formal/localMetadataFillWrites.model.test.ts
// 本地歌元数据后台补缺写库的一侧的有界穷举模型：真的队列（localMetadataFillQueue.ts）、真的 process 与还原（localMetadataFill.ts）、
// 真的单首补缺（localSongMetadataMatchService.ts 的 fillLocalSongMetadataOnline）、真的封面那一路（localMetadataCoverDownloads.ts
// 的下载、写缓存和全应用一条的 localMetadataCoverLane）。搜索写完库就放开名额，封面在那一路里下。动作：两首歌各自入队、
// 在跑的那次搜索有结果 / 没结果 / 出错、封面下载完成 / 失败、封面写进缓存（写缓存挂起到这个动作才写）、还原一首、还原全部、
// 取消、四个元数据开关全关和再打开、只关 / 只开封面开关、a 的文件变了（文件自带的封面胜出，在线封面关掉），这些动作的所有交错。
// 每次搜索的结果带一张自己的封面（URL 按那次运行编号），同一首匹配两次就是先后两张封面。
// 还原（这里都是全字段还原）忘掉存着的自动匹配并记成 'restored'。'asks' 变体里 a 可以不带 force 地入队（“全关后再打开”也是不带 force 的
// 入队），读库和排进队列是两步，中间可以插进还原。
// 要保证的是：还原、取消、全关之后，在那之前开始的那次不再写库（字段、匹配状态）、它的封面不再开始下载、不再写封面缓存；
// 还原过的歌，还原前开始的那次写不进匹配；在带 force 的入队或文件变化之前，补缺不再碰它，不带 force 的入队读在还原前、
// 排进在还原后也一样（模型自己记哪些歌还原过，不看库里的标记）；
// 全关时不再发搜索和封面下载；决定写缓存的那一刻库里显示着这张；封面缓存里有某首的在线封面时，库里这首一定还显示着这张
// （useOnlineCover 且 URL 相同），同一首先后两张封面时缓存里只会是后一张；库里不再显示的封面，还在下的、还在写缓存的都已 abort
// （只关封面开关、文件变了也一样）；每次写库都带着那次运行的 signal。
//
// 写库的函数（localLibraryFieldPlanWrites.ts）换成替身，按真函数的约定在“事务里”看 signal：已 abort 就不写。所以这里查的是
// 被检查的代码有没有把 signal 带到每一次写、还原/取消/全关有没有真的 abort 掉在跑的那次、写封面缓存前后有没有核对库里的现状。
// 搜索和封面下载交回由动作来了结的 promise。每个动作之后等到微任务全部跑完再看结果。

type Song = 'a' | 'b';
/**
 * 三个变体分开走，各自的状态空间才走得完：'stops' 是两首歌和还原 / 取消 / 全关，写缓存一调用就写完；'cover' 只有 a 一首，
 * 写缓存挂起到“a cover stored”才写，走还原 / 取消 / 只关和只开封面开关 / 文件变了（这些都按歌或整路动，b 在场只会让状态翻倍；
 * 全关已由 'stops' 走过，它对封面那一路做的和只关封面开关一样是取消整路）；'asks' 只有 a 一首、封面开关关着（不下封面），
 * 走带 force 的入队、拆成“读库”和“排进队列”两步的不带 force 的入队，和还原 / 取消 / 全关的交错（放进 'stops' 状态翻倍，走不完）。
 */
type Variant = 'stops' | 'cover' | 'asks';
let variant: Variant = 'stops';
let SONGS: Song[] = ['a', 'b'];

interface Run {
    song: Song;
    /** 第几次搜索（从 0 数）：和这首歌最近一次还原时已开始的搜索数比，看它是不是还原前开始的。 */
    index: number;
    signal: AbortSignal;
    /** 这次搜到的结果带的封面。 */
    coverUrl: string;
    /** 还原、取消或全关时它还在跑、或它的封面可能还在下：从那以后它不能再写任何东西，封面也不能再开始下。 */
    stopped: boolean;
}

interface Download {
    run?: Run;
    song: Song;
    coverUrl: string;
    signal?: AbortSignal;
    resolve: () => void;
    reject: () => void;
}

interface Store {
    song: Song;
    coverUrl: string;
    run?: Run;
    /** 它那次下载的 signal。 */
    signal?: AbortSignal;
    resolve: () => void;
}

const world = vi.hoisted(() => ({
    enabled: true,
    coverOn: true,
    songs: {} as Record<string, LocalSong>,
    /** 封面缓存：歌 → 缓存里那张图的 URL。 */
    cache: {} as Record<string, string>,
    runs: [] as Run[],
    /** 歌 → 它最近一次还原时已经开始了几次搜索：编号小于它的那些是还原前开始的。 */
    restoredAfterRuns: {} as Record<string, number>,
    /** 还原忘掉了自动匹配、之后还没有带 force 的入队或文件变化的歌：补缺不能自己再排它。 */
    restoredUnasked: [] as string[],
    /** 下一次 bulkGet（'asks' 变体里入队读库）挂起，读到的是那一刻的记录，到“读完”这个动作才交回；值是这次带不带 force。 */
    holdNextRead: null as null | 'forced' | 'unforced',
    /** 这条路径上 a 被不带 force、带 force 地问过几次。 */
    unforcedAsks: 0,
    forcedAsks: 0,
    /** 挂起的读：入队读到了记录，还没排进队列。staleByRestore：读之后这首被还原过（还原在后，以还原为准）。 */
    reads: [] as Array<{ song: Song; state: string | null; ask: 'forced' | 'unforced'; staleByRestore: boolean; resolve: () => void }>,
    searches: [] as Array<{ run: Run; resolve: (found: boolean) => void; reject: () => void }>,
    downloads: [] as Download[],
    /** 还没写完的封面缓存（写在了结的那一刻）；holdStores 关着时一调用就写完。 */
    stores: [] as Store[],
    holdStores: false,
    /** 这一步里发出的搜索和下载。 */
    requests: 0,
    violations: [] as string[],
}));

const runOf = (signal: AbortSignal | undefined): Run | undefined => world.runs.find(run => run.signal === signal);
const runOfCover = (coverUrl: string): Run | undefined => world.runs.find(run => run.coverUrl === coverUrl);
/** 库里这首此刻显示的在线封面；没显示在线封面时 undefined。 */
const shownCoverOf = (song: string): string | undefined => (
    world.songs[song]?.useOnlineCover ? world.songs[song].onlineMetadata?.coverUrl : undefined
);

/**
 * 替身写库的入口：没带 signal 记一笔违规；signal 已 abort 不写（真函数在事务里这样做）；写了的话，那次要是已被叫停、
 * 或是在这首最近一次还原之前开始的，也记违规。
 */
const guardWrite = (what: string, songId: string, signal: AbortSignal | undefined): boolean => {
    if (!signal) {
        world.violations.push(`${what} ${songId} 没带 signal`);
        return true;
    }
    if (signal.aborted) return false;
    const run = runOf(signal);
    if (run?.stopped) world.violations.push(`${what} ${songId}：那次已被叫停，signal 却没 abort`);
    if (run && run.index < (world.restoredAfterRuns[songId] ?? 0)) world.violations.push(`${what} ${songId}：还原前开始的那次写进了库`);
    return true;
};

vi.mock('../../src/services/appDatabase', () => {
    const get = async (id: string) => world.songs[id];
    return {
        appDatabase: {
            local_music: {
                get,
                toArray: async () => Object.values(world.songs),
                bulkGet: async (ids: string[]) => {
                    const snapshot = ids.map(id => world.songs[id]);
                    const ask = world.holdNextRead;
                    if (!ask) return snapshot;
                    world.holdNextRead = null;
                    return new Promise((resolve) => {
                        world.reads.push({
                            song: ids[0] as Song,
                            state: snapshot[0]?.metadataMatchState?.result ?? null,
                            ask,
                            staleByRestore: false,
                            resolve: () => resolve(snapshot),
                        });
                    });
                },
            },
            local_library_assignments: {
                get: async () => undefined,
                toArray: async () => [],
                bulkGet: async (ids: string[]) => ids.map(() => undefined),
            },
        },
    };
});

vi.mock('../../src/services/localLibraryFieldPlanWrites', () => {
    const turnCoversOff = (songIds: readonly string[] | 'all') => {
        const ids = songIds === 'all' ? Object.keys(world.songs) : songIds;
        const changed = ids.filter(id => world.songs[id]?.useOnlineCover);
        changed.forEach(id => { world.songs[id] = { ...world.songs[id], useOnlineCover: false }; });
        return { changedSongIds: changed, coverChanges: changed.map(songId => ({ songId, useOnlineCover: false })) };
    };
    return {
        applyAutoMatchedOnlineMetadata: async (songId: string, metadata: { coverUrl?: string }, settings: { autoMatchCover: boolean }, now: number, options?: { signal?: AbortSignal }) => {
            if (!guardWrite('写匹配', songId, options?.signal)) return { status: 'skipped' };
            const song = world.songs[songId];
            const useOnlineCover = settings.autoMatchCover && Boolean(metadata.coverUrl);
            world.songs[songId] = {
                ...song,
                onlineMetadata: { source: 'qq', artists: [], coverUrl: metadata.coverUrl, matchMode: 'strict', matchedAt: now, fileSignature: song.fileSignature },
                metadataMatchState: { attemptedAt: now, result: 'matched' },
                useOnlineCover,
            };
            // 同真函数：开关切了，或一直显示着在线封面但换了一张，都算封面变了。
            const toggled = useOnlineCover !== Boolean(song.useOnlineCover);
            const moved = useOnlineCover && Boolean(song.useOnlineCover) && song.onlineMetadata?.coverUrl !== metadata.coverUrl;
            return {
                status: 'applied',
                changed: true,
                coverChange: toggled || moved ? { songId, useOnlineCover, coverUrl: metadata.coverUrl } : undefined,
            };
        },
        recordLocalSongMetadataMatchState: async (songId: string, next: (previous: unknown) => unknown, options?: { signal?: AbortSignal }) => {
            if (!guardWrite('记匹配状态', songId, options?.signal)) return;
            world.songs[songId] = { ...world.songs[songId], metadataMatchState: next(world.songs[songId].metadataMatchState) as LocalSong['metadataMatchState'] };
        },
        // 没给 fields 是文件变了：文件自带的封面胜出，在线封面关掉。
        reconcileLocalSongFieldPlans: async (songIds: readonly string[] | 'all', settings: { autoMatchCover: boolean }, fields?: readonly string[], options?: { mode?: string }) => (
            fields === undefined || (fields.includes('cover') && !settings.autoMatchCover && options?.mode !== 'fill')
                ? turnCoversOff(songIds)
                : { changedSongIds: [], coverChanges: [] }
        ),
        // 全字段还原：自动匹配换上的封面关掉，存着的自动匹配忘掉并记成 'restored'（真函数的 forgetOnlineMatch），
        // 只忘掉了匹配的歌也算改了。只有一批；写之前同真函数先把这一批交给 beforeBatch。
        restoreAutoMatchedFieldPlans: async (songIds: readonly string[] | 'all', _fields?: unknown, options?: { beforeBatch?: (ids: readonly string[]) => void }) => {
            const ids = songIds === 'all' ? Object.keys(world.songs) : songIds;
            options?.beforeBatch?.(ids);
            const result = turnCoversOff(songIds);
            const forgotten = ids.filter(id => world.songs[id]?.onlineMetadata?.matchMode === 'strict');
            forgotten.forEach(id => { world.songs[id] = forgetOnlineMatch(world.songs[id], 1); });
            world.restoredUnasked = [...new Set([...world.restoredUnasked, ...forgotten])];
            return { ...result, changedSongIds: [...new Set([...result.changedSongIds, ...forgotten])] };
        },
    };
});

vi.mock('../../src/services/onlineMetadataSearchService', () => ({
    isLocalMetadataAutoMatchEnabled: () => world.enabled,
    findAutomaticOnlineMetadataCandidate: (song: LocalSong, signal: AbortSignal) => new Promise((resolve, reject) => {
        world.requests += 1;
        const index = world.runs.length;
        const run = { song: song.id as Song, index, signal, coverUrl: `https://cover.test/${song.id}/${index}`, stopped: false };
        world.runs.push(run);
        world.searches.push({
            run,
            resolve: found => resolve(found ? {
                source: 'qq', songId: `mid-${song.id}`, title: 'Online', artists: [{ name: 'Artist' }], coverUrl: run.coverUrl,
                durationMs: 1, score: 90, titleMatched: true, artistMatched: true, albumMatched: true, durationMatched: true,
                raw: { id: 1, name: 'Online', artists: [], album: { id: 0, name: '' }, durationMs: 1 },
            } : null),
            reject: () => reject(new Error('search failed')),
        });
    }),
}));

vi.mock('../../src/services/coverCache', () => ({
    fetchCoverBlob: (coverUrl: string, signal?: AbortSignal) => new Promise((resolve, reject) => {
        world.requests += 1;
        if (!signal) world.violations.push(`下载封面 ${coverUrl} 没带 signal`);
        const run = runOfCover(coverUrl);
        if (run?.stopped) world.violations.push(`下载封面 ${coverUrl}：那次已被叫停，封面却开始下了`);
        const download: Download = {
            run,
            song: run?.song ?? 'a',
            coverUrl,
            signal,
            resolve: () => resolve({ url: coverUrl, run, signal }),
            reject: () => reject(new Error('download failed')),
        };
        world.downloads.push(download);
    }),
    storeLocalSongOnlineCover: (songId: string, blob: { url: string; run?: Run; signal?: AbortSignal }) => new Promise<boolean>((resolve) => {
        if (blob.run?.stopped) world.violations.push(`写封面缓存 ${songId}：那次已被叫停`);
        if (shownCoverOf(songId) !== blob.url) world.violations.push(`写封面缓存 ${songId}：库里此刻没显示这张`);
        if (!world.holdStores) {
            world.cache[songId] = blob.url;
            resolve(true);
            return;
        }
        world.stores.push({
            song: songId as Song,
            coverUrl: blob.url,
            run: blob.run,
            signal: blob.signal,
            resolve: () => {
                world.cache[songId] = blob.url;
                resolve(true);
            },
        });
    }),
    getLocalSongCoverCacheKey: (songId: string) => `cover_local_${songId}`,
    removeCachedCover: async (cacheKey: string) => { delete world.cache[cacheKey.replace('cover_local_', '')]; },
}));

vi.mock('../../src/services/onlineMusic/crossSource', () => ({ participants: () => ({ ready: ['qq'], skipped: [] }) }));
vi.mock('../../src/services/localLibraryEntityRepository', () => ({
    getLocalLibraryAssignment: async () => undefined,
    resolveEntityRedirect: async () => undefined,
}));
vi.mock('../../src/services/localSongMatchSelectionService', () => ({ applyLocalSongMatchSelection: vi.fn() }));
vi.mock('../../src/services/localMusicEvents', () => ({ notifyLocalMusicUpdated: () => {}, notifyLocalSongsPatched: () => {}, notifyLocalSongMatchStored: () => {} }));

interface System {
    fill: typeof LocalMetadataFill;
    store: typeof SettingsStore;
    coverLane: typeof CoverLane;
}

interface Observed {
    enabled: boolean;
    coverOn: boolean;
    songs: Array<{ id: string; cover: boolean; state: string | null; restoredUnasked: boolean }>;
    /** 挂起的不带 force 的入队：读的是哪首、读到的状态。 */
    reads: Array<{ song: Song; state: string | null; ask: 'forced' | 'unforced'; staleByRestore: boolean }>;
    unforcedAsks: number;
    forcedAsks: number;
    /** 歌 → 缓存里那张是不是库里正显示的那张（URL 按运行编号，只记相对关系，状态才走得完）。 */
    cache: Record<string, 'shown' | 'stale'>;
    searches: Array<{ song: Song; aborted: boolean; stopped: boolean }>;
    /** 还在下的封面：是不是库里正显示的那张、是否已 abort、它那次是否已被叫停。 */
    downloads: Array<{ song: Song; shown: boolean; aborted: boolean; stopped: boolean }>;
    /** 还在写的封面缓存：是不是库里正显示的那张、它那次下载是否已 abort。 */
    stores: Array<{ song: Song; shown: boolean; aborted: boolean }>;
    /** 封面那一路里在等的歌（排在还没了结的同一首后面的那张）。 */
    coverWaiting: string[];
    pending: string[];
    violations: string[];
    /** 不可枚举：这一步发出的请求数。 */
    requests?: number;
    /** 不可枚举：补缺此刻还要做的歌（在等、在搜或等重试），isLocalMetadataFillDueFor 说的。 */
    due?: string[];
}

const quiesce = () => new Promise<void>((resolve) => { setImmediate(resolve); });

const songRecord = (id: Song): LocalSong => ({
    id,
    fileName: `${id}.flac`,
    filePath: `Music/${id}.flac`,
    title: id,
    titleOrigin: 'import',
    importedMetadata: { title: id, titleSource: 'filename', artistNames: [], artistSource: 'none' },
    duration: 1,
    fileSize: 1,
    fileSignature: `sig-${id}`,
    mimeType: 'audio/flac',
    addedAt: 1,
    embeddedMetadataVersion: EMBEDDED_METADATA_VERSION,
});

const step = async (act: () => unknown) => {
    world.requests = 0;
    await act();
    await quiesce();
};

/** 还原、取消、全关时还在跑的那些：从此不许再写。 */
const stopRuns = (songs: readonly Song[]) => {
    world.runs.forEach(run => { if (songs.includes(run.song) && !run.signal.aborted) run.stopped = true; });
};

/** 还原这几首：这一刻之前开始的搜索从此写不进它们。 */
const noteRestore = (songs: readonly Song[]) => {
    stopRuns(songs);
    songs.forEach(song => { world.restoredAfterRuns[song] = world.runs.length; });
    world.reads.forEach(read => { if (songs.includes(read.song)) read.staleByRestore = true; });
};

const ALL_METADATA = (on: boolean) => ({ autoMatchTitle: on, autoMatchArtists: on, autoMatchAlbum: on, autoMatchCover: on });

const actions = (system: System): FormalAction<System>[] => {
    // b 只从外面入队一次：两首歌对被检查的代码是对称的（同一个队列、同一路、同样的写库），同一首反复匹配、新旧封面交错由 a 来走就
    // 走遍了，b 只用来看“另一首不受影响”（别的歌的放弃、还原、取消不碰它），一次就够。
    // 深度为什么够：a 的一轮“入队 → 搜到 → 下完 → 写缓存”是 4 步，再要一轮新封面和旧的交错又是 4 步，叫停类动作（还原、取消、
    // 开关、文件变了）插在其中任一步之间、再加 b 的一轮，都在 20 步以内；而且 explore 要求最后一层不再出现新状态才算走完
    // （exhausted），不够深会直接不通过，不会悄悄漏掉。
    const list: FormalAction<System>[] = SONGS
        // 'cover' 变体里 a 跑过两次以后不再从外面入队：先后两张封面的交错两次就走遍了（开封面开关、文件变了还会再排它）；
        // 'asks' 里带 force 的入队另走下面拆成两步的那个。
        .filter(() => variant !== 'asks')
        .filter(song => (song === 'a'
            ? variant === 'stops' || world.runs.filter(run => run.song === 'a').length < 2
            : !world.runs.some(run => run.song === song)))
        .map(song => ({
            label: `enqueue ${song}`,
            run: () => step(() => {
                world.restoredUnasked = world.restoredUnasked.filter(id => id !== song);
                return system.fill.enqueueLocalMetadataFill([song], { force: true });
            }),
        }));
    // 'asks' 里两种入队（带 force：用户要求、文件变了；不带 force：打开开关、播放前的插队）都拆成两步：读库（读到那一刻的
    // 记录）和排进队列（“read lands”），中间可以插进还原等任何动作。不论这首还原过没有都可以这样问（还原没打上标记时它也得
    // 看得出来）；只问 a，同时只挂一个读，每种一条路径上最多问两次：一次在还原前读、还原后排进，一次在还原后读，就走遍了。
    // 带 force 的入队只有读在最近一次还原之后，才让这首重新可搜（还原在后，以还原为准）。
    // 没走两首歌的组合：各首之间只通过全部还原、取消、全关整体相连，这几种在 'stops' 变体里已经用两首歌走过。
    if (variant === 'asks' && world.reads.length === 0) {
        if (world.forcedAsks < 2) list.push({
            label: 'enqueue a',
            run: () => step(() => {
                world.forcedAsks += 1;
                world.holdNextRead = 'forced';
                void system.fill.enqueueLocalMetadataFill(['a'], { force: true });
            }),
        });
        if (world.unforcedAsks < 2) list.push({
            label: 'enqueue a unforced',
            run: () => step(() => {
                world.unforcedAsks += 1;
                world.holdNextRead = 'unforced';
                void system.fill.enqueueLocalMetadataFill(['a']);
            }),
        });
    }
    world.reads.forEach(read => list.push({
        label: `${read.song} ${read.ask} read lands`,
        run: () => step(() => {
            world.reads = world.reads.filter(candidate => candidate !== read);
            if (read.ask === 'forced' && !read.staleByRestore) {
                world.restoredUnasked = world.restoredUnasked.filter(id => id !== read.song);
            }
            read.resolve();
        }),
    }));
    world.searches.forEach(search => {
        const take = () => { world.searches = world.searches.filter(candidate => candidate !== search); };
        list.push(
            { label: `${search.run.song} found`, run: () => step(() => { take(); search.resolve(true); }) },
            { label: `${search.run.song} none`, run: () => step(() => { take(); search.resolve(false); }) },
            { label: `${search.run.song} search fails`, run: () => step(() => { take(); search.reject(); }) },
        );
    });
    world.downloads.forEach(download => {
        const take = () => { world.downloads = world.downloads.filter(candidate => candidate !== download); };
        list.push(
            { label: `${download.song} cover`, run: () => step(() => { take(); download.resolve(); }) },
            { label: `${download.song} cover fails`, run: () => step(() => { take(); download.reject(); }) },
        );
    });
    world.stores.forEach(store => list.push({
        label: `${store.song} cover stored`,
        run: () => step(() => {
            world.stores = world.stores.filter(candidate => candidate !== store);
            store.resolve();
        }),
    }));
    // 只在开着时动封面开关：全关时打开封面开关就不再是全关，那是 on again 走的路。
    if (variant === 'cover' && world.enabled) list.push(
        world.coverOn
            ? { label: 'cover off', run: () => step(() => { world.coverOn = false; system.store.setState({ autoMatchCover: false }); }) }
            : { label: 'cover on', run: () => step(() => { world.coverOn = true; system.store.setState({ autoMatchCover: true }); }) },
    );
    // 文件变了只在 a 显示着在线封面时有新东西可看（不显示时它只是又把 a 排进去，和 enqueue a 一样）。
    if (variant === 'cover' && world.songs.a.useOnlineCover) {
        list.push({
            label: 'file changed a',
            run: () => step(() => {
                world.restoredUnasked = world.restoredUnasked.filter(id => id !== 'a');
                return system.fill.handleLocalSongFilesChanged(['a']);
            }),
        });
    }
    SONGS.forEach(song => list.push({
        label: `restore ${song}`,
        run: () => step(() => { noteRestore([song]); return system.fill.restoreAutoMatchedMetadata([song]); }),
    }));
    if (variant === 'stops') list.push({
        label: 'restore all',
        run: () => step(() => { noteRestore(SONGS); return system.fill.restoreAutoMatchedMetadata('all'); }),
    });
    list.push({ label: 'cancel', run: () => step(() => { stopRuns(SONGS); system.fill.cancelLocalMetadataFill(); }) });
    if (variant === 'stops') list.push(
        world.enabled
            ? {
                label: 'all off',
                run: () => step(() => {
                    stopRuns(SONGS);
                    world.enabled = false;
                    world.coverOn = false;
                    system.store.setState(ALL_METADATA(false));
                }),
            }
            : {
                label: 'on again',
                run: () => step(() => {
                    world.enabled = true;
                    world.coverOn = true;
                    system.store.setState(ALL_METADATA(true));
                }),
            },
    );
    return list;
};

const observe = (system: System): Observed => {
    const observed: Observed = {
        enabled: world.enabled,
        coverOn: world.coverOn,
        songs: SONGS.map(id => ({
            id,
            cover: Boolean(world.songs[id].useOnlineCover),
            state: world.songs[id].metadataMatchState?.result ?? null,
            restoredUnasked: world.restoredUnasked.includes(id),
        })),
        reads: world.reads.map(read => ({ song: read.song, state: read.state, ask: read.ask, staleByRestore: read.staleByRestore })),
        unforcedAsks: world.unforcedAsks,
        forcedAsks: world.forcedAsks,
        cache: Object.fromEntries(Object.entries(world.cache).map(([song, url]) => [song, url === shownCoverOf(song) ? 'shown' : 'stale'])),
        searches: world.searches.map(search => ({ song: search.run.song, aborted: search.run.signal.aborted, stopped: search.run.stopped })),
        downloads: world.downloads.map(download => ({
            song: download.song,
            shown: download.coverUrl === shownCoverOf(download.song),
            aborted: Boolean(download.signal?.aborted),
            stopped: Boolean(download.run?.stopped),
        })),
        stores: world.stores.map(store => ({
            song: store.song,
            shown: store.coverUrl === shownCoverOf(store.song),
            aborted: Boolean(store.signal?.aborted),
        })),
        coverWaiting: system.coverLane.getState().pending.map(request => request.songId),
        pending: [...system.fill.getLocalMetadataFillProgress().pending ? ['pending'] : []],
        violations: [...world.violations],
    };
    Object.defineProperty(observed, 'requests', { value: world.requests, enumerable: false });
    Object.defineProperty(observed, 'due', { value: SONGS.filter(song => system.fill.isLocalMetadataFillDueFor(song)), enumerable: false });
    return observed;
};

const exploreWrites = async (which: Variant) => {
    variant = which;
    SONGS = which === 'stops' ? ['a', 'b'] : ['a'];
    world.holdStores = which === 'cover';
    const initialSettings = { autoMatchLyrics: true, ...ALL_METADATA(true), autoMatchCover: which !== 'asks' };
    const loadSystem = async (): Promise<System> => {
        vi.resetModules();
        const store = (await import('../../src/stores/useLocalLibrarySettingsStore')).useLocalLibrarySettingsStore;
        store.setState(initialSettings);
        const fill = await import('../../src/services/localMetadataFill');
        const { autoMatchedCoverLane } = await import('../../src/services/localMetadataCoverDownloads');
        return { fill, store, coverLane: autoMatchedCoverLane };
    };
    // 只有 asks 会挂起读再跨过还原。每条路径都从还原计数为零开始，保留首次还原和后续还原的区别。
    // 另两个变体的读在动作内完成，可在路径之间取消和复位，省去每条边重新加载依赖树的代价。
    let shared: System | undefined;
    const result = await explore<System, Observed>({
        name: `localMetadataFillWrites/${which}`,
        // 'asks' 只有 a 一首、没有封面那一路：最长的有趣路径（两次带 force、两次不带 force 的入队各自读完、其间还原、搜索了结）
        // 也在 14 步以内，走完靠最后一层不再出新状态来保证。
        maxDepth: which === 'asks' ? 14 : 20,
        maxStates: 40000,
        setup: async () => {
            world.enabled = true;
            world.coverOn = which !== 'asks';
            world.stores = [];
            world.songs = { a: songRecord('a'), b: songRecord('b') };
            world.cache = {};
            world.runs = [];
            world.restoredAfterRuns = {};
            world.restoredUnasked = [];
            world.holdNextRead = null;
            world.unforcedAsks = 0;
            world.forcedAsks = 0;
            world.reads = [];
            world.searches = [];
            world.downloads = [];
            world.requests = 0;
            world.violations = [];
            if (which === 'asks') return loadSystem();
            return shared ??= await loadSystem();
        },
        teardown: async ({ fill, store, coverLane }) => {
            await fill.resetLocalMetadataFill();
            // abort 只标记取消。要让被替身挂起的操作结束，队列和封面通道才会真正释放槽位。
            world.searches.forEach(search => search.resolve(false));
            world.downloads.forEach(download => download.resolve());
            world.stores.forEach(write => write.resolve());
            await quiesce();
            // 尚未交回的读没有外部引用，不能再放行旧快照。空库上复原开关，等订阅者做完再换歌。
            world.reads = [];
            if (!world.enabled || world.coverOn !== initialSettings.autoMatchCover) {
                world.songs = {};
                world.enabled = true;
                store.setState(initialSettings);
                await fill.resetLocalMetadataFill();
            }
            if (fill.getLocalMetadataFillProgress().active || coverLane.getProgress().active) {
                throw new Error('[formal] 上一条路径仍有未结束的补缺或封面任务');
            }
        },
        actions,
        pureObservation: true,
        observe,
        invariants: {
            '每次写库和下载都带着那次运行的 signal，叫停之后的那次不再写': ({ violations }) => (violations.length > 0 ? violations.join('；') : null),
            '封面缓存里有的在线封面，库里这首一定还显示着（先后两张时只会是后一张）': ({ cache }) => {
                const stale = Object.entries(cache).filter(([, shown]) => shown === 'stale');
                return stale.length > 0 ? `缓存着库里没在显示的封面：${stale.map(([songId]) => songId).join('、')}` : null;
            },
            '库里不再显示的封面，还在下的、还在写缓存的都已 abort': ({ downloads, stores }) => {
                const live = downloads.filter(download => !download.shown && !download.aborted);
                if (live.length > 0) return `${live.map(download => download.song).join('、')} 的封面库里已不显示，却还在下`;
                const writing = stores.filter(store => !store.shown && !store.aborted);
                return writing.length > 0 ? `${writing.map(store => store.song).join('、')} 的封面库里已不显示，却还在写缓存且没 abort` : null;
            },
            '叫停的那次都已 abort': ({ searches }) => {
                const live = searches.filter(search => search.stopped && !search.aborted);
                return live.length > 0 ? `${live.map(search => search.song).join('、')} 被叫停了却没 abort` : null;
            },
        },
        transitions: {
            '全关时不发搜索、不下封面': (before, _label, after) => (
                !before.enabled && !after.enabled && (after.requests ?? 0) > 0 ? `全关着却发了 ${after.requests} 个请求` : null
            ),
            '还原、取消、全关、关封面这一步本身不发请求': (_before, label, after) => (
                /^(restore|cancel|all off|cover off)/.test(label) && (after.requests ?? 0) > 0 ? `${label} 这一步发了请求` : null
            ),
            // 看的是模型自己记的“还原后还没人要求过”，不是库里的 'restored'：还原没打上这个标记，也抓得到。
            '还原过的歌，在带 force 的入队或文件变化之前，补缺不再碰它': (before, label, after) => {
                const touched = after.songs.filter(song => (
                    song.restoredUnasked && !before.due?.includes(song.id) && after.due?.includes(song.id)
                ));
                return touched.length > 0 ? `${label} 把还原过的 ${touched.map(song => song.id).join('、')} 排进了补缺` : null;
            },
        },
    });
    console.info(`[formal] ${which}: ${result.states} states, ${result.transitions} transitions`);
    expect(result.exhausted).toBe(true);
    // 固定穷举下限，避免重放或复位漏掉分支时仍然「穷尽」。
    const [states, edges] = { stops: [4661, 55412], cover: [3293, 29523], asks: [599, 2698] }[which];
    expect(result.states).toBeGreaterThanOrEqual(states);
    expect(result.transitions).toBeGreaterThanOrEqual(edges);
};

describe('formal: local metadata fill writes', () => {
    beforeAll(() => {
        vi.spyOn(console, 'warn').mockImplementation(() => {});
    });
    afterAll(() => {
        vi.restoreAllMocks();
    });

    it('writes nothing for a run once it was restored, cancelled or switched off, and caches only the cover the library shows', async () => {
        await exploreWrites('stops');
    }, 600_000);

    it('downloads and caches no cover once only the cover switch is off or the file brings its own', async () => {
        await exploreWrites('cover');
    }, 600_000);

    it('does not search a restored song again on an ask that read it before the restore, forced or not', async () => {
        await exploreWrites('asks');
    }, 600_000);
});
