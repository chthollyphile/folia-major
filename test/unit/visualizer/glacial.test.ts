import { describe, expect, it } from 'vitest';
import { motionValue } from 'framer-motion';
import { PerspectiveCamera, Vector3 } from 'three';
import { blocksVerse } from '../../../src/components/visualizer/glacial/debris';
import { blastAge, FORMS, FOV, lingering, MOVES, planJourney, runnerAt, sceneAt, STAND, toWorld, VERSE_Z } from '../../../src/components/visualizer/glacial/journey';
import { along, chase, followIn, LEAD, routeThrough } from '../../../src/components/visualizer/glacial/runner';
import { layoutVerse, type Word } from '../../../src/components/visualizer/glacial/verseLayout';
import { roundsOf } from '../../../src/components/visualizer/glacial/sculpture';
import { hearTones, TONES } from '../../../src/components/visualizer/glacial/tones';
import { freezeTimeline } from '../../../src/components/visualizer/glacial/verseTiming';
import { wordGroups } from '../../../src/components/visualizer/glacial/wordGroups';
import type { Line } from '../../../src/types';
import { attachInterludes } from '../../../src/utils/lyrics/parserCore';

// Verify lyric-clock behaviour and layout independently of WebGL and the order of frame delivery.
const line = (startTime: number, endTime: number, fullText = '冰'): Line => ({
    startTime, endTime, fullText, words: [],
});

