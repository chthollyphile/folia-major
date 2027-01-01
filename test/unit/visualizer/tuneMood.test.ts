import { describe, expect, it } from 'vitest';
import { createPreviewAudio, PREVIEW_BEAT_COUNT, updatePreviewAudio } from '../../../src/components/visualizer/preview/previewAudio';
import { contrast, keywordTones, readable } from '../../../src/components/visualizer/tune/keywords';
import { prepareLyrics, pixelFont } from '../../../src/components/visualizer/tune/lyrics';
import { type BeatMark, createMood, type Cue, type Hearing, lyricCues, type Pose } from '../../../src/components/visualizer/tune/mood';
import { Grid } from '../../../src/components/visualizer/tune/grid';
import { stage } from '../../../src/components/visualizer/tune/stage';
import { nextScene, normalizeScene } from '../../../src/components/visualizer/tune/tuning';
import type { Theme } from '../../../src/types';

const line = (fullText: string, startTime: number, endTime = startTime + 3) => ({ fullText, startTime, endTime, words: [] });
const FPS = 30;

/** A 120 bpm beat list, a downbeat every fourth beat. */
const beats: BeatMark[] = Array.from({ length: 400 }, (_, i) => ({ t: i * 0.5, kind: i % 4 === 0 ? 'downbeat' : 'beat' }));

type Frame = { now: number; busy: boolean; cueing: boolean; pose: Pose; beat: number; hold: boolean };

function run(options: {
    seconds: number;
    cues: Cue[];
    power: (now: number) => number;
    bass?: (now: number) => number;
    list?: BeatMark[] | null;
    calm?: boolean;
    act?: string;
    /** heard − now: the beat list's clock trails (negative) or leads the lyric clock. */
    lag?: number;
    signal?: boolean;
}) {
    const mood = createMood();
    const frames: Frame[] = [];
    for (let k = 0; k < options.seconds * FPS; k++) {
        const now = k / FPS;
        const hearing: Hearing = {
            now,
            dt: 1 / FPS,
            power: options.power(now),
            bass: options.bass?.(now) ?? options.power(now),
            signal: options.signal ?? true,
            beats: options.list === undefined ? beats : options.list,
            heard: now + (options.lag ?? 0),
            lift: 1,
            calm: options.calm ?? false,
        };
        frames.push({ now, ...mood.step(hearing, options.cues, options.act ?? 'look') });
    }
    return frames;
}

