import type { Line } from '../../../types';
import { resolveThemeFontWeight } from '../../../utils/fontStacks';
import type { VisualizerSharedProps } from '../definition';
import { loadPixi } from '../pixi/loadPixi';
import { makePixiContext } from '../pixi/pixiWebGLContext';
import { hashVisualizerSeed } from '../visualizerSeedHash';
import type { ClaudeFmTuning } from './tuning';
import { decorate } from './decorations';
import { display } from './display';
import fontUrl from './fonts/fusion-pixel-10px.fpx?url&inline';
import { Grid } from './grid';
import { drawLyrics, pixelFont, planLyrics, prepareLyrics } from './lyrics';
import { drawScene } from './scenes';

// The scene clock survives song changes. Lyrics and beat accents follow the playback clock.
export type Song = { seed: string | number; lines: Line[] };
const sceneId = (song: Song) => hashVisualizerSeed(String(song.seed)) % 4;

export async function createRuntime(host: HTMLDivElement, song: Song, signal: AbortSignal, read: () => VisualizerSharedProps & ClaudeFmTuning & { transparent: boolean }) {
    const [pixi, bytes] = await Promise.all([loadPixi(), fetch(fontUrl, { signal }).then(response => response.arrayBuffer())]);
    const font = pixelFont(bytes);
    const options = { backgroundAlpha: 0, antialias: false, useBackBuffer: false } as const;
    const context = await makePixiContext(pixi, options, signal);
    const app = new pixi.Application();
    await app.init({ ...context, ...options, preference: 'webgl', autoStart: false, sharedTicker: false });
    const canvas = app.canvas;
    canvas.style.cssText = 'width:100%;height:100%;display:block';
    app.ticker.maxFPS = 30;
    let elapsed = 0;
    let seed = song.seed;
    let scene = sceneId(song);
    let previous = scene;
    let changed = -Infinity;
    let prepared = prepareLyrics(song.lines, font);
    let grid: Grid;
    let back: Grid;
    let view: ReturnType<typeof display> | undefined;
    let plan: ReturnType<typeof planLyrics>;
    let key = '';

    function draw() {
        const props = read();
        const now = Math.max(0, props.currentTime.get());
        if (props.paused || props.staticMode) changed = -Infinity;
        const progress = (performance.now() - changed) / 800;
        let actor = drawScene(grid, scene, elapsed);
        decorate(grid, actor, props.character);
        if (progress < 1) {
            const old = drawScene(back, previous, elapsed);
            decorate(back, old, props.character);
            grid.wipe(back, progress);
            if (progress < 0.5) actor = old;
        }
        if (props.showText !== false && (props.seed ?? 'claudefm') === seed) {
            drawLyrics(grid, plan, now, props.currentLineIndex);
        }
        view?.draw(actor, props.staticMode ? 0 : now * 1.5, !!props.isDaylight, props.transparent, props.character);
    }

    function tick() {
        if (!read().staticMode) elapsed += app.ticker.deltaMS / 1000;
        draw();
    }

    function refresh() {
        const props = read();
        const w = Math.max(1, host.clientWidth);
        const h = Math.max(1, host.clientHeight);
        const weight = resolveThemeFontWeight(props.theme, 500);
        const scale = Math.min(1.35, Math.max(0.65, props.lyricsFontScale ?? 1));
        const cell = Math.max(w / 380, h / 360, Math.min(w, h) * scale / 120);
        const cols = Math.max(1, Math.round(w / cell));
        const rows = Math.max(1, Math.round(h / (2 * cell)));
        const next = [cols, rows, weight].join('/');
        if (w !== app.screen.width || h !== app.screen.height) app.renderer.resize(w, h);
        if (key !== next) {
            view?.destroy();
            grid = new Grid(cols, rows);
            back = new Grid(cols, rows);
            plan = planLyrics(prepared, grid, font.height);
            view = display(pixi, app, grid, weight);
            key = next;
        }
        draw();
        app.render();
        if (props.paused) app.stop();
        else app.start();
    }

    const observer = new ResizeObserver(refresh);
    const destroy = () => {
        observer.disconnect();
        app.stop();
        app.ticker.remove(tick);
        view?.destroy();
        app.destroy({ removeView: true }, { children: true });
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
            const id = sceneId(next);
            if (id !== scene) {
                previous = scene;
                scene = id;
                changed = performance.now();
            }
            prepared = prepareLyrics(next.lines, font);
            plan = planLyrics(prepared, grid, font.height);
            refresh();
        },
        destroy,
    };
}