describe('Glacial journey', () => {
    it('all but stops time while a line is sung and lets it go in the dash', () => {
        const scenes = planJourney([line(0, 3), line(3, 6)]);
        const [first, second] = scenes;
        expect(blastAge(first, first.burst)).toBeCloseTo(1);
        const crawl = blastAge(first, 2) - blastAge(first, 1);
        expect(crawl).toBeGreaterThan(0.01);
        expect(crawl).toBeLessThan(0.05);
        expect(blastAge(first, second.arrive) - blastAge(first, second.launch)).toBeGreaterThan(0.5);
        expect(runnerAt(scenes, 1.5).rush).toBe(0);
        expect(runnerAt(scenes, second.launch + (second.arrive - second.launch) * 0.35).rush).toBeGreaterThan(0.9);
    });

    it('keeps the camera moving on a held note, and never jumps', () => {
        const scenes = planJourney([line(2, 2.15), line(2.15, 3), line(5, 9), line(30, 33)], 50);
        expect(runnerAt(scenes, 6).position.distanceTo(runnerAt(scenes, 7).position)).toBeGreaterThan(0.15);
        for (let t = 0; t < 50; t += 0.013) {
            const before = runnerAt(scenes, t);
            const after = runnerAt(scenes, t + 1e-5);
            expect(after.position.distanceTo(before.position)).toBeLessThan(0.01);
            expect(after.rotation.angleTo(before.rotation)).toBeLessThan(0.01);
        }
        for (const scene of scenes) {
            for (const t of [scene.launch, scene.burst, scene.arrive, scene.depart].filter(Number.isFinite)) {
                expect(blastAge(scene, t + 1e-6)).toBeCloseTo(blastAge(scene, t - 1e-6), 3);
            }
        }
    });

    it('goes from line to line in ever different ways, clear of the blast it leaves', () => {
        const scenes = planJourney(Array.from({ length: 60 }, (_, i) => line(i * 4, i * 4 + 4)));
        const moves = scenes.slice(1).map(scene => scene.move);
        expect(new Set(moves)).toEqual(new Set(MOVES));
        expect(moves.every((move, i) => !i || move !== moves[i - 1])).toBe(true);
        scenes.slice(1).forEach((scene, i) => {
            let nearest = Infinity;
            let highest = -Infinity;
            let lowest = Infinity;
            for (let t = scene.launch; t < scene.arrive; t += 0.01) {
                const { position } = runnerAt(scenes, t);
                nearest = Math.min(nearest, position.distanceTo(scenes[i].origin));
                highest = Math.max(highest, position.y - scenes[i].origin.y);
                lowest = Math.min(lowest, position.y - scenes[i].origin.y);
            }
            expect(nearest, scene.move).toBeGreaterThan(2.5);
            if (scene.move === 'climb') expect(highest).toBeGreaterThan(8);
            if (scene.move === 'dive') expect(lowest).toBeLessThan(-8);
            if (scene.move === 'circle') expect(Math.abs(scene.yaw - scenes[i].yaw)).toBeGreaterThan(1.5);
            expect(scene.origin.distanceTo(scenes[i].origin)).toBeGreaterThan(12);
        });
    });

    it('thins a blast out before the dash away from it is over, so that nothing is cut off on arrival', () => {
        const scenes = planJourney([line(0, 4), line(4, 4.9), line(4.9, 8)]);
        scenes.slice(1).forEach((next, i) => {
            expect(lingering(scenes, i, next.launch)).toBe(1);
            expect(lingering(scenes, i, next.arrive)).toBeCloseTo(0);
            expect(lingering(scenes, i, next.arrive - 0.02)).toBeLessThan(0.02);
        });
        expect(lingering(scenes, scenes.length - 1, 1e6)).toBe(1);
    });

    it('is in place for each line early in it, however short', () => {
        const scenes = planJourney([line(0, 0.9), line(0.9, 1.8), line(1.8, 1.8), line(1.8, 2.7)]);
        for (const scene of scenes) {
            expect(scene.launch).toBeLessThan(scene.arrive);
            expect(scene.arrive).toBeLessThanOrEqual(scene.start + (scene.end - scene.start) * 0.51);
            expect(scene.burst).toBeLessThanOrEqual(scene.start + (scene.end - scene.start) * 0.26);
        }
        expect(scenes[sceneAt(scenes, 1.5)].verse).toBe(1);
    });

    it('fills long breaks and songs without lyrics with wordless blasts', () => {
        const scenes = planJourney([line(12, 14), line(14, 15, '……'), line(40, 42)], 60);
        expect(scenes.filter(scene => scene.verse >= 0).map(scene => scene.verse)).toEqual([0, 2]);
        expect(scenes[0]).toMatchObject({ verse: -1, start: 0 });
        expect(scenes.every((scene, i) => !i || scene.start >= scenes[i - 1].start)).toBe(true);
        const between = scenes.filter(scene => scene.start > 15 && scene.start < 40);
        expect(between.length).toBeGreaterThan(1);
        expect(between.every(scene => scene.verse === -1 && scene.end - scene.start > 3.5)).toBe(true);
        expect(planJourney([line(0, 4), line(7, 9)]).slice(0, 2).map(scene => scene.verse)).toEqual([0, 1]);
    });

    it('moves on through the gaps the parser has filled with dots', () => {
        const scenes = planJourney(attachInterludes([line(19, 23), line(63, 66)]), 70);
        const wordless = (from: number, to: number) => scenes.filter(scene => scene.start >= from && scene.end <= to);
        expect(wordless(0, 19)).toHaveLength(2);
        expect(wordless(23.1, 63)).toHaveLength(4);
        expect([...wordless(0, 19), ...wordless(23.1, 63)].every(scene => scene.verse === -1)).toBe(true);
        // A short wait before the first line is not spent in the dark.
        expect(planJourney([line(3, 5)])[0]).toMatchObject({ verse: -1, start: 0 });
    });

    it('goes back to a held line once the one over it has ended', () => {
        const verses = (lines: Line[]) => planJourney(lines).filter(({ verse }) => verse >= 0).map(({ verse, start, end }) => [verse, start, end]);
        expect(verses([line(10, 20), line(12, 14), line(20, 24)])).toEqual([[0, 10, 12], [1, 12, 14], [0, 14, 20], [2, 20, 24]]);
        expect(verses([line(10, 20), line(12, 14), line(15, 16), line(22, 24)]))
            .toEqual([[0, 10, 12], [1, 12, 14], [2, 15, 16], [0, 16, 20], [3, 22, 24]]);
        // The usual slight overlap is no reason to turn back, and of two at once the last is shown.
        expect(verses([line(0, 4.3), line(4, 8), line(8, 12), line(8, 12)])).toEqual([[0, 0, 4], [1, 4, 8], [3, 8, 12]]);
    });

    it('goes another way in another song', () => {
        const moves = (seed: string) => planJourney(Array.from({ length: 30 }, (_, i) => line(i * 4, i * 4 + 4)), 0, seed).map(scene => scene.move);
        expect(moves('a')).toEqual(moves('a'));
        expect(moves('a')).not.toEqual(moves('b'));
    });

    it('goes on for as long as the music does, whether or not its length is known', () => {
        const unknown = planJourney([]);
        expect(unknown[sceneAt(unknown, 900)].end - 900).toBeLessThan(10);
        expect(planJourney([], 7200).at(-1)?.end).toBeGreaterThanOrEqual(7200);
        // Learning the length must not move the picture.
        for (const lines of [[], [line(3, 6)]]) {
            const before = planJourney(lines);
            const after = planJourney(lines, 245);
            expect(runnerAt(after, 200).position.distanceTo(runnerAt(before, 200).position)).toBe(0);
        }
        const forms = unknown.map(scene => scene.form);
        expect(new Set(forms)).toEqual(new Set(FORMS));
        expect(forms.every((form, i) => !i || form !== forms[i - 1])).toBe(true);
    });

    it('sets every needle of a break in place within its picture, the runner going round to the end', () => {
        const scenes = planJourney([], 120).slice(0, 12);
        const view = new PerspectiveCamera(FOV, 1, 0.1, 200);
        for (const aspect of [0.5, 1.78]) for (const scene of scenes) {
            const rounds = roundsOf(scene, aspect);
            expect(rounds.length).toBeGreaterThan(15);
            expect(rounds.at(-1)?.time).toBeGreaterThan(scene.end - 0.5);
            view.aspect = aspect;
            view.updateProjectionMatrix();
            view.position.set(0, 0, VERSE_Z + STAND);
            view.updateMatrixWorld();
            for (const { x, y, z } of rounds) {
                const spot = new Vector3(x, y, z).project(view);
                expect(Math.max(Math.abs(spot.x), Math.abs(spot.y)), `${scene.form} ${aspect}`).toBeLessThan(1);
            }
        }
    });
});

