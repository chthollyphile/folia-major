import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type * as LocalMetadataFill from '../../src/services/localMetadataFill';
import type { useLocalLibrarySettingsStore as SettingsStore } from '../../src/stores/useLocalLibrarySettingsStore';
import type { LocalSong } from '../../src/types';
import { EMBEDDED_METADATA_VERSION } from '../../src/utils/localSongMetadata';
import { explore, type FormalAction } from './explorer';

// test/formal/localMetadataFillWrites.model.test.ts
// 本地歌元数据后台补缺写库的一侧的有界穷举模型：真的队列（localMetadataFillQueue.ts）、真的 process 与还原（localMetadataFill.ts）、
// 真的单首补缺（localSongMetadataMatchService.ts 的 fillLocalSongMetadataOnline，含在线封面的下载和写缓存）。动作：两首歌各自入队、
// 在跑的那次搜索有结果 / 没结果 / 出错、封面下载完成 / 失败、还原一首、还原全部、取消、四个元数据开关全关和再打开，这些动作的所有交错。
// 要保证的是：还原、取消、全关之后，在那之前开始的那次不再写库（字段、匹配状态）、不再写封面缓存；全关时不再发搜索和封面下载；
// 封面缓存里有某首的在线封面时，库里这首一定还显示着这张（useOnlineCover 且 URL 相同）；每次写库都带着那次运行的 signal。
//
// 写库的函数（localLibraryFieldPlanWrites.ts）换成替身，按真函数的约定在“事务里”看 signal：已 abort 就不写。所以这里查的是
// 被检查的代码有没有把 signal 带到每一次写、还原/取消/全关有没有真的 abort 掉在跑的那次、写封面缓存前后有没有核对库里的现状。
// 搜索和封面下载交回由动作来了结的 promise。每个动作之后等到微任务全部跑完再看结果。

type Song = 'a' | 'b';
const SONGS: Song[] = ['a', 'b'];
const coverUrlOf = (song: Song) => `https://cover.test/${song}`;

interface Run {
    song: Song;
    signal: AbortSignal;
    /** 还原、取消或全关时它还在跑：从那以后它不能再写任何东西。 */
    stopped: boolean;
}

const world = vi.hoisted(() => ({
    enabled: true,
    songs: {} as Record<string, LocalSong>,
    /** 封面缓存：歌 → 缓存里那张图的 URL。 */
    cache: {} as Record<string, string>,
    runs: [] as Run[],
    searches: [] as Array<{ run: Run; resolve: (found: boolean) => void; reject: () => void }>,
    downloads: [] as Array<{ song: Song; signal?: AbortSignal; resolve: () => void; reject: () => void }>,
    /** 这一步里发出的搜索和下载。 */
    requests: 0,
    violations: [] as string[],
}));

const runOf = (signal: AbortSignal | undefined): Run | undefined => world.runs.find(run => run.signal === signal);

/** 替身写库的入口：没带 signal 记一笔违规；signal 已 abort 不写（真函数在事务里这样做）；写了的话，那次要是已被叫停也记违规。 */
const guardWrite = (what: string, songId: string, signal: AbortSignal | undefined): boolean => {
    if (!signal) {
        world.violations.push(`${what} ${songId} 没带 signal`);
        return true;
    }
    if (signal.aborted) return false;
    if (runOf(signal)?.stopped) world.violations.push(`${what} ${songId}：那次已被叫停，signal 却没 abort`);
    return true;
};

