import type { Line } from '../../../types';

// What the character does with the music and the lyrics, decided once per scene frame. The stage script says where
// it is and what it holds; at the free stops (listen, look) the mood picks a pose instead: nod or step on the beat,
// jump on the downbeats of a loud passage, sway through a repeated line, sit out an interlude, and rise
// at a line as it starts. A pose holds at least MIN_HOLD and changes on a beat, and crouching sits between standing,
// sitting and jumping, so nothing flickers.
//
// The beat comes from beat_this' list when 智能动感模式 has one for this track (the runtime passes it), otherwise
// from bass onsets; loudness from the playback analyser's power, which is 0..255 and breathes 0..40 without a signal.

/** At rest unless a little doing brings the hands to the face or holds a prop. */
export type Arms = 'down' | 'mouth' | 'eyes' | 'head' | 'hold' | 'chest' | 'out' | 'low';
export type Pose = {
    /** Art pixels the whole figure is off the ground: a jump. */
    air: number;
    /** 1 to dip a pixel, -1 to stand on tiptoe. The planted feet stay on the ground. */
    dip: number;
    /** 0 standing, 1 crouched (between standing and sitting, before and after a jump), 2 sitting. */
    low: number;
    /** A foot lifted, in walk-frame numbering: 1 the left, 3 the right, 0 both down. */
    step: number;
    arms: Arms;
    /** Weight shift in whole art pixels: left, centred or right. */
    sway: number;
    /** Alternating hand positions when rubbing sleepy eyes or scratching. */
    side: number;
    /** Eyes up at the lyrics. */
    up: boolean;
    /** A walk paused for a quiet stretch: the feet stand on a contact frame rather than freeze mid-step. */
    halt: boolean;
    /** Set by a little doing, otherwise 'auto' (open, blinking): shut, or down at what the hands hold. */
    eyes: 'auto' | 'closed' | 'down';
    /** Where the eyes look sideways, -1..1, or null for the act's own glance. */
    gaze: number | null;
    /** Sitting, a foot swung out: -1 the left, 1 the right, 0 none. */
    kick: number;
    /** Drawn mirrored: a turn. */
    flip: boolean;
};

export const REST: Pose = { air: 0, dip: 0, low: 0, step: 0, arms: 'down', sway: 0, side: 0, up: false, halt: false, eyes: 'auto', gaze: null, kick: 0, flip: false };

export type Cue = { start: number; end: number; hook: boolean };

/** The sung lines, each marked `hook` when its words come back elsewhere in the song: most often the chorus. */
export function lyricCues(lines: readonly Line[]): Cue[] {
    const key = (line: Line) => line.fullText.toLowerCase().replace(/[\s\p{P}\p{S}]/gu, '');
    const counts = new Map<string, number>();
    for (const line of lines) {
        const k = key(line);
        if (k.length >= 2) counts.set(k, (counts.get(k) ?? 0) + 1);
    }
    return lines
        .filter(line => key(line).length > 0 && line.endTime > line.startTime)
        .map(line => ({ start: line.startTime, end: line.endTime, hook: (counts.get(key(line)) ?? 0) >= 2 }))
        .sort((a, b) => a.start - b.start);
}

export type BeatMark = { t: number; kind: 'beat' | 'downbeat' };

export type Hearing = {
    /** Song time, seconds. */
    now: number;
    /** Since the last step, seconds (a scene frame). */
    dt: number;
    /** audioPower and audioBands.bass, 0..255. */
    power: number;
    bass: number;
    /**
     * False while the analyser has nothing to read (the HiFi route, a paused or silent output), where the power is
     * a made-up breath: then loudness says nothing, and the character neither sits it out nor stops walking.
     */
    signal: boolean;
    /** beat_this' list while 智能动感模式 has it for this track; null otherwise. */
    beats: readonly BeatMark[] | null;
    /**
     * The time those beats are heard at: the audio clock less the output latency, without the lyric offsets that
     * `now` carries. Everything on the beat runs on it while there is a list.
     */
    heard: number;
    /** Jump height scale: the beat effect's strength; 0 keeps the character on the ground. */
    lift: number;
    /** Calm themes and reduced animation: nods and steps only, no jumps or swaying. */
    calm: boolean;
};

/** The act names where the mood picks the whole pose; elsewhere it only adds a nod and a glance. */
const FREE = new Set(['listen', 'look']);
const MIN_HOLD = 1.5;
const CROUCH = 0.16;
const LOOK_UP = 1.2;
const CUE_DURATION = 1.6;
/** Silence, or a gap between lines longer than this in a song that has lines, sits the character down. */
const BREAK = 4.5;
/** Walking stops for a quiet stretch, then goes on even if it lasts. */
const MAX_HOLD = 12;

export type Mood = 'idle' | 'nod' | 'step' | 'jump' | 'sway' | 'sit';

const ease = (value: number, target: number, dt: number, tau: number) => value + (target - value) * (1 - Math.exp(-dt / tau));

