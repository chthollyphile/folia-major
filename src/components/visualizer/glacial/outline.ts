import * as THREE from 'three';

// Turns drawn glyphs into a map of how far each point is from the nearest outline. Clean edges,
// bevels and side walls all need that distance, and it costs the GPU far less than the main thread.

/** Distances are only kept this close to the outline, in em. */
export const REACH = 0.15;
const TAPS = 18;

const vertexShader = `
    varying vec2 vUv;
    void main() { vUv = uv; gl_Position = vec4(position.xy,0.,1.); }`;

export const createOutliner = (renderer: THREE.WebGLRenderer) => {
    const across = { value: new THREE.Vector2() };
    // Squared distance splits into a walk along the row and then one along the column.
    const pass = (body: string) => new THREE.ShaderMaterial({
        uniforms: { source: { value: null }, across, unit: { value: 1 } },
        vertexShader,
        fragmentShader: `
            uniform sampler2D source;
            uniform vec2 across;
            uniform float unit;
            varying vec2 vUv;
            void main() {
                vec2 best = vec2(1e4);
                for (int i=-${TAPS};i<=${TAPS};i++) {
                    float x = float(i);
                    ${body}
                }
                FINISH
            }`,
        depthTest: false, depthWrite: false, blending: THREE.NoBlending,
    });
    const row = pass(`
        float c = texture2D(source,vUv+across*x).r;
        // A half-covered point is itself about half a step from the outline.
        vec2 own = vec2(max(0.,.5-c),max(0.,c-.5));
        best = min(best,x*x+own*own+vec2(c < .01 ? 1e4 : 0.,c > .99 ? 1e4 : 0.));`);
    row.fragmentShader = row.fragmentShader.replace('FINISH', 'gl_FragColor = vec4(best,0.,1.);');
    const column = pass('best = min(best,texture2D(source,vUv+across*x).rg+x*x);');
    column.fragmentShader = column.fragmentShader.replace('FINISH', `
        best = min(sqrt(best),vec2(${TAPS.toFixed(1)}));
        gl_FragColor = vec4((best.x-best.y)*unit,0.,0.,1.);`);
    const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), row);
    quad.frustumCulled = false;
    const view = new THREE.Camera();
    const run = (material: THREE.ShaderMaterial, source: THREE.Texture, target: THREE.WebGLRenderTarget, x: number, y: number) => {
        material.uniforms.source.value = source;
        across.value.set(x, y);
        quad.material = material;
        renderer.setRenderTarget(target);
        renderer.render(quad, view);
    };
    return {
        /** `em` is the size of the drawn glyphs in canvas pixels. The caller disposes the result. */
        trace(canvas: HTMLCanvasElement, em: number) {
            // As fine as the walk can still cover the reach.
            const share = Math.min(1, TAPS / REACH / em);
            const width = Math.ceil(canvas.width * share);
            const height = Math.ceil(canvas.height * share);
            const drawn = new THREE.CanvasTexture(canvas);
            drawn.minFilter = THREE.LinearMipmapLinearFilter;
            const options = { type: THREE.HalfFloatType, format: THREE.RGFormat, depthBuffer: false } as const;
            const half = new THREE.WebGLRenderTarget(width, height, { ...options, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter });
            const traced = new THREE.WebGLRenderTarget(width, height, {
                ...options, format: THREE.RedFormat, generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter, anisotropy: 4,
            });
            column.uniforms.unit.value = 1 / (em * share);
            run(row, drawn, half, 1 / width, 0);
            run(column, half.texture, traced, 0, 1 / height);
            renderer.setRenderTarget(null);
            drawn.dispose();
            half.dispose();
            return traced;
        },
        dispose() {
            row.dispose();
            column.dispose();
            quad.geometry.dispose();
        },
    };
};
export type Outliner = ReturnType<typeof createOutliner>;
