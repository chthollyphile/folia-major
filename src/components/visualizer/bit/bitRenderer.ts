import {
    BIT_BLUR_FS,
    BIT_BRIGHT_FS,
    BIT_BUILDING_FS,
    BIT_BUILDING_VS,
    BIT_COMPOSITE_FS,
    BIT_GROUND_FS,
    BIT_GROUND_VS,
    BIT_ORB_FS,
    BIT_ORB_VS,
    BIT_SKY_FS,
    BIT_SKY_VS,
} from './bitShaders';
import {
    BIT_CUBE_VERTEX_COUNT,
    createBitFbo,
    createBitGeometry,
    createBitGlyphAtlas,
    createBitProgram,
    deleteBitFbo,
    getBitUniforms,
    makeBitProjection,
    type BitFbo,
    type BitGeometry,
} from './bitGl';
import { BIT_CAM_FOV, BIT_CAM_VP_X, BIT_CAM_VP_Y, type BitCity } from './bitCity';
import type { BitPalette } from './bitPalette';

// src/components/visualizer/bit/bitRenderer.ts
// 比特「码城」的 WebGL2 渲染器，一帧五步：
// 1. 平面倒影：天空、楼、光团按 y 镜像画进 1/4 分辨率缓冲，再各向异性模糊成粗糙黑曜石的反光；
// 2. 主场景：天空（含字符流星雨）→ 楼（字符雨、棱线）→ 地面（PCB 电路、倒影），写深度；
// 3. 泛光：提亮部、两轮可分离高斯；
// 4. ACES 合成到屏幕；
// 5. 像素光团画在合成之后（不进色调映射和泛光，保持原型 2D 光团的颜色），读主场景深度被楼挡住。
// 上下文丢失时由运行时丢掉这个渲染器、等恢复后重建。

const SKY_UNIFORMS = ['uTime', 'uMirror', 'uSkyTop', 'uSkyHor', 'uAccent', 'uScreenGlowPos', 'uAtlas', 'uAspect', 'uHot'] as const;
const ORB_UNIFORMS = ['uProj', 'uCenter', 'uSize', 'uTime', 'uPhase', 'uSpeed', 'uDepth', 'uUseDepth', 'uAccent', 'uHot'] as const;
const BUILDING_UNIFORMS = ['uProj', 'uCamY', 'uMirror', 'uBoxCenter', 'uBoxSize', 'uRiseOffset', 'uAtlas', 'uTime', 'uSeed', 'uGlyphScale', 'uDensity', 'uEmerging', 'uBeat', 'uAccent', 'uHot', 'uSkyHor'] as const;
const GROUND_UNIFORMS = ['uProj', 'uCamY', 'uReflTex', 'uRes', 'uTime', 'uCamXZ', 'uWaveStrength', 'uAccent', 'uHot', 'uSkyHor', 'uWaterTint', 'uScreenBase'] as const;

// 原型里终端屏的光晕中心和底边（终端铺满整个画面后固定在画面中心 / 底边下方一点）。
const SCREEN_GLOW_POS: [number, number] = [0.5, 0.5];
const SCREEN_BASE_POS: [number, number] = [0.5, -0.015];

// 在楼群里互相追逐的像素光团：同一条路径上的几颗按时间差跟着走；路径在屏幕坐标（左上为原点）加视空间深度里，
// 每帧换算到视空间，所以任何宽高比下布局都一样；深度来回摆，光团会从楼前、楼后穿过。
const ORB_PATHS = [
    { sx: 0.8, sy: 0.33, ax: 0.13, ay: 0.07, z: -150, dz: 55, f: 0.35, ph: 0.4 },
    { sx: 0.66, sy: 0.4, ax: 0.1, ay: 0.05, z: -175, dz: 60, f: 0.28, ph: 2.2 },
    { sx: 0.9, sy: 0.24, ax: 0.07, ay: 0.08, z: -200, dz: 45, f: 0.42, ph: 4.1 },
];
const ORBS = [
    { path: 0, lag: 0.0, r: 3.4 }, { path: 0, lag: 0.9, r: 2.6 }, { path: 0, lag: 1.8, r: 2.1 },
    { path: 1, lag: 0.0, r: 3.0 }, { path: 1, lag: 1.1, r: 2.3 },
    { path: 2, lag: 0.0, r: 4.0 }, { path: 2, lag: 0.8, r: 2.8 },
];

