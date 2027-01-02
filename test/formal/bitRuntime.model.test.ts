// @vitest-environment jsdom
import { expect, it, vi } from 'vitest';
import { motionValue } from 'framer-motion';
import { createBitRuntime } from '@/components/visualizer/bit/createBitRuntime';
import { DEFAULT_BIT_TUNING } from '@/components/visualizer/bit/types';
import { explore } from './explorer';

// 用真实终端和可手动推进的帧队列检查播放窗口的调度，GPU 和尺寸固定。
const setup = () => {
    const pending = new Map<number, FrameRequestCallback>();
    let serial = 0;
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
        pending.set(++serial, cb);
        return serial;
    });
    vi.stubGlobal('cancelAnimationFrame', (id: number) => pending.delete(id));
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
    const stage = document.createElement('div');
    stage.getBoundingClientRect = () => new DOMRect(0, 0, 320, 180);
    const canvas = document.createElement('canvas');
    canvas.getContext = () => null;
    const zero = motionValue(0);
    const state = { paused: true, disposed: false };
    const runtime = createBitRuntime({
        stage, glCanvas: canvas, spriteCanvas: canvas, seed: 1,
        terminal: { body: document.createElement('div'), clock: document.createElement('span'), progress: document.createElement('span') },
        onFirstFrame: () => undefined,
        getProps: () => ({
            lines: [], currentLineIndex: -1, currentTime: zero, duration: 0,
            paused: state.paused, staticMode: false, isPreviewMode: false, renderScale: 1,
            showText: true, showTranslation: false, monoFontStack: 'monospace', tuning: DEFAULT_BIT_TUNING,
            audioBands: { bass: zero, lowMid: zero, mid: zero, vocal: zero, treble: zero },
        }),
    });
    const step = () => {
        for (const [id, frame] of [...pending]) {
            pending.delete(id);
            frame(id * 40);
        }
    };
    return { state, runtime, pending, step };
};

it('比特播放窗口的帧调度', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
        const result = await explore({
            name: 'bitRuntime',
            maxDepth: 8,
            setup,
            teardown: s => s.runtime.dispose(),
            actions: () => [
                { label: '切换播放', run: s => { s.state.paused = !s.state.paused; s.runtime.wake(); } },
                { label: '唤醒', run: s => s.runtime.wake() },
                { label: '换歌', run: s => s.runtime.setSeed(2) },
                { label: '画帧', run: s => s.step() },
                { label: '销毁', run: s => { s.state.disposed = true; s.runtime.dispose(); } },
            ],
            observe: s => ({ ...s.state, count: s.pending.size }),
            invariants: {
                单帧: o => o.count > 1 ? '重复排帧' : null,
                播放: o => !o.disposed && !o.paused && !o.count ? '播放断帧' : null,
                销毁: o => o.disposed && o.count ? '销毁后仍排帧' : null,
            },
            transitions: {
                唤醒: (_, action, o) => !o.disposed && ['唤醒', '换歌'].includes(action) && !o.count ? '漏补帧' : null,
            },
            eventually: {
                暂停后停帧: {
                    drive: s => { s.step(); },
                    holds: o => o.paused && o.count ? '暂停后仍在续帧' : null,
                },
            },
        });
        expect(result.exhausted).toBe(true);
    } finally {
        vi.unstubAllGlobals();
        warn.mockRestore();
    }
});
