// The character's little doings between the music's: a desk pet's stretches, yawns, books and paper planes, picked
// by weight with cool-downs, and the props a lyric's keyword brings (rain → an umbrella, a cat → a cat to pet).
// Nothing here names a character: the tables are data, and a character without a preference row takes the defaults,
// so a new character runs with no change here. What a doing looks like is tricks.ts (the pose), props.ts (what it
// holds) and effects.ts (what it puts into the scene).
//
// Precedence (the runtime passes `busy` and `standing` from the mood): the music's own moves (jumps, swaying, looking up as a line opens)
// > a keyword's prop > an idle doing > nodding and stepping to the beat. A doing starts only if it fits the time left
// at the stop, and ends early, through its short way out, when the music takes over or the stop no longer allows it.

export type TrickId =
    | 'stretch' | 'yawn' | 'swingLegs' | 'lookAround' | 'scratch' | 'rubEyes' | 'doze' | 'read' | 'watchTV' | 'toss' | 'drink' | 'hum'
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
    stretch: { need: 'feet', seconds: [2.4, 3.4], cooldown: 40, weight: 2.4, calm: true },
    yawn: { need: 'head', seconds: [2, 2.8], cooldown: 45, weight: 0.5, calm: true },
    swingLegs: { need: 'free', seconds: [5, 8], cooldown: 50, weight: 1.6, calm: true },
    lookAround: { need: 'head', seconds: [3, 5], cooldown: 25, weight: 0.6, calm: true },
    scratch: { need: 'free', seconds: [2, 3], cooldown: 30, weight: 0.4 },
    rubEyes: { need: 'free', seconds: [1.8, 2.6], cooldown: 40, weight: 0.4 },
    doze: { need: 'head', seconds: [5, 8], cooldown: 60, weight: 0.5, calm: true },
    read: { need: 'free', seconds: [6, 9], cooldown: 50, weight: 1.7, calm: true },
    watchTV: { need: 'feet', seconds: [5, 7], cooldown: 50, weight: 2, calm: true },
    toss: { need: 'feet', seconds: [3, 4], cooldown: 35, weight: 2.2 },
    drink: { need: 'free', seconds: [4, 6], cooldown: 40, weight: 1, calm: true },
    hum: { need: 'head', seconds: [4, 6], cooldown: 30, weight: 1 },
    bubbles: { need: 'head', seconds: [4, 6], cooldown: 35, weight: 0.8 },
    yoyo: { need: 'feet', seconds: [4, 6], cooldown: 40, weight: 0.3 },
    juggle: { need: 'feet', seconds: [4, 6], cooldown: 40, weight: 0.8 },
    paperPlane: { need: 'feet', seconds: [4.5, 5.2], cooldown: 50, weight: 0.5 },
    butterfly: { need: 'feet', seconds: [5, 7], cooldown: 50, weight: 2 },
    kickStone: { need: 'feet', seconds: [3, 3.6], cooldown: 35, weight: 2.6 },
    tinker: { need: 'feet', seconds: [3, 4.5], cooldown: 40, weight: 0.4 },
    spin: { need: 'feet', seconds: [1.6, 2.4], cooldown: 30, weight: 2.6 },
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
export const PREFERENCES: Readonly<Partial<Record<string, Partial<Record<TrickId, number>>>>> = {
    original: { kickStone: 3, swingLegs: 2, toss: 2 },
    chatgpt: { paperPlane: 3, butterfly: 2, watchTV: 2 },
    claude: { read: 3, stretch: 2 },
    deepseek: { bubbles: 3, fish: 2 },
    gemini: { spin: 3, stargaze: 2, toss: 2 },
    folia: { hum: 3, swingLegs: 2, watchTV: 2 },
    kimi: { moonGaze: 3, spin: 2, read: 2 },
    glm: { butterfly: 3, kickStone: 2, watchTV: 2 },
};

/**
 * Lyric keywords and the doing each brings, in simplified and traditional Chinese, Japanese, English, Vietnamese and
 * Indonesian. Words in Han match anywhere in a line, except inside the common words in `except` (时光 is not
 * light, 脑海 not the sea, 七月 not the moon); others match whole words, case aside, Han next to them included
 * (跟你说goodbye). Kana only for longer words: Japanese runs words together, and short ones turn up across word ends
 * (うみ in そうみたい, かぜ in いつかぜったい, ねこ in ねころんで, ほし in ほしい). Left out too are Vietnamese "sao"
 * and "vì sao" ("why"), Indonesian "bulan" alone ("month") and Malay "dadah" ("drug").
 */
