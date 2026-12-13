import { SongResult } from '../../types';
import { normalizeLyricMatchDurationMs } from './duration';
import { createProviderSongMetadata } from '../songMetadata';
import { ARTIST_ALIASES_READ_PER_ARTIST } from './matchAliases';
import {
    areWrittenAlike,
    isSameArtistCredit,
    isSameArtistName,
    normalizedTextSimilarity,
    readArtistName,
    traditionalToSimplified,
    type ArtistCreditForMatch,
    type ArtistNameForMatch,
} from './matchSimilarity';

import * as wanakana from 'wanakana';

// src/utils/lyrics/matchScore.ts

const SCORE_WEIGHTS = {
    title: 45,
    artist: 25,
    album: 30
} as const;
const AUTO_MATCH_COMPONENT_MISS_SCORE_CAP = 74;
const TITLE_MATCH_MIN_SIMILARITY = 0.65;
const ARTIST_MATCH_MIN_SIMILARITY = 0.5;
const ALBUM_MATCH_MIN_SIMILARITY = 0.65;
// What a known album that is not the song's counts for when the artist and the length match: half. A single, an album
// and a best-of carry one recording, so another album says little against a song whose title, artist and length match.
const ALBUM_MISS_SIMILARITY = 0.5;
/** The lowest score an automatic match takes, lyric (autoMatchBestLyric.ts) or metadata (onlineMetadataSearchService.ts). */
export const AUTO_MATCH_MIN_SCORE = 75;

export type MatchScoreDetails = {
    score: number;
    titleScore: number;
    artistScore: number;
    albumScore: number;
    durationScore: number;
    durationMultiplier: number;
    titleSimilarity: number;
    artistSimilarity: number;
    albumSimilarity: number | null;
    titleMatched: boolean;
    artistMatched: boolean;
    albumMatched: boolean | null;
    /**
     * Whether the candidate is by the song's artist: its artist matches, or its album does where the two artists are
     * written in other scripts ("米津玄師", "Kenshi Yonezu") and so cannot tell. Where both are written alike and
     * differ, a same-named album is no sign: "Main Theme" is on many an "Original Soundtrack".
     */
    identityMatched: boolean;
    durationMatched: boolean | null;
    /**
     * The candidate's artist matched only under another name its source lists for that artist (MatchAliases.artists):
     * taken only when both lengths are known and match, within a second where the title too matches only by an alias.
     */
    artistAliasUsed: boolean;
    /**
     * The candidate's title matched only as a title it gives in brackets ("メインテーマ (Main Theme)") or lists as its
     * translation or alias (candidateTitleAliases): taken only when both lengths are known and match, and only for a
     * song that names its artist.
     */
    titleAliasUsed: boolean;
    /**
     * Read for lyrics only: the song's title carries a cover mark, the title without it (and without the singer it
     * names) is the candidate's title, normalized, naming the same cut (isSameTitleVersion), and both lengths are known
     * and match. A cover with no lyrics of its own may take the original's this way, whoever sings it: the timing is
     * what the lyrics need. Only a last resort (autoMatchBestLyric), and never for metadata.
     */
    coverTimingMatched: boolean;
};

/**
 * Which match a score is for. Both read a title's singer and cover mark away only on that singer's own recording.
 * `lyrics` asks such a match to match in length too, and tells a cover's title that is an original's, of the same
 * length, apart (MatchScoreDetails.coverTimingMatched). `metadata` is the default.
 */
export type MatchScorePurpose = 'metadata' | 'lyrics';

/**
 * Other names a candidate's artists go by, as the candidate's source lists them for each artist (lyrics@1
 * .getArtistAliases), keyed by the artist's id there. They prove an artist is the song's artist written another way and
 * nothing more: each is taken as the name written alike (isSameArtistCredit), not as a name the artist's is in, and only
 * when both lengths are known and match (calculateMatchScoreDetails). Asked for in matchAliases.ts.
 */
export interface MatchAliases {
    artists?: ReadonlyMap<string, readonly string[]>;
}

// Kana for sounds Japanese borrowed, as Hepburn writes them: wanakana reads the small vowel alone ("ティ" as "tei"),
// and the name then no longer matches its Latin spelling ("ルルティア", "RURUTIA").
const LOANWORD_ROMAJI: Record<string, string> = {
    てぃ: 'ti', でぃ: 'di', とぅ: 'tu', どぅ: 'du', つぁ: 'tsa', ふぁ: 'fa', ふぃ: 'fi', ふぇ: 'fe', ふぉ: 'fo',
    うぃ: 'wi', うぇ: 'we', うぉ: 'wo', ゔぁ: 'va', ゔぃ: 'vi', ゔぇ: 've', ゔぉ: 'vo',
};

/**
 * Removes punctuation and symbols while preserving letters across languages.
 */
