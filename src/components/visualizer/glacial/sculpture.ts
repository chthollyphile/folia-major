import * as THREE from 'three';
import { createVisualizerRng } from '../visualizerSeedHash';
import { glassShader, turnShader } from './debris';
import { VERSE_Z, type Form, type Scene } from './journey';
import { driftShader } from './letterMaterial';
import type { Palette } from './palette';
import type { Meeting } from './runner';
import { TONES } from './tones';

// What the runner makes where there is nothing to sing: needles of ice hanging in the blast are set in
// place one by one as it goes by, and then stand as tall as their note is loud. The music, held still.

const NEEDLES = 72;
const THICK = 0.05;
/** The first round puts everything in place; the runner goes on round it for as long as the break lasts. */
const ROUND = 3.3;
const CENTRE_Y = 0.35;

export interface Needle {
    x: number; y: number; z: number;
    /** The way it points. */
    toward: [number, number, number];
    /** Which note it listens to, 0 low to 1 high. */
    tone: number;
    /** Length without any sound, and how much the sound adds. */
    rest: number; gain: number;
}

/** Needle `i`, in the order the runner comes by, in blast-local space. */
export const needleOf = (form: Form, i: number): Needle => {
    const q = i / NEEDLES;
    const back = VERSE_Z - 0.5;
    switch (form) {
        case 'ring': {
            const angle = (q - 0.25) * Math.PI * 2;
            const [x, y] = [Math.cos(angle), Math.sin(angle)];
            const [up, deep] = [Math.cos(0.5), -Math.sin(0.5)];
            return {
                x: x * 2.5, y: CENTRE_Y + y * 2.5 * up, z: back + y * 2.5 * deep, toward: [x, y * up, y * deep],
                tone: 1 - Math.abs(q * 2 - 1), rest: 0.34, gain: 1.35,
            };
        }
        case 'helix': {
            // Rungs in facing pairs, each pair turned a little further than the last.
            const angle = q * Math.PI * 2 * 1.25 - 0.5;
            const way = i % 2 ? -1 : 1;
            return {
                x: -5.4 + 10.8 * q, y: CENTRE_Y + Math.sin(q * Math.PI * 2) * 0.55, z: back,
                toward: [0, Math.cos(angle) * way, Math.sin(angle) * way], tone: Math.abs(q * 2 - 1), rest: 0.55, gain: 1.35,
            };
        }
        case 'wave': {
            const x = -5.7 + 11.4 * q;
            return {
                x, y: CENTRE_Y + (i % 2 ? -0.05 : 0.05), z: back + 0.3 - x * x * 0.05, toward: [x * 0.02, i % 2 ? -1 : 1, 0],
                tone: q, rest: 0.22, gain: 2.1,
            };
        }
        case 'flake': {
            // Six arms, out along one and back along the next; on each, the stem and four pairs of barbs.
            const arm = Math.floor(i / 12);
            const step = arm % 2 ? 11 - i % 12 : i % 12;
            const stage = Math.floor(step / 3);
            const part = step % 3;
            const lean = part ? (part === 1 ? 1 : -1) * Math.PI / 3 : 0;
            const angle = arm * Math.PI / 3 + Math.PI / 6;
            const out = 0.28 + stage * 0.78 + (part ? 0.5 : 0);
            return {
                x: Math.cos(angle) * out, y: CENTRE_Y + Math.sin(angle) * out, z: back + 0.2 - stage * 0.06,
                toward: [Math.cos(angle + lean), Math.sin(angle + lean), 0.08],
                tone: part ? stage / 3 : 0.05 + stage * 0.1,
                rest: part ? 0.4 - Math.abs(stage - 1.2) * 0.08 : 0.72, gain: part ? 0.85 : 0.22,
            };
        }
    }
};

