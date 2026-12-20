import { createRequire } from 'node:module';
import { describe, expect, it, vi } from 'vitest';
import { explore, type FormalAction } from './explorer';

// test/formal/smtcArtwork.model.test.ts
// Windows 主进程自己登记的 SMTC（electron/systemMediaControls/smtcIpc.cjs 的 createSmtcController，#1506）的有界穷举模型。
// 页面推曲目（A、B 两首，或推「没在放」），交封面：字节立刻就有，原址要主进程下载（挂着，之后以成功或失败了结，
// 了结的先后任意）；页面也可能为不是当前的那首交封面（换歌时晚到）。这些动作的所有交错。
// 要保证的是：
//   - 系统里显示的缩略图总是当前这首的（换歌时清掉，别的歌的封面晚到也不写）；没在放时会话是关着的，在放时标题是当前这首；
//   - 同一首歌放着时，显示的缩略图不倒退回更早交的那张（晚到的旧下载被 artworkSeq 丢掉）；
//   - 放着不管，挂着的下载都了结后，这首歌变成当前之后交过封面的话，显示的就是最后交的那张（下载失败就是没有）。
// WinRT 那层换成记账的替身：只看最后一次写进去的标题和缩略图、会话开没开。观察值有限，模型穷尽全部状态。

const require = createRequire(import.meta.url);
type Controller = {
    update: (state: unknown) => void;
    setArtwork: (trackKey: string, artwork: unknown) => Promise<void>;
};
const { createSmtcController } = require('../../electron/systemMediaControls/smtcIpc.cjs') as {
    createSmtcController: (options: Record<string, unknown>) => Controller;
};

const TRACKS = ['A', 'B'] as const;
type Track = typeof TRACKS[number];
const MAX_REQUESTS = 3;
// 文件头要认得出是 JPEG（validateSmtcArtwork 按文件头认图，至少 12 字节）；最后一个字节是第几次交的。
const JPEG_HEAD = [0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0, 0, 0, 0, 0];

interface Request {
    track: Track;
    kind: 'bytes' | 'url';
    status: 'pending' | 'done' | 'failed';
    /** 交的时候这首正是当前在放的（不是的话控制器不理）。 */
    accepted: boolean;
    /** 交在这首最近一次变成当前之后，而且这首到现在还是当前。 */
    sinceCurrent: boolean;
    finish: (ok: boolean) => void;
}

interface System {
    controller: Controller;
    current: Track | null;
    requests: Request[];
    shown: { enabled: boolean; title: string | null; thumbnail: number | null };
}

const bytesOf = (index: number) => Buffer.from([...JPEG_HEAD, index]);
const indexOf = (thumbnail: Buffer | null | undefined) => (thumbnail ? thumbnail[thumbnail.length - 1] : null);

// 只跑微任务：挂着的下载没了结时 setArtwork 不会结束，不能等它。
const flush = async () => {
    for (let i = 0; i < 10; i += 1) await Promise.resolve();
};

const push = (system: System, track: Track | null) => {
    if (track !== system.current) system.requests.forEach((request) => { request.sinceCurrent = false; });
    system.current = track;
    system.controller.update(track === null ? { active: false } : {
        active: true, trackKey: track, title: track, artists: ['X'], album: '', durationSec: 100, status: 'Playing', positionSec: 0, atMs: 0,
    });
};

const ask = (system: System, track: Track, kind: Request['kind']) => {
    const index = system.requests.length;
    let finish: (ok: boolean) => void = () => {};
    const download = new Promise<Buffer | null>((resolve) => {
        finish = ok => resolve(ok ? bytesOf(index) : null);
    });
    const request: Request = {
        track,
        kind,
        status: kind === 'bytes' ? 'done' : 'pending',
        accepted: system.current === track,
        sinceCurrent: system.current === track,
        finish: (ok) => { request.status = ok ? 'done' : 'failed'; finish(ok); },
    };
    system.requests.push(request);
    pendingDownloads.set(index, download);
    const artwork = kind === 'bytes'
        ? { bytes: new Uint8Array(bytesOf(index)), mimeType: 'image/jpeg' }
        : { url: `https://example.com/${index}.jpg`, maxSize: 1024 };
    void system.controller.setArtwork(track, artwork);
};

// 控制器下载时按地址里的编号找回挂着的那次下载。
const pendingDownloads = new Map<number, Promise<Buffer | null>>();

const observe = (system: System) => ({
    current: system.current,
    requests: system.requests.map(request => `${request.track}:${request.kind}:${request.status}:${request.accepted ? 'a' : '-'}${request.sinceCurrent ? 's' : '-'}`),
    shown: system.shown,
});

/** 这首变成当前之后交的、控制器收下的最后一张；没有时为 undefined。 */
const latestSinceCurrent = (system: System) => {
    for (let index = system.requests.length - 1; index >= 0; index -= 1) {
        const request = system.requests[index];
        if (request.accepted && request.sinceCurrent) return index;
    }
    return undefined;
};