export function normalizeLyricMatchText(value: string): string {
    const romajiValue = wanakana.toRomaji(value, { customRomajiMapping: LOANWORD_ROMAJI });
    const simpValue = traditionalToSimplified(romajiValue);

    return simpValue
        .toLowerCase()
        .replace(/[\p{P}\p{S}]/gu, '')
        .replace(/\s+/g, ' ')
        .trim();
}

function normalizeTitleForMatch(value: string): string {
    const versionMarkerPattern = /(instrumental|inst|off\s*vocal|karaoke|remix|mix|version|ver\.?|cover|live|edit|arrange|伴奏|カラオケ|インスト|リミックス|remaster|remastered)/iu;
    return normalizeLyricMatchText(
        value
            .replace(/[\(\[（【]\s*(feat|featuring|ft)\.?\s+[^\)\]）】]+[\)\]）】]/giu, '')
            .replace(/\b(feat|featuring|ft)\.?\s+.+$/iu, '')
            .replace(/[\(\[（【]([^\)\]）】]+)[\)\]）】]/gu, (match, content: string) => {
                return versionMarkerPattern.test(content) ? match : '';
            })
    );
}

// Words that mark a cut or take of a song (a TV size, a live take, a backing track), by kind: two titles that differ
// in them name recordings of other lengths, whose lyrics are timed otherwise. Wider than the markers the title score
// above keeps (`versionMarkerPattern`): widening those would change every source's score.
const TITLE_VERSION_MARKERS: ReadonlyArray<readonly [string, RegExp]> = [
    ['tv', /\btv\b|テレビサイズ/u],
    ['short', /\bshort\b|ショート/u],
    ['instrumental', /instrumental|\binst\b|off\s*vocal|karaoke|伴奏|カラオケ|インスト|music\s*box|オルゴール|八音盒/u],
    ['acoustic', /acoustic|アコースティック|不插电/u],
    ['piano', /piano|ピアノ|钢琴/u],
    ['live', /\blive\b|ライブ|现场/u],
    ['remix', /remix|\bmix\b|リミックス/u],
    ['cover', /\bcover\b|カバー|翻唱/u],
    ['remaster', /remaster/u],
    ['edit', /\bedit\b/u],
    ['arrange', /arrange|アレンジ/u],
    ['orchestra', /orchestra|symphonic|オーケストラ|管弦/u],
    ['tempo', /sped\s*up|speed\s*up|slowed|nightcore/u],
    ['demo', /\bdemo\b/u],
];
// "Ver." in brackets the kinds above do not name (an English version, an album version): told apart by their words.
const GENERIC_VERSION_WORDS = /\bver\b\.?|\bversion\b|バージョン|版/gu;
// A bracket naming only a language ("(中文)", "[English]", "(Japanese ver.)"): a take sung in it, whose words are its
// own. Read in brackets only: outside them the word is part of the title ("Japanese Denim").
const LANGUAGE_NAMES: ReadonlyArray<readonly [string, RegExp]> = [
    ['zh', /^(?:中文|华语|華語|国语|國語|汉语|漢語|普通话|普通話|中国語|chinese|mandarin)$/u],
    ['yue', /^(?:粤语|粵語|广东话|廣東話|cantonese)$/u],
    ['en', /^(?:英文|英语|英語|english)$/u],
    ['ja', /^(?:日文|日语|日語|日本語|japanese)$/u],
    ['ko', /^(?:韩文|韓文|韩语|韓語|韓国語|한국어|korean)$/u],
];

/** The language a bracket's content names, alone or as a version ("English ver."): null for anything else. */
function bracketLanguage(content: string): string | null {
    const words = content.replace(GENERIC_VERSION_WORDS, '').replace(/[\p{P}\p{S}\s]+/gu, '');
    return LANGUAGE_NAMES.find(([, pattern]) => pattern.test(words))?.[0] ?? null;
}

/** The cut or take `title` names (TITLE_VERSION_MARKERS), as keys: none for the plain song. */
function titleVersionMarkers(title: string): Set<string> {
    const text = title.normalize('NFKC').toLowerCase();
    const markers = new Set<string>();
    for (const [kind, pattern] of TITLE_VERSION_MARKERS) {
        if (pattern.test(text)) markers.add(kind);
    }
    for (const [, content] of text.matchAll(/[([（【]([^)\]）】]+)[)\]）】]/gu)) {
        const language = bracketLanguage(content);
        if (language) {
            markers.add(`lang:${language}`);
            continue;
        }
        if (!content.match(GENERIC_VERSION_WORDS) || TITLE_VERSION_MARKERS.some(([, pattern]) => pattern.test(content))) continue;
        markers.add(`ver:${normalizeLyricMatchText(content.replace(GENERIC_VERSION_WORDS, ''))}`);
    }
    // A language may close the title after a dash or a wave dash too ("FANCY -Japanese ver.-", "Song - English Version",
    // "FANCY ～Japanese ver.～", NFKC making ～ a ~).
    const dashed = text.match(/\s[-~〜–—]\s*([^-~〜–—]+?)\s*[-~〜–—]?\s*$/u) ?? text.match(/[-~〜–—]([^-~〜–—]+)[-~〜–—]\s*$/u);
    const dashedLanguage = dashed ? bracketLanguage(dashed[1]) : null;
    if (dashedLanguage) markers.add(`lang:${dashedLanguage}`);
    return markers;
}

