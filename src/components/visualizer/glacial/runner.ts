import * as THREE from 'three';
import type { Move, Scene } from './journey';
import { runnerAt, toWorld, VERSE_Z } from './journey';
import { commonShader, type Palette } from './palette';
import { TONES } from './tones';

// The one thing in the picture that moves at full speed: a point of light and the streak behind it.
// It passes each piece as the piece is sung and its wake carries the piece home; between lines it
// runs ahead of the camera into the next blast; in a break it circles the debris.

export interface Waypoint { time: number; at: THREE.Vector3 }

/** A piece as the runner meets it, in blast-local space. */
export interface Meeting { time: number; x: number; y: number; z: number }

/** Passes closer together than this are one pass: the path stays a curve a body could run. */
const STRIDE = 0.15;
/** How long before a piece is sung the runner goes by it. */
export const LEAD = 0.3;
/** The same inside a dash, where the winding is drawn by the streak rather than seen as it happens. */
const DENSE = 0.025;
/** How often and how widely the runner winds round the camera's line of flight, and how far into the dash it leads. */
const WINDING: Record<Move, [turns: number, wide: number, until: number]> = {
    sweep: [0, 0, 0.48], climb: [1, 1.1, 0.6], dive: [1, 1.1, 0.6], circle: [0, 0, 1], spiral: [2, 2, 0.6],
};
export const TRAIL_SECONDS = 1.15;
const SAMPLES = 192;

export const routeThrough = (scenes: Scene[], index: number, meetings: Meeting[]): Waypoint[] => {
    const scene = scenes[index];
    const route: Waypoint[] = [];
    const add = (time: number, at: THREE.Vector3, gap = STRIDE) => {
        if (!route.length || time - route[route.length - 1].time >= gap) route.push({ time, at });
    };
    // Ahead of the camera, a little to one side, while the camera runs.
    const [turns, wide, until] = WINDING[scene.move];
    const steps = turns ? 10 : until > 0.5 ? 7 : 3;
    for (let i = 0; i < steps; i++) {
        const share = 0.1 + (until - 0.1) * i / (steps - 1);
        const time = scene.launch + (scene.burst - scene.launch) * share;
        const { position, rotation } = runnerAt(scenes, time);
        const swing = Math.sin(share * 9) * scene.side;
        const angle = turns * Math.PI * 2 * i / (steps - 1);
        const open = wide * Math.sin(Math.PI * Math.min(1, i / (steps - 1) + 0.12));
        add(time, position.add(new THREE.Vector3(
            swing * 1.3 + Math.sin(angle) * open * scene.side, -0.5 + share + (1 - Math.cos(angle)) * open * 0.6, -5.4 - share * 3,
        ).applyQuaternion(rotation)), DENSE);
    }
    const leave = Math.min(scene.depart, scene.end + 9) - 0.05;
    meetings.forEach(({ time, x, y, z }, i) => {
        // In front of one piece and behind the next, so that the streak is threaded through the words.
        // The first piece is often sung before the dash is over; the runner then makes straight for it.
        const pass = i ? time - LEAD : Math.max(time - LEAD, route[route.length - 1].time + STRIDE);
        if (pass < leave) add(pass, toWorld(scene, x, y, z + (i % 2 ? -0.55 : 0.5)));
    });
    // Nothing left to move: wide turns around what hangs there.
    let time = route[route.length - 1].time;
    let turn = scene.seed % 7;
    while (time + 0.62 < leave && route.length < 600) {
        time += 0.62;
        turn += 1.15 * scene.side;
        add(time, toWorld(scene, Math.sin(turn) * 5.2, 0.5 + 2.1 * Math.sin(turn * 0.63 + 1), VERSE_Z - 2 + 3.6 * Math.cos(turn)));
    }
    return route;
};

const before = new THREE.Vector3();
const after = new THREE.Vector3();