export interface BitFrameInput {
    city: BitCity;
    palette: BitPalette;
    /** 场景时间（秒）：暂停时不走，所有动画跟着停。 */
    time: number;
    /** 0..1 巡航速度：光团的像素尾迹长短，停下时尾迹收起。 */
    speed: number;
    /** 0..1 节拍感，楼面字符随它略微提亮。 */
    beat: number;
    bloomStrength: number;
    circuitStrength: number;
}

const easeInOutSine = (t: number) => -(Math.cos(Math.PI * Math.max(0, Math.min(1, t))) - 1) * 0.5;

export class BitRenderer {
    readonly gl: WebGL2RenderingContext;
    private readonly geometry: BitGeometry;
    private readonly atlas: WebGLTexture;
    private readonly programs: WebGLProgram[];
    private readonly sky: { program: WebGLProgram; u: Record<(typeof SKY_UNIFORMS)[number], WebGLUniformLocation | null> };
    private readonly building: { program: WebGLProgram; u: Record<(typeof BUILDING_UNIFORMS)[number], WebGLUniformLocation | null> };
    private readonly ground: { program: WebGLProgram; u: Record<(typeof GROUND_UNIFORMS)[number], WebGLUniformLocation | null> };
    private readonly orb: { program: WebGLProgram; u: Record<(typeof ORB_UNIFORMS)[number], WebGLUniformLocation | null> };
    private readonly bright: { program: WebGLProgram; uTex: WebGLUniformLocation | null };
    private readonly blur: { program: WebGLProgram; uTex: WebGLUniformLocation | null; uDir: WebGLUniformLocation | null };
    private readonly composite: { program: WebGLProgram; u: Record<'uScene' | 'uBloom' | 'uBloomStrength' | 'uTime', WebGLUniformLocation | null> };
    private refl: BitFbo | null = null;
    private reflBlur: BitFbo | null = null;
    private scene: BitFbo | null = null;
    private bloomA: BitFbo | null = null;
    private bloomB: BitFbo | null = null;
    private w = 0;
    private h = 0;

    /** 建不出 WebGL2 上下文时抛错，由调用方退回只画终端。 */
    constructor(readonly canvas: HTMLCanvasElement, glyphFontStack: string) {
        const gl = canvas.getContext('webgl2', { antialias: false, alpha: false, depth: false, powerPreference: 'high-performance' });
        if (!gl) throw new Error('bit: WebGL2 unavailable');
        this.gl = gl;
        try {
            this.geometry = createBitGeometry(gl);
            this.atlas = createBitGlyphAtlas(gl, glyphFontStack);
            const skyProgram = createBitProgram(gl, BIT_SKY_VS, BIT_SKY_FS);
            const buildingProgram = createBitProgram(gl, BIT_BUILDING_VS, BIT_BUILDING_FS);
            const groundProgram = createBitProgram(gl, BIT_GROUND_VS, BIT_GROUND_FS);
            const brightProgram = createBitProgram(gl, BIT_SKY_VS, BIT_BRIGHT_FS);
            const blurProgram = createBitProgram(gl, BIT_SKY_VS, BIT_BLUR_FS);
            const compositeProgram = createBitProgram(gl, BIT_SKY_VS, BIT_COMPOSITE_FS);
            const orbProgram = createBitProgram(gl, BIT_ORB_VS, BIT_ORB_FS);
            this.programs = [skyProgram, buildingProgram, groundProgram, brightProgram, blurProgram, compositeProgram, orbProgram];
            this.sky = { program: skyProgram, u: getBitUniforms(gl, skyProgram, SKY_UNIFORMS) };
            this.building = { program: buildingProgram, u: getBitUniforms(gl, buildingProgram, BUILDING_UNIFORMS) };
            this.ground = { program: groundProgram, u: getBitUniforms(gl, groundProgram, GROUND_UNIFORMS) };
            this.orb = { program: orbProgram, u: getBitUniforms(gl, orbProgram, ORB_UNIFORMS) };
            this.bright = { program: brightProgram, uTex: gl.getUniformLocation(brightProgram, 'uTex') };
            this.blur = { program: blurProgram, uTex: gl.getUniformLocation(blurProgram, 'uTex'), uDir: gl.getUniformLocation(blurProgram, 'uDir') };
            this.composite = { program: compositeProgram, u: getBitUniforms(gl, compositeProgram, ['uScene', 'uBloom', 'uBloomStrength', 'uTime'] as const) };
        } catch (error) {
            // 初始化失败时还没有完整的资源表，释放整个专用上下文。
            if (!gl.isContextLost()) gl.getExtension('WEBGL_lose_context')?.loseContext();
            throw error;
        }
    }

