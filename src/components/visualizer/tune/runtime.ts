import { BEAT_EFFECT_IDS } from '../../../services/beatFx/beatEffects';
import { getBeatEffectStrength, getBeatFxEvents, getBeatFxHeard, isBeatEffectPlaying, isBeatFxReady } from '../../../services/beatFx/beatFxLive';
import type { Line, Theme } from '../../../types';
import { parseColorChannels } from '../../../utils/colorMix';
import { resolveThemeFontWeight } from '../../../utils/fontStacks';
import type { VisualizerSharedProps } from '../definition';
import { loadPixi } from '../pixi/loadPixi';
import { makePixiContext } from '../pixi/pixiWebGLContext';
import { hashVisualizerSeed } from '../visualizerSeedHash';
import { scenes, type SceneChoice, type TuneTuning } from './tuning';
import { decorate } from './decorations';
import { drawEffects } from './effects';
import { display, type Palette } from './display';
import fontUrl from './fonts/fusion-pixel-10px.fpx?url';
import { Grid } from './grid';
import { keywordTones, type Tones } from './keywords';
import { lyricLayer } from './lyricLayer';
import { clearLyrics, type GlyphFallback, layoutLyrics, pixelFont, planLyrics, prepareLyrics } from './lyrics';
import { createMood, lyricCues, REST } from './mood';
import { createPet, type Doing, type TrickId } from './pet';
import { drawScene } from './scenes';
import { actAt } from './stage';
import { reportShownScene, withdrawShownScene } from './shownScene';
import { perform } from './tricks';

// The scenery redraws at a terminal's pace (SCENE_FPS) and moves in whole cells; the lyric banners are sprites
// that slide on every display frame. The scene clock survives song changes, lyrics follow the playback clock.
export type Song = { seed: string | number; lines: Line[] };
export type RuntimeProps = VisualizerSharedProps & TuneTuning & {
    transparent: boolean;
    /** Rows of pixels at the top kept free for the harmony line; 0 when none is shown. */
    reserveTop: number;
};
const SCENE_FPS = 30;
/** The song picks the scene under 自动; a fixed choice holds across songs. */
export const sceneId = (song: Song, choice: SceneChoice) =>
    choice === 'auto' ? hashVisualizerSeed(String(song.seed)) % scenes.length : scenes.indexOf(choice);

const channels = (color: string, fallback: number[]) => {
    const parsed = parseColorChannels(color);
    return parsed ? [parsed.r / 255, parsed.g / 255, parsed.b / 255] : fallback;
};

/** Paper and ink from the theme; `light` when the paper is bright enough that accents need darkening. */
export function palette(theme: Theme): Palette {
    const paper = channels(theme.backgroundColor, [0.11, 0.11, 0.11]);
    const ink = channels(theme.primaryColor, [0.87, 0.87, 0.87]);
    const luma = 0.2126 * paper[0] + 0.7152 * paper[1] + 0.0722 * paper[2];
    return { paper, ink, light: luma > 0.5 };
}

/**
 * Characters the bitmap subset lacks, drawn by the page's sans-serif at the bitmap's size and cut to whole pixels:
 * rougher than the pixel font, but legible where a box would not be.
 */
export function canvasGlyphs(): GlyphFallback {
    const canvas = document.createElement('canvas');
    canvas.width = 32;
    canvas.height = 32;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    return (char, rows, baseline) => {
        if (!ctx || rows > 32) return null;
        ctx.clearRect(0, 0, 32, 32);
        ctx.font = `${baseline}px sans-serif`;
        ctx.textBaseline = 'alphabetic';
        ctx.fillStyle = '#fff';
        ctx.fillText(char, 0, baseline);
        const width = Math.min(16, Math.max(1, Math.round(ctx.measureText(char).width)));
        const { data } = ctx.getImageData(0, 0, 16, rows);
        const masks = Array.from({ length: rows }, (_, y) => {
            let mask = 0;
            for (let x = 0; x < width; x++) if (data[(y * 16 + x) * 4 + 3] > 110) mask |= 0x8000 >>> x;
            return mask;
        });
        return masks.some(Boolean) ? { width: width + 1, rows: masks } : null;
    };
}