export const KEYWORDS: ReadonlyArray<{ trick: TrickId; words: readonly string[]; except?: readonly string[] }> = [
    { trick: 'umbrella', words: ['雨', 'rain', 'raining', 'rainy', 'mưa', 'hujan'] },
    {
        trick: 'stargaze',
        words: ['星', 'star', 'stars', 'starry', 'ngôi sao', 'những vì sao', 'bầu trời sao', 'bintang'],
        except: ['星期', '明星', '歌星', '球星', '影星', '火星文'],
    },
    {
        trick: 'smellFlower',
        words: ['花', 'flower', 'flowers', 'blossom', 'hoa', 'bunga'],
        except: ['花了', '花钱', '花錢', '花费', '花費', '花时间', '花時間', '花心', '花样', '花樣', '天花板', '花火', '烟花', '煙花', '火花', '花光'],
    },
    { trick: 'petCat', words: ['猫', '貓', 'cat', 'cats', 'kitty', 'mèo', 'kucing'] },
    { trick: 'catchSnow', words: ['雪', 'snow', 'snowflake', 'tuyết', 'salju'] },
    {
        trick: 'moonGaze',
        words: ['月', 'moon', 'moonlight', 'trăng', 'rembulan', 'sinar bulan', 'cahaya bulan', 'terang bulan', 'bulan purnama'],
        except: [
            '岁月', '歲月', '月曜', '个月', '個月', '月份', '每月', '毎月', '今月', '先月', '来月', '年月', '正月', 'ヶ月', 'か月', '月日',
            '一月', '二月', '三月', '四月', '五月', '六月', '七月', '八月', '九月', '十月', '十一月', '十二月', '0月', '1月', '2月', '3月', '4月', '5月', '6月', '7月', '8月', '9月',
        ],
    },
    {
        trick: 'kite',
        words: ['风', '風', 'wind', 'gió', 'angin'],
        except: ['风格', '風格', '作风', '作風', '风险', '風險', '风光', '風光', '风景', '風景', '风度', '風度', '风俗', '風俗', '風呂', '風邪', '风邪'],
    },
    {
        trick: 'heartHands',
        words: ['爱', '愛', '心', '好き', 'love', 'heart', 'yêu', 'cinta'],
        except: ['小心', '中心', '点心', '點心', '心理', '核心', '重心', '伤心', '傷心', '担心', '擔心', '心碎', '死心', '关心', '關心', '心痛', '灰心'],
    },
    { trick: 'sunglasses', words: ['太阳', '太陽', '阳光', '陽光', 'sun', 'sunshine', 'mặt trời', 'matahari'] },
    { trick: 'birdOnHead', words: ['鸟', '鳥', 'bird', 'birds', 'chim', 'burung'] },
    { trick: 'doze', words: ['梦', '夢', 'ゆめ', 'dream', 'dreams', 'dreaming', 'mơ', 'mimpi'] },
    { trick: 'yawn', words: ['夜', 'night', 'midnight', 'đêm', 'malam'] },
    { trick: 'drink', words: ['茶', '咖啡', 'コーヒー', 'coffee', 'tea', 'trà', 'cà phê', 'kopi', 'teh'] },
    {
        trick: 'read',
        words: ['书', '書', 'book', 'books', 'sách', 'buku'],
        except: ['書く', '書い', '書か', '書き', '書け', '書こ', '秘书', '秘書', '书记', '書記', '书法', '書法'],
    },
    { trick: 'watchTV', words: ['电视', '電視', 'テレビ', 'tv', 'television', 'tivi', 'ti vi', 'truyền hình', 'televisi'] },
    {
        trick: 'toss',
        words: ['球', 'ボール', 'ball', 'balls', 'quả bóng', 'trái bóng', 'bola'],
        except: ['地球', '全球', '星球', '月球', '半球', '气球', '氣球', '眼球', '天球', '雪球', '光球', '球场', '球場', '球队', '球隊', '球迷', '球星'],
    },
    { trick: 'spin', words: ['跳舞', '舞', '踊', 'dance', 'dancing', 'nhảy múa', 'khiêu vũ', 'menari', 'dansa'], except: ['舞台', '鼓舞'] },
    { trick: 'waveBye', words: ['再见', '再見', 'さよなら', 'さようなら', 'goodbye', 'bye', 'farewell', 'tạm biệt', 'selamat tinggal'] },
    {
        trick: 'fireflies',
        words: ['光', 'ひかり', 'light', 'glow', 'ánh sáng', 'cahaya'],
        except: ['时光', '時光', '目光', '光是', '光阴', '光陰', '风光', '風光', '光临', '光臨', '光头', '光頭', '曝光', '眼光', '光棍', '观光', '觀光', '光荣', '光榮'],
    },
    { trick: 'fish', words: ['海', 'sea', 'ocean', 'biển', 'laut'], except: ['脑海', '腦海', '人海', '上海', '海报', '海報', '海誓山盟'] },
];