    /** 画布像素尺寸变了才重建离屏缓冲：倒影 26%、泛光 35% 分辨率。 */
    resize(w: number, h: number) {
        if (w === this.w && h === this.h) return;
        const { gl } = this;
        this.canvas.width = w;
        this.canvas.height = h;
        this.w = w;
        this.h = h;
        this.releaseTargets();
        const rw = Math.max(2, Math.round(w * 0.26));
        const rh = Math.max(2, Math.round(h * 0.26));
        const bw = Math.max(2, Math.round(w * 0.35));
        const bh = Math.max(2, Math.round(h * 0.35));
        this.refl = createBitFbo(gl, rw, rh, true);
        this.reflBlur = createBitFbo(gl, rw, rh, false);
        this.scene = createBitFbo(gl, w, h, true);
        this.bloomA = createBitFbo(gl, bw, bh, false);
        this.bloomB = createBitFbo(gl, bw, bh, false);
    }

    draw(input: BitFrameInput) {
        const { gl, refl, reflBlur, scene, bloomA, bloomB } = this;
        if (!refl || !reflBlur || !scene || !bloomA || !bloomB || gl.isContextLost()) return;
        const aspect = this.w / this.h;
        const proj = makeBitProjection(aspect, BIT_CAM_FOV, 0.6, 340.0, BIT_CAM_VP_X, BIT_CAM_VP_Y);

        // 1. 平面倒影 + 粗糙石面的各向异性模糊（竖向拉长、横向轻散）
        gl.bindFramebuffer(gl.FRAMEBUFFER, refl.fbo);
        gl.viewport(0, 0, refl.w, refl.h);
        gl.clearColor(0, 0, 0, 1);
        gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
        this.drawSky(input, -1);
        this.drawBuildings(input, proj, -1);
        this.drawOrbs(input, proj, aspect, -1, false);

        gl.disable(gl.DEPTH_TEST);
        gl.bindVertexArray(this.geometry.quadVao);
        gl.useProgram(this.blur.program);
        gl.activeTexture(gl.TEXTURE0);
        gl.uniform1i(this.blur.uTex, 0);
        for (let pass = 0; pass < 2; pass += 1) {
            const hStep = pass === 0 ? 1.2 : 2.0;
            const vStep = pass === 0 ? 2.6 : 4.2;
            gl.bindFramebuffer(gl.FRAMEBUFFER, reflBlur.fbo);
            gl.bindTexture(gl.TEXTURE_2D, refl.tex);
            gl.uniform2f(this.blur.uDir, hStep / refl.w, 0.0);
            gl.drawArrays(gl.TRIANGLES, 0, 6);
            gl.bindFramebuffer(gl.FRAMEBUFFER, refl.fbo);
            gl.bindTexture(gl.TEXTURE_2D, reflBlur.tex);
            gl.uniform2f(this.blur.uDir, 0.0, vStep / refl.h);
            gl.drawArrays(gl.TRIANGLES, 0, 6);
        }

        // 2. 主场景
        gl.bindFramebuffer(gl.FRAMEBUFFER, scene.fbo);
        gl.viewport(0, 0, this.w, this.h);
        gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
        this.drawSky(input, 1);
        this.drawBuildings(input, proj, 1);
        this.drawGround(input, proj, refl);

        // 3. 泛光
        gl.disable(gl.DEPTH_TEST);
        gl.bindVertexArray(this.geometry.quadVao);
        gl.bindFramebuffer(gl.FRAMEBUFFER, bloomA.fbo);
        gl.viewport(0, 0, bloomA.w, bloomA.h);
        gl.useProgram(this.bright.program);
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, scene.tex);
        gl.uniform1i(this.bright.uTex, 0);
        gl.drawArrays(gl.TRIANGLES, 0, 6);
        gl.useProgram(this.blur.program);
        gl.uniform1i(this.blur.uTex, 0);
        for (let pass = 0; pass < 2; pass += 1) {
            const stepScale = pass === 0 ? 1.0 : 2.1;
            gl.bindFramebuffer(gl.FRAMEBUFFER, bloomB.fbo);
            gl.bindTexture(gl.TEXTURE_2D, bloomA.tex);
            gl.uniform2f(this.blur.uDir, stepScale / bloomA.w, 0.0);
            gl.drawArrays(gl.TRIANGLES, 0, 6);
            gl.bindFramebuffer(gl.FRAMEBUFFER, bloomA.fbo);
            gl.bindTexture(gl.TEXTURE_2D, bloomB.tex);
            gl.uniform2f(this.blur.uDir, 0.0, stepScale / bloomA.h);
            gl.drawArrays(gl.TRIANGLES, 0, 6);
        }

