import type { MotionValue } from 'framer-motion';
import type { AudioBands, Line, LyricRenderScale } from '../../../types';
import { BEAT_EFFECT_IDS } from '../../../services/beatFx/beatEffects';
import { beatFxFor } from '../preview/beatFxFor';
import { bitJumpAt, createBitBassJump } from './bitJump';
import { resolveLyricPixelRatio } from '../../../utils/lyricRenderQuality';
import { createBitCity, stepBitCity, type BitCity } from './bitCity';
import { BIT_PALETTES } from './bitPalette';
import { BitRenderer } from './bitRenderer';
import { createBitSpriteLayer, drawBitSprites, type BitSpriteLayer } from './bitSprites';
import { BitTerminal, type BitTerminalElements } from './bitTerminal';
import { BIT_SKATE_THRESHOLD, type BitTuning } from './types';

// src/components/visualizer/bit/createBitRuntime.ts
// 比特的运行时：一条 requestAnimationFrame 循环推三层——WebGL 城市（BitRenderer）、2D 像素精灵、DOM 终端。
// 每帧的时间只在这里读 currentTime，不进 React state；React 外壳只在 props 变了时把新值放进 getProps 读到的 ref。
// 场景时间只在播放（不暂停、不是静态模式）时往前走；不走的帧不重画 WebGL 和精灵（画布保留上一帧），只更新终端。
// 不走、也没有要补画的东西时循环停下（宿主约定暂停就静止）；props 变了、拖进度、尺寸变了、换种子时 wake() 再推一帧。
// 终端按时间约每秒更新 30 次，乱码和频谱条的快慢不跟屏幕刷新率走。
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
    /** 预览：停着时也连画几秒，给选择器拍小图。 */
    isPreviewMode: boolean;
    /** 「动画与性能」里的歌词画布分辨率挡位（预览固定 1）。 */
    renderScale: LyricRenderScale;
    monoFontStack: string;
    tuning: BitTuning;
    audioBands: AudioBands;
}

export interface BitRuntimeOptions {
    stage: HTMLElement;
    glCanvas: HTMLCanvasElement | null;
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
    /** 循环停着时再推一帧：props 变了、拖了进度。 */
    wake: () => void;
    dispose: () => void;
}

/** 终端两次更新之间至少隔这么久（约 30 次每秒）。 */
const TERMINAL_INTERVAL_MS = 1000 / 30;
/**
 * 预览里补画之后再连画这么久：选择器把 WebGL 画布拷成小图，只有画的那一帧读得到内容（frozenPicture.ts，
 * 最多等 4 秒）。常驻的预览（歌词样式窗口）停着时过了这段就不再画。
 */
const PREVIEW_HOLD_MS = 4500;