describe('Glacial runner', () => {
    const scenes = planJourney([line(0, 4), line(4, 8), line(8, 20)]);
    const meetings = [4.2, 4.9, 5.0, 6].map((time, i) => ({ time, x: i * 2 - 3, y: 0.5, z: VERSE_Z }));
    const route = [0, 1, 2].flatMap(i => routeThrough(scenes, i, i === 1 ? meetings : []));

    it('goes by each piece just before it is sung', () => {
        for (const { time, x, y, z } of meetings.slice(1)) {
            const at = along(route, time - LEAD, new Vector3());
            expect(at.distanceTo(toWorld(scenes[1], x, y, z))).toBeLessThan(2.2);
        }
    });

    it('still goes by a first piece that is sung before the dash is over', () => {
        const [{ x, y, z }] = meetings;
        const first = toWorld(scenes[1], x, y, z);
        const misses = Array.from({ length: 60 }, (_, i) => along(route, 3.9 + i * 0.01, new Vector3()).distanceTo(first));
        expect(Math.min(...misses)).toBeLessThan(0.7);
    });

    it('draws the camera after it, smoothly, without losing the words', () => {
        const view = new PerspectiveCamera(FOV, 16 / 9, 0.1, 200);
        const half = STAND * Math.tan(FOV * Math.PI / 360) * (16 / 9) * 0.68;
        const row = Array.from({ length: 12 }, (_, i) => ({ time: 4.2 + i * 0.25, x: half * (i / 5.5 - 1), y: 0.5, z: VERSE_Z }));
        const sung = [0, 1, 2].flatMap(i => routeThrough(scenes, i, i === 1 ? row : []));
        const centre = (t: number) => {
            const { position, rotation } = chase(scenes, sung, t);
            view.position.copy(position);
            view.quaternion.copy(rotation);
            view.updateMatrixWorld();
            return [-half, 0, half].map(x => toWorld(scenes[1], x, 0.5, VERSE_Z).project(view).x);
        };
        expect(centre(5.3)[1] - centre(6.9)[1]).toBeGreaterThan(0.1);
        for (let t = 0.1; t < 18; t += 0.017) {
            const before = chase(scenes, sung, t);
            const after = chase(scenes, sung, t + 1e-5);
            expect(after.position.distanceTo(before.position)).toBeLessThan(0.01);
            expect(after.rotation.angleTo(before.rotation)).toBeLessThan(0.01);
        }
    });

    it.each([0.5, 0.5625, 0.75, 1, 1.33, 16 / 9, 2.4])('keeps both ends of a full row in a picture of %f, whichever way the song goes', aspect => {
        const view = new PerspectiveCamera(FOV, aspect, 0.1, 200);
        const half = STAND * Math.tan(FOV * Math.PI / 360) * aspect * 0.68;
        // Sung to the end of the line, or done early, so that the runner goes on round the words.
        for (let seed = 0; seed < 12; seed++) for (const length of [2.5, 4, 7]) for (const pace of [0.07, 0.02]) {
            const travelled = planJourney([0, 1, 2].map(i => line(i * length, (i + 1) * length)), 0, seed);
            for (const way of [1, -1]) {
                const row = Array.from({ length: 12 }, (_, i) => ({
                    time: length * (1.05 + i * pace), x: half * (i / 5.5 - 1) * way, y: 0.5, z: VERSE_Z,
                }));
                const route = [0, 1, 2].flatMap(i => routeThrough(travelled, i, i === 1 ? row : []));
                for (let t = travelled[1].arrive + 0.1; t < travelled[2].launch; t += length / 20) {
                    const { position, rotation } = chase(travelled, route, t, followIn(aspect));
                    view.position.copy(position);
                    view.quaternion.copy(rotation);
                    view.updateMatrixWorld();
                    const ends = [-half, half].map(x => Math.abs(toWorld(travelled[1], x, 0.5, VERSE_Z).project(view).x));
                    expect(Math.max(...ends), `${seed} ${length} ${pace} ${way} ${t}`).toBeLessThan(0.98);
                }
            }
        }
    });

    it('hears a low note at the near end of its streak and a high one at the far end, with or without a spectrum', () => {
        const bands = { bass: motionValue(0), lowMid: motionValue(0), mid: motionValue(0), vocal: motionValue(0), treble: motionValue(0) };
        const loudest = (source: Parameters<typeof hearTones>[0]) => {
            const tones = hearTones(source, new Float32Array(TONES));
            expect(tones.every(level => level >= 0 && level <= 1)).toBe(true);
            return tones.indexOf(Math.max(...tones));
        };
        for (const length of [64, 128, 1024]) {
            const note = (share: number) => motionValue(new Uint8Array(length).map((_, i) => Math.abs(i / length - share) < 0.02 ? 230 : 0));
            expect(loudest({ ...bands, spectrum: note(0.01) })).toBeLessThan(TONES / 2);
            expect(loudest({ ...bands, spectrum: note(0.4) })).toBeGreaterThan(TONES * 0.75);
        }
        bands.treble.set(200);
        expect(loudest({ ...bands, spectrum: motionValue(new Uint8Array(0)) })).toBe(TONES - 1);
        expect(loudest(bands)).toBe(TONES - 1);
    });

    it('is one unbroken path across lines and breaks', () => {
        expect(route.every((point, i) => !i || point.time > route[i - 1].time)).toBe(true);
        for (let t = 0; t < 19; t += 0.01) {
            const here = along(route, t, new Vector3());
            expect(here.distanceTo(along(route, t + 1e-4, new Vector3()))).toBeLessThan(0.05);
        }
        expect(along(route, 15, new Vector3()).distanceTo(along(route, 16, new Vector3()))).toBeGreaterThan(1);
        expect(along([], 3, new Vector3()).length()).toBe(0);
    });
});