        // 4. ACES 合成到屏幕
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        gl.viewport(0, 0, this.w, this.h);
        gl.useProgram(this.composite.program);
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, scene.tex);
        gl.uniform1i(this.composite.u.uScene, 0);
        gl.activeTexture(gl.TEXTURE1);
        gl.bindTexture(gl.TEXTURE_2D, bloomA.tex);
        gl.uniform1i(this.composite.u.uBloom, 1);
        gl.uniform1f(this.composite.u.uBloomStrength, input.bloomStrength);
        gl.uniform1f(this.composite.u.uTime, input.time);
        gl.drawArrays(gl.TRIANGLES, 0, 6);

        // 5. 光团叠在最终画面上，按主场景深度被楼挡住
        this.drawOrbs(input, proj, aspect, 1, true);
        gl.activeTexture(gl.TEXTURE2);
        gl.bindTexture(gl.TEXTURE_2D, null);
        gl.activeTexture(gl.TEXTURE0);
    }

    private drawSky(input: BitFrameInput, mirror: number) {
        const { gl, sky } = this;
        const { palette } = input;
        gl.disable(gl.DEPTH_TEST);
        gl.useProgram(sky.program);
        gl.bindVertexArray(this.geometry.quadVao);
        gl.uniform1f(sky.u.uTime, input.time);
        gl.uniform1f(sky.u.uMirror, mirror);
        gl.uniform3fv(sky.u.uSkyTop, palette.glSkyTop);
        gl.uniform3fv(sky.u.uSkyHor, palette.glSkyHor);
        gl.uniform3fv(sky.u.uAccent, palette.glAccent);
        gl.uniform3fv(sky.u.uHot, palette.glHot);
        gl.uniform2f(sky.u.uScreenGlowPos, SCREEN_GLOW_POS[0], SCREEN_GLOW_POS[1]);
        gl.uniform1f(sky.u.uAspect, this.w / this.h);
        gl.activeTexture(gl.TEXTURE1);
        gl.bindTexture(gl.TEXTURE_2D, this.atlas);
        gl.uniform1i(sky.u.uAtlas, 1);
        gl.activeTexture(gl.TEXTURE0);
        gl.drawArrays(gl.TRIANGLES, 0, 6);
    }

    private drawBuildings(input: BitFrameInput, proj: Float32Array, mirror: number) {
        const { gl, building } = this;
        const { city, palette } = input;
        const u = building.u;
        gl.useProgram(building.program);
        gl.bindVertexArray(this.geometry.cubeVao);
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, this.atlas);
        gl.uniformMatrix4fv(u.uProj, false, proj);
        gl.uniform1f(u.uCamY, city.camY);
        gl.uniform1f(u.uMirror, mirror);
        gl.uniform1i(u.uAtlas, 0);
        gl.uniform1f(u.uTime, input.time);
        gl.uniform1f(u.uBeat, input.beat);
        gl.uniform3fv(u.uAccent, palette.glAccent);
        gl.uniform3fv(u.uHot, palette.glHot);
        gl.uniform3fv(u.uSkyHor, palette.glSkyHor);
        gl.enable(gl.DEPTH_TEST);
        gl.depthFunc(gl.LESS);
        for (const b of city.buildings) {
            if (b.grow <= 0.005 || b.z > -3.0) continue;
            // 从地面下往上整体推出（不拉伸字符），S 形起止
            const riseOffset = -b.height * (1.0 - easeInOutSine(b.grow));
            if (b.height + riseOffset <= 0.0) continue;
            const emerging = b.grow > 0.01 && b.grow < 0.98 ? Math.sin(b.grow * Math.PI) : 0.0;
            gl.uniform1f(u.uRiseOffset, riseOffset);
            gl.uniform1f(u.uSeed, b.seed);
            gl.uniform1f(u.uGlyphScale, b.glyphScale);
            gl.uniform1f(u.uDensity, b.density);
            gl.uniform1f(u.uEmerging, emerging);
            gl.uniform3f(u.uBoxCenter, b.x, 0, b.z);
            gl.uniform3f(u.uBoxSize, b.width, b.height, b.depth);
            gl.drawArrays(gl.TRIANGLES, 0, BIT_CUBE_VERTEX_COUNT);
        }
    }

    private drawGround(input: BitFrameInput, proj: Float32Array, refl: BitFbo) {
        const { gl, ground } = this;
        const { city, palette } = input;
        const u = ground.u;
        gl.enable(gl.DEPTH_TEST);
        gl.depthFunc(gl.LESS);
        gl.useProgram(ground.program);
        gl.bindVertexArray(this.geometry.groundVao);
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, refl.tex);
        gl.uniformMatrix4fv(u.uProj, false, proj);
        gl.uniform1f(u.uCamY, city.camY);
        gl.uniform1i(u.uReflTex, 0);
        gl.uniform2f(u.uRes, this.w, this.h);
        gl.uniform1f(u.uTime, input.time);
        gl.uniform2f(u.uCamXZ, city.camX, city.camZ);
        gl.uniform1f(u.uWaveStrength, input.circuitStrength);
        gl.uniform3fv(u.uAccent, palette.glAccent);
        gl.uniform3fv(u.uHot, palette.glHot);
        gl.uniform3fv(u.uSkyHor, palette.glSkyHor);
        gl.uniform3fv(u.uWaterTint, palette.glWaterTint);
        gl.uniform2f(u.uScreenBase, SCREEN_BASE_POS[0], SCREEN_BASE_POS[1]);
        gl.drawArrays(gl.TRIANGLES, 0, 6);
    }

    /** overlay 为 true 时画在合成之后的屏幕上，手动读主场景深度丢掉被楼挡住的像素；倒影里走普通深度测试。 */
    private drawOrbs(input: BitFrameInput, proj: Float32Array, aspect: number, mirror: number, overlay: boolean) {
        const { gl, orb, scene } = this;
        const { city, palette, time } = input;
        const u = orb.u;
        const f = 1.0 / Math.tan(BIT_CAM_FOV * 0.5);
        gl.useProgram(orb.program);
        gl.bindVertexArray(this.geometry.quadVao);
        gl.uniformMatrix4fv(u.uProj, false, proj);
        // 显示空间的颜色（与原型的 2D 光团一致）：overlay 画在色调映射之后
        gl.uniform3f(u.uAccent, palette.rgb[0] / 255, palette.rgb[1] / 255, palette.rgb[2] / 255);
        gl.uniform3fv(u.uHot, palette.glHot);
        gl.uniform1f(u.uTime, time);
        gl.uniform1f(u.uUseDepth, overlay ? 1 : 0);
        if (overlay && scene?.depthTex) {
            gl.disable(gl.DEPTH_TEST);
            gl.activeTexture(gl.TEXTURE2);
            gl.bindTexture(gl.TEXTURE_2D, scene.depthTex);
            gl.uniform1i(u.uDepth, 2);
            gl.activeTexture(gl.TEXTURE0);
        } else {
            gl.enable(gl.DEPTH_TEST);
            gl.depthFunc(gl.LESS);
        }
        gl.depthMask(false);
        gl.enable(gl.BLEND);
        gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA); // 预乘 alpha 的 source-over
        gl.uniform1f(u.uSpeed, input.speed);
        ORBS.forEach((o, i) => {
            const path = ORB_PATHS[o.path];
            const t = time - o.lag;
            const sx = path.sx + Math.sin(t * path.f + path.ph) * path.ax + Math.sin(t * path.f * 2.3 + path.ph * 1.7) * path.ax * 0.35;
            const sy = path.sy + Math.sin(t * path.f * 1.4 + path.ph * 2.1) * path.ay;
            const z = path.z + Math.sin(t * path.f * 0.7 + path.ph) * path.dz;
            const depth = -z;
            const vx = ((sx * 2 - 1) + BIT_CAM_VP_X) * depth * aspect / f;
            const vy = ((1 - sy * 2) + BIT_CAM_VP_Y) * depth / f;
            const worldY = vy + city.camY;
            gl.uniform3f(u.uCenter, vx, worldY * mirror - city.camY, z);
            gl.uniform1f(u.uSize, o.r * 5.2);
            gl.uniform1f(u.uPhase, i * 1.7);
            gl.drawArrays(gl.TRIANGLES, 0, 6);
        });
        gl.disable(gl.BLEND);
        gl.depthMask(true);
    }

    private releaseTargets() {
        const { gl } = this;
        deleteBitFbo(gl, this.refl);
        deleteBitFbo(gl, this.reflBlur);
        deleteBitFbo(gl, this.scene);
        deleteBitFbo(gl, this.bloomA);
        deleteBitFbo(gl, this.bloomB);
        this.refl = this.reflBlur = this.scene = this.bloomA = this.bloomB = null;
    }

    /** 删掉 GPU 资源（上下文还在时）。 */
    dispose() {
        const { gl } = this;
        if (!gl.isContextLost()) {
            this.releaseTargets();
            this.programs.forEach(p => gl.deleteProgram(p));
            gl.deleteTexture(this.atlas);
            this.geometry.buffers.forEach(b => gl.deleteBuffer(b));
            gl.deleteVertexArray(this.geometry.quadVao);
            gl.deleteVertexArray(this.geometry.cubeVao);
            gl.deleteVertexArray(this.geometry.groundVao);
        }
        this.w = 0;
        this.h = 0;
    }

    /**
     * 卸载时：删资源，画布真的离开文档后再把上下文还给浏览器（预览小图同时开着好几个样式，上下文数有上限）。
     * 不能立刻 loseContext：StrictMode 下 effect 先清理再重跑，用的还是同一块画布，getContext 会拿回这个已丢失的上下文。
     */
    release() {
        this.dispose();
        const { canvas, gl } = this;
        window.setTimeout(() => {
            if (!canvas.isConnected) gl.getExtension('WEBGL_lose_context')?.loseContext();
        }, 0);
    }
}
