import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
    createLocalMetadataCoverLane,
    type LocalMetadataCoverLane,
    type LocalMetadataCoverResult,
} from '../../src/services/localMetadataCoverLane';
import { explore, type FormalAction } from './explorer';

// test/formal/localMetadataCoverLane.model.test.ts
// 匹配上的封面单独下载的那一路（src/services/localMetadataCoverLane.ts）的有界穷举模型：三首歌各自要一张封面（同一首再要就是
// 新的一张）、在下的那张下完 / 回 false / 抛错 / 抛 AbortError、放弃一首（还原那首时）、全部取消，这些动作的所有交错。
// 要保证的是：同一首同时最多一个在下，同时在下的不超过并发数；名额空着又有能下的歌时一定开下；同一首最多一张在等，而且是最后要的
// 那张；不是最后要的那张、还在下的都已 abort；放弃一首只动那一首（它在下的 abort、在等的作废、这一步不开下它）；取消之后没有在等的、
// 在下的都已 abort、这一步不开下新的；每次要的封面恰好结束一次（在等时被替掉、放弃、取消是 dropped；abort 过的不管下载怎么回都是
// dropped；下完是 done，回 false 或抛错是 failed）；放着不管（在下的都下完）最终停下，每次要的都结束了。
//
// download 换成替身：调用时记下来，交回一个由动作来了结的 promise。每个动作之后等到微任务全部跑完再看结果。
// 每次要的封面 URL 按次编号（只增），观察值里只记“是不是这首最后要的那张”，状态才走得完。

const SONGS = ['a', 'b', 'c'] as const;
type Song = typeof SONGS[number];
const CONCURRENCY = 2;

interface Download {
    song: Song;
    coverUrl: string;
    signal: AbortSignal;
    resolve: (cached: boolean) => void;
    reject: (error: Error) => void;
}

interface Request {
    song: Song;
    coverUrl: string;
    /** 这次要的封面结束时听到的结果，按顺序记下（应当恰好一个）。 */
    ends: LocalMetadataCoverResult[];
    /** 按规格它该怎么结束：被替掉、放弃、取消时就定了 dropped；开下之后由下载的结果和有没有 abort 决定。 */
    expected?: LocalMetadataCoverResult;
}

interface System {
    lane: LocalMetadataCoverLane;
    downloads: Download[];
    requests: Request[];
    /** 每首最后要的那张。 */
    latest: Partial<Record<Song, string>>;
    /** 这一步里开下的歌。 */
    started: Song[];
    counter: number;
    violations: string[];
    drained?: boolean;
}

interface Observed {
    pending: string[];
    running: Array<{ song: Song; latest: boolean; aborted: boolean }>;
    /** 还没结束的要求：歌、是不是最后要的那张、在下还是在等（没有它的下载就算在等）。 */
    open: Array<{ song: Song; latest: boolean; downloading: boolean }>;
    violations: string[];
    /** 不可枚举，不算进状态的指纹。 */
    started?: Song[];
}

const quiesce = () => new Promise<void>((resolve) => { setImmediate(resolve); });

const setup = (): System => {
    const system = { downloads: [], requests: [], latest: {}, started: [], counter: 0, violations: [] } as unknown as System;
    system.lane = createLocalMetadataCoverLane({
        download: (songId, coverUrl, signal) => new Promise<boolean>((resolve, reject) => {
            system.started.push(songId as Song);
            system.downloads.push({ song: songId as Song, coverUrl, signal, resolve, reject });
        }),
        concurrency: CONCURRENCY,
    });
    return system;
};

const step = async (system: System, act: () => void) => {
    system.started = [];
    act();
    await quiesce();
};

const requestOf = (system: System, coverUrl: string) => system.requests.find(request => request.coverUrl === coverUrl)!;

