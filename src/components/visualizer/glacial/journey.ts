import { Quaternion, Vector3 } from 'three';
import type { Line } from '../../../types';
import { createVisualizerRng, visualizerHash01 } from '../visualizerSeedHash';

// The runner's route. Each lyric line is one detonation. Time crawls while the line is sung, then
// snaps back to full speed for the dash past that blast and into the next one. Everything here is a
// function of song time, so a seek lands on the same picture as playing there.

/** How fast the world moves while a line is sung, as a share of the blast's own full expansion per second. */
export const CRAWL = 0.026;
/** Where the lyric hangs, and where the camera stands, in front of the blast. */
export const VERSE_Z = 4.6;
export const STAND = 9.4;
export const FOV = 50;

/** How long one wordless blast lasts, about. */
const INTERLUDE = 9;
/** After its last word a line keeps its blast this long before a break moves on. */
const REST = 2.6;
/** What is left of a gap must be worth a blast of its own. */
const SHORTEST = 3.8;
/** Before the first line there is no blast to stay with, so a shorter wait gets its own. */
const OPENING = 1.5;
/** A held line that is heard on after another has passed over it is gone back to if this much of it is left. */
const RETURN = 1.2;
/** Planned past the last line, as the length of a song may not be known, or not yet. */
const HORIZON = 1800;
const MOST = 2400;
const UP = new Vector3(0, 1, 0);

const clamp01 = (x: number) => Math.min(1, Math.max(0, x));
/** Away at once, then a long glide in: most of the ground is covered by half-time, and there is no stop at the end. */
const glide = (x: number) => 1 - (1 - x ** 1.9) ** 3.4;
/** Starts from rest and levels off at 1. */
const settle = (x: number) => x <= 0 ? 0 : 1 - Math.exp(-x * x / (x + 1.2));

/** A line of bare punctuation or an empty one is a break; the parser fills long gaps with such lines. */
export const hasWords = (line: Line) => /[\p{L}\p{N}]/u.test(line.fullText);

/**
 * Ways from one blast to the next: past its side, over the top, underneath, slung right around it,
 * or straight on while the light winds round the line of flight.
 */
export const MOVES = ['sweep', 'climb', 'dive', 'circle', 'spiral'] as const;
export type Move = typeof MOVES[number];

/** What is made of the wreckage where there are no words. */
export const FORMS = ['ring', 'flake', 'helix', 'wave'] as const;
export type Form = typeof FORMS[number];

interface Flight {
    /** Where the dash ends, seen from the blast being left. */
    landing: Vector3;
    /** How far the path is pulled aside on the way out and on the way in. */
    out: Vector3;
    into: Vector3;
    /** How far round the next blast faces, and how hard the camera leans. */
    turn: number;
    lean: number;
    /** How closely the camera keeps its eyes on the blast it is rounding. */
    watch?: number;
}

const flightOf = (move: Move, side: number, far: number, a: number, b: number): Flight => {
    const at = (x: number, y: number, z: number) => new Vector3(x * side, y, z);
    switch (move) {
        case 'climb':
        case 'dive': {
            const up = move === 'climb' ? 1 : -1;
            return {
                landing: at(2.2, up * (9 + 4 * a), -3 - far * 0.5), out: at(1.2, up * 4.5, 0), into: at(0, up * 4, 0),
                turn: -side * (0.1 + 0.4 * b), lean: side * 0.16,
            };
        }
        case 'circle':
            return {
                landing: at(-6.5, 2.4 * (a - 0.5), -11), out: at(14, 1.5, -2), into: at(13, 2.5 * (b - 0.5), -10),
                turn: side * (1.7 + 0.5 * a), lean: side * 0.42, watch: 0.8,
            };
        case 'spiral':
            return {
                landing: at(5, 3 * (a - 0.5), -9 - far), out: at(7.5, 4, 0), into: at(-1, -5, 0),
                turn: -side * (0.15 + 0.3 * b), lean: -side * 0.3,
            };
        case 'sweep':
            return {
                landing: at(4.2, 0.6 - a * 1.2, -8 - far), out: at(4.8, 0.4, 0), into: at(4.2, 0.4, 0),
                turn: -side * (0.3 + 0.34 * b), lean: side * 0.13,
            };
    }
};

export interface Scene {
    /** Index into the lyric lines, or -1 for a blast without words. */
    verse: number;
    start: number;
    end: number;
    /**
     * The dash into this scene begins at `launch`; the blast has burst and time has stopped by `burst`,
     * while the camera is still gliding in until `arrive`. The dash out of it begins at `depart`.
     */
    launch: number;
    burst: number;
    arrive: number;
    depart: number;
    origin: Vector3;
    yaw: number;
    side: number;
    seed: number;
    /** How the dash into this scene goes. */
    move: Move;
    flight: Flight;
    /** What stands here if nothing is sung. */
    form: Form;
}