function lastAtOrBefore(list: readonly ({ t: number } | { start: number })[], time: number) {
    let lo = 0;
    let hi = list.length;
    while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        const item = list[mid];
        if (('t' in item ? item.t : item.start) <= time) lo = mid + 1;
        else hi = mid;
    }
    return lo - 1;
}

export function createMood() {
    let fast = 0;
    let mean = 0;
    let heardFor = 0;
    let bassLast = 0;
    let bassRise = 0;
    let bassSlow = 0;
    let quietFor = 0;
    let quiet = false;
    let loudFor = 0;
    let softFor = 0;
    let hype = false;
    // Beat clock: a running count whose fraction is the phase, so poses and the guitar strum follow it.
    let beatIndex = -1;
    let beatAt = -Infinity;
    let period = 0.5;
    let down = false;
    let onsets: number[] = [];
    let lastNow = -Infinity;
    // Pose state.
    let mood: Mood = 'idle';
    let since = 0;
    let low = 0;
    let lowSince = 0;
    let jumpAt = -Infinity;
    let jumpFor = 0.4;

    let holdFor = 0;

    /**
     * Loudness carries over a seek; the beat count and the pose start again. A sitting character still stands up
     * through the crouch (`low` steps down as ever); a jump simply ends, the time it was on being gone.
     */
    function restart() {
        down = false;
        beatIndex = -1;
        beatAt = -Infinity;
        period = 0.5;
        onsets = [];
        mood = 'idle';
        since = holdFor = 0;
        jumpAt = -Infinity;
    }

    function reset() {
        low = lowSince = 0;
        fast = mean = heardFor = bassLast = bassRise = bassSlow = quietFor = loudFor = softFor = 0;
        quiet = hype = false;
        restart();
        lastNow = -Infinity;
    }

    /** Advances the beat clock; true on the frame a new beat starts. */
    function hearBeat(h: Hearing) {
        if (h.beats && h.beats.length > 1) {
            const i = lastAtOrBefore(h.beats, h.heard);
            if (i < 0) return false;
            const next = h.beats[Math.min(i + 1, h.beats.length - 1)];
            period = Math.min(1.2, Math.max(0.25, next.t > h.beats[i].t ? next.t - h.beats[i].t : period));
            const fresh = i !== beatIndex;
            beatIndex = i;
            beatAt = h.beats[i].t;
            down = h.beats[i].kind === 'downbeat';
            return fresh;
        }
        // Without a list, an onset is the bass jumping within a frame (a kick; the analyser smooths a pad's swell into
        // a slope), at most one per 0.28 s.
        if (bassRise > Math.max(24, bassSlow * 0.25) && h.now - beatAt > 0.28 && h.power > 8) {
            if (beatAt > -Infinity && h.now - beatAt < 1.5) onsets = [...onsets.slice(-7), h.now - beatAt];
            const sorted = [...onsets].sort((a, b) => a - b);
            if (sorted.length >= 3) period = Math.min(1.2, Math.max(0.3, sorted[sorted.length >> 1]));
            beatIndex += 1;
            beatAt = h.now;
            down = beatIndex % 2 === 0;
            return true;
        }
        return false;
    }

    function choose(h: Hearing, cues: readonly Cue[], line: Cue | null) {
        const before = lastAtOrBefore(cues, h.now);
        const next = before + 1 < cues.length ? cues[before + 1] : null;
        const at = line ? before - 1 : before;
        const previous = at >= 0 ? cues[at] : null;
        const gap = cues.length > 0 && !line && (!next || next.start - h.now > BREAK) && (!previous || h.now - previous.end > 1);
        if (quiet || (gap && !hype)) return 'sit';
        if (hype) return h.calm || h.lift <= 0 ? 'step' : 'jump';
        if (line?.hook) return h.calm ? 'nod' : 'sway';
        if (fast > 20) return fast > mean * 0.9 ? 'step' : 'nod';
        return 'idle';
    }

    /**
     * One scene frame. `act` is the stage script's act at this moment. Returns the pose, the beat count (its fraction
     * the phase) for the props that move on the beat, and `hold`: walking should pause where it is (a quiet stretch).
     */
    function step(h: Hearing, cues: readonly Cue[], act: string) {
        const dt = Math.max(0, Math.min(0.25, h.dt));
        // A seek: count beats from here rather than replaying what was skipped.
        if (h.now < lastNow - 0.5 || h.now > lastNow + 3) restart();
        lastNow = h.now;
        const power = h.signal ? h.power : 0;
        const bass = h.signal ? h.bass : 0;
        fast = ease(fast, power, dt, 0.3);
        if (h.signal) heardFor += dt;
        mean = h.signal ? ease(mean, power, dt, Math.min(20, Math.max(0.5, heardFor))) : mean;
        bassSlow = ease(bassSlow, bass, dt, 0.45);
        bassRise = dt > 0 ? bass - bassLast : 0;
        bassLast = bass;
        quietFor = h.signal && fast < Math.max(6, mean * 0.3) ? quietFor + dt : 0;
        if (quietFor > 1.2) quiet = true;
        else if (!h.signal || fast > Math.max(10, mean * 0.45)) quiet = false;
        loudFor = fast > Math.max(60, mean * 1.18) ? loudFor + dt : 0;
        softFor = fast < mean * 1.02 ? softFor + dt : 0;
        if (loudFor > 1) hype = true;
        else if (softFor > 1.5) hype = false;
        const fresh = hearBeat(h);
        // The beat's own clock: a list's beats are on the heard time, onsets were caught on `now`.
        const clock = h.beats && h.beats.length > 1 ? h.heard : h.now;
        const phase = beatAt > -Infinity ? Math.min(1, Math.max(0, clock - beatAt) / period) : 0;
        const beat = Math.max(0, beatIndex) + phase;
        const i = lastAtOrBefore(cues, h.now);
        const line = i >= 0 && h.now < cues[i].end ? cues[i] : null;
        const age = line ? h.now - line.start : Infinity;
        const up = age < LOOK_UP;

        since += dt;
        const want = choose(h, cues, line);
        // Poses change on a beat when there is one, once the last has had its time; a jump lands first.
        const onBeat = fresh || beatAt === -Infinity || clock - beatAt > 1.2;
        const airborne = clock - jumpAt >= 0 && clock - jumpAt < jumpFor;
        if (want !== mood && since >= MIN_HOLD && onBeat && !airborne) {
            mood = want;
            since = 0;
        }
        // Standing, crouching and sitting one step at a time.
        const target = mood === 'sit' ? 2 : 0;
        lowSince += dt;
        if (low !== target && lowSince >= CROUCH) {
            low += Math.sign(target - low);
            lowSince = 0;
        }
        if (mood === 'jump' && fresh && (down || h.beats === null) && low === 0) {
            jumpAt = clock;
            jumpFor = Math.min(0.45, period * 0.85);
        }
        const flight = (clock - jumpAt) / jumpFor;
        const height = Math.max(1, Math.min(5, Math.round(3 * h.lift)));
        const air = flight >= 0 && flight < 1 ? Math.round(height * 4 * flight * (1 - flight)) : 0;
        // The crouch before a known downbeat and the landing after any jump.
        const nextDown = h.beats && mood === 'jump' && phase > 0.8;
        const landing = flight >= 1 && flight < 1 + CROUCH / jumpFor;
        const music = fast > 20 && !quiet;
        // Not while crouched or sitting: a dip there would put the feet below the ground.
        const dip = music && mood !== 'sit' && low === 0 && phase < 0.3 ? 1 : 0;

        // Only real quiet stops a walk, not a long gap between lines with the music still playing.
        if (act !== 'walk' || !quiet) holdFor = 0;
        if (!FREE.has(act)) {
            // Props keep their pose; a guitar still jumps with a loud passage, anything else nods along.
            const jumping = act === 'guitar' && mood === 'jump';
            const hold = act === 'walk' && quiet && (holdFor += dt) < MAX_HOLD;
            return {
                pose: { ...REST, up, dip: act === 'walk' || act === 'type' ? 0 : dip, air: jumping ? air : 0, halt: hold },
                beat,
                hold,
                kind: mood,
                cueing: false,
                busy: jumping,
            };
        }
        const opens = line !== null && (i === 0 || cues[i - 1].end < line.start - 3 || (line.hook && !cues[i - 1].hook));
        const cueing = opens && age < CUE_DURATION && mood !== 'jump' && low === 0;
        // Settle, gather, rise and settle again. Short lines get the glance without a rushed bounce.
        const span = line ? Math.min(CUE_DURATION, line.end - line.start, (cues[i + 1]?.start ?? Infinity) - line.start) : 0;
        const progress = cueing && span >= 0.8 ? age / span : 0;
        const rise = progress >= 0.1 && progress < 0.25 ? 1 : progress >= 0.34 && progress < 0.78 ? -1 : 0;
        // Reserve the centre crossing too, but leave room for a doing if a beat never came or has expired.
        const swaying = mood === 'sway' && low === 0 && clock >= beatAt && clock - beatAt < period;
        const sway = !cueing && swaying && phase >= 0.2 && phase < 0.8 ? (beatIndex % 2 ? -1 : 1) : 0;
        const step = !cueing && mood === 'step' && low === 0 && phase < 0.5 ? (Math.floor(beat) % 2 ? 1 : 3) : 0;
        const pose: Pose = {
            ...REST,
            air: mood === 'jump' ? air : 0,
            dip: cueing ? rise : mood === 'nod' ? dip : 0,
            low: low > 0 ? low : (mood === 'jump' && (nextDown || landing)) ? 1 : 0,
            step: sway ? (sway < 0 ? 3 : 1) : step,
            sway,
            up: up || cueing,
        };
        return { pose, beat, hold: false, kind: mood, cueing, busy: mood === 'jump' || cueing || swaying };
    }

    return { step, reset };
}

export type MoodFrame = ReturnType<ReturnType<typeof createMood>['step']>;