describe('Tune mood', () => {
    it('marks lines whose words come back as hooks and skips empty ones', () => {
        const cues = lyricCues([line('Hold on', 0), line('', 4), line('the night', 8), line('Hold on!', 12)]);
        expect(cues.map(cue => cue.hook)).toEqual([true, false, true]);
    });

    it('jumps on the downbeats of a loud passage, landing between and never teleporting', () => {
        // Quiet verse, then a loud stretch from 20 s.
        const frames = run({ seconds: 40, cues: [], power: now => (now < 20 ? 90 : 200) });
        const loud = frames.filter(f => f.now > 26);
        expect(Math.max(...loud.map(f => f.pose.air))).toBeGreaterThanOrEqual(2);
        for (const f of loud) if (f.pose.air > 0) expect(f.now % 2, `airborne at ${f.now}`).toBeLessThan(0.5);
        for (let k = 1; k < frames.length; k++) {
            expect(Math.abs(frames[k].pose.air - frames[k - 1].pose.air)).toBeLessThanOrEqual(2);
            expect(Math.abs(frames[k].pose.low - frames[k - 1].pose.low)).toBeLessThanOrEqual(1);
        }
        expect(frames.filter(f => f.now < 20).every(f => f.pose.air === 0)).toBe(true);
    });

    it('stays on the ground with a calm theme', () => {
        const frames = run({ seconds: 30, cues: lyricCues([line('la la', 4), line('la la', 10)]), power: () => 220, calm: true });
        expect(frames.every(f => f.pose.air === 0 && f.pose.sway === 0)).toBe(true);
        expect(frames.some(f => f.pose.dip === 1 || f.pose.step > 0)).toBe(true);
    });

    it('dips then stands tall for the opening line and shifts weight through the chorus', () => {
        const cues = lyricCues([line('sing it again', 10, 16), line('a verse', 17, 20), line('sing it again', 30, 36)]);
        const frames = run({ seconds: 36, cues, power: () => 100 });
        const opening = frames.filter(f => f.now >= 10 && f.now < 11.6 && f.cueing);
        expect(opening.every(f => f.pose.up)).toBe(true);
        const dips = opening.map(f => f.pose.dip);
        expect(dips.indexOf(1)).toBeGreaterThanOrEqual(0);
        expect(dips.indexOf(-1)).toBeGreaterThan(dips.indexOf(1));
        const chorus = frames.filter(f => f.now > 12 && f.now < 16);
        expect(chorus.some(f => f.pose.sway === -1 && f.pose.step === 3)).toBe(true);
        expect(chorus.some(f => f.pose.sway === 1 && f.pose.step === 1)).toBe(true);
        expect(chorus.some(f => f.pose.sway === 0 && f.pose.step === 0)).toBe(true);
        for (let k = 1; k < chorus.length; k++) {
            expect(Math.abs(chorus[k].pose.sway - chorus[k - 1].pose.sway)).toBeLessThanOrEqual(1);
        }
        // A line just started: eyes up; a second later, back down.
        expect(frames.find(f => Math.abs(f.now - 17.3) < 0.02)?.pose.up).toBe(true);
        expect(frames.find(f => Math.abs(f.now - 19) < 0.02)?.pose.up).toBe(false);
    });

    it('looks up for a brief lyric without squeezing a full bounce into it', () => {
        const frames = run({ seconds: 4, cues: lyricCues([line('oh', 2, 2.3)]), power: () => 80 });
        const cue = frames.filter(f => f.cueing);
        expect(cue.length).toBeGreaterThan(0);
        expect(cue.every(f => f.pose.up && f.pose.dip === 0 && f.pose.step === 0)).toBe(true);
    });

    it('leaves room for a prop when a repeated line has no beat to sway to', () => {
        const frames = run({
            seconds: 8, cues: [{ start: 0, end: 8, hook: true }],
            power: () => 0, list: null, signal: false, act: 'listen',
        });
        expect(frames.some(f => f.cueing && f.busy)).toBe(true);
        expect(frames.filter(f => f.now > 2).every(f => !f.busy && f.pose.sway === 0)).toBe(true);
    });

    it('reserves the whole beat for a sway, then releases it when the lone onset expires', () => {
        const frames = run({
            seconds: 5, cues: [{ start: 0, end: 5, hook: true }],
            power: () => 80, list: null, bass: t => t === 2 ? 150 : 0,
        });
        const pulse = frames.filter(f => f.now >= 2 && f.now < 2.5);
        expect(pulse.some(f => f.pose.sway !== 0)).toBe(true);
        expect(pulse.some(f => f.pose.sway === 0)).toBe(true);
        expect(pulse.every(f => f.busy)).toBe(true);
        expect(frames.filter(f => f.now >= 2.5).every(f => !f.busy)).toBe(true);
    });

    it('sits out a long interlude through a crouch and stands again before the next line', () => {
        const cues = lyricCues([line('first', 0, 4), line('second', 24, 28)]);
        const frames = run({ seconds: 28, cues, power: () => 80 });
        const lows = frames.map(f => f.pose.low);
        const sat = lows.indexOf(2);
        expect(sat).toBeGreaterThan(0);
        expect(lows[sat - 1]).toBe(1);
        expect(frames.find(f => Math.abs(f.now - 24.5) < 0.02)?.pose.low).toBe(0);
        // Poses hold: no change of the sitting state more often than every 1.5 s.
        const changes = frames.filter((f, k) => k > 0 && (f.pose.low === 2) !== (frames[k - 1].pose.low === 2)).map(f => f.now);
        for (let k = 1; k < changes.length; k++) expect(changes[k] - changes[k - 1]).toBeGreaterThan(1.4);
    });

    it('finds the beat from bass onsets without a beat list', () => {
        // Kicks every 0.5 s: a short bass spike over a low floor.
        const frames = run({ seconds: 12, cues: [], power: () => 120, bass: now => (now % 0.5 < 0.07 ? 230 : 40), list: null });
        const counted = frames[frames.length - 1].beat - frames.find(f => f.now >= 4)!.beat;
        expect(counted).toBeGreaterThan(14);
        expect(counted).toBeLessThan(18);
    });

    it('holds a walk for a quiet stretch on a contact frame, then walks on', () => {
        const frames = run({ seconds: 30, cues: [], power: now => (now < 3 ? 100 : 2), act: 'walk' });
        expect(frames.some(f => f.hold)).toBe(true);
        expect(frames.every(f => f.hold === f.pose.halt)).toBe(true);
        expect(frames[frames.length - 1].hold).toBe(false);
        expect(frames.every(f => f.pose.air === 0 && f.pose.low === 0)).toBe(true);
    });

    it('keeps steps and nods on the heard beat when the lyric clock is offset from it', () => {
        // A steady medium-loud song: steps on the beat. Count the lifted-foot frames and where in the heard beat they fall.
        const lifted = (lag: number) => run({ seconds: 30, cues: [], power: () => 60, lag }).filter(f => f.now > 10 && f.pose.step > 0);
        const base = lifted(0).length;
        expect(base).toBeGreaterThan(200);
        for (const lag of [-0.3, -1.5, 0.3]) {
            const frames = lifted(lag);
            expect(Math.abs(frames.length - base), `lag ${lag}`).toBeLessThan(base * 0.1);
            for (const f of frames) expect(((f.now + lag) % 0.5 + 0.5) % 0.5, `lag ${lag} at ${f.now}`).toBeLessThan(0.27);
        }
    });

    it('neither sits nor stops walking through a song without lyrics while the music plays', () => {
        const free = run({ seconds: 40, cues: [], power: () => 60 });
        expect(free.every(f => f.pose.low === 0)).toBe(true);
        expect(free.some(f => f.pose.step > 0)).toBe(true);
        expect(run({ seconds: 40, cues: [], power: () => 60, act: 'walk' }).some(f => f.hold)).toBe(false);
    });

    it.each([
        [30, 14.4], [60, 14.4], [120, 14.4],
        [30, 13.6], [60, 13.6], [120, 13.6],
    ])('finds the demo beat, steps and jumps without a beat list at %i fps for %f seconds', (fps, duration) => {
        const audio = createPreviewAudio(0, duration);
        const free = createMood();
        const walk = createMood();
        const steps = new Set<number>();
        const jumps = new Set<number>();
        let count = 0;
        for (let k = 0; k < duration * fps; k++) {
            // An animation frame rarely coincides exactly with the kick.
            const now = (k + 0.7) / fps;
            updatePreviewAudio(audio, now, duration);
            const hearing: Hearing = {
                now, dt: 1 / fps, heard: now, beats: null, lift: 1, calm: false,
                power: audio.audioPower.get(),
                bass: audio.audioBands.bass.get(),
                signal: Boolean(audio.audioBands.spectrum?.get().length),
            };
            const { beat, pose } = free.step(hearing, [], 'look');
            count = beat;
            if (pose.step) steps.add(Math.floor(beat));
            if (pose.air) jumps.add(Math.floor(beat));
            // Landing briefly crouches (1), but only silence should make the actor sit (2).
            expect(pose.low).not.toBe(2);
            expect(walk.step(hearing, [], 'walk').hold).toBe(false);
        }
        expect(count).toBeCloseTo(PREVIEW_BEAT_COUNT, 0);
        expect(steps.size).toBeGreaterThan(1);
        expect(jumps.size).toBeGreaterThan(1);
    });

    it('still sits in sustained silence with an active analyser', () => {
        const silent = run({ seconds: 6, cues: [], power: () => 0, list: null });
        expect(silent.at(-1)?.pose.low).toBe(2);
    });

    it('ignores the made-up breath when the analyser has no signal', () => {
        const breath = (now: number) => (Math.sin(now / 2) + 1) * 20;
        const cues = lyricCues([line('a', 0, 30), line('b', 30, 60)]);
        expect(run({ seconds: 60, cues, power: breath, signal: false }).every(f => f.pose.low === 0)).toBe(true);
        expect(run({ seconds: 60, cues: [], power: breath, signal: false, act: 'walk' }).some(f => f.hold)).toBe(false);
    });
});