/** From blast-local space (the camera looks down -z) to the world. */
export const toWorld = (scene: Scene, x: number, y: number, z: number) =>
    new Vector3(x, y, z).applyAxisAngle(UP, scene.yaw).add(scene.origin);

export const planJourney = (lines: Line[], duration = 0, seed: string | number = ''): Scene[] => {
    const song = Math.floor(createVisualizerRng(`journey:${seed}`)() * 1e6);
    const spans: { verse: number; start: number; end: number }[] = [];
    let clock = 0;
    const fill = (until: number, open = false) => {
        const from = spans.length ? clock + REST : clock;
        const gap = until - from;
        if (gap < (spans.length ? SHORTEST : OPENING)) return;
        // Towards an open end every step is the same, so that learning the length later moves nothing.
        const count = open ? Math.min(MOST, Math.ceil(gap / INTERLUDE)) : Math.max(1, Math.round(gap / INTERLUDE));
        const step = open ? INTERLUDE : gap / count;
        for (let i = 0; i < count; i++) spans.push({ verse: -1, start: from + step * i, end: from + step * (i + 1) });
    };
    const sung = lines.map((line, verse) => ({ line, verse })).filter(({ line }) => hasWords(line));
    let held: typeof sung = [];
    sung.forEach((entry, i) => {
        const { line, verse } = entry;
        const until = sung.at(i + 1)?.line.startTime ?? Infinity;
        held.push(entry);
        // Of lines that begin together the last is the one shown.
        if (until <= line.startTime) return;
        fill(line.startTime);
        clock = Math.max(line.startTime, Math.min(line.endTime, until));
        spans.push({ verse, start: line.startTime, end: clock });
        for (;;) {
            held = held.filter(({ line: { endTime } }) => endTime - clock > RETURN);
            const back = held.at(-1);
            if (!back || until - clock <= RETURN) break;
            const end = Math.min(back.line.endTime, until);
            spans.push({ verse: back.verse, start: clock, end });
            clock = end;
        }
    });
    fill(Math.max(duration, clock + HORIZON), true);

    const scenes: Scene[] = [];
    let yaw = 0;
    let form: Form | undefined;
    const origin = new Vector3();
    spans.forEach((span, i) => {
        const roll = (salt: number) => visualizerHash01(song, i, salt);
        const length = span.end - span.start;
        const side = i % 2 ? 1 : -1;
        const before = scenes.at(-1);
        const room = before ? span.start - before.end : 0;
        // Never the same way twice running; going right round takes a line long enough to arrive in.
        const choice = MOVES.filter(move => move !== before?.move && (move !== 'circle' || length > 1.6));
        const move = before ? choice[Math.floor(roll(11) * choice.length)] : 'sweep';
        const flight = flightOf(move, before?.side ?? side, Math.min(6, length * 1.6), roll(3), roll(5));
        if (before) {
            // The next blast lies ahead of where the dash ends.
            const landing = toWorld(before, flight.landing.x, flight.landing.y, flight.landing.z);
            yaw = before.yaw + flight.turn;
            origin.copy(landing).sub(new Vector3(0, 0, VERSE_Z + STAND).applyAxisAngle(UP, yaw));
        }
        // A break leaves time for a longer way round.
        const early = 0.72 + (move === 'sweep' ? 0 : 0.5 * clamp01((room - 0.8) / 1.5));
        const launch = before
            ? Math.max(before.end - Math.min(0.24, (before.end - before.start) * 0.16), span.start - early)
            : span.start - 1.05;
        const burst = span.start + Math.min(0.3, length * 0.25);
        const arrive = span.start + Math.min(1.15, length * 0.5);
        if (before) before.depart = launch;
        if (span.verse < 0) {
            const others = FORMS.filter(item => item !== form);
            form = others[Math.floor(roll(13) * others.length)];
        }
        scenes.push({ ...span, launch, burst, arrive, depart: Infinity, origin: origin.clone(), yaw, side, seed: Math.floor(roll(7) * 1e6), move, flight, form: form ?? 'ring' });
    });
    return scenes;
};

/** The scene being dashed into or stood in at this moment. */
export const sceneAt = (scenes: Scene[], time: number) => {
    let low = 0;
    let high = scenes.length;
    while (low < high) {
        const mid = (low + high) >>> 1;
        if (scenes[mid].launch <= time) low = mid + 1;
        else high = mid;
    }
    return Math.max(0, low - 1);
};