describe('Glacial verse', () => {
    const words = (text: string): Word[] => text.split(' ').map(word => ({ advances: [...word].map(() => 1), spaced: true }));
    const tall = 2 * STAND * Math.tan(FOV * Math.PI / 360);

    it('sets every piece in reading order and inside the picture at any shape of window', () => {
        for (const aspect of [0.49, 1, 1.78, 2.4]) {
            for (const text of ['听', '霜雪 穿过 悬停 的 时间', Array(9).fill('霜雪 穿过 悬停').join(' ')]) {
                const scenes = planJourney([line(0, 4)]);
                const poses = layoutVerse(words(text), tall * aspect * 0.76, tall * 0.5, 1, text);
                expect(poses).toHaveLength(text.replaceAll(' ', '').length);
                const camera = new PerspectiveCamera(FOV, aspect, 0.1, 90);
                for (const time of [0.5, 2, 3.7]) {
                    const view = runnerAt(scenes, time);
                    camera.position.copy(view.position);
                    camera.quaternion.copy(view.rotation);
                    camera.updateMatrixWorld();
                    for (const pose of poses) {
                        const at = toWorld(scenes[0], pose.x, pose.y + 0.5, pose.z + VERSE_Z).project(camera);
                        expect(Math.abs(at.x)).toBeLessThan(0.97);
                        expect(Math.abs(at.y)).toBeLessThan(0.8);
                    }
                }
                // Left to right within a row, and each new row starts further left and lower.
                poses.slice(1).forEach((pose, i) => {
                    if (pose.x < poses[i].x) expect(pose.y).toBeLessThan(poses[i].y);
                });
            }
        }
    });

    it('hangs waiting pieces away from and behind the place where they are read', () => {
        const poses = layoutVerse(words('暮色 星光 长夜'), 12, 4, 1, 'seed');
        for (const { x, y, z, loose } of poses) {
            expect(Math.hypot(loose.x - x, loose.y - y)).toBeGreaterThan(0.3);
            expect(loose.z).toBeLessThan(z + 0.1);
            expect(Math.abs(loose.turn)).toBeGreaterThan(0.4);
        }
        expect(layoutVerse(words('暮色 星光 长夜'), 12, 4, 1, 'seed')).toEqual(poses);
    });

    it('runs right to left when asked', () => {
        const [first, second] = layoutVerse([{ advances: [2], spaced: true }, { advances: [2], spaced: false }], 12, 4, 1, 'rtl', true);
        expect(first.x).toBeGreaterThan(second.x);
    });

    it('keeps the reading order of words written against the line', () => {
        const word = (rightToLeft: boolean): Word => ({ advances: [1, 1], spaced: true, rightToLeft });
        const at = (flags: boolean[], base: boolean) => layoutVerse(flags.map(word), 30, 1.3, 1, 'mixed', base).map(pose => pose.x);
        const order = (xs: number[]) => xs.map((_, i) => i).sort((a, b) => xs[a] - xs[b]);
        // Hebrew, then two Latin words, then Hebrew; and the other way about. Two pieces to a word.
        expect(order(at([true, false, false, true], true))).toEqual([7, 6, 2, 3, 4, 5, 1, 0]);
        expect(order(at([false, true, true, false], false))).toEqual([0, 1, 5, 4, 3, 2, 6, 7]);
    });

    it('keeps debris out of the line of sight to the words', () => {
        const eye = new Vector3(0, 0, VERSE_Z + STAND);
        for (const x of [-4, 0, 4]) {
            const halfway = new Vector3(x, 0.5, VERSE_Z).lerp(eye, 0.5);
            expect(blocksVerse(halfway.x, halfway.y, halfway.z, 0.1)).toBe(true);
        }
        expect(blocksVerse(0, 0, VERSE_Z - 3, 0.1)).toBe(false);
    });
});

