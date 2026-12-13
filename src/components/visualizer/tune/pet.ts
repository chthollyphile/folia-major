// The character's little doings between the music's: a desk pet's stretches, yawns, books and paper planes, picked
// by weight with cool-downs, and the props a lyric's keyword brings (rain → an umbrella, a cat → a cat to pet).
// Nothing here names a character: the tables are data, and a character without a preference row takes the defaults,
// so a new character runs with no change here. What a doing looks like is tricks.ts (the pose), props.ts (what it
// holds) and effects.ts (what it puts into the scene).
//
// Precedence (the runtime passes `busy` and `standing` from the mood): the music's own moves (jumps, waving, pointing)
// > a keyword's prop > an idle doing > nodding and stepping to the beat. A doing starts only if it fits the time left
// at the stop, and ends early, through its short way out, when the music takes over or the stop no longer allows it.

export type TrickId =
    | 'stretch' | 'yawn' | 'swingLegs' | 'lookAround' | 'scratch' | 'rubEyes' | 'doze' | 'read' | 'drink' | 'hum'
    | 'bubbles' | 'yoyo' | 'juggle' | 'paperPlane' | 'butterfly' | 'kickStone' | 'tinker' | 'spin'
    | 'umbrella' | 'stargaze' | 'smellFlower' | 'petCat' | 'catchSnow' | 'moonGaze' | 'kite' | 'heartHands'
    | 'sunglasses' | 'birdOnHead' | 'fireflies' | 'fish' | 'waveBye';

/**
 * What a doing needs of the stop. `feet`: standing at a stop where the whole figure is free (listen, look), not
 * sitting an interlude out. `free`: such a stop, standing or sitting. `head`: anything but walking; the hands are only
 * used where they are free (tricks.ts), so a yawn in the plane or at the tea is the face alone.
 */
export type Need = 'feet' | 'free' | 'head';

export type TrickDef = {
    need: Need;
    /** Length range, seconds. */
    seconds: readonly [number, number];
    /** Not again for this long after it ends, seconds. */
    cooldown: number;
    /** Weight among the idle doings; 0 for those only a lyric's keyword brings. */
    weight: number;
    /** Kept, slowed, by a calm theme. */
    calm?: boolean;
};

export const TRICKS: Record<TrickId, TrickDef> = {
    stretch: { need: 'feet', seconds: [2.4, 3.4], cooldown: 40, weight: 1, calm: true },
    yawn: { need: 'head', seconds: [2, 2.8], cooldown: 45, weight: 1, calm: true },
    swingLegs: { need: 'free', seconds: [5, 8], cooldown: 50, weight: 1, calm: true },
    lookAround: { need: 'head', seconds: [3, 5], cooldown: 25, weight: 1.2, calm: true },
    scratch: { need: 'free', seconds: [2, 3], cooldown: 30, weight: 1 },
    rubEyes: { need: 'free', seconds: [1.8, 2.6], cooldown: 40, weight: 0.8 },
    doze: { need: 'head', seconds: [5, 8], cooldown: 60, weight: 0.8, calm: true },
    read: { need: 'free', seconds: [6, 9], cooldown: 50, weight: 1, calm: true },
    drink: { need: 'free', seconds: [4, 6], cooldown: 40, weight: 1, calm: true },
    hum: { need: 'head', seconds: [4, 6], cooldown: 30, weight: 1 },
    bubbles: { need: 'head', seconds: [4, 6], cooldown: 35, weight: 0.8 },
    yoyo: { need: 'feet', seconds: [4, 6], cooldown: 40, weight: 0.8 },
    juggle: { need: 'feet', seconds: [4, 6], cooldown: 40, weight: 0.8 },
    paperPlane: { need: 'feet', seconds: [4.5, 5.2], cooldown: 50, weight: 0.8 },
    butterfly: { need: 'feet', seconds: [5, 7], cooldown: 50, weight: 0.8 },
    kickStone: { need: 'feet', seconds: [3, 3.6], cooldown: 35, weight: 0.8 },
    tinker: { need: 'feet', seconds: [3, 4.5], cooldown: 40, weight: 0.9 },
    spin: { need: 'feet', seconds: [1.6, 2.4], cooldown: 30, weight: 0.7 },
    umbrella: { need: 'free', seconds: [5, 7], cooldown: 60, weight: 0, calm: true },
    stargaze: { need: 'head', seconds: [4, 6], cooldown: 60, weight: 0, calm: true },
    smellFlower: { need: 'free', seconds: [3, 4], cooldown: 60, weight: 0, calm: true },
    petCat: { need: 'free', seconds: [5, 7], cooldown: 60, weight: 0 },
    catchSnow: { need: 'free', seconds: [4, 6], cooldown: 60, weight: 0 },
    moonGaze: { need: 'head', seconds: [4, 6], cooldown: 60, weight: 0, calm: true },
    kite: { need: 'feet', seconds: [6, 8], cooldown: 60, weight: 0 },
    heartHands: { need: 'free', seconds: [2.5, 3.5], cooldown: 60, weight: 0 },
    sunglasses: { need: 'head', seconds: [4, 6], cooldown: 60, weight: 0, calm: true },
    birdOnHead: { need: 'head', seconds: [5, 7], cooldown: 60, weight: 0 },
    fireflies: { need: 'head', seconds: [5, 7], cooldown: 60, weight: 0 },
    fish: { need: 'free', seconds: [3.5, 4.5], cooldown: 60, weight: 0 },
    waveBye: { need: 'free', seconds: [2.5, 3.5], cooldown: 60, weight: 0 },
};