const sameMarkers = (a: ReadonlySet<string>, b: ReadonlySet<string>): boolean => a.size === b.size && [...a].every(marker => b.has(marker));

/** Whether two titles name the same cut or take of a song: the same version markers, or none on either. */
export function isSameTitleVersion(a: string, b: string): boolean {
    return sameMarkers(titleVersionMarkers(a), titleVersionMarkers(b));
}

// The takes whose words are not the song's though their length is: a backing track has none, a take in another
// language has others. The other takes differ in length (a TV size, a live take, a remix) or keep the words (a remaster).
const wordsVersionMarkers = (title: string): Set<string> => new Set([...titleVersionMarkers(title)]
    .filter(marker => marker === 'instrumental' || marker.startsWith('lang:')));


/**
 * Whether `result` is the cut or take of `song` its title names (isSameTitleVersion), under any reading of the title
 * that counts for `result` (titleReadingsFor): a song marked as a cover is the same take as its singer's own
 * recording without the mark, never another singer's.
 */
export function isSameSongTitleVersion(song: { title: string; artist: string }, result: SongResult): boolean {
    const searchTitle = result.name || '';
    return titleReadingsFor(song, getArtistText(result)).some(title => isSameTitleVersion(title, searchTitle));
}

// Between artists in one artist text. "feat" and "ft" only as words: inside a name (Daft Punk, Swift) they split nothing.
const ARTIST_SEPARATOR = /[,&、/;；，／＆]|\b(?:feat|ft)\b\.?|\bfeaturing\b|与/iu;
// A channel-style name, "Sakuna Ch. 結城さくな": the channel's name, then the singer's. "Ch." counts only after a space,
// so a name with dots in it (Mr.Children, B.B. King) stays whole.
const CHANNEL_NAME = /^(.*\S)\s+ch\.\s*(.*)$/iu;

/** A name as compared for identity: normalized, its spaces dropped. */
const nameIdentity = (name: string): string => normalizeLyricMatchText(name).replace(/\s+/gu, '');

/**
 * The artists `text` names, each as the identities of the names it goes by: the name as written, and both halves of
 * a channel-style name. Only titles, and the original a cover mark names, are read with these: the artist score
 * compares names as written, as two channels of one group share a half ("… Ch. hololive-EN").
 */
function artistNameIdentities(text: string): string[][] {
    return text
        .split(ARTIST_SEPARATOR)
        .map((name) => {
            const channel = name.match(CHANNEL_NAME);
            return [...new Set((channel ? [name, channel[1], channel[2]] : [name]).map(nameIdentity).filter(Boolean))];
        })
        .filter(identities => identities.length > 0);
}

// A bracketed part of a title.
const BRACKETED_PART = /[([（【]([^)\]）】]*)[)\]）】]/gu;
const COVER_WORD = /\bcover(?:ed)?\b|カバー|翻唱/iu;
// The slash between a title and the singer it names: with a space on either side, or a full-width one. A bare "/"
// is part of the title ("AC/DC", "Fate/Zero").
const PERFORMER_SLASH = /\s+[/／]\s*|\s*[/／]\s+|／/gu;

const collapseSpaces = (text: string): string => text.replace(/\s+/gu, ' ').trim();

/** Whether `text` names a cut or take of a song other than a cover (TITLE_VERSION_MARKERS, "Ver."). */
function namesOtherVersion(text: string): boolean {
    const normalized = text.normalize('NFKC').toLowerCase();
    return TITLE_VERSION_MARKERS.some(([kind, pattern]) => kind !== 'cover' && pattern.test(normalized))
        || Boolean(normalized.match(GENERIC_VERSION_WORDS));
}

// What a bracket naming a cover says: only that it is one ("(Cover)", "【翻唱】"); who sings it ("(Covered by Ado)");
// whose song it covers ("(Cover：米津玄師)", "(米津玄師 cover)"); or more than that ("(Piano Cover)", "(Cover Me)"),
// which the title keeps. A name before the word (`before`) may be the singer's too: "周深翻唱" is 周深's cover.
type CoverMark = { kind: 'plain' } | { kind: 'by'; name: string } | { kind: 'of'; name: string; before: boolean } | { kind: 'other' };