/** When the runner comes by needle `i` for the first time. */
const visit = (scene: Scene, i: number) =>
    scene.start + 0.35 + Math.min(ROUND, Math.max(0.5, scene.end - scene.start - 0.6) * 0.62) * i / NEEDLES;

const scaleFor = (aspect: number) => Math.min(1, aspect * 0.78);

/** The runner's rounds over the piece, until the scene is over. */
export const roundsOf = (scene: Scene, aspect: number): Meeting[] => {
    const first = visit(scene, 0);
    const round = visit(scene, NEEDLES) - first;
    const scale = scaleFor(aspect);
    const closed = scene.form === 'ring' || scene.form === 'flake';
    const meetings: Meeting[] = [];
    for (let time = first; time < scene.end; time += 0.17) {
        const turns = (time - first) / round;
        const lap = Math.floor(turns);
        const share = closed || lap % 2 === 0 ? turns - lap : 1 - turns + lap;
        const { x, y, z } = needleOf(scene.form, Math.min(NEEDLES - 1, Math.floor(share * NEEDLES)));
        meetings.push({ time, x: x * scale, y: CENTRE_Y + (y - CENTRE_Y) * scale, z });
    }
    return meetings;
};

/** A six-sided needle pointing up y; the tip is kept apart from the stretch below it. */
const cutNeedle = () => {
    const position: number[] = [];
    const normal: number[] = [];
    const facet: number[] = [];
    const at = (side: number, y: number, wide: number) => {
        const angle = side * Math.PI / 3;
        return new THREE.Vector3(Math.cos(angle) * THICK * wide, y, Math.sin(angle) * THICK * wide);
    };
    const add = (points: THREE.Vector3[], edges: number[], ground: number) => {
        const face = points[1].clone().sub(points[0]).cross(points[2].clone().sub(points[0])).normalize();
        points.forEach((point, k) => {
            position.push(point.x, point.y, point.z);
            normal.push(face.x, face.y, face.z);
            facet.push(edges[k], ground, 0.03);
        });
    };
    for (let side = 0; side < 6; side++) {
        const [a, b, c, d] = [at(side, 0, 0.45), at(side + 1, 0, 0.45), at(side + 1, 1, 1), at(side, 1, 1)];
        const [low, high] = [a.clone().lerp(b, 0.5), d.clone().lerp(c, 0.5)];
        add([a, d, low], [0, 0, 1], 0);
        add([d, high, low], [0, 1, 1], 0);
        add([low, high, c], [1, 1, 0], 0);
        add([low, c, b], [1, 0, 0], 0);
        add([d, new THREE.Vector3(0, 2, 0), c], [0, 1, 0], 0.3);
        add([a, b, new THREE.Vector3(0, -1, 0)], [0, 0, 1], 0.3);
    }
    const geometry = new THREE.InstancedBufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(position, 3));
    geometry.setAttribute('normal', new THREE.Float32BufferAttribute(normal, 3));
    geometry.setAttribute('facet', new THREE.Float32BufferAttribute(facet, 3));
    return geometry;
};