describe('Tune keyword colours', () => {
    const font = pixelFont(new Uint8Array([70, 80, 88, 49, 2, 0, 0, 0, 0, 0, 0, 0]).buffer);
    const theme = (wordColors: Theme['wordColors'], backgroundColor = '#ffffff') =>
        ({ backgroundColor, primaryColor: '#111111', wordColors }) as Theme;

    it('colours a CJK phrase and whole English words, leaving the rest in ink', () => {
        const lines = [line('我爱你 love me lovely', 0)];
        const [item] = prepareLyrics(lines, font);
        const tones = keywordTones(theme([{ word: '爱你', color: '#0000ff' }, { word: 'love', color: '#ff0000' }]), lines, [1, 1, 1], [0.07, 0.07, 0.07]);
        const colors = tones.of({ ...item, spawn: 0, y: 0, lane: 0, exit: 0 })!;
        const text = item.letters.map(l => l.char).join('');
        const at = (s: string) => colors[text.indexOf(s)];
        expect(at('我')).toBe(tones.ink);
        expect(at('爱')).toBe(0x0000ff);
        expect(at('你')).toBe(0x0000ff);
        expect(at('l')).not.toBe(tones.ink);
        // "lovely" is another word, not "love".
        expect(colors[text.indexOf('lovely')]).toBe(tones.ink);
    });

    it('needs no colours without keywords and changes its key with them', () => {
        const lines = [line('love', 0)];
        const [item] = prepareLyrics(lines, font);
        const plain = keywordTones(theme(undefined), lines, [1, 1, 1], [0, 0, 0]);
        expect(plain.of({ ...item, spawn: 0, y: 0, lane: 0, exit: 0 })).toBeNull();
        const red = theme([{ word: 'love', color: 'red' }]);
        expect(keywordTones(red, lines, [1, 1, 1], [0, 0, 0]).key).not.toBe(plain.key);
        // The paper decides how far a colour is walked, so it is in the key too.
        expect(keywordTones(red, lines, [0, 0, 0], [0, 0, 0]).key).not.toBe(keywordTones(red, lines, [1, 1, 1], [0, 0, 0]).key);
        // Switched off: all ink.
        const off = keywordTones(red, lines, [1, 1, 1], [0, 0, 0], false);
        expect(off.of({ ...item, spawn: 0, y: 0, lane: 0, exit: 0 })).toBeNull();
    });

    it('walks the lightness of a keyword colour until it reads on the paper, keeping it a colour', () => {
        const paper = [1, 1, 1];
        const pale = readable([1, 0.88, 0.4], paper);
        expect(contrast(pale, paper)).toBeGreaterThanOrEqual(3);
        // Still a warm yellow-orange, not a grey: red well above blue.
        expect(pale[0] - pale[2]).toBeGreaterThan(0.25);
        const strong = [0.6, 0, 0];
        expect(readable(strong, paper)).toEqual(strong);
        // Night paper: a dark navy keyword lightens.
        expect(contrast(readable([0.12, 0.23, 0.54], [0.06, 0.08, 0.09]), [0.06, 0.08, 0.09])).toBeGreaterThanOrEqual(3);
    });
});

