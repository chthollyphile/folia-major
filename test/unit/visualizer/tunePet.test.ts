import { describe, expect, it } from 'vitest';
import { createMood, REST, type BeatMark } from '../../../src/components/visualizer/tune/mood';
import { allows, cooldownOf, createPet, type Doing, EDGE, keywordIn, keywordsIn, type PetInput, PREFERENCES, TRICK_IDS, TRICKS, weightOf } from '../../../src/components/visualizer/tune/pet';
import { actAt } from '../../../src/components/visualizer/tune/stage';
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
        // Not inside other words: lovely is not love, Vietnamese "sao" (why) is not a star.
        expect(keywordIn('a lovely day')).toBeNull();
        expect(keywordIn('sao anh không đến')).toBeNull();
        // Han next to a Latin word is a boundary.
        expect(keywordIn('跟你说goodbye')?.trick).toBe('waveBye');
        expect(keywordIn('一起dance吧')?.trick).toBe('spin');
        // The earliest in the line comes first.
        expect(keywordIn('the moon and the stars')?.trick).toBe('moonGaze');
        expect(keywordsIn('我爱你 下雨天').map(hit => hit.trick)).toEqual(['heartHands', 'umbrella']);
    });

    it('recognises TV and ball props without treating planets or parts of words as toys', () => {
        for (const text of ['打开电视机', '電視', 'テレビ', 'watch TV', 'television', 'xem tivi', 'truyền hình', 'televisi']) {
            expect(keywordIn(text)?.trick, text).toBe('watchTV');
        }
        for (const text of ['球', '抛球', '投球', 'ボール', 'toss a ball', 'quả bóng', 'bola']) {
            expect(keywordIn(text)?.trick, text).toBe('toss');
        }
        for (const text of ['地球', '月球', '全球', '气球', '星球', 'football', 'ballad', 'MTV']) {
            const matches = keywordsIn(text).map(hit => hit.trick);
            expect(matches, text).not.toContain('toss');
            expect(matches, text).not.toContain('watchTV');
        }
    });

    it('uses the first free stop to unpack a TV or toss a ball while that line is still playing', () => {
        for (const [text, id] of [['电视', 'watchTV'], ['抛球', 'toss']]) {
            const frames = run(10, t => ({
                act: t < 2 ? 'tea' : 'listen',
                left: t < 2 ? 2 - t : 10 - t,
                line: { index: 0, text },
            }));
            expect(doings(frames)).toEqual([expect.objectContaining({ id, keyword: true, start: 2 })]);
        }
    });

    it('leaves the common words a keyword character is part of alone', () => {
        for (const line of ['那些时光', '目光所及', '在我脑海里', '星期天', '花了很多钱', '小心一点', '站在舞台上', '手紙を書く',
            '岁月如歌', '七月的风景', '今月も', '我好伤心', 'そうみたい', 'いつかぜったい', 'ねころんで', 'じゃあめんどう',
            'Vì sao em lại khóc', 'ba bulan lagi']) {
            expect(keywordIn(line), line).toBeNull();
        }
        // The same characters on their own still count.
        expect(keywordIn('时光里有光')?.trick).toBe('fireflies');
        expect(keywordIn('những vì sao')?.trick).toBe('stargaze');
        expect(keywordIn('di bawah sinar bulan')?.trick).toBe('moonGaze');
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
        // The snow line ends (a gap with no line) while the music is busy: no snow afterwards.
        const frames = run(20, t => ({ busy: t < 8, line: t < 5 ? { index: 0, text: 'snow' } : null }));
        expect(frames.some(f => f.doing?.id === 'catchSnow')).toBe(false);
        // The same, with the music free before the line ends: snow.
        expect(run(20, t => ({ busy: t < 3, line: t < 5 ? { index: 0, text: 'snow' } : null })).some(f => f.doing?.id === 'catchSnow')).toBe(true);
    });

    it('keeps 25 s between any two keyword props, one per line, and tries the next keyword when the first cools down', () => {
        const words = ['rain', 'snow', 'cat', 'moon', 'sea', 'bird', 'tea'];
        // A new line every 6 s, each with another keyword.
        const props = doings(run(240, t => ({ line: { index: Math.floor(t / 6), text: words[Math.floor(t / 6) % words.length] } })))
            .filter(d => d.keyword);
        expect(props.length).toBeGreaterThan(5);
        for (let k = 1; k < props.length; k++) expect(props[k].start - props[k - 1].start).toBeGreaterThanOrEqual(25);
        // Love at 0 s, then love and rain in one line at 30 s: love is cooling down, rain comes.
        const second = doings(run(60, t => ({ line: t < 6 ? { index: 0, text: 'love' } : t >= 30 && t < 36 ? { index: 1, text: 'love in the rain' } : null })))
            .filter(d => d.keyword).map(d => d.id);
        expect(second).toEqual(['heartHands', 'umbrella']);
    });

    it('brings the first keyword in a line the stop allows: in the plane, the dream and not the rain', () => {
        const props = doings(run(20, t => ({ act: 'fly', left: Infinity, line: t < 8 ? { index: 0, text: '雨中的梦' } : null })))
            .filter(d => d.keyword).map(d => d.id);
        expect(props).toEqual(['doze']);
    });

    it('looks at the line again after a seek', () => {
        const pet = createPet(5);
        const input: PetInput = { dt: 1 / FPS, act: 'look', left: 1e9, standing: true, busy: false, calm: false, still: false, character: 'claude', line: { index: 0, text: 'rain' } };
        for (let k = 0; k < 10 * FPS; k++) pet.step(input);
        // Back over the same line, 100 s on: the umbrella again.
        for (let k = 0; k < 100 * FPS; k++) pet.step({ ...input, line: null });
        pet.seek();
        let again = false;
        for (let k = 0; k < 5 * FPS; k++) again ||= pet.step(input)?.id === 'umbrella';
        expect(again).toBe(true);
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

    it('leaves most of a song to listening and favours movement of the whole figure at a free stop', () => {
        const whole = new Set(['stretch', 'swingLegs', 'kickStone', 'spin', 'butterfly', 'watchTV', 'toss']);
        const starts = characters.flatMap(character => doings(run(600, () => ({ character }))));
        expect(starts.length / (characters.length * 10)).toBeLessThanOrEqual(3.5);
        const occupied = starts.reduce((sum, d) => sum + d.end - d.start + 1 / FPS, 0);
        expect(occupied / (characters.length * 600)).toBeLessThan(0.3);
        expect(starts.filter(d => whole.has(d.id)).length).toBeGreaterThan(starts.length * 0.45);
    });

    it('lets the first idle doing start at the first free stop on each ground scene', () => {
        for (const scene of [1, 2, 3]) {
            const first = run(35, t => actAt(scene, t)).find(frame => frame.doing);
            expect(['look', 'listen']).toContain(first?.input.act);
            expect(first?.input.left).toBeGreaterThan(7);
        }
    });

    it('can show every favourite at an eight-second stop after a walk', () => {
        for (const [character, preferences] of Object.entries(PREFERENCES)) {
            const favourites = Object.keys(preferences ?? {});
            const seen = new Set<string>();
            const input: PetInput = {
                dt: 0.25, act: 'walk', left: 20, standing: true, busy: false, calm: false, still: false, character, line: null,
            };
            for (let seed = 1; seed <= 256; seed++) {
                const pet = createPet(seed);
                for (let i = 0; i < 80; i++) pet.step(input);
                for (let i = 0; i < 4; i++) {
                    const doing = pet.step({ ...input, act: 'listen', left: 8 - i * input.dt });
                    if (doing) seen.add(doing.id);
                }
            }
            for (const id of favourites) expect(seen.has(id), character + ' ' + id).toBe(true);
        }
    });

    it('keeps each doing to its length and cool-down, and leaves gaps between', () => {
        for (const d of list) {
            const def = TRICKS[d.id as keyof typeof TRICKS];
            expect(d.end - d.start).toBeLessThanOrEqual(def.seconds[1] + 0.05);
            expect(weightOf(d.id as keyof typeof TRICKS, 'claude')).toBeGreaterThan(0);
        }
        const byId = new Map<string, number>();
        for (const d of list) {
            const last = byId.get(d.id);
            if (last !== undefined) expect(d.start - last).toBeGreaterThanOrEqual(cooldownOf(d.id as keyof typeof TRICKS, 'claude'));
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

    it('leans each character to its favourites, a keyword-only one included', () => {
        const count = (character: string, id: string) => doings(run(1800, () => ({ character }))).filter(d => d.id === id).length;
        expect(count('gemini', 'stargaze')).toBeGreaterThan(0);
        expect(count('claude', 'stargaze')).toBe(0);
        expect(count('claude', 'read')).toBeGreaterThan(count('chatgpt', 'read'));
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
                const pose = perform(REST, { id, age, clock: age, length: 4, keyword: false, variant: 0.5 }, true);
                expect(Math.abs(pose.low - last.low), `${id} at ${age.toFixed(2)}`).toBeLessThanOrEqual(1);
                if (pose.low > 0) expect(pose.air).toBe(0);
                if (age < EDGE || 4 - age < EDGE) expect(pose.arms, id).toBe('down');
                last = pose;
            }
        }
    });

    it.each(['watchTV', 'swingLegs'] as const)('hands the jump back to the beat after crouching out of %s', id => {
        const pet = createPet(7);
        const mood = createMood();
        const beats: BeatMark[] = Array.from({ length: 12 }, (_, i) => ({ t: i * 0.6, kind: i % 4 ? 'beat' : 'downbeat' }));
        const dt = 1 / FPS;
        // At 100 bpm the swell puts the first jump on the downbeat at 4.8 s, three seconds into the sit.
        const frames = Array.from({ length: 6 * FPS }, (_, k) => {
            const now = k / FPS;
            if (now === 1.8) pet.force(id);
            const moved = mood.step({
                now, dt, power: now < 3.4 ? 70 : 220, bass: 0, signal: true,
                beats, heard: now, lift: 2, calm: false,
            }, [], 'listen');
            const doing = pet.step({
                dt, act: 'listen', left: 15 - now, standing: moved.kind !== 'sit', busy: moved.busy,
                calm: false, still: false, character: 'original', line: null,
            });
            return { moved, pose: perform(moved.pose, doing, true) };
        });
        const cut = frames.findIndex(f => f.moved.kind === 'jump');
        expect(frames[cut - 1].pose.low).toBe(2);
        expect(frames[cut].pose.low).toBe(1);
        expect(frames[cut].pose.air).toBe(0);
        const heights = frames.slice(cut).map(f => f.pose.air);
        expect(Math.max(...heights.slice(1).map((height, i) => Math.abs(height - heights[i])))).toBeLessThanOrEqual(2);
        expect(Math.max(...heights)).toBe(5);
        for (let i = cut + 1; i < frames.length; i++) {
            const { moved, pose } = frames[i];
            expect(pose.air).toBe(moved.pose.air);
            if (pose.air) expect(pose.low).toBe(0);
        }
    });

    it.each([0.5, 3])('only crouches on interrupting the television at %f seconds if seated', stop => {
        const frames = run(stop + 1, t => ({ line: { text: '电视', index: 0 }, busy: t >= stop }));
        const posture = frames.map(frame => perform(REST, frame.doing, true).low);
        const cut = stop * FPS;
        expect(frames[cut - 1].doing?.id).toBe('watchTV');
        expect(posture[cut - 1]).toBe(stop === 3 ? 2 : 0);
        expect(posture[cut]).toBe(stop === 3 ? 1 : 0);
        expect(posture.at(-1)).toBe(0);
        expect(posture.every((low, i) => i === 0 || Math.abs(low - posture[i - 1]) <= 1)).toBe(true);
    });

    it('keeps the first crouch frame when the television is interrupted just as the actor rises', () => {
        const line = { text: '电视', index: 0 };
        const posture = ({ doing }: Frame) => perform(REST, doing, true).low;
        const natural = run(8, () => ({ line })).map(posture);
        const cut = natural.findIndex((low, i) => low === 1 && natural[i - 1] === 2);
        expect(cut).toBeGreaterThan(0);
        const interrupted = run(8, t => ({ line, busy: t >= cut / FPS })).map(posture);
        expect(interrupted.slice(cut - 1, cut + 1)).toEqual([2, 1]);
    });

    it('leaves the hands to the act where they are busy', () => {
        const pose = perform({ ...REST, arms: 'down' }, { id: 'read', age: 2, clock: 2, length: 6, keyword: false, variant: 0 }, false);
        expect(pose.arms).toBe('down');
        expect(perform(REST, { id: 'read', age: 2, clock: 2, length: 6, keyword: false, variant: 0 }, true).arms).toBe('hold');
    });
});