describe('Glacial words', () => {
    it('groups by icu-folia or a saved override without losing repeated words and sticky punctuation', () => {
        const phrase = {
            ...line(0, 4, '冷风  冷风，It’s é'),
            autoWordSegments: ['冷风', '  ', '冷风', '，', 'It', '’', 's', ' ', 'é'],
        };
        const notes = freezeTimeline(phrase);
        const read = (input: Line) => wordGroups(input, notes).map(({ first, limit }) =>
            notes.slice(first, limit).map(n => n.char).join(''));
        expect(read(phrase)).toEqual(['冷风', '冷风，', 'It’s', 'é']);
        expect(read({ ...phrase, wordSegments: ['冷', '风', '  ', '冷风，', 'It’s', ' ', 'é'] }))
            .toEqual(['冷', '风', '冷风，', 'It’s', 'é']);
        expect(wordGroups(phrase, notes)[1].start).toBe(notes[4].start);
    });
});

describe('Glacial freezing', () => {
    it('waits for each repeated word and preserves spaces, grapheme clusters and punctuation', () => {
        const timings = freezeTimeline({
            ...line(0, 4, '冰  冰，é!'),
            words: [
                { text: '冰', startTime: 0.5, endTime: 1 },
                { text: '冰', startTime: 2, endTime: 2.5 },
                { text: 'é', startTime: 3, endTime: 4.6 },
            ],
        });
        expect(timings.map(g => g.char)).toEqual(['冰', ' ', ' ', '冰', '，', 'é', '!']);
        expect(timings.filter(g => g.char === '冰').map(g => g.start)).toEqual([0.5, 2]);
        expect(timings[5].start).toBe(3);
        expect(timings.every(g => g.start + g.length <= 4.0001)).toBe(true);
    });

    it('finishes even a fast long line before its end', () => {
        const text = '风  goes on，雪落下。'.repeat(16);
        const timings = freezeTimeline(line(11, 12, text));
        expect(timings.map(g => g.char).join('')).toBe(text);
        expect(timings[0].start).toBe(11);
        expect(timings.every((g, i) => !i || g.start >= timings[i - 1].start)).toBe(true);
        expect(timings.every(g => g.length > 0 && g.start + g.length <= 12.0001)).toBe(true);
    });
});
