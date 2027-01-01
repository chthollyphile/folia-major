import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
    createLocalMetadataCoverLane,
    type LocalMetadataCoverLane,
    type LocalMetadataCoverResult,
} from '../../src/services/localMetadataCoverLane';
import { explore, type FormalAction } from './explorer';

// test/formal/localMetadataCoverLane.model.test.ts
// 匹配上的封面单独下载的那一路（src/services/localMetadataCoverLane.ts）的有界穷举模型：三首歌各自由后台（bg）或文件夹批量
// （batch，加急）要一张封面（同一首再要就是新的一张，不管谁要的）、在下的那张下完 / 回 false / 抛错 / 抛 AbortError、放弃一首
// （还原那首时，不分谁要的）、批量放弃一首（只放弃仍是批量要的那张）、全部取消、只取消后台的，这些动作的所有交错。
// 要保证的是：同一首同时最多一个在下，同时在下的不超过并发数；名额空着又有能下的歌时一定开下，加急的先开；同一首最多一张在等，
// 而且是最后要的那张；不是最后要的那张、还在下的都已 abort；放弃一首只动那一首（指定了谁就只动那人要的）；取消（指定了谁就只取消
// 那人的）之后没有那些在等的、在下的都已 abort、这一步不开下新的；按人数的进度和那一路的状态对得上；每次要的封面恰好结束一次
// （在等时被替掉、放弃、取消是 dropped；abort 过的不管下载怎么回都是 dropped；下完是 done，回 false 或抛错是 failed）；放着不管
// （在下的都下完）最终停下，每次要的都结束了。
//
// download 换成替身：调用时记下来，交回一个由动作来了结的 promise。每个动作之后等队列接收这一步的结果。
// 每次要的封面 URL 按次编号（只增），观察值里只记“是不是这首最后要的那张”，状态才走得完。

const SONGS = ['a', 'b', 'c'] as const;
type Song = typeof SONGS[number];
const OWNERS = ['bg', 'batch'] as const;
type Owner = typeof OWNERS[number];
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
    owner: Owner;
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
    /** 这一步里开下的：歌和谁要的。 */
    started: Array<{ song: Song; owner: Owner }>;
    counter: number;
    violations: string[];
    drained?: boolean;
}

interface Observed {
    pending: Array<{ song: Song; owner: Owner }>;
    running: Array<{ song: Song; owner: Owner; latest: boolean; aborted: boolean }>;
    /** 还没结束的要求：歌、是不是最后要的那张、在下还是在等（没有它的下载就算在等）。 */
    open: Array<{ song: Song; latest: boolean; downloading: boolean }>;
    /** 那一路按人报的进度和状态里数出来的不一致的地方。 */
    progress: string[];
    violations: string[];
    /** 不可枚举，不算进状态的指纹。 */
    started?: Array<{ song: Song; owner: Owner }>;
}

const setup = (): System => {
    const system = { downloads: [], requests: [], latest: {}, started: [], counter: 0, violations: [] } as unknown as System;
    system.lane = createLocalMetadataCoverLane({
        download: (songId, coverUrl, signal) => new Promise<boolean>((resolve, reject) => {
            system.started.push({ song: songId as Song, owner: requestOf(system, coverUrl).owner });
            system.downloads.push({ song: songId as Song, coverUrl, signal, resolve, reject });
        }),
        concurrency: CONCURRENCY,
    });
    return system;
};