export const TRICK_IDS = Object.keys(TRICKS) as TrickId[];

/**
 * Optional per-character weight multipliers over the idle doings (by character id, so this file never lists the
 * characters). A character without a row, a new one included, uses the table's weights; a keyword-only doing given
 * a weight here also turns up idly for that character.
 */
export const PREFERENCES: Readonly<Record<string, Partial<Record<TrickId, number>>>> = {
    claude: { read: 3, scratch: 3 },
    chatgpt: { paperPlane: 3 },
    deepseek: { bubbles: 3 },
    gemini: { spin: 3, stargaze: 2 },
    folia: { hum: 3 },
    original: { kickStone: 3, yoyo: 3 },
};

/**
 * Lyric keywords and the doing each brings, in simplified and traditional Chinese, Japanese, English, Vietnamese and
 * Indonesian. Words in Han or kana match anywhere in a line; others match whole words, case aside. Kana that also
 * spells common words (ほし in ほしい, はな in はなす) is left out, as is Vietnamese "sao" (also "why").
 */
export const KEYWORDS: ReadonlyArray<{ trick: TrickId; words: readonly string[] }> = [
    { trick: 'umbrella', words: ['雨', 'あめ', 'rain', 'raining', 'rainy', 'mưa', 'hujan'] },
    { trick: 'stargaze', words: ['星', 'star', 'stars', 'starry', 'ngôi sao', 'vì sao', 'bintang'] },
    { trick: 'smellFlower', words: ['花', 'flower', 'flowers', 'blossom', 'hoa', 'bunga'] },
    { trick: 'petCat', words: ['猫', '貓', 'ねこ', 'cat', 'cats', 'kitty', 'mèo', 'kucing'] },
    { trick: 'catchSnow', words: ['雪', 'snow', 'snowflake', 'tuyết', 'salju'] },
    { trick: 'moonGaze', words: ['月', 'moon', 'moonlight', 'trăng', 'bulan'] },
    { trick: 'kite', words: ['风', '風', 'かぜ', 'wind', 'gió', 'angin'] },
    { trick: 'heartHands', words: ['爱', '愛', '心', '好き', 'love', 'heart', 'yêu', 'cinta'] },
    { trick: 'sunglasses', words: ['太阳', '太陽', '阳光', '陽光', 'sun', 'sunshine', 'mặt trời', 'matahari'] },
    { trick: 'birdOnHead', words: ['鸟', '鳥', 'bird', 'birds', 'chim', 'burung'] },
    { trick: 'doze', words: ['梦', '夢', 'ゆめ', 'dream', 'dreams', 'dreaming', 'mơ', 'mimpi'] },
    { trick: 'yawn', words: ['夜', 'よる', 'night', 'midnight', 'đêm', 'malam'] },
    { trick: 'drink', words: ['茶', '咖啡', 'コーヒー', 'coffee', 'tea', 'trà', 'cà phê', 'kopi', 'teh'] },
    { trick: 'read', words: ['书', '書', 'book', 'books', 'sách', 'buku'] },
    { trick: 'spin', words: ['跳舞', '舞', '踊', 'dance', 'dancing', 'nhảy', 'menari', 'dansa'] },
    { trick: 'waveBye', words: ['再见', '再見', 'さよなら', 'さようなら', 'goodbye', 'bye', 'farewell', 'tạm biệt', 'selamat tinggal', 'dadah'] },
    { trick: 'fireflies', words: ['光', 'ひかり', 'light', 'glow', 'ánh sáng', 'cahaya'] },
    { trick: 'fish', words: ['海', 'うみ', 'sea', 'ocean', 'biển', 'laut'] },
];

