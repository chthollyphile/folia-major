// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { motionValue } from 'framer-motion';
import type { AudioBands, Line } from '@/types';
import { createBitRuntime, type BitRuntimeProps } from '@/components/visualizer/bit/createBitRuntime';
import { createBitSpriteLayer, drawBitSprites } from '@/components/visualizer/bit/bitSprites';
import { BIT_PALETTES } from '@/components/visualizer/bit/bitPalette';
import { DEFAULT_BIT_TUNING } from '@/components/visualizer/bit/types';

// test/unit/visualizer/bit/bitRuntime.test.ts
// 比特运行时循环什么时候停、什么时候补画。复发了用的人看不出来（只是后台白占 CPU、GPU，或暂停画面不对），所以钉住：
// 走着时一直续帧；一停下补画一帧暂停态再停；停着时 wake 只推一帧；乱码只在走着时跳；预览补画后连画一段再停。
// WebGL 在 jsdom 里建不出来，运行时退回只画终端；精灵画布给一个记账的假 2D 上下文，数它画了几次。

const line = (startTime: number, endTime: number, fullText: string) => ({ startTime, endTime, fullText, words: [] }) as unknown as Line;

/** 记账的假 2D 上下文：任何方法都是空函数，fillRect 记一次。 */
const fakeContext = (counter: { draws: number }) => new Proxy({}, {
    get: (_, key) => {
        if (key === 'measureText') return () => ({ width: 8 });
        if (key === 'createRadialGradient' || key === 'createLinearGradient') return () => ({ addColorStop: () => undefined });
        if (key === 'fillRect') return () => { counter.draws += 1; };
        return () => undefined;
    },
    set: () => true,
});