const step = async (system: System, act: () => void) => {
    system.started = [];
    act();
    // 替身只由本动作同步 resolve/reject。真实队列直接在该 Promise 上注册 settle，
    // 因此其回调排在本次 await 的续体之前；新任务仍挂起，直到对应的动作到来。
    await Promise.resolve();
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

const submit = (system: System, song: Song, owner: Owner) => {
    // 还在等着的旧要求按规格作废。
    system.requests
        .filter(request => request.song === song && request.ends.length === 0 && !system.downloads.some(download => download.coverUrl === request.coverUrl))
        .forEach(request => { request.expected = 'dropped'; });
    system.counter += 1;
    const coverUrl = `https://cover.test/${song}/${system.counter}`;
    const request: Request = { song, owner, coverUrl, ends: [] };
    system.requests.push(request);
    system.latest[song] = coverUrl;
    system.lane.submit(song, coverUrl, { owner, urgent: owner === 'batch', onEnd: (result) => {
        request.ends.push(result);
        if (request.ends.length > 1) system.violations.push(`${coverUrl} 结束了 ${request.ends.length} 次`);
        if (request.expected !== undefined && result !== request.expected) {
            system.violations.push(`${coverUrl} 该以 ${request.expected} 结束，却是 ${result}`);
        }
        if (request.expected === undefined && result !== 'dropped') system.violations.push(`${coverUrl} 没下完就以 ${result} 结束`);
        if (request.expected === undefined && result === 'dropped') system.violations.push(`${coverUrl} 没人放弃就以 dropped 结束`);
    } });
};

/** 放弃这些歌（指定了谁就只放弃那人要的）：按规格，它们还在等的要求作废。 */
const markDropped = (system: System, songs: readonly Song[], owner?: Owner) => {
    system.requests
        .filter(request => songs.includes(request.song) && request.ends.length === 0
            && (owner === undefined || request.owner === owner)
            && !system.downloads.some(download => download.coverUrl === request.coverUrl))
        .forEach(request => { request.expected = 'dropped'; });
};

const actions = (source: System): FormalAction<System>[] => {
    const list: FormalAction<System>[] = SONGS.flatMap(song => OWNERS.map(owner => ({
        label: `submit ${song} ${owner}`,
        run: (system: System) => step(system, () => submit(system, song, owner)),
    })));
    source.downloads.forEach(({ song }) => {
        (['done', 'false', 'throws', 'abort-error'] as const).forEach(outcome => list.push({
            label: `${song} ${outcome}`,
            run: (system: System) => step(system, () => {
                const current = system.downloads.find(download => download.song === song);
                if (!current) throw new Error(`重放时找不到 ${song} 的下载`);
                finish(system, current, outcome);
            }),
        }));
    });
    SONGS.forEach(song => list.push({
        label: `drop ${song}`,
        run: (system: System) => step(system, () => {
            markDropped(system, [song]);
            system.lane.drop([song]);
        }),
    }, {
        label: `drop ${song} batch`,
        run: (system: System) => step(system, () => {
            markDropped(system, [song], 'batch');
            system.lane.drop([song], 'batch');
        }),
    }));
    list.push({
        label: 'cancel',
        run: (system: System) => step(system, () => {
            markDropped(system, SONGS);
            system.lane.cancel();
        }),
    }, {
        label: 'cancel bg',
        run: (system: System) => step(system, () => {
            markDropped(system, SONGS, 'bg');
            system.lane.cancel('bg');
        }),
    });
    return list;
};

const observe = (system: System): Observed => {
    const state = system.lane.getState();
    const progress = OWNERS.flatMap((owner) => {
        const reported = system.lane.getProgress(owner);
        const pending = state.pending.filter(request => request.owner === owner).length;
        const running = state.running.filter(request => request.owner === owner).length;
        return reported.pending === pending && reported.running === running && reported.active === (pending + running > 0)
            ? []
            : [`${owner} 的进度 ${JSON.stringify(reported)}，状态里是 ${pending} 在等 ${running} 在下`];
    });
    const observed: Observed = {
        pending: state.pending.map(({ songId, owner }) => ({ song: songId as Song, owner: owner as Owner })),
        running: system.downloads.map(download => ({
            song: download.song,
            owner: requestOf(system, download.coverUrl).owner,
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
        progress,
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

    it('downloads one cover per song at a time within its limit, urgent first, keeps the last one asked, stops on drop or cancel by owner, ends every request once, and settles', async () => {
        const result = await explore<System, Observed>({
            name: 'localMetadataCoverLane',
            maxDepth: 12,
            maxStates: 60000,
            setup,
            actions,
            pureObservation: true,
            reusableActions: true,
            reuseForLiveness: true,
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
                    const runnable = pending.filter(request => !running.some(download => download.song === request.song));
                    return runnable.length > 0 ? `名额空着，${runnable.map(request => request.song).join('、')} 却在等` : null;
                },
                '按人报的进度和状态对得上': ({ progress }) => (progress.length > 0 ? progress.join('；') : null),
                '同一首最多一张在等，而且是最后要的那张；没结束又没在下的要求都在等': ({ pending, open }) => {
                    const waiting = open.filter(request => !request.downloading);
                    const songs = waiting.map(request => request.song);
                    if (new Set(songs).size !== songs.length) return `同一首有两张在等：${songs.join('、')}`;
                    const stale = waiting.filter(request => !request.latest);
                    if (stale.length > 0) return `${stale.map(request => request.song).join('、')} 在等的不是最后要的那张`;
                    const lane = pending.map(request => request.song).sort().join('、');
                    const expected = [...songs].sort().join('、');
                    return lane === expected ? null : `那一路说在等 ${lane || '无'}，没结束又没在下的要求是 ${expected || '无'}`;
                },
                '不是最后要的那张、还在下的都已 abort': ({ running }) => {
                    const live = running.filter(download => !download.latest && !download.aborted);
                    return live.length > 0 ? `${live.map(download => download.song).join('、')} 的旧封面还在下` : null;
                },
            },
            transitions: {
                '加急的先开：这一步开下了不加急的，就没有能开的加急的还在等': (_before, _label, after) => {
                    if (!after.started?.some(started => started.owner === 'bg')) return null;
                    const urgent = after.pending.filter(request => request.owner === 'batch'
                        && !after.running.some(download => download.song === request.song));
                    return urgent.length > 0 ? `开下了后台的，批量的 ${urgent.map(request => request.song).join('、')} 却还在等` : null;
                },
                '放弃一首只动那一首（指定了谁就只动那人要的）：它在下的 abort、不在等、这一步不开下它，别的不受影响': (before, label, after) => {
                    const match = /^drop ([abc])( batch)?$/.exec(label);
                    if (!match) return null;
                    const dropped = match[1] as Song;
                    const owner = match[2] ? 'batch' : undefined;
                    const mine = (request: { song: Song; owner: Owner }) => request.song === dropped && (owner === undefined || request.owner === owner);
                    if (after.started?.some(mine)) return `${label} 这一步又开下了它`;
                    if (after.pending.some(mine)) return `${label} 之后它还在等`;
                    if (after.running.some(download => mine(download) && !download.aborted)) return `${label} 之后它在下的没 abort`;
                    const keptPending = before.pending.filter(request => !mine(request))
                        .filter(request => !after.pending.some(kept => kept.song === request.song && kept.owner === request.owner)
                            && !after.running.some(download => download.song === request.song));
                    if (keptPending.length > 0) return `${label} 把别人在等的 ${keptPending.map(request => `${request.song}:${request.owner}`).join('、')} 也放弃了`;
                    const othersAborted = after.running.filter(download => !mine(download) && download.aborted
                        && !before.running.some(prior => prior.song === download.song && prior.aborted));
                    return othersAborted.length > 0 ? `${label} 把 ${othersAborted.map(download => download.song).join('、')} 也 abort 了` : null;
                },
                '取消（指定了谁就只取消那人的）：那些没有在等的、在下的都 abort、这一步不开下那些新的，别人的不受影响': (before, label, after) => {
                    if (label !== 'cancel' && label !== 'cancel bg') return null;
                    const owner: Owner | undefined = label === 'cancel bg' ? 'bg' : undefined;
                    const mine = (request: { owner: Owner }) => owner === undefined || request.owner === owner;
                    const started = after.started?.filter(mine) ?? [];
                    if (started.length > 0) return `${label} 这一步开下了 ${started.map(request => request.song).join('、')}`;
                    if (after.pending.some(mine)) return `${label} 之后还有在等的：${after.pending.filter(mine).map(request => request.song).join('、')}`;
                    if (after.running.some(download => mine(download) && !download.aborted)) return `${label} 之后还有没 abort 的`;
                    const othersAborted = after.running.filter(download => !mine(download) && download.aborted
                        && !before.running.some(prior => prior.song === download.song && prior.aborted));
                    if (othersAborted.length > 0) return `${label} 把别人的 ${othersAborted.map(download => download.song).join('、')} 也 abort 了`;
                    const lost = before.pending.filter(request => !mine(request))
                        .filter(request => !after.pending.some(kept => kept.song === request.song) && !after.running.some(download => download.song === request.song));
                    return lost.length > 0 ? `${label} 把别人在等的 ${lost.map(request => request.song).join('、')} 也放弃了` : null;
                },
            },
            eventually: {
                '放着不管最终停下，每次要的都结束了': {
                    drive: drain,
                    holds: (observed, system) => {
                        if (!system.drained) return '50 步之内没停下';
                        if (observed.pending.length > 0) return `停下时还有在等的：${observed.pending.map(request => request.song).join('、')}`;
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
