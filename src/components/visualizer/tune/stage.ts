import { type Grid, terrain } from './grid';
import { type Pose, REST } from './mood';

// The character's script through a scene: where it walks, stops and what it does at each moment.
// Stops use world coordinates, so a resize doesn't change the walk cycle.
/** Walking speed in screen widths per second. */
const WALK_SPEED = 0.09;
const GAIT_STRIDE = 3;
type Stop = [number, 'type' | 'listen' | 'tea' | 'guitar' | 'look' | 'warm', number];
const scripts: Stop[][] = [
    [],
    [[0.2, 'guitar', 14], [0.52, 'look', 6], [0.84, 'guitar', 12]],
    [[0.3, 'type', 12], [0.53, 'listen', 8], [0.75, 'tea', 7], [0.91, 'guitar', 12], [0.13, 'look', 6]],
    [[0.32, 'warm', 14], [0.7, 'look', 6], [0.12, 'look', 5]],
];

function actorAt(stops: Stop[], world: number, t: number) {
    const walk = (i: number) => (stops[(i + 1) % stops.length][0] - stops[i][0]) * world / WALK_SPEED;
    const duration = stops.reduce((sum, s, i) => sum + s[2] + Math.abs(walk(i)), 0);
    let time = ((t % duration) + duration) % duration;
    for (let i = 0; i < stops.length; i++) {
        const [x, act, stay] = stops[i];
        if (time < stay) return { x: x * world, act, dir: 0, time };
        time -= stay;
        const dir = Math.sign(walk(i));
        if (time < Math.abs(walk(i))) return { x: x * world + dir * WALK_SPEED * time, act: 'walk', dir, time };
        time -= Math.abs(walk(i));
    }
    return { x: stops[0][0] * world, act: stops[0][1], dir: 0, time: 0 };
}

export const hillGround = (g: Grid, x: number) =>
    Math.floor(g.floor + g.rows * (0.04 - 0.1 * terrain(x / (g.cols * 0.45) + 0.3, 5)));

/**
 * `t` runs the scenery; `walk`, the script's own clock, runs the character: the runtime stops it for a quiet stretch,
 * so the character stands still where it is while the rain and the clouds go on. `pose` comes from the mood.
 */
export function stage(g: Grid, scene: number, t: number, walk = t, pose: Pose = REST) {
    const stops = scripts[scene];
    if (!stops.length) {
        return { scene, t, gait: 0, world: g.cols, cam: 0, x: g.cols * (0.5 + Math.sin(t * 0.21) * 0.12),
            y: g.horizon + Math.sin(t * 0.33) * g.rows * 0.018, act: 'fly', dir: 0, time: t, pose };
    }
    const world = scene === 3 ? 2.6 : 3;
    const actor = actorAt(stops, world, walk);
    let avg = 0;
    for (let i = 0; i < 8; i++) avg += actorAt(stops, world, walk - 0.2 * i).x / 8;
    // The scenery scrolls in whole cells. The character is placed against the unrounded camera and rounded once: a
    // world position and a camera rounded each on its own differ by a cell one frame and not the next, so a walk
    // that the camera follows twitches a cell back and forth. This way it stands still on screen while followed.
    const view = Math.max(0, Math.min(world - 1, avg - 0.5)) * g.cols;
    const cam = Math.floor(view);
    const x = Math.round(actor.x * g.cols - view) + cam;
    // Four walk frames (contact, left passing, contact, right passing), one per GAIT_STRIDE art pixels walked,
    // so the feet keep pace with the ground at any window size. An art pixel is min(cols, 2 rows) / 115 cells.
    const walked = actor.time * WALK_SPEED * g.cols * 115 / Math.min(g.cols, 2 * g.rows);
    const stride = Math.floor(walked / GAIT_STRIDE) % 4;
    // A walk held for a quiet stretch stands on the contact frame next to where it stopped.
    const gait = actor.act === 'walk' ? (pose.halt ? stride & ~1 : stride) : 0;
    let y = scene === 1 ? hillGround(g, x) : g.floor;
    if (actor.act === 'type') y -= 4;
    if (scene === 2 && actor.act === 'guitar') y -= 3;
    return { ...actor, gait, t, scene, world: g.cols * world, cam, x: x - cam, y: y + 0.85, pose };
}

export type Stage = ReturnType<typeof stage>;

/** The script's act at this moment, before anything is drawn: the mood needs it to pick a pose. */
export const actAt = (scene: number, walk: number) =>
    scripts[scene].length ? actorAt(scripts[scene], scene === 3 ? 2.6 : 3, walk).act : 'fly';