/** A smooth curve through the waypoints that never swings wider than the step it is making. */
export const along = (route: Waypoint[], time: number, out: THREE.Vector3) => {
    if (!route.length) return out.set(0, 0, 0);
    let low = 0;
    let high = route.length - 1;
    while (low < high) {
        const mid = (low + high + 1) >>> 1;
        if (route[mid].time <= time) low = mid;
        else high = mid - 1;
    }
    const a = route[low];
    const b = route[Math.min(route.length - 1, low + 1)];
    const span = b.time - a.time;
    if (span <= 0 || time <= a.time) return out.copy(a.at);
    const tangent = (i: number, into: THREE.Vector3) => {
        const p = route[Math.max(0, i - 1)];
        const q = route[Math.min(route.length - 1, i + 1)];
        into.subVectors(q.at, p.at).divideScalar(Math.max(DENSE, q.time - p.time));
        const limit = 2.4 * Math.min(
            i > 0 ? route[i].at.distanceTo(p.at) / Math.max(1e-3, route[i].time - p.time) : 1e3,
            i < route.length - 1 ? q.at.distanceTo(route[i].at) / Math.max(1e-3, q.time - route[i].time) : 1e3,
        );
        return into.clampLength(0, limit).multiplyScalar(span);
    };
    tangent(low, before);
    tangent(low + 1 < route.length ? low + 1 : low, after);
    const u = Math.min(1, (time - a.time) / span);
    const w = 1 - u;
    return out.copy(a.at).multiplyScalar((1 + 2 * u) * w * w).addScaledVector(before, u * w * w)
        .addScaledVector(b.at, u * u * (3 - 2 * u)).addScaledVector(after, -u * u * w);
};

const VIEW_STEPS = 14;
const VIEW_SECONDS = 1.3;
const BACK = 7;
/** The runner's rounds are as wide in a narrow picture, where the same step aside takes up more of it. */
export const followIn = (aspect: number) => Math.min(1, aspect / 1.6) ** 1.5;
const ROLL_AXIS = new THREE.Vector3(0, 0, 1);

/**
 * The camera on the runner's heels. It goes by where the runner has lately been in the picture, not
 * in the world: that stays calm when the runner darts back for the next row, and cannot end up
 * behind the camera in the dash. Words being read may slide, but not out of the picture.
 */
export const chase = (scenes: Scene[], route: Waypoint[], time: number, follow = 1) => {
    const eye = runnerAt(scenes, time);
    if (!route.length || follow <= 0) return eye;
    const spot = new THREE.Vector3();
    let across = 0;
    let up = 0;
    let bank = 0;
    for (let i = 1; i < VIEW_STEPS; i++) {
        const u = i / VIEW_STEPS;
        // A little ahead of the moment: whoever follows leans into the turn before it comes.
        const then = time + VIEW_SECONDS * (u - 0.72);
        const { position, rotation } = runnerAt(scenes, then);
        along(route, then, spot).sub(position).applyQuaternion(rotation.invert());
        const far = Math.max(2.5, -spot.z);
        const x = Math.tanh(spot.x / far / 0.7) * 0.7;
        across += x * (1 - Math.cos(u * Math.PI * 2)) / VIEW_STEPS;
        up += Math.tanh(spot.y / far / 0.45) * 0.45 * (1 - Math.cos(u * Math.PI * 2)) / VIEW_STEPS;
        bank -= x * Math.sin(u * Math.PI * 2) * Math.PI * 2 / VIEW_STEPS / VIEW_SECONDS;
    }
    // Half of it is stepping sideways, so that near and far slide past each other; the rest is turning.
    const loose = Math.max(eye.rush, eye.roam);
    const step = (0.27 + 0.15 * eye.roam) * (1 - eye.rush * 0.6) * (VERSE_Z + 4.8) * follow;
    const turn = (0.22 + 0.4 * loose) * follow;
    // A step back keeps the far end of a row in the picture.
    const back = BACK * across * across * (1 - loose) * follow;
    eye.position.add(new THREE.Vector3(across * step, up * step * 0.7, back).applyQuaternion(eye.rotation));
    eye.rotation.multiply(new THREE.Quaternion().setFromEuler(
        new THREE.Euler(up * turn * 0.7, -across * turn, 0, 'YXZ')));
    eye.rotation.multiply(new THREE.Quaternion().setFromAxisAngle(ROLL_AXIS, -0.1 * Math.tanh(bank * 0.9) * follow));
    return eye;
};