const CJK = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u;
const escape = (word: string) => word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

type Matcher = { trick: TrickId; word: string; test: (text: string) => number };
const MATCHERS: Matcher[] = KEYWORDS.flatMap(({ trick, words, except = [] }) => words.map((word): Matcher => {
    if (CJK.test(word)) {
        // The common words blanked out first (same length, so positions hold), then the keyword looked for.
        const blanks = except.filter(common => common.includes(word));
        return { trick, word, test: text => blanks.reduce((left, common) => left.replaceAll(common, '\u0000'.repeat(common.length)), text).indexOf(word) };
    }
    // Whole words among letters of the same kind; Han or kana next to the word is a boundary.
    const pattern = new RegExp(`(?<![\\p{Script=Latin}\\p{N}\\p{M}])${escape(word)}(?![\\p{Script=Latin}\\p{N}\\p{M}])`, 'iu');
    return { trick, word, test: text => text.search(pattern) };
}));

/** Every keyword in the line, one per doing, in the order they come: the doing and the word. */
export function keywordsIn(text: string): { trick: TrickId; word: string }[] {
    const normalized = text.normalize('NFC');
    const found = new Map<TrickId, { trick: TrickId; word: string; at: number }>();
    for (const matcher of MATCHERS) {
        const at = matcher.test(normalized);
        const had = found.get(matcher.trick);
        if (at >= 0 && (!had || at < had.at)) found.set(matcher.trick, { trick: matcher.trick, word: matcher.word, at });
    }
    return [...found.values()].sort((a, b) => a.at - b.at).map(({ trick, word }) => ({ trick, word }));
}

/** The keyword earliest in the line, if any. */
export const keywordIn = (text: string) => keywordsIn(text)[0] ?? null;

/**
 * A doing under way. `age` and `length` in seconds; whole actions fit that span.
 * `clock` drives repeating moves at half speed in a calm theme; `variant` a fixed random 0..1 for small choices.
 */
export type Doing = {
    id: TrickId;
    age: number;
    clock: number;
    length: number;
    /** The pose at interruption depends on the original timeline, before putAway cut it short. */
    originalLength?: number;
    keyword: boolean;
    variant: number;
};

/**
 * A doing's weight for a character, idle: the table's, times the character's preference. A keyword-only doing the
 * character prefers turns up idly at half a usual weight times the preference.
 */
export function weightOf(id: TrickId, character: string) {
    const prefer = PREFERENCES[character]?.[id];
    const weight = TRICKS[id].weight > 0 ? TRICKS[id].weight : prefer ? 0.5 : 0;
    return weight * (prefer ?? 1);
}

/** A doing's cool-down for a character: a preferred one comes round again sooner. */
export const cooldownOf = (id: TrickId, character: string) => TRICKS[id].cooldown / Math.max(1, PREFERENCES[character]?.[id] ?? 1);