function readCoverMark(content: string): CoverMark | null {
    const text = content.trim();
    if (!COVER_WORD.test(text)) return null;
    if (/^(?:cover(?:ed)?|カバー|翻唱)$/iu.test(text)) return { kind: 'plain' };
    const by = text.match(/^cover(?:ed)?\s+by\s*[:：]?\s*(.+)$/iu);
    if (by) return { kind: 'by', name: by[1] };
    const after = text.match(/^(?:cover|カバー|翻唱)\s*[:：]\s*(.+)$/iu);
    const of = after ?? text.match(/^(.+?)(?:\s+cover|\s*カバー|\s*翻唱)$/iu);
    if (of && !namesOtherVersion(of[1])) return { kind: 'of', name: of[1], before: !after };
    return { kind: 'other' };
}

const removeCoverMarks = (text: string): string => collapseSpaces(text.replace(BRACKETED_PART, (part, content: string) => (
    readCoverMark(content) ? ' ' : part
)));

/** A song's title read against its own artists (readSongTitle). */
export interface SongTitleReading {
    /** The title without the singer it names (its cover marks kept); the title itself when it names none. */
    title: string;
    /** The identities of the names of the singer the title names (all of their names); null when it names none. */
    performer: ReadonlySet<string> | null;
    /** The title without its cover marks; null when it has none, or one that says more than whose cover it is. */
    coverless: string | null;
    /** Who sings the cover: the singer the title names, else the one a "covered by" mark names, else the first artist. */
    coverSinger: ReadonlySet<string>;
    /** Whose song it covers, as a "Cover：X" or "X cover" mark names them. */
    coverOriginal: ReadonlySet<string>;
}

let lastReading: { title: string; artist: string; reading: SongTitleReading } | null = null;

/**
 * A song's title read against its own artists. Its `title` drops the singer it names, when that is one of `artist`'s
 * names: after a slash ("Henceforth / 結城さくな(Cover)") or before a dash ("Singer - Song"). It does not depend on
 * any candidate, and a search scores every candidate against one song: the last reading is kept.
 */
export function readSongTitle(title: string, artist: string): SongTitleReading {
    if (lastReading?.title === title && lastReading.artist === artist) return lastReading.reading;
    const reading = readSongTitleOnce(title, artist);
    lastReading = { title, artist, reading };
    return reading;
}

function readSongTitleOnce(title: string, artist: string): SongTitleReading {
    const artists = artistNameIdentities(artist);
    const allNames = new Set(artists.flat());
    const wholeArtist = nameIdentity(artist);
    // The names `text` gives, each widened to every name of the song's artist it is one of.
    const namedBy = (text: string): Set<string> => {
        const named = new Set(artistNameIdentities(text).flat());
        for (const identities of artists) {
            if (identities.some(identity => named.has(identity))) identities.forEach(identity => named.add(identity));
        }
        return named;
    };
    // Whether `text` names only the song's artists: the whole artist text, or names each of which one of them goes by.
    const namesOnlySongArtists = (text: string): boolean => {
        const identity = nameIdentity(text);
        if (!identity) return false;
        if (identity === wholeArtist) return true;
        const names = text.split(ARTIST_SEPARATOR).map(nameIdentity).filter(Boolean);
        return names.length > 0 && names.every(name => allNames.has(name));
    };

    let read = title.trim();
    let performer: Set<string> | null = null;
    if (artists.length > 0) {
        const prefix = read.match(/^(.+?)\s+-\s+(.+)$/u);
        if (prefix && namesOnlySongArtists(prefix[1])) {
            read = prefix[2].trim();
            performer = namedBy(prefix[1]);
            if (nameIdentity(prefix[1]) === wholeArtist) allNames.forEach(name => performer?.add(name));
        }
        // A singer's name is about as long as the artist text it is in: longer tails are not read (and a title
        // with many slashes is not read once per slash).
        const longestSinger = artist.length * 4 + 32;
        for (const slash of read.matchAll(PERFORMER_SLASH)) {
            const before = read.slice(0, slash.index).trim();
            const after = read.slice(slash.index + slash[0].length);
            if (after.replace(BRACKETED_PART, '').length > longestSinger) continue;
            const singer = removeCoverMarks(after);
            if (!before || !namesOnlySongArtists(singer)) continue;
            const marks = after.match(BRACKETED_PART)?.filter(part => COVER_WORD.test(part)) ?? [];
            read = [before, ...marks].join(' ');
            performer = new Set([...(performer ?? []), ...namedBy(singer)]);
            if (nameIdentity(singer) === wholeArtist) allNames.forEach(name => performer?.add(name));
            break;
        }
    }

    const marks = [...read.matchAll(BRACKETED_PART)].flatMap(([, content]) => readCoverMark(content) ?? []);
    const coverSingerNamed = new Set<string>();
    const coverOriginal = new Set<string>();
    for (const mark of marks) {
        if (mark.kind !== 'by' && mark.kind !== 'of') continue;
        const named = namedBy(mark.name);
        // A name before the word that is every one of the song's artists leaves no one else to sing the cover: it
        // names the singer ("Lemon (周深翻唱)" by 周深), and no original.
        const namesSinger = mark.kind === 'by'
            || (mark.before && artists.length > 0 && artists.every(identities => identities.some(identity => named.has(identity))));
        named.forEach(name => (namesSinger ? coverSingerNamed : coverOriginal).add(name));
    }
    const firstOtherArtist = artists.find(identities => !identities.some(identity => coverOriginal.has(identity)));
    const coverSinger = performer ?? (coverSingerNamed.size > 0 ? coverSingerNamed : new Set(firstOtherArtist ?? []));
    const coverless = marks.length > 0 && marks.every(mark => mark.kind !== 'other') ? removeCoverMarks(read) : '';
    return { title: read, performer, coverless: coverless || null, coverSinger, coverOriginal };
}