export async function createRuntime(host: HTMLDivElement, song: Song, signal: AbortSignal, read: () => RuntimeProps) {
    const [pixi, bytes] = await Promise.all([loadPixi(), fetch(fontUrl, { signal }).then((response) => {
        if (!response.ok) throw new Error(`Tune: font ${response.status}`);
        return response.arrayBuffer();
    })]);
    const font = pixelFont(bytes, canvasGlyphs());
    const resolution = Math.min(2, window.devicePixelRatio || 1);
    const options = { backgroundAlpha: 0, antialias: false, useBackBuffer: false, powerPreference: 'high-performance', resolution, autoDensity: false } as const;
    const context = await makePixiContext(pixi, options, signal);
    const app = new pixi.Application();
    await app.init({ ...context, ...options, preference: 'webgl', autoStart: false, sharedTicker: false });
    if (app.renderer.name !== 'webgl') {
        // The grid shader is GLSL only: without WebGL the host falls back to plain text.
        app.destroy({ removeView: true });
        throw new Error('Tune requires WebGL');
    }
    const canvas = app.canvas;
    canvas.style.cssText = 'width:100%;height:100%;display:block';
    let elapsed = 0;
    // The character's script clock: it stops while the mood holds a walk for a quiet stretch.
    let walk = 0;
    let holding = false;
    const mood = createMood();
    let cues = lyricCues(song.lines);
    // The little doings between the music's (pet.ts), on the scene's clock, seeded by the song.
    const pet = createPet(hashVisualizerSeed(`${song.seed}:pet`));
    // DEV: `__tuneDebug.trick('umbrella')` plays a doing next, for looking at one without waiting for it;
    // `__tuneDebug.doing()` is the one under way.
    let doingNow: Doing | null = null;
    let petNow = 0;
    const debug = { trick: (id: TrickId) => pet.force(id), doing: () => doingNow };
    if (import.meta.env.DEV) (window as unknown as { __tuneDebug?: typeof debug }).__tuneDebug = debug;
    let since = Infinity;
    let seed = song.seed;
    let current = song;
    let scene = sceneId(song, read().scene);
    let previous = scene;
    let changed = -Infinity;
    const owner = {};
    reportShownScene(owner, scene, read().isPreviewMode === true);
    /** Dissolves into another scene; the same one keeps drawing undisturbed. */
    function pick(next: number) {
        if (next === scene) return;
        previous = scene;
        scene = next;
        changed = performance.now();
        reportShownScene(owner, scene, read().isPreviewMode === true);
    }
    let prepared = prepareLyrics(song.lines, font);
    let grid: Grid;
    let back: Grid;
    let view: ReturnType<typeof display> | undefined;
    let lyrics: ReturnType<typeof lyricLayer> | undefined;
    let plan: ReturnType<typeof planLyrics>;
    let key = '';
    let theme: Theme | undefined;
    let colors: Palette;
    let tones: Tones;
    let keyed = true;

    /**
     * The mood and the little doing for this scene frame: the pose to draw (the doing laid over the mood's), the doing
     * for its props and effects, the beat count and whether walking holds.
     */
    function feel(props: RuntimeProps, now: number, dt: number) {
        const calm = props.theme.animationIntensity === 'calm';
        const { act, left } = actAt(scene, walk);
        const moved = pace(props, now, dt, act);
        // A seek (as the mood takes one): the doing put away, the line under the playhead looked at again.
        if (now < petNow - 0.5 || now > petNow + 3) pet.seek();
        petNow = now;
        const hands = act === 'listen' || act === 'look';
        const index = props.currentLineIndex;
        const sung = index >= 0 && index < current.lines.length ? current.lines[index] : null;
        const trick = pet.step({
            dt: props.paused ? 0 : dt,
            act,
            left,
            standing: moved.kind !== 'sit',
            // The music's own move, where it is drawn: jumping where the figure hops (the free stops, the guitar),
            // waving and pointing where the hands are free.
            busy: moved.pose.air > 0 || ((hands || act === 'guitar') && moved.kind === 'jump')
                || (hands && (moved.kind === 'wave' || moved.pose.arms === 'point')),
            calm,
            still: Boolean(props.staticMode),
            character: props.character,
            line: sung && now >= sung.startTime && now < sung.endTime ? { index, text: sung.fullText } : null,
        });
        doingNow = trick;
        return { ...moved, pose: perform(moved.pose, trick, hands), trick };
    }

    /** The mood alone: the music's and the lyrics' moves. */
    function pace(props: RuntimeProps, now: number, dt: number, act: string) {
        if (props.staticMode) return { pose: REST, beat: 0, hold: false, kind: 'idle' as const };
        // 角色随拍 on: beat_this' list and its strength for the jump (0 keeps the feet down). Off or not ready yet:
        // beats guessed from the bass, jumping at full height. A list emptied by a song change counts as none.
        const playing = isBeatFxReady() && isBeatEffectPlaying(BEAT_EFFECT_IDS.tuneActorBeat);
        const events = playing ? getBeatFxEvents() : null;
        // The idle breath (no analyser reading) sets an empty spectrum.
        const spectrum = props.audioBands.spectrum?.get();
        return mood.step({
            now,
            dt: props.paused ? 0 : dt,
            power: props.audioPower.get(),
            bass: props.audioBands.bass.get(),
            signal: !spectrum || spectrum.length > 0,
            beats: events && events.length > 1 ? events : null,
            heard: playing ? getBeatFxHeard().time ?? now : now,
            lift: playing ? getBeatEffectStrength(BEAT_EFFECT_IDS.tuneActorBeat) : 1,
            calm: props.theme.animationIntensity === 'calm',
        }, cues, act);
    }

    function frame(sceneToo: boolean, dt = 0) {
        const props = read();
        const now = Math.max(0, props.currentTime.get());
        if (props.theme !== theme || props.keywordColors !== keyed) {
            theme = props.theme;
            keyed = props.keywordColors;
            colors = palette(theme);
            tones = keywordTones(theme, current.lines, colors.paper, colors.ink, keyed);
        }
        const showing = props.showText !== false && (props.seed ?? 'tune') === seed;
        const layout = showing ? layoutLyrics(plan, grid.cols, now, props.currentLineIndex) : [];
        if (sceneToo) {
            if (props.paused || props.staticMode) changed = -Infinity;
            const progress = (performance.now() - changed) / 800;
            const felt = feel(props, now, dt);
            holding = felt.hold;
            let actor = drawScene(grid, scene, elapsed, walk, felt.pose, felt.trick);
            decorate(grid, actor, props.character);
            drawEffects(grid, actor, props.character, felt.beat);
            if (progress < 1) {
                // The pose is the new scene's act's: the old scene's character just stands.
                const old = drawScene(back, previous, elapsed, walk, REST);
                decorate(back, old, props.character);
                grid.wipe(back, progress);
                if (progress < 0.5) actor = old;
            }
            // Wide enough that a banner moving until the next scene frame stays on cleared cells.
            clearLyrics(grid, layout, plan.height, 1 + Math.ceil(plan.speed / SCENE_FPS));
            view?.draw(actor, felt.beat, colors, props.transparent, props.character);
        }
        const { width, height } = app.screen;
        lyrics?.draw(layout, plan.height, width / grid.cols, height / grid.rows, tones);
    }

    function tick() {
        const delta = app.ticker.deltaMS / 1000;
        since += delta;
        const due = since >= 1 / SCENE_FPS - 0.004;
        let dt = 0;
        if (due) {
            dt = since === Infinity ? 0 : since;
            if (!read().staticMode) {
                elapsed += dt;
                if (!holding) walk += dt;
            }
            since = 0;
        }
        frame(due, dt);
    }

    function refresh() {
        const props = read();
        pick(sceneId(current, props.scene));
        const w = Math.max(1, host.clientWidth);
        const h = Math.max(1, host.clientHeight);
        const weight = resolveThemeFontWeight(props.theme, 500);
        const scale = Math.min(1.35, Math.max(0.65, props.lyricsFontScale ?? 1));
        const cell = Math.max(w / 380, h / 360, Math.min(w, h) * scale / 120);
        const cols = Math.max(1, Math.round(w / cell));
        const rows = Math.max(1, Math.round(h / (2 * cell)));
        const top = Math.ceil(props.reserveTop / (h / rows));
        const next = [cols, rows, weight, top].join('/');
        const density = Math.min(2, window.devicePixelRatio || 1);
        if (w !== app.screen.width || h !== app.screen.height || density !== app.renderer.resolution) {
            app.renderer.resize(w, h, density);
        }
        if (key !== next) {
            // Build the new set first: if anything throws, the old one stays whole and keeps drawing.
            const nextGrid = new Grid(cols, rows);
            const nextPlan = planLyrics(prepared, nextGrid, font.height, top);
            const nextView = display(pixi, app, nextGrid, weight);
            let nextLyrics: ReturnType<typeof lyricLayer>;
            try {
                nextLyrics = lyricLayer(pixi, nextView.front);
                nextLyrics.setWeight((weight - 500) / 1000);
            } catch (error) {
                nextView.destroy();
                throw error;
            }
            lyrics?.destroy();
            view?.destroy();
            grid = nextGrid;
            back = new Grid(cols, rows);
            plan = nextPlan;
            view = nextView;
            lyrics = nextLyrics;
            key = next;
        }
        frame(true);
        app.render();
        if (props.paused) app.stop();
        else app.start();
    }

    const observer = new ResizeObserver(refresh);
    let destroyed = false;
    const destroy = () => {
        if (destroyed) return;
        destroyed = true;
        withdrawShownScene(owner);
        const hook = window as unknown as { __tuneDebug?: typeof debug };
        if (hook.__tuneDebug === debug) delete hook.__tuneDebug;
        observer.disconnect();
        app.stop();
        app.ticker.remove(tick);
        try {
            lyrics?.destroy();
            view?.destroy();
        } finally {
            // Whatever the layers did, the WebGL context and the canvas go.
            app.destroy({ removeView: true }, { children: true });
        }
    };
    try {
        signal.throwIfAborted();
        app.ticker.add(tick);
        host.appendChild(canvas);
        observer.observe(host);
        refresh();
    } catch (error) {
        destroy();
        throw error;
    }
    return {
        refresh,
        swap(next: Song) {
            seed = next.seed;
            current = next;
            pick(sceneId(next, read().scene));
            prepared = prepareLyrics(next.lines, font);
            cues = lyricCues(next.lines);
            if (theme) tones = keywordTones(theme, next.lines, colors.paper, colors.ink, keyed);
            mood.reset();
            pet.reset(hashVisualizerSeed(`${next.seed}:pet`));
            plan = planLyrics(prepared, grid, font.height, Math.ceil(read().reserveTop / (app.screen.height / grid.rows)));
            refresh();
        },
        destroy,
    };
}