/** How far a blast has got: 0 unlit, 1 where time stops, above that the slow creep and then the release. */
export const blastAge = (scene: Scene, time: number) => {
    const u = clamp01((time - scene.launch) / (scene.burst - scene.launch));
    const burst = 1 - (1 - u) ** 3;
    const release = Math.max(0, time - scene.depart);
    return burst + CRAWL * Math.max(0, time - scene.burst) + 2.1 * release * release / (release + 0.16);
};

const pose = (scene: Scene, time: number) => {
    // The circling is already under way while the camera glides in, so one runs into the other.
    const still = Math.max(0, time - scene.launch);
    const roam = settle((time - scene.end) * 0.34);
    // Circle the hanging words the way a runner looks round mid-stride; drift on into the debris in a break.
    const turn = scene.side * (0.3 - 0.56 * settle(still * 0.34) - 0.3 * roam);
    const reach = STAND + 0.5 - 1.1 * settle(still * 0.3) - 1.6 * roam;
    const position = toWorld(scene,
        Math.sin(turn) * reach - scene.side * 1.1 * roam,
        0.28 * Math.sin(still * 0.21) - 0.25 + 0.7 * roam,
        VERSE_Z + Math.cos(turn) * reach);
    const target = toWorld(scene, 0, 0.5 * roam, VERSE_Z * (1 - roam));
    const { x, y, z } = target.sub(position);
    return { position, yaw: Math.atan2(-x, -z), pitch: Math.atan2(y, Math.hypot(x, z)), roll: scene.side * 0.022 * Math.cos(still * 0.3), roam };
};

/** How much of a blast is still to be seen: it thins out while the next one is run into, and is gone on arrival. */
export const lingering = (scenes: Scene[], index: number, time: number) => {
    const next = scenes.at(index + 1);
    if (!next) return 1;
    const u = clamp01(((time - next.launch) / (next.arrive - next.launch) - 0.35) / 0.6);
    return 1 - u * u * (3 - 2 * u);
};

const wrap = (angle: number) => Math.atan2(Math.sin(angle), Math.cos(angle));
const eulerY = new Quaternion();
const eulerX = new Quaternion();
const eulerZ = new Quaternion();
const X = new Vector3(1, 0, 0);
const Z = new Vector3(0, 0, 1);

/**
 * Where the camera would be if it only minded the blasts, how hard it is running (0 standing in the
 * stopped world, 1 mid-dash) and how free it is of words to keep in the picture.
 */
export const runnerAt = (scenes: Scene[], time: number) => {
    const index = sceneAt(scenes, time);
    const here = pose(scenes[index], time);
    let { position, yaw, pitch, roll, roam } = here;
    let rush = 0;
    const from = scenes.at(index - 1);
    if (index > 0 && from && time < scenes[index].arrive) {
        const u = clamp01((time - scenes[index].launch) / (scenes[index].arrive - scenes[index].launch));
        const e = glide(u);
        const last = pose(from, time);
        const swing = 4 * e * (1 - e);
        const { out, into, lean, watch = 0 } = scenes[index].flight;
        // How fast the ground goes by, as a share of the fastest it gets.
        rush = Math.min(1, (glide(Math.min(1, u + 0.01)) - glide(Math.max(0, u - 0.01))) / 0.02 / 1.79) ** 1.4;
        // One bend: pulled aside on the way out and again on the way in, never through the words.
        const course = here.position.clone().sub(last.position);
        const bend = (a: number, b: number) => out.clone().multiplyScalar(3 * a).addScaledVector(into, 3 * b).applyAxisAngle(UP, from.yaw);
        position = last.position.addScaledVector(course, e).add(bend(e * (1 - e) ** 2, e * e * (1 - e)));
        course.add(bend((1 - e) * (1 - 3 * e), e * (2 - 3 * e)));
        roam = last.roam + (roam - last.roam) * e;
        yaw = last.yaw + wrap(yaw - last.yaw) * e;
        pitch = last.pitch + (pitch - last.pitch) * e;
        // In full flight the camera looks where it is going, or at what it is going round.
        const v = clamp01((e - 0.5) / 0.4);
        course.normalize().lerp(from.origin.clone().sub(position).normalize(), watch * (1 - v * v * (3 - 2 * v)));
        const ahead = 0.85 * swing ** 0.7;
        yaw += wrap(Math.atan2(-course.x, -course.z) - yaw) * ahead;
        pitch += (Math.atan2(course.y, Math.hypot(course.x, course.z)) - pitch) * ahead * 0.8;
        roll = last.roll + (roll - last.roll) * e + lean * swing;
    }
    const rotation = eulerY.setFromAxisAngle(UP, yaw).clone()
        .multiply(eulerX.setFromAxisAngle(X, pitch)).multiply(eulerZ.setFromAxisAngle(Z, roll));
    return { index, position, rotation, rush, roam };
};
