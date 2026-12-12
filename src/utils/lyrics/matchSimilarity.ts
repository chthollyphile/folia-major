import * as OpenCC from 'opencc-js/t2cn';

// src/utils/lyrics/matchSimilarity.ts
// How alike two texts or two artist names are, for the match score (matchScore.ts): pure functions on text the score
// has already normalized (normalizeLyricMatchText), or on artist names as written as well (ArtistNameForMatch).

// Japanese forms of a character (実, 沢, 桜) and traditional ones, as the simplified ones Chinese catalogs write.
const japaneseToSimplified = OpenCC.Converter({ from: 'jp', to: 'cn' });
/** Traditional Chinese characters as simplified ones: the one converter matchScore.ts and this file share. */
export const traditionalToSimplified = OpenCC.Converter({ from: 't', to: 'cn' });

// Scripts whose every character is a syllable or a word (Han, Hangul, and kana wanakana leaves as it is).
const SYLLABIC_RUN = /[\p{Script=Han}\p{Script=Hangul}\p{Script=Hiragana}\p{Script=Katakana}]+/u;
const SCRIPT_RUNS = /[\p{Script=Han}\p{Script=Hangul}\p{Script=Hiragana}\p{Script=Katakana}]+|[^\p{Script=Han}\p{Script=Hangul}\p{Script=Hiragana}\p{Script=Katakana}]+/gu;
// A text starting, or ending, with a letter or digit of an alphabet (Latin, and the romaji kana are read as): a word
// goes on through these.
const STARTS_ALPHABETIC = /^(?![\p{Script=Han}\p{Script=Hangul}\p{Script=Hiragana}\p{Script=Katakana}])[\p{L}\p{N}]/u;
const ENDS_ALPHABETIC = /(?![\p{Script=Han}\p{Script=Hangul}\p{Script=Hiragana}\p{Script=Katakana}])[\p{L}\p{N}]$/u;

/**
 * The parts a normalized text is compared by: each Han, Hangul or kana character alone, as those are short and each
 * says much; alphabetic text (kana read as romaji too) by pairs of adjacent letters, spaces dropped, as single
 * letters say nothing of a word ("Lemon" and "Melon" share every one). A lone letter is a part of its own.
 */
function similarityParts(text: string): Set<string> {
    const parts = new Set<string>();
    for (const [run] of text.replace(/\s+/gu, '').matchAll(SCRIPT_RUNS)) {
        const chars = Array.from(run);
        if (SYLLABIC_RUN.test(run)) {
            chars.forEach(char => parts.add(char));
        } else if (chars.length === 1) {
            parts.add(run);
        } else {
            for (let index = 1; index < chars.length; index++) parts.add(chars[index - 1] + chars[index]);
        }
    }
    return parts;
}

/** Whether `text` has `part` in it as whole words: not starting or ending inside an alphabetic word ("love" in "lovely"). */
function containsWhole(text: string, part: string): boolean {
    for (let index = text.indexOf(part); index >= 0; index = text.indexOf(part, index + 1)) {
        const joinsBefore = ENDS_ALPHABETIC.test(text.slice(0, index)) && STARTS_ALPHABETIC.test(part);
        const joinsAfter = STARTS_ALPHABETIC.test(text.slice(index + part.length)) && ENDS_ALPHABETIC.test(part);
        if (!joinsBefore && !joinsAfter) return true;
    }
    return false;
}

/**
 * How alike two normalized texts are, from 0 to 1: 1 when equal; the share of the longer one the shorter one is, when
 * it is in it as whole words; else the Jaccard index of their parts (similarityParts). Text in Han characters scores
 * as it did when every text was compared by its characters; alphabetic text no longer matches an anagram.
 */
export function normalizedTextSimilarity(n1: string, n2: string): number {
    if (!n1 || !n2) return 0;
    if (n1 === n2) return 1.0;
    if (containsWhole(n1, n2) || containsWhole(n2, n1)) return Math.min(n1.length, n2.length) / Math.max(n1.length, n2.length);

    const parts1 = similarityParts(n1);
    const parts2 = similarityParts(n2);
    let intersection = 0;
    for (const part of parts1) {
        if (parts2.has(part)) intersection++;
    }
    const union = parts1.size + parts2.size - intersection;
    return union > 0 ? intersection / union : 0;
}

/** An artist's name as written, and normalized (normalizeLyricMatchText). */
export interface ArtistNameForMatch {
    written: string;
    normalized: string;
}

/**
 * A normalized name with the ways one name is written folded together: Japanese forms of a character as simplified
 * ones ("茅原実里", "茅原实里"), accents dropped from Latin letters ("Kōtarō"), long vowels written once ("Yuuki",
 * "Kotarou", "Ootsuka").
 */
const nameKey = (name: string): string => japaneseToSimplified(name)
    .normalize('NFC')
    .replace(/\p{Script=Latin}/gu, letter => letter.normalize('NFKD').replace(/\p{M}+/gu, ''))
    .replace(/ou/gu, 'o')
    .replace(/([aeiou])\1+/gu, '$1');

const sortedWords = (name: string): string => name.split(' ').sort().join(' ');

