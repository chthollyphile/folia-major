import type { MotionValue } from 'framer-motion';
import type { AudioBands, Line } from '../../../types';
import { createBitCity, stepBitCity, type BitCity } from './bitCity';
import { BIT_PALETTES } from './bitPalette';
import { BitRenderer } from './bitRenderer';
import { createBitSpriteLayer, drawBitSprites, type BitSpriteLayer } from './bitSprites';
import { BitTerminal, type BitTerminalElements } from './bitTerminal';
import type { BitTuning } from './types';

// src/components/visualizer/bit/createBitRuntime.ts
// 比特的运行时：一条 requestAnimationFrame 循环推三层——WebGL 城市（BitRenderer）、2D 像素精灵、DOM 终端。
// 每帧的时间只在这里读 currentTime，不进 React state；React 外壳只在 props 变了时把新值放进 getProps 读到的 ref。
// 场景时间只在播放（不暂停、不是静态模式）时往前走；不走的帧不重画 WebGL 和精灵（画布保留上一帧），只更新终端。
// 建不出 WebGL2 时只画终端；上下文丢了就丢掉渲染器，恢复后重建。

export interface BitRuntimeProps {
    lines: Line[];
    currentLineIndex: number;
    currentTime: MotionValue<number>;
    duration: number;
    paused: boolean;
    staticMode: boolean;
    showText: boolean;
    showTranslation: boolean;
    /** 选择器小图：分辨率压到 1 倍。 */
    isPreviewMode: boolean;
    monoFontStack: string;
    tuning: BitTuning;
    audioBands: AudioBands;
}

export interface BitRuntimeOptions {
    stage: HTMLElement;
    glCanvas: HTMLCanvasElement;
    spriteCanvas: HTMLCanvasElement;
    terminal: BitTerminalElements;
    seed: string | number;
    getProps: () => BitRuntimeProps;
    /** 第一帧画好（或 WebGL 建不出来、改成只画终端）时调一次。 */
    onFirstFrame: () => void;
}

export interface BitRuntime {
    /** 换歌：按新种子重建城市和精灵。 */
    setSeed: (seed: string | number) => void;
    dispose: () => void;
}

