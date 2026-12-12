// src/utils/lyrics/matchSimilarity.ts
// How alike two texts or two artist names are, for the match score (matchScore.ts): pure functions on text the score
// has already normalized (normalizeLyricMatchText), except areWrittenAlike, which reads artist texts as written.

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

/**
 * A normalized name with the ways one Japanese name is romanized folded together: accents dropped from Latin letters
 * ("Kōtarō"), long vowels written once ("Yuuki", "Kotarou", "Ootsuka").
 */
const romanizedNameKey = (name: string): string => name
    .normalize('NFC')
    .replace(/\p{Script=Latin}/gu, letter => letter.normalize('NFKD').replace(/\p{M}+/gu, ''))
    .replace(/ou/gu, 'o')
    .replace(/([aeiou])\1+/gu, '$1');

const sortedWords = (name: string): string => name.split(' ').sort().join(' ');

/**
 * Whether two artist names (normalized) are one name: written alike but for spaces, the order of their words
 * ("Yonezu Kenshi") or their romanization (romanizedNameKey), or one in the other as whole words, three letters or more
 * ("Kenshi Yonezu (米津玄師)"). Names that only share letters are other artists: "Someone Else" is not "TENMON".
 */
export function isSameArtistName(a: string, b: string): boolean {
    const keyA = romanizedNameKey(a);
    const keyB = romanizedNameKey(b);
    if (keyA.replace(/\s+/gu, '') === keyB.replace(/\s+/gu, '') || sortedWords(keyA) === sortedWords(keyB)) return true;
    return (keyA.length >= 3 && containsWhole(keyB, keyA)) || (keyB.length >= 3 && containsWhole(keyA, keyB));
}

// The writing systems a name's letters are in, kana and Han counted as one (Japanese names mix them).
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
 * other artists. "米津玄師" and "Kenshi Yonezu" share none: they may be one artist, written two ways.
 */
export function areWrittenAlike(a: string, b: string): boolean {
    const nameA = a.replace(NAME_ANNOTATIONS, '');
    const nameB = b.replace(NAME_ANNOTATIONS, '');
    return WRITING_SYSTEMS.some(([, pattern]) => pattern.test(nameA) && pattern.test(nameB));
}