/** The jolt of a blast going off, and the rumble of the dash into it: small turns of the camera that soon die away. */
export const shake = (scene: Scene, time: number, rush: number, amount: number, rotation: THREE.Quaternion) => {
    const since = time - scene.burst;
    const blow = since < 0 ? Math.max(0, 1 + since / (scene.burst - scene.launch)) ** 2 : Math.exp(-3.4 * since);
    const force = amount * (0.011 * blow + 0.006 * rush);
    if (force < 1e-5) return;
    rotation.multiply(new THREE.Quaternion().setFromEuler(new THREE.Euler(
        force * (Math.sin(time * 43) + 0.6 * Math.sin(time * 71 + 1)) * 0.7,
        force * (Math.sin(time * 37 + 2) + 0.6 * Math.sin(time * 61)) * 0.7,
        force * Math.sin(time * 31 + 4) * 0.8)));
};

export const makeRunner = (palette: Palette, shared: object) => {
    const geometry = new THREE.BufferGeometry();
    const at = new THREE.BufferAttribute(new Float32Array(SAMPLES * 6), 3).setUsage(THREE.DynamicDrawUsage);
    const next = new THREE.BufferAttribute(new Float32Array(SAMPLES * 6), 3).setUsage(THREE.DynamicDrawUsage);
    const share: number[] = [];
    const order: number[] = [];
    for (let i = 0; i < SAMPLES; i++) {
        share.push(i / (SAMPLES - 1), -1, i / (SAMPLES - 1), 1);
        if (i) order.push(i * 2 - 2, i * 2 - 1, i * 2, i * 2, i * 2 - 1, i * 2 + 1);
    }
    geometry.setAttribute('position', at);
    geometry.setAttribute('next', next);
    geometry.setAttribute('share', new THREE.Float32BufferAttribute(share, 2));
    geometry.setIndex(order);
    const occlude = `
            uniform sampler2D depthMap;
            uniform vec2 clip;
            float open(float depth) {
                float z = texture2D(depthMap,gl_FragCoord.xy/vec2(textureSize(depthMap,0))).r;
                return step(depth-.06,clip.x*clip.y/(clip.y-z*(clip.y-clip.x)));
            }`;
    const tones = { value: new Float32Array(TONES) };
    const settings = {
        transparent: true, depthTest: false, depthWrite: false, side: THREE.DoubleSide,
        blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor,
    } as const;
    const streak = new THREE.Mesh(geometry, new THREE.ShaderMaterial({
        ...settings,
        uniforms: { ...palette, ...shared, tones },
        vertexShader: commonShader + `
            uniform float pixels;
            uniform float tones[${TONES}];
            attribute vec3 next;
            attribute vec2 share;
            varying vec2 vAt;
            varying float vDepth, vRoom, vKeep, vTone;
            void main() {
                vec4 a = viewMatrix*vec4(position,1.);
                vec4 b = viewMatrix*vec4(next,1.);
                vec2 course = b.xy/min(-.2,b.z)-a.xy/min(-.2,a.z);
                vec2 side = length(course) < 1e-6 ? vec2(0.,1.) : normalize(vec2(-course.y,course.x));
                float taper = pow(1.-share.x,1.35);
                vDepth = -a.z;
                float least = 1.6*max(.3,vDepth)/(pixels*projectionMatrix[1][1]);
                float width = (.018+.15*taper)+blurOf(vDepth)*max(.3,vDepth)*.5;
                // Low notes sound next to the runner, high ones out at the tail.
                float at = min(share.x*1.2,1.)*${(TONES - 1).toFixed(1)};
                int k = int(min(at,${(TONES - 2).toFixed(1)}));
                vTone = mix(tones[k],tones[k+1],at-float(k))*smoothstep(0.,.05,share.x);
                // Right in front of the lens they would only be a coloured fog.
                vTone *= smoothstep(3.5,7.,vDepth);
                width = max(width,least);
                // Room on both sides for the marks the sound leaves.
                vRoom = 1.+(.06+.5*vTone*sqrt(taper))/width;
                a.xy += side*share.y*width*vRoom;
                gl_Position = projectionMatrix*a;
                vAt = share;
                vKeep = taper*smoothstep(.8,4.5,vDepth);
            }`,
        fragmentShader: commonShader + occlude + `
            varying vec2 vAt;
            varying float vDepth, vRoom, vKeep, vTone;
            void main() {
                float shown = open(vDepth);
                if (shown < .5) discard;
                float x = vAt.y*vRoom;
                // A hot thread inside a wider sheen, coming apart into colours towards the tail.
                float apart = .1+.5*vAt.x+.55*vTone;
                vec3 off = x+vec3(.3,0.,-.3)*apart;
                vec3 sheen = exp(-off*off*7.);
                float thread = exp(-x*x*mix(90.,26.,vAt.x));
                // Afterimages: the same body caught again and again.
                float beat = .72+.28*sin(vAt.x*95.-time*26.);
                vec3 light = mix(blaze,core,.45)*sheen*.5*beat + core*thread*3.4*(1.-vAt.x*.6);
                light = mix(light,blaze*(sheen*.35+thread*.9),day);
                light *= 1.-smoothstep(.72,1.,abs(x));
                // Hairlines left hanging where the runner was, as tall as their note is loud now.
                float mark = (time-vAt.x*${TRAIL_SECONDS})*78.;
                float fine = fwidth(mark);
                float hair = 1.-smoothstep(.04,.04+max(.1,fine),abs(fract(mark)-.5));
                hair *= (1.-smoothstep(.25,.6,fine))*(1.-smoothstep(.35,1.,abs(vAt.y)))*smoothstep(.04,.3,vTone);
                vec3 hue = mix(blaze,band(vAt.x*5.)*2.2,.36);
                light += mix(hue,core,.25)*hair*.95*mix(1.,.5,day);
                float a = vKeep;
                gl_FragColor = vec4(light*a,a*day*clamp(max(max(thread,sheen.g*.35),hair*.4),0.,1.));
            }`,
    }));
    const head = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), new THREE.ShaderMaterial({
        ...settings,
        uniforms: { ...palette, ...shared },
        vertexShader: commonShader + `
            varying vec2 vAt;
            varying float vDepth;
            void main() {
                vec4 a = viewMatrix*vec4(runner.xyz,1.);
                vDepth = -a.z;
                vAt = position.xy;
                a.xy += position.xy*(.95+.25*pulse);
                gl_Position = vDepth < .4 ? vec4(2.,2.,2.,1.) : projectionMatrix*a;
            }`,
        fragmentShader: commonShader + occlude + `
            varying vec2 vAt;
            varying float vDepth;
            void main() {
                float r = length(vAt);
                float ray = exp(-abs(vAt.y)*46.-abs(vAt.x)*4.2)+.6*exp(-abs(vAt.x)*54.-abs(vAt.y)*7.);
                float body = exp(-r*r*340.)*9.+exp(-r*r*60.)*1.3;
                float glow = exp(-r*5.5)*.42;
                // Its glow spills round the edges of what it passes behind.
                float shown = mix(.16,1.,open(vDepth))*(1.-smoothstep(.75,1.,r))*runner.w*smoothstep(.4,1.5,vDepth);
                vec3 light = core*(body+ray*1.5)+blaze*glow;
                light = mix(light,blaze*(body*.16+ray*.5+glow),day);
                gl_FragColor = vec4(light*shown,min(1.,body+glow)*shown*day);
            }`,
    }));
    for (const mesh of [streak, head]) mesh.frustumCulled = false;
    streak.renderOrder = 3;
    head.renderOrder = 4;
    const point = new THREE.Vector3();
    const older = new THREE.Vector3();
    return {
        meshes: [streak, head],
        tones: tones.value,
        /** Lays the streak along where the runner has been. */
        draw(route: Waypoint[], time: number, shown: boolean) {
            streak.visible = head.visible = shown && route.length > 0;
            if (!streak.visible) return;
            along(route, time, point);
            palette.runner.value.set(point.x, point.y, point.z, 1);
            for (let i = 0; i < SAMPLES; i++) {
                along(route, time - TRAIL_SECONDS * (i + 1) / (SAMPLES - 1), older);
                for (const k of [i * 2, i * 2 + 1]) {
                    at.setXYZ(k, point.x, point.y, point.z);
                    next.setXYZ(k, older.x, older.y, older.z);
                }
                point.copy(older);
            }
            at.needsUpdate = true;
            next.needsUpdate = true;
        },
        dispose() {
            for (const mesh of [streak, head]) {
                mesh.geometry.dispose();
                mesh.material.dispose();
            }
        },
    };
};