describe('Tune scene choice', () => {
    it('steps from 自动 to the scene after the one on screen, and back to 自动 after the last', () => {
        expect(nextScene('auto', 1)).toBe('room');
        expect(nextScene('auto', 3)).toBe('flight');
        expect(nextScene('auto', null)).toBe('flight');
        expect(nextScene('hills', 1)).toBe('room');
        expect(nextScene('snow', 3)).toBe('auto');
        expect(normalizeScene('volcano')).toBe('auto');
    });
});

describe('Tune walk', () => {
    it('never steps the character back a cell while the camera follows a walk', () => {
        for (const [cols, rows] of [[213, 120], [380, 180], [120, 90]]) {
            const g = new Grid(cols, rows);
            for (const scene of [1, 2, 3]) {
                let previous: { x: number; dir: number } | null = null;
                for (let k = 0; k < 30 * 120; k++) {
                    const s = stage(g, scene, k / 30);
                    if (s.act === 'walk' && previous && previous.dir === s.dir) {
                        expect((s.x - previous.x) * s.dir, `${cols}x${rows} scene ${scene} at ${(k / 30).toFixed(2)} s`).toBeGreaterThanOrEqual(0);
                    }
                    previous = s.act === 'walk' ? { x: s.x, dir: s.dir } : null;
                }
            }
        }
    });
});