/** Whether a candidate by `searchArtist` is sung by one of a set of names (nameIdentity's), each name compared whole. */
function sungByAnyOf(searchArtist: string): (names: ReadonlySet<string>) => boolean {
    const searchNames = searchArtist.split(ARTIST_SEPARATOR).map(nameIdentity).filter(Boolean);
    return names => searchNames.some(name => names.has(name));
}

/**
 * Whether a candidate by `searchArtist` is by the original a cover mark names (SongTitleReading.coverOriginal): as
 * sungByAnyOf, but a channel-style name counts by either half too ("Sakuna Ch. 結城さくな" is 結城さくな). Not for
 * who sings a cover: two channels of one group share a half.
 */
function byCoveredOriginal(searchArtist: string): (names: ReadonlySet<string>) => boolean {
    const searchNames = artistNameIdentities(searchArtist);
    return names => searchNames.some(identities => identities.some(identity => names.has(identity)));
}

/**
 * The readings of `song`'s title that count against a candidate by `searchArtist`: the title as it is; without the
 * singer it names, on that singer's recording only (elsewhere the bare title is another singer's song of the same
 * name); and without its cover mark, on the cover singer's recording only, never on one by the singer it covers.
 * Names are compared exactly, where the artist score also counts names that contain one another.
 */
function titleReadingsFor(song: { title: string; artist: string }, searchArtist: string): string[] {
    const reading = readSongTitle(song.title, song.artist);
    if (!reading.performer && !reading.coverless) return [song.title];
    const sungBy = sungByAnyOf(searchArtist);
    const readings = [song.title];
    if (reading.performer && sungBy(reading.performer)) readings.push(reading.title);
    if (reading.coverless && sungBy(reading.coverSinger) && !byCoveredOriginal(searchArtist)(reading.coverOriginal)) readings.push(reading.coverless);
    return readings;
}

/**
 * Whether `result` is by the singer of `song`, a song whose title says it is a cover (readsAsCover): the singer its
 * title names, else the one a "covered by" mark names, else its first artist not named as the original. False for a
 * song whose title does not say so.
 */
export function isCoverSingersRecording(song: { title: string; artist: string }, result: SongResult): boolean {
    return readsAsCover(song.title, song.artist) && titleReadingsFor(song, getArtistText(result)).length > 1;
}

/** Whether `title` names its singer, or carries a cover mark that says no more. */
function readsAsCover(title: string, artist: string): boolean {
    const reading = readSongTitle(title, artist);
    return reading.performer !== null || reading.coverless !== null;
}

/**
 * Whether `song`'s title, without its cover mark and the singer it names, is `searchTitle` (normalized as titles are
 * scored: an exact match, as a near one is another song, Lemon and Melon) naming the same cut. Only a title with a
 * cover mark is read so: "Song / Singer" alone does not say it is a cover. A mark naming whose song it covers
 * ("Cover：X", "X cover", "X 翻唱") takes only X's recording: what it names may be a language ("中文翻唱",
 * "English Cover"), and the original's words are not that cover's.
 */
function isCoverOfTitle(song: { title: string; artist: string }, searchTitle: string, searchArtist: string): boolean {
    const { coverless, coverOriginal } = readSongTitle(song.title, song.artist);
    if (!coverless) return false;
    if (coverOriginal.size > 0 && !byCoveredOriginal(searchArtist)(coverOriginal)) return false;
    const read = normalizeTitleForMatch(coverless);
    return Boolean(read) && read === normalizeTitleForMatch(searchTitle) && isSameTitleVersion(coverless, searchTitle);
}

/** How alike two texts are once normalized (normalizedTextSimilarity), from 0 to 1. */
function stringSimilarity(s1: string, s2: string, normalizer: (value: string) => string = normalizeLyricMatchText): number {
    return normalizedTextSimilarity(normalizer(s1), normalizer(s2));
}