/** Without a scene it draws nothing, and only keeps the shader compiled until the first break. */
export const makeSculpture = (
    palette: Palette, behind: Record<string, THREE.IUniform>, tones: Float32Array, scene: Scene | null, aspect: number,
) => {
    const geometry = cutNeedle();
    const list = { place: [] as number[], toward: [] as number[], loose: [] as number[], timing: [] as number[] };
    geometry.instanceCount = scene ? NEEDLES : 0;
    if (scene) {
        const random = createVisualizerRng(`needles:${scene.seed}`);
        const scale = scaleFor(aspect);
        for (let i = 0; i < NEEDLES; i++) {
            const { x, y, z, toward, tone, rest, gain } = needleOf(scene.form, i);
            const at = [x * scale, CENTRE_Y + (y - CENTRE_Y) * scale, z];
            list.place.push(...at, rest * scale);
            list.toward.push(...toward, gain * scale);
            list.loose.push(
                at[0] + (random() - 0.5) * 3.4 * scale, at[1] + (random() - 0.5) * 3 * scale, at[2] - 0.2 - random() * 1.6,
                (1.2 + random() * 2.2) * (random() < 0.5 ? -1 : 1));
            list.timing.push(visit(scene, i), random(), random(), tone * (TONES - 1));
        }
    }
    for (const name of ['place', 'toward', 'loose', 'timing'] as const) {
        geometry.setAttribute(name, new THREE.InstancedBufferAttribute(new Float32Array(list[name]), 4));
    }
    const material = new THREE.ShaderMaterial({
        uniforms: {
            ...palette, ...behind, tones: { value: tones }, age: { value: 0 }, shown: { value: 1 }, elapsed: { value: 0 },
        },
        blending: THREE.NoBlending,
        side: THREE.DoubleSide,
        vertexShader: turnShader + driftShader + `
            uniform float age, elapsed;
            uniform float tones[${TONES}];
            attribute vec3 facet;
            attribute vec4 place, toward, loose, timing;
            varying vec3 vWorld, vNormal, vBlast, vFacet, vBow;
            varying float vDepth, vLit;
            void main() {
                float since = elapsed-timing.x;
                float flight = min(1.,age);
                float creep = max(0.,age-1.);
                float moved = carried(since);
                float turned = carried(since-.05);
                int k = int(min(timing.w,${(TONES - 2).toFixed(1)}));
                float loud = mix(tones[k],tones[k+1],timing.w-float(k));
                float awake = smoothstep(.1,.9,since);
                float len = place.w+toward.w*loud*awake;
                // Root and tip keep their shape; only what lies between them stretches.
                vec3 p = position;
                p.y = clamp(p.y,0.,1.)*len+max(0.,p.y-1.)*(.16+.3*len)+min(0.,p.y)*.2;
                vec3 along = normalize(toward.xyz);
                vec3 across = normalize(cross(along,vec3(.31,.2,.93)));
                vec3 third = cross(across,along);
                vec3 axis = normalize(vec3(timing.y-.5,timing.z-.5,.4));
                float angle = loose.w*(1.-turned)+(1.-flight)*5.+creep*(timing.y-.5);
                vec3 body = turnBy(across*p.x+along*p.y+third*p.z,axis,angle);
                vec3 rest = mix(loose.xyz,place.xyz,moved);
                rest.z += moved*(1.-moved)*1.4;
                vec3 centre = rest*vec3(vec2(flight),1.)*mix(.06,1.,flight)+vec3(rest.xy*.1,.7)*creep+vec3(rest.xy*.5,0.)*creep*creep;
                vec4 world = modelMatrix*vec4(centre+body*flight,1.);
                vWorld = world.xyz;
                vNormal = mat3(modelMatrix)*turnBy(across*normal.x+along*normal.y+third*normal.z,axis,angle);
                vBow = mat3(modelMatrix)*body*.3;
                vBlast = modelMatrix[3].xyz;
                vFacet = facet;
                // It rings as it is set, then glows with its note, most of all towards the tip.
                vLit = step(0.,since)*exp(-max(0.,since)*2.2)*.9+awake*(.2+loud*(.3+.9*clamp(position.y,0.,1.)));
                vec4 view = viewMatrix*world;
                vDepth = -view.z;
                gl_Position = projectionMatrix*view;
            }`,
        fragmentShader: glassShader,
    });
    const mesh = new THREE.Mesh(geometry, material);
    mesh.frustumCulled = false;
    return {
        mesh,
        draw(age: number, elapsed: number, shown: number) {
            material.uniforms.age.value = age;
            material.uniforms.elapsed.value = elapsed;
            material.uniforms.shown.value = shown;
            mesh.visible = age > 0.01 && shown > 0.004;
        },
        dispose() {
            mesh.removeFromParent();
            geometry.dispose();
            material.dispose();
        },
    };
};
