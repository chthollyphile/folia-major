import * as THREE from 'three';
import { createVisualizerRng } from '../visualizerSeedHash';
import { blocksVerse, makeJets } from './debris';
import { commonShader, type Palette } from './palette';

// Sparks, grit and droplets. They are too small to carry depth, so each works out its own blur and is
// drawn after the lens: out of focus it becomes a soft disc, in motion a streak.

const COUNT = 3400;

export const scatterSparks = (seed: string) => {
    const random = createVisualizerRng(seed);
    const throwOut = makeJets(random, 17);
    const centre: number[] = [];
    const grain: number[] = [];
    // The pressure wave, caught as a tilted ring of ice dust that the blast drove ahead of it.
    const ring = new THREE.Euler(0.42, 0.2, 0.34);
    while (centre.length < COUNT * 3) {
        const place = throwOut(0.35 + random() * 1.5).multiplyScalar(1.6 + 14 * random());
        if (centre.length < COUNT * 0.9) {
            const angle = random() * 6.28;
            const radius = 7.4 - 1.5 * random() ** 3 + (random() - 0.5) * 0.14;
            place.set(Math.cos(angle) * radius, (random() - 0.5) * (0.1 + (7.5 - radius) * 0.5), Math.sin(angle) * radius).applyEuler(ring);
        }
        const weight = random() ** 5;
        if (blocksVerse(place.x, place.y, place.z, 0.1)) continue;
        centre.push(place.x, place.y, place.z);
        grain.push(weight, random(), random(), random());
    }
    const geometry = new THREE.InstancedBufferGeometry();
    geometry.instanceCount = COUNT;
    geometry.setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 1, -1, 0, -1, 1, 0, 1, 1, 0], 3));
    geometry.setIndex([0, 1, 2, 2, 1, 3]);
    geometry.setAttribute('centre', new THREE.InstancedBufferAttribute(new Float32Array(centre), 3));
    geometry.setAttribute('grain', new THREE.InstancedBufferAttribute(new Float32Array(grain), 4));
    return geometry;
};

export const makeSparks = (palette: Palette, shutter: object, geometry: THREE.BufferGeometry) => {
    const material = new THREE.ShaderMaterial({
        uniforms: { ...palette, ...shutter, age: { value: 0 }, before: { value: 0 }, shown: { value: 1 } },
        transparent: true,
        // A mirrored blast turns the quads' backs to the camera.
        side: THREE.DoubleSide,
        depthTest: false,
        depthWrite: false,
        blending: THREE.CustomBlending,
        blendSrc: THREE.OneFactor,
        blendDst: THREE.OneMinusSrcAlphaFactor,
        vertexShader: commonShader + `
            attribute vec3 centre;
            attribute vec4 grain;
            uniform float age, before, shown, pixels;
            uniform mat4 previousView;
            varying vec2 vAt;
            varying vec3 vTint;
            varying float vSoft, vDepth, vLong, vAlpha;
            void main() {
                float r = length(centre);
                bool hot = grain.y > .62;
                // A spark still burning trails back towards the blast; grit and droplets do not.
                float tail = hot ? (.05+.5*grain.z*grain.z)*min(1.,age) : 0.;
                vec3 head = (modelMatrix*vec4(centre*age,1.)).xyz;
                vec3 past = (modelMatrix*vec4(centre*before*(1.-tail/r),1.)).xyz;
                vec4 a = projectionMatrix*viewMatrix*vec4(head,1.);
                vec4 b = projectionMatrix*previousView*vec4(past,1.);
                vDepth = a.w;
                float ratio = projectionMatrix[1][1]/projectionMatrix[0][0];
                vec2 from = a.xy/max(.1,a.w)*vec2(ratio,1.);
                vec2 to = b.xy/max(.1,b.w)*vec2(ratio,1.);
                vec2 along = to-from;
                float len = min(length(along),.5);
                vec2 dir = len < 1e-5 ? vec2(1.,0.) : normalize(along);
                float size = (.006+.05*grain.x)*projectionMatrix[1][1]/max(.3,a.w);
                float blur = blurOf(a.w);
                float radius = max(sqrt(size*size+blur*blur),1.3/pixels);
                vec2 side = vec2(-dir.y,dir.x);
                vec2 corner = from + dir*(position.x > 0. ? len+radius : -radius) + side*position.y*radius;
                gl_Position = vec4(corner/vec2(ratio,1.),0.,1.);
                if (a.w < .4 || b.w < .1 || age <= 0.) gl_Position = vec4(2.,2.,2.,1.);
                vAt = vec2(position.x > 0. ? len+radius : -radius,position.y*radius)/radius;
                vLong = len/radius;
                vSoft = clamp(blur/radius,0.,1.);
                // The same light over a larger disc.
                float spread = (size*size+2e-6)/(radius*radius)/(1.+vLong*.35);
                float glint = pow(.5+.5*sin(grain.w*40.+time*(1.+grain.z*2.)),6.);
                float light = (1.+pulse*.4)*9./(6.+r*r*.35);
                vTint = hot ? mix(blaze,core,.45+.5*grain.w)*(2.4+5.*grain.z) : mix(vapour,core,.5)*(.5+2.2*glint);
                vTint *= light;
                vAlpha = min(1.,pow(spread,.62)*1.5)*smoothstep(.4,1.4,a.w)*exp(-max(0.,a.w-12.)*.055)*min(1.,age*4.)*shown;
            }`,
        fragmentShader: commonShader + `
            uniform sampler2D depthMap;
            uniform vec2 clip;
            varying vec2 vAt;
            varying vec3 vTint;
            varying float vSoft, vDepth, vLong, vAlpha;
            void main() {
                float z = texture2D(depthMap,gl_FragCoord.xy/vec2(textureSize(depthMap,0))).r;
                float solid = clip.x*clip.y/(clip.y-z*(clip.y-clip.x));
                if (solid < vDepth-.05) discard;
                vec2 p = vec2(vAt.x-clamp(vAt.x,0.,vLong),vAt.y);
                float d = length(p);
                // A lens renders a far-off point as an even disc with a slightly brighter rim.
                float disc = (1.-smoothstep(.86,1.,d))*(.62+.38*smoothstep(.55,.9,d));
                float point = exp(-d*d*4.5);
                float a = mix(point,disc,smoothstep(.35,.8,vSoft))*vAlpha;
                a *= mix(1.,1.-.75*clamp(vAt.x/max(vLong,1.),0.,1.),step(1.,vLong));
                vec3 tint = mix(vTint,mix(blaze*.55,ink*.6,.35),day*.8);
                gl_FragColor = vec4(tint*a,a*day*.8);
            }`,
    });
    const mesh = new THREE.Mesh(geometry, material);
    mesh.frustumCulled = false;
    return mesh;
};