function getArtistText(result: SongResult): string {
    return createProviderSongMetadata(result).artists.map(a => a.name).join(', ');
}

function getAlbumText(result: SongResult): string {
    const album = createProviderSongMetadata(result).album?.name || '';
    return /^unknown album$/i.test(album.trim()) ? '' : album;
}

function calculateDurationScore(targetDurationMs: number, searchDurationMs: number): {
    multiplier: number;
    matched: boolean | null;
} {
    if (targetDurationMs <= 0 || searchDurationMs <= 0) {
        return { multiplier: 0.9, matched: null };
    }

    const diff = Math.abs(targetDurationMs - searchDurationMs);
    if (diff <= 1000) {
        return { multiplier: 1, matched: true };
    }
    if (diff <= 3000) {
        return { multiplier: 0.95, matched: true };
    }
    if (diff <= 5000) {
        return { multiplier: 0.75, matched: false };
    }
    if (diff <= 10000) {
        return { multiplier: 0.35, matched: false };
    }
    return { multiplier: 0.1, matched: false };
}

// Artist names read (readArtistName) for the candidates scored lately: the same names come back in result after result.
const readArtistNames = new Map<string, ArtistNameForMatch>();
const READ_ARTIST_NAMES_KEPT = 2000;

function artistNameForMatch(text: string): ArtistNameForMatch {
    const written = text.trim();
    const known = readArtistNames.get(written);
    if (known) return known;
    if (readArtistNames.size >= READ_ARTIST_NAMES_KEPT) readArtistNames.clear();
    const name = readArtistName(written, normalizeLyricMatchText(written));
    readArtistNames.set(written, name);
    return name;
}

/** The artists an artist text names, each read to compare (artistNameForMatch), and the text as a whole. */
function artistCreditForMatch(artistText: string): ArtistCreditForMatch {
    const names = artistText
        .split(ARTIST_SEPARATOR)
        .map(artistNameForMatch)
        .filter(name => name.normalized.length > 0);
    return { names, whole: artistNameForMatch(artistText) };
}

/**
 * The share of the artists named on both sides (isSameArtistName), at least 0.7 when the first ones are one, or when
 * the two texts as a whole are one credit (isSameArtistCredit), its names in another order ("周深, 王菲",
 * "王菲 周深"). Not when one is in the other: one of three artists is not the three.
 */
function calculateArtistSimilarity(target: ArtistCreditForMatch, search: ArtistCreditForMatch): number {
    const sArtists = search.names;
    if (target.names.length === 0 || sArtists.length === 0) return 0;

    const matchCount = target.names.filter(a1 => sArtists.some(a2 => isSameArtistName(a1, a2))).length;
    const tokenSim = matchCount / Math.max(target.names.length, sArtists.length);
    const oneName = isSameArtistName(target.names[0], sArtists[0]) || isSameArtistCredit(target.whole, search.whole);
    return oneName ? Math.max(tokenSim, 0.7) : tokenSim;
}

/** What the score reads off the song itself, the same for every candidate: kept for the last song scored. */
interface SongSide {
    wordsMarkers: ReadonlySet<string>;
    artists: ArtistCreditForMatch;
    album: string;
}

let lastSongSide: { title: string; artist: string; album: string; side: SongSide } | null = null;

function readSongSide(song: { title: string; artist: string; album?: string }): SongSide {
    const album = song.album || '';
    if (lastSongSide?.title === song.title && lastSongSide.artist === song.artist && lastSongSide.album === album) return lastSongSide.side;
    const side: SongSide = {
        wordsMarkers: wordsVersionMarkers(song.title),
        artists: artistCreditForMatch(song.artist),
        album: normalizeTitleForMatch(album),
    };
    lastSongSide = { title: song.title, artist: song.artist, album, side };
    return side;
}

// An alias is read only when its name says something: two letters or characters at least, once normalized; and only
// the first few of an artist's (a record lists a handful; a long list is no one artist's names).
const ALIAS_MIN_LENGTH = 2;
// How far apart the lengths may be where the title and the artist both match only under other names.
const BOTH_ALIASES_MAX_DURATION_DIFF_MS = 1000;
const FEATURED_ARTIST = /^(?:feat|featuring|ft)\b/iu;
const titleKey = (title: string): string => normalizeTitleForMatch(title).replace(/\s+/gu, '');

/**
 * The other titles a candidate gives itself: what its title says in brackets that names no cut or take of the song, no
 * language, no cover and no featured artist ("メインテーマ (Main Theme)": a catalog's title in another language), and
 * the translations and aliases its source lists. Compared with the song's title only whole (calculateMatchScoreDetails).
 */
