// src/components/visualizer/bit/bitGl.ts
// 比特 WebGL2 渲染器用的底层工具：着色器编译、带可采样深度纹理的离屏缓冲、
// 楼面字符雨用的 8×8 字形图集、非对称消失点的透视矩阵，以及全屏三角形 / 单位立方体 / 地面三组顶点。

export interface BitFbo {
    fbo: WebGLFramebuffer;
    tex: WebGLTexture;
    /** 深度是纹理不是 renderbuffer：合成之后画的光团要读它判断被楼挡住没有。 */
    depthTex: WebGLTexture | null;
    w: number;
    h: number;
}

/** 建 GL 对象失败（上下文已丢）时抛错。泛型参数让不同版本的 DOM 类型（有的标可空、有的不标）都能过检查。 */
const must = <T>(value: T | null, what: string): T => {
    if (value === null) throw new Error(`bit: ${what} failed`);
    return value;
};

const compileShader = (gl: WebGL2RenderingContext, type: number, source: string): WebGLShader => {
    const shader = must(gl.createShader(type), 'createShader');
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS) && !gl.isContextLost()) {
        const log = gl.getShaderInfoLog(shader);
        gl.deleteShader(shader);
        throw new Error(`bit: shader compile failed: ${log ?? ''}`);
    }
    return shader;
};

export const createBitProgram = (gl: WebGL2RenderingContext, vs: string, fs: string) => {
    const program = gl.createProgram();
    const v = compileShader(gl, gl.VERTEX_SHADER, vs);
    const f = compileShader(gl, gl.FRAGMENT_SHADER, fs);
    gl.attachShader(program, v);
    gl.attachShader(program, f);
    gl.linkProgram(program);
    gl.deleteShader(v);
    gl.deleteShader(f);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS) && !gl.isContextLost()) {
        const log = gl.getProgramInfoLog(program);
        gl.deleteProgram(program);
        throw new Error(`bit: program link failed: ${log ?? ''}`);
    }
    return program;
};

/** 按名字取一组 uniform 位置。 */
export const getBitUniforms = <K extends string>(gl: WebGL2RenderingContext, program: WebGLProgram, names: readonly K[]) => {
    const out = {} as Record<K, WebGLUniformLocation | null>;
    for (const name of names) out[name] = gl.getUniformLocation(program, name);
    return out;
};

export const createBitFbo = (gl: WebGL2RenderingContext, w: number, h: number, withDepth: boolean): BitFbo => {
    const fbo = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    const tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    let depthTex: WebGLTexture | null = null;
    if (withDepth) {
        depthTex = gl.createTexture();
        gl.bindTexture(gl.TEXTURE_2D, depthTex);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.DEPTH_COMPONENT24, w, h, 0, gl.DEPTH_COMPONENT, gl.UNSIGNED_INT, null);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, depthTex, 0);
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    return { fbo, tex, depthTex, w, h };
};

export const deleteBitFbo = (gl: WebGL2RenderingContext, target: BitFbo | null) => {
    if (!target) return;
    gl.deleteFramebuffer(target.fbo);
    gl.deleteTexture(target.tex);
    if (target.depthTex) gl.deleteTexture(target.depthTex);
};

/** 列主序透视矩阵；vpShiftX / vpShiftY 把消失点挪离画面中心（地平线偏下、街道偏左）。 */
export const makeBitProjection = (aspect: number, fovRad: number, near: number, far: number, vpShiftX: number, vpShiftY: number) => {
    const f = 1.0 / Math.tan(fovRad * 0.5);
    const nf = 1.0 / (near - far);
    return new Float32Array([
        f / aspect, 0, 0, 0,
        0, f, 0, 0,
        vpShiftX, vpShiftY, (far + near) * nf, -1,
        0, 0, 2 * far * near * nf, 0,
    ]);
};

const ATLAS_SYMBOLS = [
    '0', '1', '0', '1', '8', '0', '1', '■',
    '1', '0', '9', '0', '1', '6', '▪', '0',
    '0', '1', 'A', '0', '1', 'F', '0', '1',
    '▪', '0', '1', '8', '0', '■', '1', 'E',
    '1', '0', '+', '1', '0', '3', '0', '1',
    '0', '1', '0', 'C', '1', '0', '■', '1',
    '7', '0', '1', '0', '▪', '1', '0', '5',
    '0', '1', '■', '0', '1', '0', '8', '1',
];

/**
 * 8×8 字形图集：以 0 / 1 和方块为主的终端字符，白字黑底，楼面字符雨和天上的字符流星共用。
 * 带各向异性过滤，斜着看的楼面上远处的字也认得出。
 */
