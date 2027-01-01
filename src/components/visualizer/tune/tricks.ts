import { interactionPose } from './interactions';
import type { Pose } from './mood';
import { type Doing, EDGE, type TrickId } from './pet';

// How a little doing (pet.ts) moves the figure: the mood's pose with the doing's hands, eyes, feet and hops
// laid over it, frame by frame from the doing's age. Every figure has the same joints (actor.ts, portraits.ts), so
// one timeline serves every character. In and out (EDGE) the hands are down and a sit passes through a crouch, so
// a doing never snaps into or out of its pose. Calm themes stretch complete actions to fit their duration and run looping moves at half speed.

type Moment = {
    /** Seconds into the doing's moves (its clock: slowed for a calm theme). */
    c: number;
    d: Doing;
    /** The hands are free (a listen or look stop): elsewhere only the face and head take part. */
    hands: boolean;
};

const cycle = (c: number, per: number, count: number) => Math.floor(c / per) % count;

const interact = ({ d }: Moment) => interactionPose(d);

/** Beat by beat of each doing, as changes to the pose. */
const ON: Record<TrickId, (m: Moment) => Partial<Pose>> = {
    stretch: ({ d }) => {
        const phase = (d.age - EDGE) / (d.length - 2 * EDGE);
        const tall = phase >= 0.3 && phase < 0.8;
        return { dip: phase < 0.2 ? 1 : tall ? -1 : 0, eyes: 'closed', up: tall };
    },
    yawn: ({ hands }) => ({ arms: hands ? 'mouth' : 'down', eyes: 'closed' }),
    swingLegs: ({ c }) => ({ low: 2, kick: cycle(c, 0.4, 2) ? 1 : -1, gaze: [0, 1, 0, -1][cycle(c, 1.6, 4)] }),
    lookAround: ({ c }) => ({ gaze: [-1, -1, 0, 1, 1, 0][cycle(c, 0.6, 6)], up: cycle(c, 1.8, 3) === 2 }),
    scratch: ({ c }) => ({ arms: 'head', side: cycle(c, 0.15, 2), eyes: cycle(c, 1, 3) === 1 ? 'closed' : 'auto' }),
    rubEyes: ({ c }) => ({ arms: 'eyes', side: cycle(c, 0.2, 2), eyes: 'closed' }),
    doze: ({ c, hands }) => ({ eyes: 'closed', dip: Math.sin(c * 1.4) > 0.2 ? 1 : 0, arms: hands ? 'hold' : 'down' }),
    read: interact,
    watchTV: interact,
    toss: interact,
    drink: ({ c, hands }) => {
        const sip = hands && c % 2.6 > 1.5;
        return { arms: hands ? (sip ? 'mouth' : 'hold') : 'down', eyes: sip ? 'closed' : 'auto' };
    },
    hum: ({ c }) => ({ eyes: cycle(c, 1.2, 3) ? 'closed' : 'auto', gaze: cycle(c, 0.8, 2) ? 1 : -1 }),
    bubbles: () => ({ up: true }),
    yoyo: () => ({ arms: 'out', eyes: 'down' }),
    juggle: () => ({ arms: 'hold', up: true }),
    paperPlane: ({ c }) => (c < 0.9 ? { arms: 'hold', eyes: 'down' } : c < 1.4 ? { arms: 'out', gaze: 1 } : { gaze: 1, up: true }),
    butterfly: ({ c, d }) => {
        const hop = c % 1.8 > 1.3;
        return { gaze: Math.sin(c * 2 + d.variant * 6) > 0 ? 1 : -1, up: true, air: hop ? 1 : 0 };
    },
    kickStone: ({ c }) => (c > 0.8 && c < 1.15 ? { kick: 1, step: 3, gaze: 1 } : { eyes: c < 0.8 ? 'down' : 'auto', gaze: 1 }),
    tinker: ({ c }) => ({ arms: c % 1.2 < 0.7 ? 'out' : 'down', gaze: 1 }),
    spin: ({ c }) => ({ flip: cycle(c, 0.2, 2) === 1, air: cycle(c, 0.4, 2) }),
    umbrella: ({ hands }) => ({ arms: hands ? 'head' : 'down', side: 0, up: true }),
    stargaze: () => ({ up: true }),
    smellFlower: ({ c }) => ({ arms: 'mouth', eyes: c > 0.6 ? 'closed' : 'auto' }),
    petCat: ({ c }) => ({ arms: c % 1 < 0.6 ? 'low' : 'out', eyes: 'down', gaze: 1 }),
    catchSnow: ({ c }) => ({ arms: 'out', up: c % 2 < 1.2, eyes: c % 2 < 1.2 ? 'auto' : 'down' }),
    moonGaze: () => ({ up: true }),
    kite: () => ({ arms: 'out', up: true, gaze: 1 }),
    heartHands: () => ({ arms: 'chest', eyes: 'closed' }),
    // Eyes level: looking up would show a row of them over the glasses.
    sunglasses: () => ({ gaze: 0, up: false }),
    birdOnHead: ({ c }) => ({ up: true, gaze: cycle(c, 1.5, 2) ? 1 : 0 }),
    fireflies: ({ c, d }) => ({ gaze: Math.round(Math.sin(c * 1.3 + d.variant * 6)), up: Math.cos(c * 1.3) > 0 }),
    fish: ({ c }) => ({ arms: 'hold', eyes: c % 1.6 < 0.8 ? 'down' : 'auto' }),
    waveBye: ({ d }) => {
        const phase = (d.age - EDGE) / (d.length - 2 * EDGE);
        const sway = Math.round(Math.sin(phase * Math.PI * 4));
        return { sway, step: sway < 0 ? 3 : sway > 0 ? 1 : 0, eyes: 'closed' };
    },
};