function candidateTitleAliases(result: SongResult): string[] {
    const bracketed = [...(result.name || '').matchAll(BRACKETED_PART)]
        .map(([, content]) => content.trim())
        .filter(content => content
            && !readCoverMark(content)
            && !namesOtherVersion(content)
            && !bracketLanguage(content.normalize('NFKC').toLowerCase())
            && !FEATURED_ARTIST.test(content));
    const metadata = createProviderSongMetadata(result);
    return [...bracketed, ...metadata.translatedNames, ...metadata.aliases].filter(title => typeof title === 'string' && title.trim() !== '');
}

/**
 * The candidate's artist text with each artist that the song names under another of its names (MatchAliases.artists)
 * written as the song writes it; null when none is. An alias counts only as the name written alike (isSameArtistCredit),
 * never as a name the artist's is in. An artist's aliases are not read at all where one of them is the name of another
 * artist of the candidate's credit, or where they name two of the song's artists: that record says more than one
 * artist's names (a cover's "original by", a group's members).
 */
function artistTextWithAliases(target: ArtistCreditForMatch, result: SongResult, aliases: MatchAliases | undefined): string | null {
    const byId = aliases?.artists;
    if (!byId || byId.size === 0) return null;
    const artists = createProviderSongMetadata(result).artists;
    const credited = artists.map(artist => nameIdentity(artist.name));
    const names = artists.map((artist, index): { name: string; aliased: boolean } => {
        const asWritten = { name: artist.name, aliased: false };
        const id: unknown = (artist as { id?: unknown } | null)?.id;
        const listed = typeof id === 'string' || typeof id === 'number' ? byId.get(String(id)) : undefined;
        if (!listed || listed.length === 0) return asWritten;
        const usable = listed
            .slice(0, ARTIST_ALIASES_READ_PER_ARTIST)
            .map(alias => (typeof alias === 'string' ? alias.trim() : ''))
            .filter(alias => nameIdentity(alias).length >= ALIAS_MIN_LENGTH);
        if (usable.some(alias => credited.some((name, other) => other !== index && name === nameIdentity(alias)))) return asWritten;
        const named = new Set<number>();
        const matching = usable.filter((alias) => {
            const read = artistNameForMatch(alias);
            const of = target.names.flatMap((name, targetIndex) => (isSameArtistCredit(name, read) ? [targetIndex] : []));
            of.forEach(targetIndex => named.add(targetIndex));
            return of.length > 0;
        });
        return named.size === 1 && matching.length > 0 ? { name: matching[0], aliased: true } : asWritten;
    });
    return names.some(name => name.aliased) ? names.map(name => name.name).join(', ') : null;
}

/**
 * How `result` matches `song`. `aliases` are the other names the candidate's source lists for its artists: with them,
 * and with the titles the candidate gives in brackets (candidateTitleAliases), a name written another way may match,
 * but only where both lengths are known and match, and only as the same name: no threshold is lowered.
 */