export const createBitRuntime = (options: BitRuntimeOptions): BitRuntime => {
    const { stage, glCanvas, spriteCanvas, getProps } = options;
    const terminal = new BitTerminal(options.terminal);
    const spriteCtx = spriteCanvas.getContext('2d');

    let city: BitCity = createBitCity(options.seed);
    let sprites: BitSpriteLayer = createBitSpriteLayer(options.seed);
    let bassJump = createBitBassJump();
    let renderer: BitRenderer | null = null;
    let disposed = false;
    let firstFrameSent = false;
    let rafId = 0;
    let lastTs: number | null = null;
    let sceneTime = 0;
    let lastTerminalTs: number | null = null;
    /** 乱码跳动用的计数：只在场景走着时往前走，暂停和静态模式下终端不再改 DOM。 */
    let scrambleTick = 0;
    /** 预览里连画到这个时刻（PREVIEW_HOLD_MS）。 */
    let previewHoldUntil = 0;
    /** 终端还在收尾（暂停后频谱条往下落）：落到底前接着推帧。 */
    let terminalSettling = false;
    /** 刚被 wake 叫醒：这一帧终端一定更新（拖进度要跟上）。 */
    let woken = true;
    let cssW = 0;
    let cssH = 0;
    let pixelW = 0;
    let pixelH = 0;
    /** 尺寸、种子、渲染器变了：下一帧即使没在走也要重画。 */
    let dirty = true;
    let still: boolean | null = null;
    /** 上一帧画的 tuning：变了（换色、调滑杆）暂停时也重画一帧。 */
    let drawnTuning: BitTuning | null = null;
    /** 上一帧是不是在走、用的分辨率挡位：一停下就补画一帧暂停态（小人站定、冒 Zzz），停着时改挡位也重画。 */
    let drawnMoving: boolean | null = null;
    let drawnScale: number | null = null;

    const reportFirstFrame = () => {
        if (firstFrameSent) return;
        firstFrameSent = true;
        options.onFirstFrame();
    };

    const attachRenderer = () => {
        if (!glCanvas || renderer || disposed) return;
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
        wake();
    };

    const handleContextLost = (event: Event) => {
        if (!glCanvas || !renderer) return;
        event.preventDefault();
        renderer.dispose();
        glCanvas.style.visibility = 'hidden';
        renderer = null;
    };
    const handleContextRestored = () => attachRenderer();
    glCanvas?.addEventListener('webglcontextlost', handleContextLost);
    glCanvas?.addEventListener('webglcontextrestored', handleContextRestored);

    const observer = new ResizeObserver(entries => {
        const box = entries.at(-1)?.contentRect;
        if (!box) return;
        if (box.width !== cssW || box.height !== cssH) {
            cssW = box.width;
            cssH = box.height;
            dirty = true;
            wake();
        }
    });
    observer.observe(stage);
    const initial = stage.getBoundingClientRect();
    cssW = initial.width;
    cssH = initial.height;

    attachRenderer();

    // 函数声明（会提升）：attachRenderer 在循环定义之前就要叫醒它
    function frame(ts: number) {
        rafId = 0;
        if (disposed) return;
        const props = getProps();
        if (cssW <= 0 || cssH <= 0) {
            lastTs = null;
            return;
        }
        const dt = lastTs === null ? 0 : Math.max(0, Math.min(0.1, (ts - lastTs) / 1000));
        lastTs = ts;
        const { tuning } = props;
        const palette = BIT_PALETTES[tuning.phosphor];
        const moving = !props.paused && !props.staticMode;
        if (moving) sceneTime += dt;
        // 刚停下：这一帧终端也要更新，频谱条才开始往下落（不然循环先停了）
        if (moving !== drawnMoving) woken = true;
        if (tuning !== drawnTuning || moving !== drawnMoving || props.renderScale !== drawnScale) {
            drawnTuning = tuning;
            drawnMoving = moving;
            drawnScale = props.renderScale;
            dirty = true;
        }

        if (dirty && props.isPreviewMode) previewHoldUntil = ts + PREVIEW_HOLD_MS;
        const previewHold = props.isPreviewMode && ts < previewHoldUntil;
        if (moving || dirty || previewHold) {
            const dpr = resolveLyricPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5), props.renderScale);
            const w = Math.max(2, Math.round(cssW * dpr));
            const h = Math.max(2, Math.round(cssH * dpr));
            if (w !== pixelW || h !== pixelH) {
                pixelW = w;
                pixelH = h;
                spriteCanvas.width = w;
                spriteCanvas.height = h;
            }
            if (renderer) {
                stepBitCity(city, moving ? dt : 0, sceneTime, moving, tuning.speed);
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
            }
            if (spriteCtx) {
                let hop = null;
                if (moving && tuning.skaters && tuning.speed > BIT_SKATE_THRESHOLD) {
                    const id = BEAT_EFFECT_IDS.bitSkaterJump;
                    const fx = beatFxFor(props.currentTime, id);
                    const enabled = fx.isBeatEffectPlaying(id);
                    const strength = enabled ? fx.getBeatEffectStrength(id) : 1;
                    const events = enabled && fx.isBeatFxReady() ? fx.getBeatFxEvents() : null;
                    const now = props.currentTime.get();
                    if (events && events.length > 1) {
                        hop = bitJumpAt(events, fx.getBeatFxHeard().time ?? now, strength);
                    } else if (strength > 0) {
                        hop = bassJump(now, props.audioBands.bass.get(), strength);
                    }
                }
                drawBitSprites(spriteCtx, w, h, sprites, {
                    time: sceneTime,
                    dt: moving ? dt : 0,
                    moving,
                    speed: tuning.speed,
                    skaters: tuning.skaters,
                    hop,
                    palette,
                    bloom: tuning.bloom,
                    monoFontStack: props.monoFontStack,
                });
            }
            dirty = false;
            reportFirstFrame();
        }

        // 终端约每秒 30 次；被叫醒的那帧一定更新（拖进度要跟上）。乱码计数每次走 2，和原来隔帧取帧号一样快
        if (woken || lastTerminalTs === null || ts - lastTerminalTs >= TERMINAL_INTERVAL_MS - 1) {
            woken = false;
            lastTerminalTs = ts;
            if (moving) scrambleTick += 2;
            terminalSettling = terminal.update({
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
        if (moving || previewHold || terminalSettling) {
            schedule(false);
        } else {
            // 停下：下次叫醒时 dt 从 0 算，场景不跳
            lastTs = null;
        }
    }
    function wake() {
        schedule(true);
    }
    function schedule(forceTerminal: boolean) {
        if (disposed || cssW <= 0 || cssH <= 0) return;
        if (rafId) {
            if (forceTerminal && !drawnMoving) woken = true;
            return;
        }
        woken = forceTerminal;
        rafId = window.requestAnimationFrame(frame);
    }
    wake();

    return {
        setSeed: seed => {
            city = createBitCity(seed);
            sprites = createBitSpriteLayer(seed);
            bassJump = createBitBassJump();
            dirty = true;
            wake();
        },
        wake,
        dispose: () => {
            disposed = true;
            if (rafId) window.cancelAnimationFrame(rafId);
            observer.disconnect();
            glCanvas?.removeEventListener('webglcontextlost', handleContextLost);
            glCanvas?.removeEventListener('webglcontextrestored', handleContextRestored);
            renderer?.release();
            renderer = null;
        },
    };
};
