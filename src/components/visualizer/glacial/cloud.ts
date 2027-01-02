import * as THREE from 'three';
import { createVisualizerRng } from '../visualizerSeedHash';
import { commonShader, type Palette } from './palette';

// The blast as a volume: billowing vapour lit from inside, marched at a third of the picture's size.
// Solid things are laid over it afterwards, each deciding for itself whether it is in front.

const SIDE = 64;
let baked: Uint8Array<ArrayBuffer> | undefined;

/** Two octaves of tiling cell noise: round lobes that meet in sharp creases, as billows do. */
const bake = () => {
    if (baked) return baked;
    const data = new Uint8Array(SIDE ** 3 * 2);
    const random = createVisualizerRng('billow');
    [5, 11].forEach((cells, channel) => {
        const seeds = new Float32Array(cells ** 3 * 3).map(() => random());
        const wrap = (n: number) => (n + cells) % cells;
        for (let z = 0, i = channel; z < SIDE; z++) for (let y = 0; y < SIDE; y++) for (let x = 0; x < SIDE; x++, i += 2) {
            const px = x / SIDE * cells;
            const py = y / SIDE * cells;
            const pz = z / SIDE * cells;
            const cx = Math.floor(px);
            const cy = Math.floor(py);
            const cz = Math.floor(pz);
            let best = 4;
            for (let dz = -1; dz < 2; dz++) for (let dy = -1; dy < 2; dy++) for (let dx = -1; dx < 2; dx++) {
                const k = ((wrap(cz + dz) * cells + wrap(cy + dy)) * cells + wrap(cx + dx)) * 3;
                const ax = cx + dx + seeds[k] - px;
                const ay = cy + dy + seeds[k + 1] - py;
                const az = cz + dz + seeds[k + 2] - pz;
                best = Math.min(best, ax * ax + ay * ay + az * az);
            }
            data[i] = 255 * Math.max(0, 1 - best * 0.95);
        }
    });
    baked = data;
    return data;
};