export function calculateMatchScoreDetails(
    song: { title: string; artist: string; durationMs: number; album?: string },
    result: SongResult,
    purpose: MatchScorePurpose = 'metadata',
    aliases?: MatchAliases,
): MatchScoreDetails {
    const searchTitle = result.name || '';
    const searchArtist = getArtistText(result);
    const searchAlbum = getAlbumText(result);
    const targetDurationMs = normalizeLyricMatchDurationMs(song.durationMs);
    const searchDurationMs = normalizeLyricMatchDurationMs(createProviderSongMetadata(result).durationMs);

    const duration = calculateDurationScore(targetDurationMs, searchDurationMs);
    const songSide = readSongSide(song);
    const searchCredit = artistCreditForMatch(searchArtist);
    // The best of the readings that count for this candidate (titleReadingsFor): the title as it is is always one, so
    // reading it never scores a title lower than it did.
    const plainTitleSimilarity = stringSimilarity(song.title, searchTitle, normalizeTitleForMatch);
    const readTitleSimilarity = Math.max(plainTitleSimilarity, ...titleReadingsFor(song, searchArtist)
        .slice(1)
        .map(title => stringSimilarity(title, searchTitle, normalizeTitleForMatch)));
    // A name written another way counts only where the lengths say it is one recording. A title in another language
    // (candidateTitleAliases) is read only for a song that names its artist: alone, a title such as "Opening" or
    // "Theme" is in many a catalog's brackets.
    const hasTargetArtist = Boolean(song.artist.trim());
    const aliasesCount = duration.matched === true;
    const songTitleKey = aliasesCount && hasTargetArtist && readTitleSimilarity < 1 ? titleKey(song.title) : '';
    const titleAliasUsed = Boolean(songTitleKey)
        && isSameTitleVersion(song.title, searchTitle)
        && candidateTitleAliases(result).some(alias => titleKey(alias) === songTitleKey);
    const titleSimilarity = titleAliasUsed ? 1 : readTitleSimilarity;
    const titleScore = titleSimilarity * SCORE_WEIGHTS.title;

    const writtenArtistSimilarity = hasTargetArtist
        ? calculateArtistSimilarity(songSide.artists, searchCredit)
        : 1;
    const aliasedArtistText = aliasesCount && writtenArtistSimilarity < 1
        ? artistTextWithAliases(songSide.artists, result, aliases)
        : null;
    const aliasedArtistSimilarity = aliasedArtistText
        ? calculateArtistSimilarity(songSide.artists, artistCreditForMatch(aliasedArtistText))
        : 0;
    // Where the title and the artist both match only under other names, the lengths have to agree within a second
    // (a catalog's translated title and an artist's other name together say less than either alone); the artist's
    // other name is then not read.
    const titleOnlyByAlias = titleAliasUsed && readTitleSimilarity < TITLE_MATCH_MIN_SIMILARITY;
    const artistOnlyByAlias = writtenArtistSimilarity < ARTIST_MATCH_MIN_SIMILARITY && aliasedArtistSimilarity >= ARTIST_MATCH_MIN_SIMILARITY;
    const bothByAliasTooFar = titleOnlyByAlias && artistOnlyByAlias
        && Math.abs(targetDurationMs - searchDurationMs) > BOTH_ALIASES_MAX_DURATION_DIFF_MS;
    const artistAliasUsed = !bothByAliasTooFar && aliasedArtistSimilarity > writtenArtistSimilarity;
    const artistSimilarity = artistAliasUsed ? aliasedArtistSimilarity : writtenArtistSimilarity;
    const artistScore = artistSimilarity * SCORE_WEIGHTS.artist;
    const artistMatched = !hasTargetArtist || artistSimilarity >= ARTIST_MATCH_MIN_SIMILARITY;

    const hasTargetAlbum = Boolean(song.album?.trim());
    const hasSearchAlbum = Boolean(searchAlbum.trim());
    const albumSimilarity = hasTargetAlbum && hasSearchAlbum
        ? normalizedTextSimilarity(songSide.album, normalizeTitleForMatch(searchAlbum))
        : null;
    // The same recording on another release (ALBUM_MISS_SIMILARITY): only when the song names its artist and both the
    // artist and the length match. Without them another album is another song's, as with no album named at all.
    const sameRecordingElsewhere = hasTargetArtist && artistMatched && duration.matched === true;
    const albumScore = !hasTargetAlbum
        ? SCORE_WEIGHTS.album
        : (sameRecordingElsewhere ? Math.max(albumSimilarity ?? 0, ALBUM_MISS_SIMILARITY) : albumSimilarity ?? 0) * SCORE_WEIGHTS.album;

    const identityScore = titleScore + artistScore + albumScore;
    // For lyrics a title that matches only as read must match in length too. A backing track or a take in another
    // language is as long as the song and named after it, but its words are not the song's (wordsVersionMarkers).
    const titleMatched = titleSimilarity >= TITLE_MATCH_MIN_SIMILARITY && sameMarkers(songSide.wordsMarkers, wordsVersionMarkers(searchTitle)) && (
        purpose === 'metadata' || plainTitleSimilarity >= TITLE_MATCH_MIN_SIMILARITY || duration.matched === true
    );
    const albumMatched = !hasTargetAlbum ? null : (hasSearchAlbum ? (albumSimilarity ?? 0) >= ALBUM_MATCH_MIN_SIMILARITY : null);
    const identityMatched = artistMatched || (albumMatched === true && !areWrittenAlike(songSide.artists, searchCredit));
    // A title read as a cover's on the timing alone is no identity and leaves the score as it is: it is kept only for
    // autoMatchBestLyric's last resort.
    const coverTimingMatched = purpose === 'lyrics' && duration.matched === true && isCoverOfTitle(song, searchTitle, searchArtist);
    const cappedIdentityScore = (!titleMatched || !identityMatched)
        ? Math.min(identityScore, AUTO_MATCH_COMPONENT_MISS_SCORE_CAP)
        : identityScore;
    const finalScore = cappedIdentityScore * duration.multiplier;

    return {
        score: Math.min(100, Math.max(0, Math.round(finalScore))),
        titleScore,
        artistScore,
        albumScore,
        durationScore: duration.multiplier * 100,
        durationMultiplier: duration.multiplier,
        titleSimilarity,
        artistSimilarity,
        albumSimilarity,
        titleMatched,
        artistMatched,
        albumMatched,
        identityMatched,
        durationMatched: duration.matched,
        artistAliasUsed,
        titleAliasUsed,
        coverTimingMatched,
    };
}

/**
 * Calculates a match score between 0% and 100% for a search result compared to the target song.
 */
export function calculateMatchScore(
    song: { title: string; artist: string; durationMs: number; album?: string },
    result: SongResult
): number {
    return calculateMatchScoreDetails(song, result).score;
}