vi.mock('../../src/services/appDatabase', () => {
    const get = async (id: string) => world.songs[id];
    return {
        appDatabase: {
            local_music: {
                get,
                toArray: async () => Object.values(world.songs),
                bulkGet: async (ids: string[]) => ids.map(id => world.songs[id]),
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
            return {
                status: 'applied',
                changed: true,
                coverChange: useOnlineCover !== Boolean(song.useOnlineCover) ? { songId, useOnlineCover, coverUrl: metadata.coverUrl } : undefined,
            };
        },
        recordLocalSongMetadataMatchState: async (songId: string, next: (previous: unknown) => unknown, options?: { signal?: AbortSignal }) => {
            if (!guardWrite('记匹配状态', songId, options?.signal)) return;
            world.songs[songId] = { ...world.songs[songId], metadataMatchState: next(world.songs[songId].metadataMatchState) as LocalSong['metadataMatchState'] };
        },
        reconcileLocalSongFieldPlans: async (songIds: readonly string[] | 'all', settings: { autoMatchCover: boolean }, fields: readonly string[], options?: { mode?: string }) => (
            fields.includes('cover') && !settings.autoMatchCover && options?.mode !== 'fill'
                ? turnCoversOff(songIds)
                : { changedSongIds: [], coverChanges: [] }
        ),
        restoreAutoMatchedFieldPlans: async (songIds: readonly string[] | 'all') => turnCoversOff(songIds),
    };
});

vi.mock('../../src/services/onlineMetadataSearchService', () => ({
    isLocalMetadataAutoMatchEnabled: () => world.enabled,
    findAutomaticOnlineMetadataCandidate: (song: LocalSong, signal: AbortSignal) => new Promise((resolve, reject) => {
        world.requests += 1;
        const run = { song: song.id as Song, signal, stopped: false };
        world.runs.push(run);
        world.searches.push({
            run,
            resolve: found => resolve(found ? {
                source: 'qq', songId: `mid-${song.id}`, title: 'Online', artists: [{ name: 'Artist' }], coverUrl: coverUrlOf(song.id as Song),
                durationMs: 1, score: 90, titleMatched: true, artistMatched: true, durationMatched: true,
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
        const song = coverUrl.slice(coverUrl.lastIndexOf('/') + 1) as Song;
        world.downloads.push({ song, signal, resolve: () => resolve({ url: coverUrl }), reject: () => reject(new Error('download failed')) });
    }),
    storeLocalSongOnlineCover: async (songId: string, blob: { url: string }) => {
        if (runOf(world.runs.find(run => run.song === songId && !run.signal.aborted)?.signal)?.stopped) {
            world.violations.push(`写封面缓存 ${songId}：那次已被叫停`);
        }
        world.cache[songId] = blob.url;
        return true;
    },
    getLocalSongCoverCacheKey: (songId: string) => `cover_local_${songId}`,
    removeCachedCover: async (cacheKey: string) => { delete world.cache[cacheKey.replace('cover_local_', '')]; },
}));

vi.mock('../../src/services/onlineMusic/crossSource', () => ({ participants: () => ({ ready: ['qq'], skipped: [] }) }));
vi.mock('../../src/services/localLibraryEntityRepository', () => ({
    getLocalLibraryAssignment: async () => undefined,
    resolveEntityRedirect: async () => undefined,
}));
vi.mock('../../src/services/localSongMatchSelectionService', () => ({ applyLocalSongMatchSelection: vi.fn() }));
vi.mock('../../src/services/localMusicEvents', () => ({ notifyLocalMusicUpdated: () => {}, notifyLocalSongsPatched: () => {} }));

interface System {
    fill: typeof LocalMetadataFill;
    store: typeof SettingsStore;
}

interface Observed {
    enabled: boolean;
    songs: Array<{ id: string; cover: boolean; state: string | null }>;
    cache: Record<string, string>;
    searches: Array<{ song: Song; aborted: boolean; stopped: boolean }>;
    downloads: Array<{ song: Song; aborted: boolean }>;
    pending: string[];
    violations: string[];
    /** 不可枚举：这一步发出的请求数。 */
    requests?: number;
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
    await quiesce();
};

/** 还原、取消、全关时还在跑的那些：从此不许再写。 */
const stopRuns = (songs: readonly Song[]) => {
    world.runs.forEach(run => { if (songs.includes(run.song) && !run.signal.aborted) run.stopped = true; });
};

const ALL_METADATA = (on: boolean) => ({ autoMatchTitle: on, autoMatchArtists: on, autoMatchAlbum: on, autoMatchCover: on });

const actions = (system: System): FormalAction<System>[] => {
    const list: FormalAction<System>[] = SONGS.map(song => ({
        label: `enqueue ${song}`,
        run: () => step(() => system.fill.enqueueLocalMetadataFill([song], { force: true })),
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
    SONGS.forEach(song => list.push({
        label: `restore ${song}`,
        run: () => step(() => { stopRuns([song]); return system.fill.restoreAutoMatchedMetadata([song]); }),
    }));
    list.push(
        { label: 'restore all', run: () => step(() => { stopRuns(SONGS); return system.fill.restoreAutoMatchedMetadata('all'); }) },
        { label: 'cancel', run: () => step(() => { stopRuns(SONGS); system.fill.cancelLocalMetadataFill(); }) },
        world.enabled
            ? {
                label: 'all off',
                run: () => step(() => {
                    stopRuns(SONGS);
                    world.enabled = false;
                    system.store.setState(ALL_METADATA(false));
                }),
            }
            : {
                label: 'on again',
                run: () => step(() => {
                    world.enabled = true;
                    system.store.setState(ALL_METADATA(true));
                }),
            },
    );
    return list;
};

const observe = (system: System): Observed => {
    const observed: Observed = {
        enabled: world.enabled,
        songs: SONGS.map(id => ({
            id,
            cover: Boolean(world.songs[id].useOnlineCover),
            state: world.songs[id].metadataMatchState?.result ?? null,
        })),
        cache: { ...world.cache },
        searches: world.searches.map(search => ({ song: search.run.song, aborted: search.run.signal.aborted, stopped: search.run.stopped })),
        downloads: world.downloads.map(download => ({ song: download.song, aborted: Boolean(download.signal?.aborted) })),
        pending: [...system.fill.getLocalMetadataFillProgress().pending ? ['pending'] : []],
        violations: [...world.violations],
    };
    Object.defineProperty(observed, 'requests', { value: world.requests, enumerable: false });
    return observed;
};

describe('formal: local metadata fill writes', () => {
    beforeAll(() => {
        vi.spyOn(console, 'warn').mockImplementation(() => {});
    });
    afterAll(() => {
        vi.restoreAllMocks();
    });

    it('writes nothing for a run once it was restored, cancelled or switched off, and caches only the cover the library shows', async () => {
        const result = await explore<System, Observed>({
            name: 'localMetadataFillWrites',
            maxDepth: 20,
            maxStates: 40000,
            setup: async () => {
                world.enabled = true;
                world.songs = { a: songRecord('a'), b: songRecord('b') };
                world.cache = {};
                world.runs = [];
                world.searches = [];
                world.downloads = [];
                world.requests = 0;
                world.violations = [];
                vi.resetModules();
                const store = (await import('../../src/stores/useLocalLibrarySettingsStore')).useLocalLibrarySettingsStore;
                store.setState({ autoMatchLyrics: true, ...ALL_METADATA(true) });
                const fill = await import('../../src/services/localMetadataFill');
                return { fill, store };
            },
            teardown: async (system) => {
                await system.fill.resetLocalMetadataFill();
            },
            actions,
            observe,
            invariants: {
                '每次写库和下载都带着那次运行的 signal，叫停之后的那次不再写': ({ violations }) => (violations.length > 0 ? violations.join('；') : null),
                '封面缓存里有的在线封面，库里这首一定还显示着': ({ cache }) => {
                    const stale = Object.entries(cache).filter(([songId, url]) => (
                        !world.songs[songId]?.useOnlineCover || world.songs[songId].onlineMetadata?.coverUrl !== url
                    ));
                    return stale.length > 0 ? `缓存着库里没在显示的封面：${stale.map(([songId]) => songId).join('、')}` : null;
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
                '还原、取消、全关这一步本身不发请求': (_before, label, after) => (
                    /^(restore|cancel|all off)/.test(label) && (after.requests ?? 0) > 0 ? `${label} 这一步发了请求` : null
                ),
            },
        });
        expect(result.exhausted).toBe(true);
    }, 600_000);
});