export const makeCloud = (palette: Palette, shared: object) => {
    const billow = new THREE.Data3DTexture(bake(), SIDE, SIDE, SIDE);
    billow.format = THREE.RGFormat;
    billow.minFilter = THREE.LinearFilter;
    billow.magFilter = THREE.LinearFilter;
    billow.wrapS = billow.wrapT = billow.wrapR = THREE.RepeatWrapping;
    billow.unpackAlignment = 1;
    billow.needsUpdate = true;
    const state = {
        billow: { value: billow },
        blasts: { value: [new THREE.Vector4(), new THREE.Vector4()] },
        seeds: { value: new THREE.Vector2() },
        /** How much of each is left to see. */
        shown: { value: new THREE.Vector2(1, 1) },
        /** The way out towards the words, from each blast. */
        fronts: { value: [new THREE.Vector3(), new THREE.Vector3()] },
        cameraWorld: { value: new THREE.Matrix4() },
        tangent: { value: new THREE.Vector2() },
    };
    const material = new THREE.ShaderMaterial({
        glslVersion: THREE.GLSL3,
        uniforms: {
            ...palette, ...shared,
            ...state,
        },
        depthTest: false,
        depthWrite: false,
        vertexShader: `
            out vec2 vUv;
            void main() { vUv = uv; gl_Position = vec4(position.xy,0.,1.); }`,
        fragmentShader: `precision highp sampler3D;` + commonShader + `
            uniform sampler3D billow;
            uniform vec4 blasts[2];
            uniform vec3 fronts[2];
            uniform vec2 seeds, tangent, shown;
            uniform mat4 cameraWorld;
            in vec2 vUv;
            out vec4 result;

            float radiusOf(float age) { return 4.3*pow(age,.55); }
            vec3 front;
            float coarse(vec3 p, float age, float seed) {
                float r = length(p);
                vec3 q = p/(.5+.5*age)+seed;
                float jet = texture(billow,p/max(r,.01)*.23+seed).r;
                float lobes = texture(billow,q*.052).r;
                return radiusOf(age)*(.16+1.15*jet*jet+.42*lobes)-r
                    // The words hang in clear air: the vapour stops short of them.
                    - 3.2*smoothstep(.6,2.9,dot(p,front))*(1.-smoothstep(1.1,1.8,age));
            }
            float thickness(vec3 p, float age, float seed, out float crease) {
                vec3 q = p/(.5+.5*age)+seed;
                float mid = texture(billow,q*.11).g;
                float small = texture(billow,q*.23+.3).g;
                crease = mid*.65+small*.35;
                float edge = coarse(p,age,seed)+(mid-.55)*2.3+(small-.5)*1.05;
                return clamp(edge*1.15,0.,1.);
            }
            void main() {
                vec3 view = vec3((vUv*2.-1.)*tangent,-1.);
                float stretch = length(view);
                const float limit = 60.;
                vec3 dir = mat3(cameraWorld)*view/stretch;
                vec3 eye = cameraWorld[3].xyz;
                float clear = 1.;
                vec3 glow = vec3(0.);
                float jitter = fract(52.9829189*fract(dot(gl_FragCoord.xy,vec2(.06711056,.00583715))));
                for (int b=0;b<2;b++) {
                    float age = blasts[b].w;
                    if (age <= .01) continue;
                    front = fronts[b];
                    vec3 o = eye-blasts[b].xyz;
                    float bound = radiusOf(age)*1.62+1.4;
                    float mid = -dot(o,dir);
                    float reach = bound*bound-dot(o,o)+mid*mid;
                    // Light scattered by the thin air around the blast, whether or not the ray meets the cloud.
                    float closest = sqrt(max(0.,dot(o,o)-mid*mid));
                    float seen = smoothstep(-2.,4.,limit-mid)*smoothstep(-7.,3.,mid);
                    float halo = exp(-closest*.5)*.34+exp(-closest*.19)*.1;
                    float power = (1.+pulse*.55)*min(1.,age*2.)*mix(1.,.3,smoothstep(1.3,3.2,age))*shown[b];
                    // Passing right by the heart of a blast must not flash the screen white.
                    halo *= mix(1.,.3,smoothstep(1.05,1.5,age));
                    glow += clear*(blaze*.8+core*.2)*halo*seen*power*mix(1.,.16,day);
                    if (reach <= 0.) continue;
                    float half_ = sqrt(reach);
                    float from = max(mid-half_,.25);
                    float to = min(mid+half_,limit);
                    if (to <= from) continue;
                    float stepSize = (to-from)/46.;
                    float t = from+stepSize*jitter;
                    float fade = mix(1.,.25,smoothstep(1.3,2.8,age))*shown[b]*shown[b];
                    for (int i=0;i<46;i++) {
                        vec3 p = o+dir*t;
                        float crease;
                        // Flying out through a spent cloud must not black out the view: it parts around the camera.
                        float dense = thickness(p,age,seeds[b],crease)*mix(1.,smoothstep(1.,9.,t),smoothstep(1.25,2.2,age));
                        if (dense > .004) {
                            float r = length(p);
                            // A hard silver light from above gives the billows their form; the blast glows through the creases.
                            float fold;
                            float cover = thickness(p+KEY*.38,age,seeds[b],fold)+thickness(p+KEY*.95,age,seeds[b],fold);
                            float key = exp(-cover*1.7);
                            float shade = clamp(coarse(p*.62,age,seeds[b])+.3,0.,1.);
                            float lit = exp(-shade*1.9)*9./(3.+r*r);
                            float fissure = pow(clamp(1.06-crease*1.2,0.,1.),2.4)*exp(-r*.3)*9.;
                            vec3 colour = vapour*(mix(deep,air,.5+.4*p.y/max(r,.01))*mix(.5,1.,day)+blaze*mix(.03,0.,day)+key*key*mix(.5,.5,day));
                            colour += (mix(blaze,core,clamp(lit*.3+fissure*.3,0.,.85)))*(lit*mix(.6,.1,day)+fissure*mix(1.5,.2,day))*power;
                            float through = exp(-dense*stepSize*3.4*fade);
                            glow += clear*(1.-through)*colour;
                            clear *= through;
                            if (clear < .015) break;
                        }
                        t += stepSize;
                    }
                }
                result = vec4(glow,clear);
            }`,
    });
    return { material, state, dispose() { billow.dispose(); material.dispose(); } };
};