export const createBitRuntime = (options: BitRuntimeOptions): BitRuntime => {
    const { stage, glCanvas, spriteCanvas, getProps } = options;
    const terminal = new BitTerminal(options.terminal);
    const spriteCtx = spriteCanvas.getContext('2d');

    let city: BitCity = createBitCity(options.seed);
    let sprites: BitSpriteLayer = createBitSpriteLayer(options.seed);
    let renderer: BitRenderer | null = null;
    let disposed = false;
    let firstFrameSent = false;
    let rafId = 0;
    let lastTs: number | null = null;
    let sceneTime = 0;
    let tick = 0;
    /** 乱码跳动用的计数：静态模式下不走，终端不再每秒改几十次 DOM。 */
    let scrambleTick = 0;
    let cssW = 0;
    let cssH = 0;
    let pixelW = 0;
    let pixelH = 0;
    /** 尺寸、种子、渲染器变了：下一帧即使没在走也要重画。 */
    let dirty = true;
    let still: boolean | null = null;
    /** 上一帧画的 tuning：变了（换色、调滑杆）暂停时也重画一帧。 */
    let drawnTuning: BitTuning | null = null;

    const reportFirstFrame = () => {
        if (firstFrameSent) return;
        firstFrameSent = true;
        options.onFirstFrame();
    };

    const attachRenderer = () => {
        if (renderer || disposed) return;
        try {
            renderer = new BitRenderer(glCanvas, getProps().monoFontStack);
            glCanvas.style.visibility = 'visible';
        } catch (error) {
            console.warn('[bit] WebGL2 scene unavailable, drawing the terminal only', error);
            renderer = null;
            glCanvas.style.visibility = 'hidden';
            reportFirstFrame();
        }
        pixelW = 0;
        dirty = true;
    };

    const handleContextLost = (event: Event) => {
        event.preventDefault();
        renderer?.dispose();
        renderer = null;
    };
    const handleContextRestored = () => attachRenderer();
    glCanvas.addEventListener('webglcontextlost', handleContextLost);
    glCanvas.addEventListener('webglcontextrestored', handleContextRestored);

    const observer = new ResizeObserver(entries => {
        const box = entries.at(-1)?.contentRect;
        if (!box) return;
        if (box.width !== cssW || box.height !== cssH) {
            cssW = box.width;
            cssH = box.height;
            dirty = true;
        }
    });
    observer.observe(stage);
    const initial = stage.getBoundingClientRect();
    cssW = initial.width;
    cssH = initial.height;

    attachRenderer();

    const frame = (ts: number) => {
        rafId = 0;
        if (disposed) return;
        const props = getProps();
        const dt = lastTs === null ? 0 : Math.max(0, Math.min(0.1, (ts - lastTs) / 1000));
        lastTs = ts;
        tick += 1;
        const { tuning } = props;
        const palette = BIT_PALETTES[tuning.phosphor];
        const moving = !props.paused && !props.staticMode;
        if (moving) sceneTime += dt;
        if (tuning !== drawnTuning) {
            drawnTuning = tuning;
            dirty = true;
        }

        // 预览里静止时也每帧重画：选择器把 WebGL 画布拷成小图，只有画的那一帧读得到内容（frozenPicture.ts）。
        // 预览舞台拍完就拆掉，这点开销只在拍图的一两秒里。
        if (cssW > 0 && cssH > 0 && (moving || dirty || props.isPreviewMode)) {
            const dpr = props.isPreviewMode ? 1 : Math.min(window.devicePixelRatio || 1, 1.5);
            const w = Math.max(2, Math.round(cssW * dpr));
            const h = Math.max(2, Math.round(cssH * dpr));
            if (w !== pixelW || h !== pixelH) {
                pixelW = w;
                pixelH = h;
                spriteCanvas.width = w;
                spriteCanvas.height = h;
            }
            stepBitCity(city, moving ? dt : 0, sceneTime, moving, tuning.speed);
            if (renderer) {
                renderer.resize(w, h);
                renderer.draw({
                    city,
                    palette,
                    time: sceneTime,
                    speed: moving ? Math.min(1, tuning.speed) : 0,
                    beat: moving ? Math.sin(sceneTime * 6.7) * 0.5 + 0.5 : 0.2,
                    bloomStrength: tuning.bloom,
                    circuitStrength: tuning.circuit,
                });
                reportFirstFrame();
            }
            if (spriteCtx) {
                drawBitSprites(spriteCtx, w, h, sprites, {
                    time: sceneTime,
                    dt: moving ? dt : 0,
                    moving,
                    speed: tuning.speed,
                    skaters: tuning.skaters,
                    palette,
                    bloom: tuning.bloom,
                    monoFontStack: props.monoFontStack,
                });
            }
            dirty = false;
        }

        // 终端隔帧更新：乱码每秒跳 30 次足够，暂停时拖进度也跟得上
        if (tick % 2 === 0 || tick === 1) {
            if (!props.staticMode) scrambleTick = tick;
            terminal.update({
                lines: props.lines,
                currentLineIndex: props.currentLineIndex,
                time: props.currentTime.get(),
                duration: props.duration,
                tick: scrambleTick,
                showText: props.showText,
                showTranslation: props.showTranslation,
                layout: tuning.layout,
                effect: tuning.effect,
                transitions: tuning.transitions,
                moving,
                audioBands: props.audioBands,
                staticMode: props.staticMode,
            });
        }
        if (still !== !moving) {
            still = !moving;
            stage.classList.toggle('is-still', still);
        }
        rafId = window.requestAnimationFrame(frame);
    };
    rafId = window.requestAnimationFrame(frame);

    return {
        setSeed: seed => {
            city = createBitCity(seed);
            sprites = createBitSpriteLayer(seed);
            dirty = true;
        },
        dispose: () => {
            disposed = true;
            if (rafId) window.cancelAnimationFrame(rafId);
            observer.disconnect();
            glCanvas.removeEventListener('webglcontextlost', handleContextLost);
            glCanvas.removeEventListener('webglcontextrestored', handleContextRestored);
            renderer?.release();
            renderer = null;
        },
    };
};