/** 一次下载以 outcome 结束：按规格它那次要求该得到什么。 */
const finish = (system: System, download: Download, outcome: 'done' | 'false' | 'throws' | 'abort-error') => {
    system.downloads = system.downloads.filter(candidate => candidate !== download);
    const request = requestOf(system, download.coverUrl);
    request.expected = download.signal.aborted || outcome === 'abort-error'
        ? 'dropped'
        : outcome === 'done' ? 'done' : 'failed';
    if (outcome === 'done') download.resolve(true);
    else if (outcome === 'false') download.resolve(false);
    else if (outcome === 'throws') download.reject(new Error('network'));
    else download.reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
};

const submit = (system: System, song: Song) => {
    // 还在等着的旧要求按规格作废。
    system.requests
        .filter(request => request.song === song && request.ends.length === 0 && !system.downloads.some(download => download.coverUrl === request.coverUrl))
        .forEach(request => { request.expected = 'dropped'; });
    system.counter += 1;
    const coverUrl = `https://cover.test/${song}/${system.counter}`;
    const request: Request = { song, coverUrl, ends: [] };
    system.requests.push(request);
    system.latest[song] = coverUrl;
    system.lane.submit(song, coverUrl, (result) => {
        request.ends.push(result);
        if (request.ends.length > 1) system.violations.push(`${coverUrl} 结束了 ${request.ends.length} 次`);
        if (request.expected !== undefined && result !== request.expected) {
            system.violations.push(`${coverUrl} 该以 ${request.expected} 结束，却是 ${result}`);
        }
        if (request.expected === undefined && result !== 'dropped') system.violations.push(`${coverUrl} 没下完就以 ${result} 结束`);
    });
};

/** 放弃这些歌：按规格，它们还在等的要求作废。 */
const markDropped = (system: System, songs: readonly Song[]) => {
    system.requests
        .filter(request => songs.includes(request.song) && request.ends.length === 0
            && !system.downloads.some(download => download.coverUrl === request.coverUrl))
        .forEach(request => { request.expected = 'dropped'; });
};

const actions = (system: System): FormalAction<System>[] => {
    const list: FormalAction<System>[] = SONGS.map(song => ({
        label: `submit ${song}`,
        run: () => step(system, () => submit(system, song)),
    }));
    system.downloads.forEach((download) => {
        (['done', 'false', 'throws', 'abort-error'] as const).forEach(outcome => list.push({
            label: `${download.song} ${outcome}`,
            run: () => step(system, () => finish(system, download, outcome)),
        }));
    });
    SONGS.forEach(song => list.push({
        label: `drop ${song}`,
        run: () => step(system, () => {
            markDropped(system, [song]);
            system.lane.drop([song]);
        }),
    }));
    list.push({
        label: 'cancel',
        run: () => step(system, () => {
            markDropped(system, SONGS);
            system.lane.cancel();
        }),
    });
    return list;
};

const observe = (system: System): Observed => {
    const observed: Observed = {
        pending: [...system.lane.getState().pendingSongIds],
        running: system.downloads.map(download => ({
            song: download.song,
            latest: system.latest[download.song] === download.coverUrl,
            aborted: download.signal.aborted,
        })),
        open: system.requests
            .filter(request => request.ends.length === 0)
            .map(request => ({
                song: request.song,
                latest: system.latest[request.song] === request.coverUrl,
                downloading: system.downloads.some(download => download.coverUrl === request.coverUrl),
            })),
        violations: [...system.violations],
    };
    Object.defineProperty(observed, 'started', { value: [...system.started], enumerable: false });
    return observed;
};

/** 放着不管：在下的都下完，直到没有事可做。 */
const drain = async (system: System) => {
    for (let guard = 0; guard < 50; guard += 1) {
        const download = system.downloads[0];
        if (!download) {
            system.drained = true;
            return;
        }
        await step(system, () => finish(system, download, 'done'));
    }
};