export const createBitGlyphAtlas = (gl: WebGL2RenderingContext, fontStack: string) => {
    const size = 512;
    const cells = 8;
    const cell = size / cells;
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('bit: 2D canvas unavailable for the glyph atlas');
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, size, size);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = '#fff';
    ctx.font = `700 ${Math.round(cell * 0.66)}px ${fontStack}`;
    ATLAS_SYMBOLS.forEach((ch, i) => {
        const cx = (i % cells) * cell + cell * 0.5;
        const cy = Math.floor(i / cells) * cell + cell * 0.5;
        if (ch === '■') ctx.fillRect(cx - cell * 0.24, cy - cell * 0.26, cell * 0.48, cell * 0.52);
        else if (ch === '▪') ctx.fillRect(cx - cell * 0.15, cy - cell * 0.16, cell * 0.3, cell * 0.32);
        else ctx.fillText(ch, cx, cy + 2);
    });
    const tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, canvas);
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    const aniso = gl.getExtension('EXT_texture_filter_anisotropic');
    if (aniso) {
        const maxA = gl.getParameter(aniso.MAX_TEXTURE_MAX_ANISOTROPY_EXT) as number;
        gl.texParameterf(gl.TEXTURE_2D, aniso.TEXTURE_MAX_ANISOTROPY_EXT, Math.min(8, maxA));
    }
    return tex;
};

// 单位立方体（X/Z 在 -0.5..0.5，Y 在 0..1），位置 + 法线交错；底面不画（楼底埋在地面下）。
const CUBE_VERTS = new Float32Array([
    -0.5, 0, 0.5, 0, 0, 1, 0.5, 0, 0.5, 0, 0, 1, 0.5, 1, 0.5, 0, 0, 1,
    -0.5, 0, 0.5, 0, 0, 1, 0.5, 1, 0.5, 0, 0, 1, -0.5, 1, 0.5, 0, 0, 1,
    0.5, 0, -0.5, 0, 0, -1, -0.5, 0, -0.5, 0, 0, -1, -0.5, 1, -0.5, 0, 0, -1,
    0.5, 0, -0.5, 0, 0, -1, -0.5, 1, -0.5, 0, 0, -1, 0.5, 1, -0.5, 0, 0, -1,
    -0.5, 0, -0.5, -1, 0, 0, -0.5, 0, 0.5, -1, 0, 0, -0.5, 1, 0.5, -1, 0, 0,
    -0.5, 0, -0.5, -1, 0, 0, -0.5, 1, 0.5, -1, 0, 0, -0.5, 1, -0.5, -1, 0, 0,
    0.5, 0, 0.5, 1, 0, 0, 0.5, 0, -0.5, 1, 0, 0, 0.5, 1, -0.5, 1, 0, 0,
    0.5, 0, 0.5, 1, 0, 0, 0.5, 1, -0.5, 1, 0, 0, 0.5, 1, 0.5, 1, 0, 0,
    -0.5, 1, 0.5, 0, 1, 0, 0.5, 1, 0.5, 0, 1, 0, 0.5, 1, -0.5, 0, 1, 0,
    -0.5, 1, 0.5, 0, 1, 0, 0.5, 1, -0.5, 0, 1, 0, -0.5, 1, -0.5, 0, 1, 0,
]);
export const BIT_CUBE_VERTEX_COUNT = 30;

export interface BitGeometry {
    quadVao: WebGLVertexArrayObject;
    cubeVao: WebGLVertexArrayObject;
    groundVao: WebGLVertexArrayObject;
    buffers: WebGLBuffer[];
}

export const createBitGeometry = (gl: WebGL2RenderingContext): BitGeometry => {
    const buffers: WebGLBuffer[] = [];
    const makeVao = (data: Float32Array, layout: Array<[location: number, size: number, stride: number, offset: number]>) => {
        const vao = gl.createVertexArray();
        gl.bindVertexArray(vao);
        const buf = gl.createBuffer();
        buffers.push(buf);
        gl.bindBuffer(gl.ARRAY_BUFFER, buf);
        gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
        for (const [location, size, stride, offset] of layout) {
            gl.enableVertexAttribArray(location);
            gl.vertexAttribPointer(location, size, gl.FLOAT, false, stride, offset);
        }
        return vao;
    };
    const quadVao = makeVao(new Float32Array([-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1]), [[0, 2, 0, 0]]);
    const cubeVao = makeVao(CUBE_VERTS, [[0, 3, 24, 0], [1, 3, 24, 12]]);
    const groundVao = makeVao(new Float32Array([
        -580, 0, -0.8, 580, 0, -0.8, 580, 0, -330.0,
        -580, 0, -0.8, 580, 0, -330.0, -580, 0, -330.0,
    ]), [[0, 3, 0, 0]]);
    gl.bindVertexArray(null);
    return { quadVao, cubeVao, groundVao, buffers };
};
