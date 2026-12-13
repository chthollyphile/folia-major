import { describe, expect, it } from 'vitest';
import { REST } from '../../../src/components/visualizer/tune/mood';
import { allows, createPet, type Doing, EDGE, keywordIn, type PetInput, PREFERENCES, TRICK_IDS, TRICKS } from '../../../src/components/visualizer/tune/pet';
import { perform } from '../../../src/components/visualizer/tune/tricks';
import { characters } from '../../../src/components/visualizer/tune/tuning';

const FPS = 30;

type Frame = { t: number; doing: Doing | null; input: PetInput };

/** Steps a pet through `seconds` of frames; `at(t)` changes the input as the time goes. */
function run(seconds: number, at: (t: number) => Partial<PetInput> = () => ({}), seed = 7) {
    const pet = createPet(seed);
    const frames: Frame[] = [];
    for (let k = 0; k < seconds * FPS; k++) {
        const t = k / FPS;
        const input: PetInput = {
            dt: 1 / FPS, act: 'look', left: 1e9, standing: true, busy: false, calm: false, still: false,
            character: 'claude', line: null, ...at(t),
        };
        frames.push({ t, doing: pet.step(input), input });
    }
    return frames;
}

/** Each doing once, with when it started and ended. */
function doings(frames: Frame[]) {
    const list: { id: string; start: number; end: number; keyword: boolean }[] = [];
    let open: (typeof list)[number] | null = null;
    for (const { t, doing } of frames) {
        if (doing && (!open || doing.age < 0.5 / FPS)) {
            open = { id: doing.id, start: t, end: t, keyword: doing.keyword };
            list.push(open);
        } else if (doing && open) open.end = t;
        else open = null;
    }
    return list;
}

describe('Tune pet keywords', () => {
    it('finds keywords in every language: Han and kana anywhere, others as whole words', () => {
        expect(keywordIn('窗外下着雨')?.trick).toBe('umbrella');
        expect(keywordIn('風が吹く')?.trick).toBe('kite');
        expect(keywordIn('Walking in the RAIN')?.trick).toBe('umbrella');
        expect(keywordIn('chúng ta tạm biệt nhau')?.trick).toBe('waveBye');
        expect(keywordIn('Kucing di jendela')?.trick).toBe('petCat');
        expect(keywordIn('dưới ánh trăng')?.trick).toBe('moonGaze');
        // Not inside other words: lovely is not love, ほしい is not a star, Vietnamese "sao" (why) is not one either.
        expect(keywordIn('a lovely day')).toBeNull();
        expect(keywordIn('ほしいものは')).toBeNull();
        expect(keywordIn('sao anh không đến')).toBeNull();
        // The earliest in the line wins.
        expect(keywordIn('the moon and the stars')?.trick).toBe('moonGaze');
    });

    it('brings a keyword prop once per line, with the gaps between and before the same again', () => {
        // A line with rain every 10 s, each 6 s long, for three minutes.
        const frames = run(180, t => ({ line: t % 10 < 6 ? { index: Math.floor(t / 10), text: 'rain falls' } : null }));
        const umbrellas = doings(frames).filter(d => d.keyword);
        expect(umbrellas.length).toBeGreaterThanOrEqual(2);
        for (let k = 1; k < umbrellas.length; k++) expect(umbrellas[k].start - umbrellas[k - 1].start).toBeGreaterThanOrEqual(90);
        expect(umbrellas.every(d => d.id === 'umbrella')).toBe(true);
    });

    it('lets a keyword prop wait for its line only, and not through the music\'s own move', () => {
        const frames = run(20, t => ({ busy: t < 8, line: { index: t < 5 ? 0 : 1, text: t < 5 ? 'snow' : 'la la' } }));
        // The snow line ended while the music was busy: no snow afterwards.
        expect(frames.some(f => f.doing?.id === 'catchSnow')).toBe(false);
    });
});