describe('比特运行时的循环', () => {
    let queue: Array<{ id: number; cb: FrameRequestCallback }>;
    let nextId: number;
    let now: number;
    let sprites: { draws: number };

    /** 跑掉排着的帧（每帧 16ms）。 */
    const step = (frames = 1) => {
        for (let i = 0; i < frames; i += 1) {
            const pending = queue;
            queue = [];
            now += 16;
            for (const { cb } of pending) cb(now);
        }
    };

    beforeEach(() => {
        queue = [];
        nextId = 1;
        now = 1000;
        sprites = { draws: 0 };
        vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
            const id = nextId++;
            queue.push({ id, cb });
            return id;
        });
        vi.stubGlobal('cancelAnimationFrame', (id: number) => { queue = queue.filter(item => item.id !== id); });
        vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
        vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (this: HTMLCanvasElement, kind: string) {
            return (kind === '2d' && this.dataset.role === 'sprites' ? fakeContext(sprites) : null) as never;
        });
        vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({ width: 320, height: 180 } as DOMRect);
    });

    afterEach(() => {
        vi.unstubAllGlobals();
        vi.restoreAllMocks();
    });

    const mount = (initial: Partial<BitRuntimeProps> = {}, glCanvas: HTMLCanvasElement | null = document.createElement('canvas')) => {
        const zero = motionValue(0);
        const audioBands: AudioBands = { bass: zero, lowMid: zero, mid: zero, vocal: zero, treble: zero };
        let props: BitRuntimeProps = {
            lines: [line(0, 4, '穿过黑墙'), line(5, 9, '城在下面'), line(10, 14, '第三句')],
            currentLineIndex: 0,
            currentTime: motionValue(1),
            duration: 20,
            paused: false,
            staticMode: false,
            showText: true,
            showTranslation: false,
            isPreviewMode: false,
            renderScale: 1,
            monoFontStack: 'monospace',
            tuning: { ...DEFAULT_BIT_TUNING, layout: 'terminal', effect: 'scramble' },
            audioBands,
            ...initial,
        };
        const spriteCanvas = document.createElement('canvas');
        spriteCanvas.dataset.role = 'sprites';
        const terminal = { body: document.createElement('div'), clock: document.createElement('span'), progress: document.createElement('span') };
        const onFirstFrame = vi.fn();
        const runtime = createBitRuntime({
            stage: document.createElement('div'),
            glCanvas,
            spriteCanvas,
            terminal,
            seed: 'test',
            getProps: () => props,
            onFirstFrame,
        });
        const set = (patch: Partial<BitRuntimeProps>) => { props = { ...props, ...patch }; };
        return { runtime, terminal, set, onFirstFrame, get props() { return props; } };
    };

    it('透明或视频底层不建城市，终端和小人仍能画出并报告首帧', () => {
        const app = mount({ paused: true }, null);
        step();
        expect(app.terminal.body.childElementCount).toBeGreaterThan(0);
        expect(sprites.draws).toBeGreaterThan(0);
        expect(HTMLCanvasElement.prototype.getContext).toHaveBeenCalledTimes(1);
        expect(HTMLCanvasElement.prototype.getContext).toHaveBeenCalledWith('2d');
        app.runtime.wake();
        step();
        expect(app.onFirstFrame).toHaveBeenCalledTimes(1);
        app.runtime.dispose();
    });

    it('预览连画的最后一帧也消费刚收到的显示变化', () => {
        const app = mount({ paused: true, isPreviewMode: true });
        step();
        now += 4488 - 16;
        step();
        expect(app.terminal.body.childElementCount).toBeGreaterThan(0);
        app.set({ showText: false });
        app.runtime.wake();
        step();
        expect(queue).toHaveLength(0);
        expect(app.terminal.body.childElementCount).toBe(0);
        app.runtime.dispose();
    });

    it('暂停时关闭小人清掉火花和冰刀轨迹，再开不会连接旧位置', () => {
        const layer = createBitSpriteLayer(1);
        layer.skaters[0].trail.push({ x: 0, y: 0, age: 0 });
        layer.sparks.push({ x: 0, y: 0, vx: 0, vy: 0, life: 1, decay: 1, size: 1 });
        const ctx = fakeContext(sprites) as CanvasRenderingContext2D;
        const frame = { time: 0, dt: 0, moving: false, skaters: false, speed: 1, palette: BIT_PALETTES.green, bloom: 1, monoFontStack: 'mono', hop: null };
        drawBitSprites(ctx, 320, 180, layer, frame);
        expect(layer.sparks).toHaveLength(0);
        drawBitSprites(ctx, 320, 180, layer, { ...frame, moving: true, skaters: true, dt: 0.02 });
        expect(layer.skaters[0].trail).toHaveLength(1);
    });

    it('零尺寸预览等待尺寸恢复，不空转', () => {
        vi.mocked(HTMLElement.prototype.getBoundingClientRect).mockReturnValue({ width: 0, height: 0 } as DOMRect);
        const { runtime } = mount({ paused: true, isPreviewMode: true });
        step(2);
        expect(queue).toHaveLength(0);
        runtime.dispose();
    });

    it('走着时一直续帧，每帧都画', () => {
        const { runtime } = mount();
        step(10);
        expect(queue).toHaveLength(1);
        expect(sprites.draws).toBeGreaterThan(5);
        runtime.dispose();
        expect(queue).toHaveLength(0);
    });

    it('一暂停就补画一帧暂停态，然后循环停下、终端不再变', () => {
        const app = mount();
        step(5);
        app.set({ paused: true });
        const drawsBefore = sprites.draws;
        step(1);
        expect(sprites.draws).toBeGreaterThan(drawsBefore);
        step(3);
        expect(queue).toHaveLength(0);
        const html = app.terminal.body.innerHTML;
        step(5);
        expect(app.terminal.body.innerHTML).toBe(html);
        app.runtime.dispose();
    });

    it.each(['paused', 'staticMode'] as const)('分舱 HUD 进入 %s 后频谱条落到底再停', mode => {
        const app = mount({ tuning: { ...DEFAULT_BIT_TUNING, layout: 'hud' } });
        const loud = motionValue(255);
        app.set({ audioBands: { bass: loud, lowMid: loud, mid: loud, vocal: loud, treble: loud } });
        step(20);
        const heights = () => [...app.terminal.body.querySelectorAll<HTMLElement>('.bit-hud-bar')].map(bar => bar.style.height);
        expect(heights().some(height => parseInt(height, 10) > 50)).toBe(true);
        app.set({ [mode]: true });
        step(200);
        expect(queue).toHaveLength(0);
        expect(new Set(heights())).toEqual(new Set(['6%']));
        app.runtime.dispose();
    });

    it('停着时 wake 只推一帧：拖进度终端跟上，乱码不跳', () => {
        const app = mount({ paused: true });
        step(5);
        expect(queue).toHaveLength(0);
        const html = app.terminal.body.innerHTML;
        app.runtime.wake();
        app.runtime.wake();
        expect(queue).toHaveLength(1);
        step(1);
        expect(queue).toHaveLength(0);
        expect(app.terminal.body.innerHTML).toBe(html);

        app.props.currentTime.set(6);
        app.runtime.wake();
        step(1);
        expect(app.terminal.clock.textContent).toBe('00:06.0');
        app.runtime.dispose();
    });

    it('停着时改了分辨率挡位也重画一帧', () => {
        const app = mount({ paused: true });
        step(5);
        const drawsBefore = sprites.draws;
        app.set({ renderScale: 0.5 });
        app.runtime.wake();
        step(1);
        expect(sprites.draws).toBeGreaterThan(drawsBefore);
        expect(queue).toHaveLength(0);
        app.runtime.dispose();
    });

    it('预览停着时补画后连画一段（给选择器拍小图），之后停下', () => {
        const app = mount({ paused: true, isPreviewMode: true });
        step(30);
        expect(queue).toHaveLength(1);
        // PREVIEW_HOLD_MS 是 4.5 秒
        step(300);
        expect(queue).toHaveLength(0);
        app.runtime.dispose();
    });
});