describe('smtcArtwork model', () => {
    it('explores every order of track pushes, covers and downloads', async () => {
        vi.spyOn(console, 'info').mockImplementation(() => {});
        vi.spyOn(console, 'warn').mockImplementation(() => {});
        const result = await explore<System, ReturnType<typeof observe>>({
            name: 'smtcArtwork',
            setup: () => {
                pendingDownloads.clear();
                const shown: System['shown'] = { enabled: false, title: null, thumbnail: null };
                const binding = {
                    setEnabled: (value: boolean) => { shown.enabled = value; },
                    setPlaybackStatus: () => {},
                    setTimeline: () => {},
                    setMetadata: ({ title, thumbnail }: { title: string; thumbnail: Buffer | null }) => {
                        shown.title = title;
                        shown.thumbnail = indexOf(thumbnail);
                    },
                    dispose: () => {},
                };
                const controller = createSmtcController({
                    createBinding: () => binding,
                    onCommand: () => {},
                    onRegistered: () => {},
                    fetchArtwork: (url: string) => pendingDownloads.get(Number(/\/(\d+)\.jpg$/.exec(url)![1]))!,
                    normalizeArtwork: (bytes: Buffer) => bytes,
                    now: () => 0,
                });
                return { controller, current: null, requests: [], shown };
            },
            actions: (system) => {
                const actions: FormalAction<System>[] = [];
                for (const track of [...TRACKS, null]) {
                    if (track === system.current) continue;
                    actions.push({ label: `push-${track ?? 'off'}`, run: async (s) => { push(s, track); await flush(); } });
                }
                // 页面为当前这首交字节或原址；为另一首交的只会是换歌时晚到的，交原址就够看出控制器理不理（字节和原址走同一道检查）。
                if (system.requests.length < MAX_REQUESTS && system.current !== null) {
                    const current = system.current;
                    const other = TRACKS.find(track => track !== current)!;
                    actions.push({ label: 'bytes-current', run: async (s) => { ask(s, current, 'bytes'); await flush(); } });
                    actions.push({ label: 'url-current', run: async (s) => { ask(s, current, 'url'); await flush(); } });
                    actions.push({ label: 'url-other', run: async (s) => { ask(s, other, 'url'); await flush(); } });
                }
                system.requests.forEach((request, index) => {
                    if (request.status !== 'pending') return;
                    actions.push({ label: `download-${index}`, run: async (s) => { s.requests[index].finish(true); await flush(); } });
                    actions.push({ label: `fail-${index}`, run: async (s) => { s.requests[index].finish(false); await flush(); } });
                });
                return actions;
            },
            observe,
            invariants: {
                '没在放时会话关着，在放时标题是当前这首': (observed) => {
                    if (observed.current === null) return observed.shown.enabled ? '没在放，会话还开着' : null;
                    if (!observed.shown.enabled) return '在放，会话却关着';
                    return observed.shown.title === observed.current ? null : `标题是 ${observed.shown.title}，当前是 ${observed.current}`;
                },
                '显示的缩略图是当前这首的': (observed, system) => {
                    if (observed.current === null || observed.shown.thumbnail === null) return null;
                    const request = system.requests[observed.shown.thumbnail];
                    return request.track === observed.current ? null : `当前是 ${observed.current}，显示的是 ${request.track} 的封面（第 ${observed.shown.thumbnail} 次）`;
                },
            },
            transitions: {
                '同一首放着时不倒退回更早交的封面': (before, _label, after) => {
                    if (before.current === null || before.current !== after.current) return null;
                    if (before.shown.thumbnail === null || after.shown.thumbnail === null) return null;
                    return after.shown.thumbnail >= before.shown.thumbnail ? null : `从第 ${before.shown.thumbnail} 次退回到第 ${after.shown.thumbnail} 次`;
                },
            },
            eventually: {
                '下载都了结后显示最后交的那张': {
                    drive: async (system) => {
                        system.requests.forEach((request) => { if (request.status === 'pending') request.finish(true); });
                        await flush();
                    },
                    holds: (observed, system) => {
                        if (observed.current === null) return null;
                        const latest = latestSinceCurrent(system);
                        if (latest === undefined) return null;
                        const expected = system.requests[latest].status === 'done' ? latest : null;
                        return observed.shown.thumbnail === expected ? null : `应显示第 ${expected} 次交的封面，显示的是 ${observed.shown.thumbnail}`;
                    },
                },
            },
            // 观察值是有限的（当前曲目、至多 3 次交封面各自的状态、显示的那张）：深度 11 以内走到全部 17037 个状态，
            // 深度 12 不再有新状态，所以 exhausted 为真：结论对交封面至多 3 次、其余动作（推曲目等）次数不限的序列都成立。
            maxDepth: 12,
            maxStates: 40000,
        });
        expect(result.exhausted).toBe(true);
    }, 120_000);
});