export type PetInput = {
    /** Scene seconds since the last step: the doings run on the scene's clock, not the song's. */
    dt: number;
    /** The stage script's act and the seconds left at it (Infinity in the plane). */
    act: string;
    left: number;
    /** Not sitting an interlude out (the mood). */
    standing: boolean;
    /** The music's own move is on: a jump, a sway or a look up as a line opens. */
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
const FIRST_GAP = 16;
const GAP: readonly [number, number] = [16, 18];
const CALM_GAP: readonly [number, number] = [18, 19];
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
    /** The line's keywords not cooling down, in order: the first one the stop and the theme allow comes out. */
    let pending: { tricks: TrickId[]; line: number } | null = null;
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
        if (!keyword && clock - (endedAt.get(id) ?? -Infinity) < cooldownOf(id, input.character)) return false;
        return input.left > def.seconds[0] * (input.calm ? 1.5 : 1) + EDGE;
    }

    function start(id: TrickId, input: PetInput, keyword: boolean): Doing {
        const length = Math.min(between(TRICKS[id].seconds, input.calm), input.left - EDGE);
        recent = [...recent.filter(other => other !== id), id].slice(-RECENT);
        return { id, age: 0, clock: 0, length, keyword, variant: rand() };
    }

    function finish(calm: boolean) {
        if (!doing) return;
        endedAt.set(doing.id, clock);
        // Leave room for listening, but keep a free stop within twenty seconds of the last start.
        wait = Math.min(between(calm ? CALM_GAP : GAP, false), 20 - doing.age);
        doing = null;
    }

    function pickIdle(input: PetInput): TrickId | null {
        const usable = TRICK_IDS.filter(id => fits(id, input, false) && weightOf(id, input.character) > 0);
        // Not the last three, unless that leaves nothing (a calm flight has three): then only not the last one.
        const fresh = usable.filter(id => !recent.includes(id));
        const candidates = (fresh.length > 0 ? fresh : usable.filter(id => id !== recent[recent.length - 1]))
            .map(id => [id, weightOf(id, input.character)] as const);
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
            // Gone at once, its cool-down counted from here.
            if (doing) endedAt.set(doing.id, clock);
            doing = null;
            return null;
        }
        const dt = Math.max(0, Math.min(0.25, input.dt));
        clock += dt;
        // A new line: look for a keyword once, the first in the line not cooling down. It waits through its line for
        // the stop or the music to allow it.
        if (input.line && input.line.index !== lineSeen) {
            lineSeen = input.line.index;
            const tricks = clock - lastKeyword < KEYWORD_GAP ? []
                : keywordsIn(input.line.text).map(hit => hit.trick).filter(trick => clock - (keywordAt.get(trick) ?? -Infinity) >= KEYWORD_AGAIN);
            pending = tricks.length > 0 ? { tricks, line: input.line.index } : null;
        }
        if (pending && input.line?.index !== pending.line) pending = null;

        if (doing) {
            doing.age += dt;
            doing.clock += dt * (input.calm ? 0.5 : 1);
            // The music takes over, or the stop no longer allows it: out through the short way, not cut.
            const ending = input.busy || !allows(TRICKS[doing.id].need, input) || (input.calm && !TRICKS[doing.id].calm);
            if (ending) putAway();
            if (doing.age >= doing.length) finish(input.calm);
        }
        if (input.busy) return doing && { ...doing };
        if (forced && !doing && allows(TRICKS[forced].need, input)) {
            doing = start(forced, { ...input, left: Math.max(input.left, 10) }, false);
            forced = null;
        }
        const ready = pending && (!doing || !doing.keyword) ? pending.tricks.find(trick => fits(trick, input, true)) : undefined;
        if (ready) {
            // A keyword's prop comes before an idle doing: that one is put away first.
            putAway();
            if (!doing) {
                doing = start(ready, input, true);
                keywordAt.set(ready, clock);
                lastKeyword = clock;
                pending = null;
            }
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

    /** Puts the doing away through its way out, if it is not already going. */
    function putAway() {
        if (doing && doing.originalLength === undefined && doing.length - doing.age > EDGE) {
            doing.originalLength = doing.length;
            doing.length = doing.age + EDGE;
        }
    }

    /** A seek: the doing put away, and the line under the playhead looked at again for a keyword. */
    function seek() {
        putAway();
        lineSeen = -1;
        pending = null;
    }

    /** DEV only (the runtime's debug hook): put the doing away and play this one next, wherever the stop allows. */
    function force(id: TrickId) {
        if (!(id in TRICKS)) return;
        putAway();
        forced = id;
    }

    return { step, reset, seek, force };
}