describe('Tune pet idle doings', () => {
    const frames = run(600);
    const list = doings(frames);

    it('does a good many different things, never one of the last three again', () => {
        expect(new Set(list.map(d => d.id)).size).toBeGreaterThan(10);
        for (let k = 3; k < list.length; k++) {
            expect(list.slice(k - 3, k).map(d => d.id), `${list[k].id} at ${list[k].start}`).not.toContain(list[k].id);
        }
    });

    it('keeps each doing to its length and cool-down, and leaves gaps between', () => {
        for (const d of list) {
            const def = TRICKS[d.id as keyof typeof TRICKS];
            expect(d.end - d.start).toBeLessThanOrEqual(def.seconds[1] + 0.05);
            expect(def.weight * (PREFERENCES.claude[d.id as keyof typeof TRICKS] ?? 1)).toBeGreaterThan(0);
        }
        const byId = new Map<string, number>();
        for (const d of list) {
            const last = byId.get(d.id);
            if (last !== undefined) expect(d.start - last).toBeGreaterThanOrEqual(TRICKS[d.id as keyof typeof TRICKS].cooldown);
            byId.set(d.id, d.end);
        }
        for (let k = 1; k < list.length; k++) expect(list[k].start - list[k - 1].end).toBeGreaterThan(3.5);
    });

    it('fits a doing into the time left at the stop, and only does what the stop allows', () => {
        // Look stops of 9 s with 6 s of walking between.
        const stops = run(300, t => {
            const at = t % 15;
            return at < 9 ? { act: 'look', left: 9 - at } : { act: 'walk', left: 15 - at };
        });
        for (const f of stops) if (f.doing) expect(allows(TRICKS[f.doing.id].need, f.input), `${f.doing.id} at ${f.t}`).toBe(true);
        // The tea stop: the face and head only.
        const tea = run(200, () => ({ act: 'tea', left: 1e9 }));
        expect(tea.every(f => !f.doing || TRICKS[f.doing.id].need === 'head')).toBe(true);
        expect(tea.some(f => f.doing)).toBe(true);
    });

    it('puts a doing away through its way out when the music takes over', () => {
        const busy = run(120, t => ({ busy: t % 20 > 14 }));
        for (let k = 1; k < busy.length; k++) {
            const f = busy[k];
            if (f.input.busy && !busy[k - 1].input.busy && f.doing) {
                expect(f.doing.length - f.doing.age).toBeLessThanOrEqual(EDGE + 1e-9);
            }
            if (f.input.busy && busy[k - 1].doing === null) expect(f.doing).toBeNull();
        }
    });

    it('keeps only the slow few, slower, with a calm theme, and nothing in static mode', () => {
        const calm = doings(run(600, () => ({ calm: true })));
        expect(calm.length).toBeGreaterThan(3);
        expect(calm.every(d => TRICKS[d.id as keyof typeof TRICKS].calm)).toBe(true);
        expect(run(60, () => ({ still: true })).every(f => f.doing === null)).toBe(true);
    });

    it('runs every character, one without a preference row included, with no change to the tables', () => {
        for (const character of [...characters, 'someone-new']) {
            expect(doings(run(200, () => ({ character }))).length, character).toBeGreaterThan(3);
        }
    });
});

describe('Tune doings on the figure', () => {
    it('goes into and out of a sit through the crouch, and never hops while down', () => {
        for (const id of TRICK_IDS) {
            let last = REST;
            for (let age = 0; age <= 4; age += 1 / FPS) {
                const pose = perform(REST, { id, age, length: 4, keyword: false, variant: 0.5 }, true, false);
                expect(Math.abs(pose.low - last.low), `${id} at ${age.toFixed(2)}`).toBeLessThanOrEqual(1);
                if (pose.low > 0) expect(pose.air).toBe(0);
                if (age < EDGE || 4 - age < EDGE) expect(pose.arms, id).toBe('down');
                last = pose;
            }
        }
    });

    it('leaves the hands to the act where they are busy', () => {
        const pose = perform({ ...REST, arms: 'down' }, { id: 'read', age: 2, length: 6, keyword: false, variant: 0 }, false, false);
        expect(pose.arms).toBe('down');
        expect(perform(REST, { id: 'read', age: 2, length: 6, keyword: false, variant: 0 }, true, false).arms).toBe('hold');
    });
});
