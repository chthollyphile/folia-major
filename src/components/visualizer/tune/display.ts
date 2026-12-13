import { accents } from './decorations';
import { paintActor } from './actor';
import type * as Pixi from 'pixi.js';
import type { Character } from './tuning';
import type { Grid } from './grid';
import type { Stage } from './stage';

// A single Pixi quad samples the grid and a monospace atlas. Blocks bypass font rasterization.
const vertex = `
in vec2 aPosition;
out vec2 vUV;
void main() {
    vUV = aPosition;
    gl_Position = vec4(aPosition * vec2(2., -2.) + vec2(-1., 1.), 0., 1.);
}`;
const fragment = `
in vec2 vUV;
out vec4 finalColor;
uniform sampler2D uCells;
uniform sampler2D uAtlas;
uniform vec4 uStyle;
uniform vec3 uPaper;
uniform vec3 uInk;
uniform vec3 uAccent;
uniform float uPrism;
uniform float uWeight;

float block(float code, float y) {
    if (code < 253.) return 0.;
    return code > 254. ? 1. : (code > 253. ? step(0.5, y) : 1. - step(0.5, y));
}
void main() {
    vec2 p = vUV * uStyle.xy;
    vec2 local = fract(p);
    vec3 cell = texture(uCells, (floor(p) + 0.5) / uStyle.xy).rgb;
    float code = floor(cell.r * 255. + 0.5);
    float a = cell.g * (code > 252. ? block(code, local.y)
        : texture(uAtlas, vec2((code + local.x) / 128., local.y)).a);
    // Extend or trim just the right edge of each continuous bitmap stroke.
    if (cell.b == 0. && uWeight > 0. && local.x < uWeight && p.x >= 1.) {
        vec3 prev = texture(uCells, (floor(p) + vec2(-0.5, 0.5)) / uStyle.xy).rgb;
        if (prev.b == 0.) a = max(a, prev.g * block(floor(prev.r * 255. + 0.5), local.y));
    } else if (cell.b == 0. && code > 252. && uWeight < 0. && local.x > 1. + uWeight) {
        vec3 next = texture(uCells, (floor(p) + vec2(1.5, 0.5)) / uStyle.xy).rgb;
        a *= next.b == 0. ? block(floor(next.r * 255. + 0.5), local.y) : 0.;
    }
    // Paper and ink are the theme's background and primary colours; accents darken on light paper.
    vec3 accent = mix(uAccent, uAccent * 0.55, uStyle.z);
    if (uPrism > 0.5 && cell.b > 0.) {
        accent = mix(vec3(0.35, 0.88, 1.), vec3(1., 0.53, 0.93), smoothstep(0.56, 1., cell.b));
        accent *= 1. - uStyle.z * 0.45;
    }
    vec3 ink = mix(uInk, accent, min(1., cell.b * 1.2));
    finalColor = mix(vec4(uPaper, 1.) * (1. - uStyle.w), vec4(ink, 1.), a);
}`;

function sheet(width: number, height: number, willReadFrequently = false) {
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d', { willReadFrequently });
    if (!ctx) throw new Error('Canvas 2D unavailable');
    return ctx;
}

export type Palette = { paper: number[]; ink: number[]; light: boolean };

export function display(pixi: typeof Pixi, app: Pixi.Application, grid: Grid, weight: number) {
    const atlas = sheet(128 * 12, 24);
    atlas.font = String(weight) + ' 20px Consolas, monospace';
    atlas.textBaseline = 'middle';
    atlas.textAlign = 'center';
    for (let c = 33; c < 127; c++) atlas.fillText(String.fromCharCode(c), c * 12 + 6, 12, 12);
    const glyphs = new pixi.CanvasSource({ resource: atlas.canvas });
    const cells = new pixi.BufferImageSource({
        resource: grid.data, width: grid.cols, height: grid.rows, format: 'rgba8unorm', scaleMode: 'nearest',
    });
    const style = new Float32Array([grid.cols, grid.rows, 0, 0]);
    const paper = new Float32Array(3);
    const ink = new Float32Array(3);
    const accent = new Float32Array(3);
    const uniforms = new pixi.UniformGroup({
        uPrism: { value: 0, type: 'f32' },
        uPaper: { value: paper, type: 'vec3<f32>' },
        uInk: { value: ink, type: 'vec3<f32>' },
        uAccent: { value: accent, type: 'vec3<f32>' },
        uStyle: { value: style, type: 'vec4<f32>' },
        uWeight: { value: (weight - 500) / 1000, type: 'f32' },
    });
    const geometry = new pixi.Geometry({
        attributes: { aPosition: [0, 0, 1, 0, 1, 1, 0, 1] },
        indexBuffer: [0, 1, 2, 0, 2, 3],
    });
    const shader = new pixi.Shader({
        glProgram: pixi.GlProgram.from({ vertex, fragment, name: 'tune' }),
        resources: { uCells: cells, uAtlas: glyphs, uniforms },
    });
    const mesh = new pixi.Mesh({ geometry, shader });
    // Read back for the outline on light paper: kept on the CPU.
    const ctx = sheet(48, 48, true);
    const texture = new pixi.Texture({ source: new pixi.CanvasSource({ resource: ctx.canvas, scaleMode: 'nearest' }) });
    const sprite = new pixi.Sprite(texture);
    const front = new pixi.Container();
    app.stage.addChild(mesh, sprite, front);
    return {
        /** Lyric sprites go here, above the scenery and the actor. */
        front,
        /** Uploads the grid and repaints the actor: once per scene frame. */
        draw(s: Stage, beat: number, colors: Palette, transparent: boolean, character: Character) {
            style[2] = Number(colors.light);
            style[3] = Number(transparent);
            paper.set(colors.paper);
            ink.set(colors.ink);
            uniforms.uniforms.uPrism = Number(character === 'gemini');
            accent.set(accents[character]);
            uniforms.update();
            cells.update();
            const rim = colors.light ? `rgb(${colors.ink.map(c => Math.round(c * 255)).join(' ')} / 0.4)` : undefined;
            const anchor = paintActor(ctx, s, beat, character, rim);
            texture.source.update();
            const { width, height } = app.screen;
            sprite.scale.set(Math.min(width, height) / 115);
            sprite.anchor.set(0.5, anchor / 48);
            sprite.position.set(Math.round(s.x * width / grid.cols), Math.round(s.y * height / grid.rows));
        },
        destroy() {
            if (mesh.destroyed) return;
            front.destroy({ children: true });
            sprite.destroy();
            texture.destroy(true);
            mesh.destroy();
            geometry.destroy(true);
            shader.destroy();
            cells.destroy();
            glyphs.destroy();
        },
    };
}
