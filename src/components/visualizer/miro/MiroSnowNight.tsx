import React, { useEffect, useRef } from 'react';
import { ARRIVING_MARK } from '../preview/frozenPicture';
import type { VisualizerSharedProps } from '../definition';
import { checkLinked, compileShader, startProgram } from '../nebbia/nebbiaGlUtils';
import { resolveNebbiaPalette } from '../nebbia/nebbiaPalette';
import { NEBBIA_FOG_FS, NEBBIA_VS } from '../nebbia/nebbiaShaders';
import { NebbiaSnowFall } from '../nebbia/nebbiaSnowFall';
import { FLAKE_FLOATS } from '../nebbia/nebbiaSnowGl';

// 只取雾笺的一层模糊街景和远、中景飘雪，不建玻璃、字形遮罩和楼群缓存。
type Props = Pick<VisualizerSharedProps, 'theme' | 'currentTime'> & { frozen: boolean };
const speed = 0.55;

const MiroSnowNight: React.FC<Props> = ({ theme, currentTime, frozen }) => {
    const street = useRef<HTMLCanvasElement>(null);
    const flakes = useRef<HTMLCanvasElement>(null);
    // OBS 切行时会生成新的主题对象。更新灯光颜色不应重建街景或重置雪花。
    const latestTheme = useRef(theme);
    const repaint = useRef<(() => void) | null>(null);
    useEffect(() => {
        latestTheme.current = theme;
        repaint.current?.();
    }, [theme]);

    useEffect(() => {
        const canvas = street.current;
        const snow = flakes.current;
        const ctx = snow?.getContext('2d');
        if (!canvas || !snow || !ctx) return;
        // 静止预览要在最后一次绘制几百毫秒后复制街景。缓冲最多只有 384 × 216。
        const gl = canvas.getContext('webgl2', { antialias: false, alpha: false, preserveDrawingBuffer: true });
        const fall = new NebbiaSnowFall(1);
        let data = new Float32Array(0);
        let program: WebGLProgram | null = null;
        let quad: WebGLBuffer | null = null;
        let time: WebGLUniformLocation | null = null;
        let res: WebGLUniformLocation | null = null;

        let frame = 0;
        const release = () => {
            repaint.current = null;
            cancelAnimationFrame(frame);
            canvas.removeAttribute(ARRIVING_MARK);
            gl?.deleteBuffer(quad);
            gl?.deleteProgram(program);
            program = null;
            quad = null;
        };
        const setup = (linked: WebGLProgram) => {
            if (!gl) return;
            try {
                checkLinked(gl, linked);
                gl.useProgram(linked);
                quad = gl.createBuffer();
                gl.bindBuffer(gl.ARRAY_BUFFER, quad);
                gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
                gl.enableVertexAttribArray(0);
                gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
                const uniform = (name: string) => gl.getUniformLocation(linked, name);
                const sky0 = uniform('uSky0'), sky1 = uniform('uSky1');
                const la = uniform('uLa'), lb = uniform('uLb'), lc = uniform('uLc');
                repaint.current = () => {
                    const palette = resolveNebbiaPalette(latestTheme.current);
                    gl.uniform3fv(sky0, palette.sky0);
                    gl.uniform3fv(sky1, palette.sky1);
                    gl.uniform3fv(la, palette.la);
                    gl.uniform3fv(lb, palette.lb);
                    gl.uniform3fv(lc, palette.lc);
                    gl.drawArrays(gl.TRIANGLES, 0, 3);
                };
                gl.uniform1f(uniform('uFogB'), 0.048);
                gl.uniform1f(uniform('uBus'), speed);
                gl.uniform1f(uniform('uNeon'), 1);
                gl.uniform1f(uniform('uSnowNight'), 1);
                gl.uniform1f(uniform('uSnowLight'), 0.18);
                gl.uniform1i(uniform('uScenery'), 1 | 2 | 4 | 8);
                time = uniform('uTime');
                res = uniform('uRes');
                canvas.style.visibility = 'visible';
            } catch (error) {
                release();
                console.warn('[Miro] Snowy street unavailable', error);
            }
        };

        let previous = -Infinity;
        const draw = () => {
            const t = frozen ? 74 : currentTime.get();
            const dt = t - previous;
            if (Math.abs(dt) < 1 / 30) return;
            previous = t;
            if (gl && quad) {
                gl.uniform1f(time, t);
                gl.drawArrays(gl.TRIANGLES, 0, 3);
            }
            fall.step(dt > 0 && dt < 0.25 ? dt : 0, 1, speed);
            const end = fall.count * FLAKE_FLOATS;
            if (data.length < end) data = new Float32Array(end);
            fall.pack(data, t);
            ctx.clearRect(0, 0, snow.width, snow.height);
            ctx.fillStyle = '#fff';
            for (let i = 0; i < end; i += FLAKE_FLOATS) {
                ctx.globalAlpha = data[i + 6];
                ctx.beginPath();
                ctx.arc(data[i], data[i + 1], data[i + 2], 0, 2 * Math.PI);
                ctx.fill();
            }
        };
        const resize = () => {
            const { clientWidth: w, clientHeight: h } = canvas;
            if (!w || !h) return;
            const scale = Math.min(0.25, 384 / w, 216 / h);
            canvas.width = Math.max(1, Math.round(w * scale));
            canvas.height = Math.max(1, Math.round(h * scale));
            if (gl && quad) {
                gl.viewport(0, 0, canvas.width, canvas.height);
                gl.uniform2f(res, w, h);
            }
            const ratio = Math.min(1, 1440 / w, 900 / h);
            snow.width = Math.max(1, Math.round(w * ratio));
            snow.height = Math.max(1, Math.round(h * ratio));
            fall.resize(snow.width, snow.height);
            previous = -Infinity;
            draw();
        };
        const lost = (event: Event) => {
            event.preventDefault();
            canvas.style.visibility = 'hidden';
            release();
        };
        const restore = () => {
            canvas.style.visibility = 'hidden';
            resize();
            if (!gl || gl.isContextLost()) return;
            const parallel = gl.getExtension('KHR_parallel_shader_compile');
            const vs = compileShader(gl, gl.VERTEX_SHADER, NEBBIA_VS);
            const fs = compileShader(gl, gl.FRAGMENT_SHADER, NEBBIA_FOG_FS);
            const linked = startProgram(gl, vs, fs, { aPos: 0 });
            gl.deleteShader(vs);
            gl.deleteShader(fs);
            program = linked;
            canvas.setAttribute(ARRIVING_MARK, '');
            // 冷编期间先画雪和歌词，不同步等驱动。静止预览也要在编完后补画。
            const paintStreet = () => {
                if (gl.isContextLost()) return;
                if (parallel && !gl.getProgramParameter(linked, parallel.COMPLETION_STATUS_KHR)) {
                    frame = requestAnimationFrame(paintStreet);
                    return;
                }
                setup(linked);
                resize();
                repaint.current?.();
                canvas.removeAttribute(ARRIVING_MARK);
            };
            paintStreet();
        };
        canvas.addEventListener('webglcontextlost', lost);
        canvas.addEventListener('webglcontextrestored', restore);
        restore();
        const observer = new ResizeObserver(resize);
        observer.observe(canvas);
        const stop = frozen ? undefined : currentTime.on('change', draw);
        return () => {
            stop?.();
            observer.disconnect();
            canvas.removeEventListener('webglcontextlost', lost);
            canvas.removeEventListener('webglcontextrestored', restore);
            release();
            // StrictMode 的模拟卸载还要复用同一张画布。
            if (gl && !canvas.isConnected && !gl.isContextLost()) {
                gl.getExtension('WEBGL_lose_context')?.loseContext();
            }
        };
    }, [currentTime, frozen]);

    return (
        <div aria-hidden="true" className="pointer-events-none absolute inset-0 bg-[#172236]">
            <canvas ref={street} className="absolute inset-0 h-full w-full opacity-70" />
            <div className="absolute inset-0 bg-gradient-to-b from-[#fff1d840] via-[#17223633] to-[#101a3080]" />
            <canvas ref={flakes} className="absolute inset-0 h-full w-full" />
        </div>
    );
};

export default MiroSnowNight;