/** A doing in its in or out stretch, or none: the hands down, a crouch, no hop. */
export function edgeOf(d: Doing) {
    return d.originalLength !== undefined || d.length <= EDGE * 2 || d.age < EDGE || d.length - d.age < EDGE;
}

/**
 * The pose to draw: the mood's, with the doing laid over it. `hands` false (tea, the fire, the plane, the desk, the
 * guitar) keeps the hands as the act has them. The beat's nod and step give way to the doing.
 */
export function perform(pose: Pose, d: Doing | null, hands: boolean): Pose {
    if (!d) return pose;
    const base: Pose = { ...pose, dip: 0, step: 0, sway: 0 };
    if (edgeOf(d)) {
        // The downbeat itself leaves a grounded frame to crouch. Once airborne the jump owns every frame.
        if (pose.air > 0) return pose;
        // Into or out of a sit through the crouch; a figure already sitting the interlude out stays down.
        // The TV has its own sit and rise. Keep the crouch even if interrupted on the first frame of rising.
        const gettingUp = d.id === 'watchTV' && d.originalLength !== undefined
            && (interactionPose({ ...d, age: d.length - EDGE, length: d.originalLength }).low ?? 0) > 0;
        const low = (d.id === 'swingLegs' || gettingUp) && pose.low < 2 ? 1 : pose.low;
        return { ...base, low };
    }
    const c = d.clock;
    const action = ON[d.id];
    const patch = action({ c, d, hands });
    // Sheet props such as the television sit on the ground even when the music calls for a jump.
    const air = action === interact ? patch.air ?? 0 : Math.max(pose.air, patch.air ?? 0);
    const merged: Pose = { ...base, ...patch, air };
    // The hands stay as the act has them where they are busy.
    if (!hands) merged.arms = pose.arms;
    // A crouching or sitting figure keeps its feet on the ground and does not nod (as in the mood).
    if (merged.low > 0) {
        merged.air = 0;
        merged.dip = 0;
        merged.sway = 0;
        merged.step = 0;
    }
    return merged;
}