const CJK = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u;
const escape = (word: string) => word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

type Matcher = { trick: TrickId; word: string; test: (text: string) => number };
const MATCHERS: Matcher[] = KEYWORDS.flatMap(({ trick, words }) => words.map((word): Matcher => {
    if (CJK.test(word)) return { trick, word, test: text => text.indexOf(word) };
    const pattern = new RegExp(`(?<![\\p{L}\\p{N}\\p{M}])${escape(word)}(?![\\p{L}\\p{N}\\p{M}])`, 'iu');
    return { trick, word, test: text => text.search(pattern) };
}));

/** The keyword earliest in the line, if any: its doing and the word (cool-downs go by the doing). */
export function keywordIn(text: string): { trick: TrickId; word: string } | null {
    const normalized = text.normalize('NFC');
    let best: { trick: TrickId; word: string; at: number } | null = null;
    for (const matcher of MATCHERS) {
        const at = matcher.test(normalized);
        if (at >= 0 && (!best || at < best.at)) best = { trick: matcher.trick, word: matcher.word, at };
    }
    return best && { trick: best.trick, word: best.word };
}

/** A doing under way. `age` and `length` in seconds; `variant` a fixed random 0..1 for small choices (a direction). */
export type Doing = { id: TrickId; age: number; length: number; keyword: boolean; variant: number };

export type PetInput = {
    /** Scene seconds since the last step: the doings run on the scene's clock, not the song's. */
    dt: number;
    /** The stage script's act and the seconds left at it (Infinity in the plane). */
    act: string;
    left: number;
    /** Not sitting an interlude out (the mood). */
    standing: boolean;
    /** The music's own move is on: a jump, waving, pointing. */
    busy: boolean;
    calm: boolean;
    /** Static mode: no doings at all. */
    still: boolean;
    character: string;
    /** The line being sung, by index, or null between lines. */
    line: { index: number; text: string } | null;
};

/** Ins and outs, seconds: the hands go down, a sit goes through a crouch (tricks.ts). */
export const EDGE = 0.3;
const FIRST_GAP = 3;
const GAP: readonly [number, number] = [4, 10];
const CALM_GAP: readonly [number, number] = [8, 16];
/** Between two keyword props, and before the same doing comes back by a keyword. */
const KEYWORD_GAP = 25;
const KEYWORD_AGAIN = 90;
const RECENT = 3;

const FREE_ACTS = new Set(['listen', 'look']);

export function allows(need: Need, input: Pick<PetInput, 'act' | 'standing'>) {
    if (input.act === 'walk') return false;
    if (need === 'head') return true;
    if (!FREE_ACTS.has(input.act)) return false;
    return need === 'free' || input.standing;
}