describe('formal: local metadata cover lane', () => {
    beforeAll(() => {
        vi.spyOn(console, 'warn').mockImplementation(() => {});
    });
    afterAll(() => {
        vi.restoreAllMocks();
    });

    it('downloads one cover per song at a time within its limit, keeps the last one asked, stops on drop or cancel, ends every request once, and settles', async () => {
        const result = await explore<System, Observed>({
            name: 'localMetadataCoverLane',
            maxDepth: 12,
            maxStates: 60000,
            setup,
            actions,
            observe,
            invariants: {
                '每次要的封面至多结束一次，且结束得对': ({ violations }) => (violations.length > 0 ? violations.join('；') : null),
                '同一首同时最多一个在下': ({ running }) => {
                    const songs = running.map(download => download.song);
                    return new Set(songs).size === songs.length ? null : `同时在下：${songs.join('、')}`;
                },
                '同时在下的不超过并发数': ({ running }) => (running.length <= CONCURRENCY ? null : `${running.length} 个在下`),
                '名额空着又有能下的歌时一定开下': ({ pending, running }) => {
                    if (running.length >= CONCURRENCY) return null;
                    const runnable = pending.filter(song => !running.some(download => download.song === song));
                    return runnable.length > 0 ? `名额空着，${runnable.join('、')} 却在等` : null;
                },
                '同一首最多一张在等，而且是最后要的那张；没结束又没在下的要求都在等': ({ pending, open }) => {
                    const waiting = open.filter(request => !request.downloading);
                    const songs = waiting.map(request => request.song);
                    if (new Set(songs).size !== songs.length) return `同一首有两张在等：${songs.join('、')}`;
                    const stale = waiting.filter(request => !request.latest);
                    if (stale.length > 0) return `${stale.map(request => request.song).join('、')} 在等的不是最后要的那张`;
                    const lane = [...pending].sort().join('、');
                    const expected = [...songs].sort().join('、');
                    return lane === expected ? null : `那一路说在等 ${lane || '无'}，没结束又没在下的要求是 ${expected || '无'}`;
                },
                '不是最后要的那张、还在下的都已 abort': ({ running }) => {
                    const live = running.filter(download => !download.latest && !download.aborted);
                    return live.length > 0 ? `${live.map(download => download.song).join('、')} 的旧封面还在下` : null;
                },
            },
            transitions: {
                '放弃一首只动那一首：它在下的 abort、不在等、这一步不开下它，别的不受影响': (before, label, after) => {
                    const dropped = /^drop ([abc])$/.exec(label)?.[1] as Song | undefined;
                    if (!dropped) return null;
                    if (after.started?.includes(dropped)) return `drop ${dropped} 这一步又开下了它`;
                    if (after.pending.includes(dropped)) return `drop ${dropped} 之后它还在等`;
                    if (after.running.some(download => download.song === dropped && !download.aborted)) return `drop ${dropped} 之后它在下的没 abort`;
                    const othersAborted = after.running.filter(download => download.song !== dropped && download.aborted
                        && !before.running.some(prior => prior.song === download.song && prior.aborted));
                    return othersAborted.length > 0 ? `drop ${dropped} 把 ${othersAborted.map(download => download.song).join('、')} 也 abort 了` : null;
                },
                '取消：没有在等的、在下的都 abort、这一步不开下新的': (_before, label, after) => {
                    if (label !== 'cancel') return null;
                    if ((after.started?.length ?? 0) > 0) return `cancel 这一步开下了 ${after.started!.join('、')}`;
                    if (after.pending.length > 0) return `cancel 之后还有在等的：${after.pending.join('、')}`;
                    return after.running.some(download => !download.aborted) ? 'cancel 之后还有没 abort 的' : null;
                },
            },
            eventually: {
                '放着不管最终停下，每次要的都结束了': {
                    drive: drain,
                    holds: (observed, system) => {
                        if (!system.drained) return '50 步之内没停下';
                        if (observed.pending.length > 0) return `停下时还有在等的：${observed.pending.join('、')}`;
                        if (observed.open.length > 0) return `停下时还有 ${observed.open.length} 个要求没结束`;
                        if (observed.violations.length > 0) return observed.violations.join('；');
                        return system.lane.getProgress().active ? '没事可做了，进度还说 active' : null;
                    },
                },
            },
        });
        expect(result.exhausted).toBe(true);
    }, 600_000);
});