// A name written in Han characters and kana alone (its middle dots, long marks and spaces aside).
const HAN_AND_KANA_NAME = /^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}ー・･\s]+$/u;
const HAN_CHARACTER = /\p{Script=Han}/u;
// The least share of characters two such names have in common to be taken for one name written with other forms of
// a character: one of four (斉藤壮馬, 斎藤壮馬), or an iteration mark (水樹奈々, 水樹奈奈). One of three differing is
// too much of a name that short (周杰伦, 周华健), and names of two characters are compared whole. Each name needs that
// many Han characters: kana spell sounds, and names in them share their characters by chance (ジョン・レノン, ジョン).
// Two names of four characters with one other (鈴木愛理, 鈴木愛奈) are taken for one: the cost of taking the forms of
// a character for one name, and as before this score compared characters.
const HAN_NAME_MIN_SHARE = 0.6;
const HAN_NAME_MIN_CHARACTERS = 3;

const hanNameCharacters = (written: string): Set<string> => new Set(
    Array.from(traditionalToSimplified(japaneseToSimplified(written)).replace(/[・･\s]+/gu, '')),
);

/** Whether two names in Han and kana alone share enough of their characters (HAN_NAME_MIN_SHARE). */
function isSameHanName(a: string, b: string): boolean {
    if (!HAN_AND_KANA_NAME.test(a) || !HAN_AND_KANA_NAME.test(b)) return false;
    const charsA = hanNameCharacters(a);
    const charsB = hanNameCharacters(b);
    const hanCount = (chars: Set<string>): number => [...chars].filter(char => HAN_CHARACTER.test(char)).length;
    if (hanCount(charsA) < HAN_NAME_MIN_CHARACTERS || hanCount(charsB) < HAN_NAME_MIN_CHARACTERS) return false;
    const shared = [...charsA].filter(char => charsB.has(char)).length;
    return shared / (charsA.size + charsB.size - shared) >= HAN_NAME_MIN_SHARE;
}

/**
 * Whether two names are written as one: alike but for spaces, the order of their words ("Yonezu Kenshi") or the forms
 * of their characters and romanization (nameKey); or, in Han and kana alone, sharing most of their characters
 * (isSameHanName).
 */
export function isSameArtistCredit(a: ArtistNameForMatch, b: ArtistNameForMatch): boolean {
    const keyA = nameKey(a.normalized);
    const keyB = nameKey(b.normalized);
    if (keyA.replace(/\s+/gu, '') === keyB.replace(/\s+/gu, '') || sortedWords(keyA) === sortedWords(keyB)) return true;
    return isSameHanName(a.written, b.written);
}

/**
 * Whether two artist names are one name: written as one (isSameArtistCredit), or one in the other as whole words,
 * three letters or more ("Kenshi Yonezu (米津玄師)"). Names that only share letters are other artists: "Someone Else"
 * is not "TENMON".
 */
export function isSameArtistName(a: ArtistNameForMatch, b: ArtistNameForMatch): boolean {
    if (isSameArtistCredit(a, b)) return true;
    const keyA = nameKey(a.normalized);
    const keyB = nameKey(b.normalized);
    return (keyA.length >= 3 && containsWhole(keyB, keyA)) || (keyB.length >= 3 && containsWhole(keyA, keyB));
}

// The writing systems a name's letters are in, kana and Han counted as one (Japanese names mix them; see
// isHanWritingOfKanaName for the exception).
const WRITING_SYSTEMS: ReadonlyArray<readonly [string, RegExp]> = [
    ['latin', /\p{Script=Latin}/u],
    ['cjk', /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u],
    ['hangul', /\p{Script=Hangul}/u],
    ['cyrillic', /\p{Script=Cyrillic}/u],
    ['greek', /\p{Script=Greek}/u],
    ['thai', /\p{Script=Thai}/u],
    ['arabic', /\p{Script=Arabic}/u],
    ['hebrew', /\p{Script=Hebrew}/u],
];

// Words that annotate a name rather than spell it ("小泉花陽(CV.久保ユリカ)", "… Ch. …", "feat."): their letters say
// nothing of how the name is written.
const NAME_ANNOTATIONS = /\b(?:cv|vo|ch|feat|featuring|ft)\b\.?/giu;

/**
 * Whether two artist texts are written alike, in a writing system they share, so that names that do not match are
 * other artists. "米津玄師" and "Kenshi Yonezu" share none, and "宇多田ヒカル" and "宇多田光" are written two ways
 * (isHanWritingOfKanaName): they may be one artist.
 */
export function areWrittenAlike(a: string, b: string): boolean {
    const nameA = a.replace(NAME_ANNOTATIONS, '');
    const nameB = b.replace(NAME_ANNOTATIONS, '');
    return WRITING_SYSTEMS.some(([system, pattern]) => pattern.test(nameA) && pattern.test(nameB)
        && !(system === 'cjk' && isHanWritingOfKanaName(nameA, nameB)));
}

const KANA = /[\p{Script=Hiragana}\p{Script=Katakana}]/u;
const hanCharacters = (text: string): Set<string> => new Set(
    Array.from(traditionalToSimplified(japaneseToSimplified(text))).filter(char => HAN_CHARACTER.test(char)),
);

/**
 * Whether one text has kana and the other Han alone, with a Han character in common: Chinese catalogs write Japanese
 * names in Han characters, keeping those the name has and putting others for its kana (中島みゆき, 中岛美雪;
 * 宇多田ヒカル, 宇多田光). With none in common they are two names (米津玄師, ゆいこんぬ), written alike.
 */
function isHanWritingOfKanaName(a: string, b: string): boolean {
    if (KANA.test(a) === KANA.test(b)) return false;
    const hanB = hanCharacters(b);
    return [...hanCharacters(a)].some(char => hanB.has(char));
}