/** A small seeded generator, so a song plays its doings the same way each time. */
function random(seed: number) {
    let a = seed >>> 0;
    return () => {
        a = (a + 0x6d2b79f5) >>> 0;
        let t = a;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

export function createPet(seed = 1) {
    let rand = random(seed);
    let clock = 0;
    let doing: Doing | null = null;
    let wait = FIRST_GAP;
    const endedAt = new Map<TrickId, number>();
    const keywordAt = new Map<TrickId, number>();
    let lastKeyword = -Infinity;
    let recent: TrickId[] = [];
    let lineSeen = -1;
    let pending: { trick: TrickId; line: number } | null = null;
    /** A doing asked for by the DEV hook: started as soon as the stop allows it, nothing else checked. */
    let forced: TrickId | null = null;

    function reset(nextSeed = seed) {
        rand = random(nextSeed);
        clock = 0;
        doing = null;
        wait = FIRST_GAP;
        endedAt.clear();
        keywordAt.clear();
        lastKeyword = -Infinity;
        recent = [];
        lineSeen = -1;
        pending = null;
        forced = null;
    }

    const between = ([low, high]: readonly [number, number], calm: boolean) => (low + (high - low) * rand()) * (calm ? 1.5 : 1);

    function fits(id: TrickId, input: PetInput, keyword: boolean) {
        const def = TRICKS[id];
        if (input.calm && !def.calm) return false;
        if (!allows(def.need, input)) return false;
        if (!keyword && clock - (endedAt.get(id) ?? -Infinity) < def.cooldown) return false;
        return input.left > def.seconds[0] * (input.calm ? 1.5 : 1) + EDGE;
    }

    function start(id: TrickId, input: PetInput, keyword: boolean): Doing {
        const length = Math.min(between(TRICKS[id].seconds, input.calm), input.left - EDGE);
        recent = [...recent.filter(other => other !== id), id].slice(-RECENT);
        return { id, age: 0, length, keyword, variant: rand() };
    }

    function finish(calm: boolean) {
        if (!doing) return;
        endedAt.set(doing.id, clock);
        doing = null;
        wait = between(calm ? CALM_GAP : GAP, false);
    }

    function pickIdle(input: PetInput): TrickId | null {
        const weights = PREFERENCES[input.character] ?? {};
        const candidates = TRICK_IDS
            .filter(id => !recent.includes(id) && fits(id, input, false))
            .map(id => [id, TRICKS[id].weight * (weights[id] ?? 1)] as const)
            .filter(([, weight]) => weight > 0);
        const total = candidates.reduce((sum, [, weight]) => sum + weight, 0);
        if (total <= 0) return null;
        let roll = rand() * total;
        for (const [id, weight] of candidates) {
            roll -= weight;
            if (roll <= 0) return id;
        }
        return candidates[candidates.length - 1][0];
    }

    /** One scene frame; the doing under way after it, or null. */
    function step(input: PetInput): Doing | null {
        if (input.still) {
            doing = null;
            return null;
        }
        const dt = Math.max(0, Math.min(0.25, input.dt));
        clock += dt;
        // A new line: look for a keyword once. It waits through its line for the stop or the music to allow it.
        if (input.line && input.line.index !== lineSeen) {
            lineSeen = input.line.index;
            const hit = keywordIn(input.line.text);
            pending = hit && clock - lastKeyword >= KEYWORD_GAP && clock - (keywordAt.get(hit.trick) ?? -Infinity) >= KEYWORD_AGAIN
                ? { trick: hit.trick, line: input.line.index } : null;
        }
        if (pending && input.line?.index !== pending.line) pending = null;

        if (doing) {
            doing.age += dt;
            // The music takes over, or the stop no longer allows it: out through the short way, not cut.
            const ending = input.busy || !allows(TRICKS[doing.id].need, input) || (input.calm && !TRICKS[doing.id].calm);
            if (ending && doing.length - doing.age > EDGE) doing.length = doing.age + EDGE;
            if (doing.age >= doing.length) finish(input.calm);
        }
        if (input.busy) return doing && { ...doing };
        if (pending && (!doing || !doing.keyword) && fits(pending.trick, input, true)) {
            // A keyword's prop comes before an idle doing: that one is put away first.
            if (doing && doing.length - doing.age > EDGE) doing.length = doing.age + EDGE;
            if (!doing) {
                doing = start(pending.trick, input, true);
                keywordAt.set(pending.trick, clock);
                lastKeyword = clock;
                pending = null;
            }
        }
        if (forced && allows(TRICKS[forced].need, input)) {
            doing = start(forced, { ...input, left: Math.max(input.left, 10) }, false);
            forced = null;
        }
        if (!doing) {
            wait -= dt;
            if (wait <= 0) {
                const id = pickIdle(input);
                if (id) doing = start(id, input, false);
                else wait = 1;
            }
        }
        return doing && { ...doing };
    }

    /** DEV only (the runtime's debug hook): play this doing next. */
    function force(id: TrickId) {
        forced = id;
        doing = null;
    }

    return { step, reset, force };
}
