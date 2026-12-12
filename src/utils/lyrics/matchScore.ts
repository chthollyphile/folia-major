import { SongResult } from '../../types';
import { normalizeLyricMatchDurationMs } from './duration';
import { createProviderSongMetadata } from '../songMetadata';

import * as wanakana from 'wanakana';
import * as OpenCC from 'opencc-js/t2cn';

// src/utils/lyrics/matchScore.ts

const t2sConverter = OpenCC.Converter({ from: 't', to: 'cn' });

const SCORE_WEIGHTS = {
    title: 45,
    artist: 25,
    album: 30
} as const;
const AUTO_MATCH_COMPONENT_MISS_SCORE_CAP = 74;
const TITLE_MATCH_MIN_SIMILARITY = 0.65;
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
    durationMatched: boolean | null;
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
 * Removes punctuation and symbols while preserving letters across languages.
 */
export function normalizeLyricMatchText(value: string): string {
    const romajiValue = wanakana.toRomaji(value);
    const simpValue = t2sConverter(romajiValue);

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
    ['instrumental', /instrumental|\binst\b|off\s*vocal|karaoke|伴奏|カラオケ|インスト/u],
    ['acoustic', /acoustic|アコースティック|不插电/u],
    ['piano', /piano|ピアノ|钢琴/u],
    ['live', /\blive\b|ライブ|现场/u],
    ['remix', /remix|\bmix\b|リミックス/u],
    ['cover', /\bcover\b|カバー|翻唱/u],
    ['remaster', /remaster/u],
    ['edit', /\bedit\b/u],
    ['arrange', /arrange|アレンジ/u],
    ['tempo', /sped\s*up|speed\s*up|slowed|nightcore/u],
    ['demo', /\bdemo\b/u],
];
// "Ver." in brackets the kinds above do not name (an English version, an album version): told apart by their words.
const GENERIC_VERSION_WORDS = /\bver\b\.?|\bversion\b|バージョン|版/gu;

/** The cut or take `title` names (TITLE_VERSION_MARKERS), as keys: none for the plain song. */
function titleVersionMarkers(title: string): Set<string> {
    const text = title.normalize('NFKC').toLowerCase();
    const markers = new Set<string>();
    for (const [kind, pattern] of TITLE_VERSION_MARKERS) {
        if (pattern.test(text)) markers.add(kind);
    }
    for (const [, content] of text.matchAll(/[([（【]([^)\]）】]+)[)\]）】]/gu)) {
        if (!content.match(GENERIC_VERSION_WORDS) || TITLE_VERSION_MARKERS.some(([, pattern]) => pattern.test(content))) continue;
        markers.add(`ver:${normalizeLyricMatchText(content.replace(GENERIC_VERSION_WORDS, ''))}`);
    }
    return markers;
}

/** Whether two titles name the same cut or take of a song: the same version markers, or none on either. */
export function isSameTitleVersion(a: string, b: string): boolean {
    const markersA = titleVersionMarkers(a);
    const markersB = titleVersionMarkers(b);
    return markersA.size === markersB.size && [...markersA].every(marker => markersB.has(marker));
}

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
const ARTIST_SEPARATOR = /[,&、/]|\b(?:feat|ft)\b\.?|\bfeaturing\b|与/iu;
// A channel-style name, "Sakuna Ch. 結城さくな": the channel's name, then the singer's. "Ch." counts only after a space,
// so a name with dots in it (Mr.Children, B.B. King) stays whole.
const CHANNEL_NAME = /^(.*\S)\s+ch\.\s*(.*)$/iu;

/** A name as compared for identity: normalized, its spaces dropped. */
const nameIdentity = (name: string): string => normalizeLyricMatchText(name).replace(/\s+/gu, '');

/**
 * The artists `text` names, each as the identities of the names it goes by: the name as written, and both halves of
 * a channel-style name. Only titles are read with these: the artist score compares names as written, as two channels
 * of one group share a half ("… Ch. hololive-EN").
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
// which the title keeps.
type CoverMark = { kind: 'plain' } | { kind: 'by' | 'of'; name: string } | { kind: 'other' };

function readCoverMark(content: string): CoverMark | null {
    const text = content.trim();
    if (!COVER_WORD.test(text)) return null;
    if (/^(?:cover(?:ed)?|カバー|翻唱)$/iu.test(text)) return { kind: 'plain' };
    const by = text.match(/^cover(?:ed)?\s+by\s*[:：]?\s*(.+)$/iu);
    if (by) return { kind: 'by', name: by[1] };
    const of = text.match(/^(?:cover|カバー|翻唱)\s*[:：]\s*(.+)$/iu) ?? text.match(/^(.+?)(?:\s+cover|\s*カバー|\s*翻唱)$/iu);
    if (of && !namesOtherVersion(of[1])) return { kind: 'of', name: of[1] };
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
        if (mark.kind === 'by') namedBy(mark.name).forEach(name => coverSingerNamed.add(name));
        if (mark.kind === 'of') namedBy(mark.name).forEach(name => coverOriginal.add(name));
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
    if (reading.coverless && sungBy(reading.coverSinger) && !sungBy(reading.coverOriginal)) readings.push(reading.coverless);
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
    if (coverOriginal.size > 0 && !sungByAnyOf(searchArtist)(coverOriginal)) return false;
    const read = normalizeTitleForMatch(coverless);
    return Boolean(read) && read === normalizeTitleForMatch(searchTitle) && isSameTitleVersion(coverless, searchTitle);
}

/**
 * Calculates Jaccard character similarity between two normalized strings.
 */
function stringSimilarity(s1: string, s2: string, normalizer: (value: string) => string = normalizeLyricMatchText): number {
    const n1 = normalizer(s1);
    const n2 = normalizer(s2);
    if (!n1 || !n2) return 0;
    if (n1 === n2) return 1.0;
    if (n1.includes(n2) || n2.includes(n1)) return Math.min(n1.length, n2.length) / Math.max(n1.length, n2.length);
    
    const set1 = new Set(n1);
    const set2 = new Set(n2);
    let intersection = 0;
    for (const char of set1) {
        if (set2.has(char)) {
            intersection++;
        }
    }
    const union = new Set([...set1, ...set2]).size;
    return union > 0 ? intersection / union : 0;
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

/**
 * Calculates component scores so automatic matching can distinguish title, artist, album, and duration misses.
 */
function splitArtistsForMatch(artistText: string): string[] {
    return artistText
        .split(ARTIST_SEPARATOR)
        .map(a => normalizeLyricMatchText(a))
        .filter(a => a.length > 0);
}

function calculateArtistSimilarity(target: string, search: string): number {
    const tArtists = splitArtistsForMatch(target);
    const sArtists = splitArtistsForMatch(search);
    
    if (tArtists.length === 0 || sArtists.length === 0) {
        return stringSimilarity(target, search);
    }
    
    let matchCount = 0;
    for (const a1 of tArtists) {
        for (const a2 of sArtists) {
            if (a1 === a2 || (a1.length >= 3 && a2.includes(a1)) || (a2.length >= 3 && a1.includes(a2))) {
                matchCount++;
                break;
            }
        }
    }
    
    const tokenSim = matchCount / Math.max(tArtists.length, sArtists.length);
    const isMainArtistMatched = tArtists[0] && sArtists[0] && 
        (tArtists[0] === sArtists[0] || 
        (tArtists[0].length >= 3 && sArtists[0].includes(tArtists[0])) || 
        (sArtists[0].length >= 3 && tArtists[0].includes(sArtists[0])));
        
    const mainBonus = isMainArtistMatched ? Math.max(tokenSim, 0.7) : tokenSim;
    
    return Math.max(mainBonus, stringSimilarity(target, search));
}

export function calculateMatchScoreDetails(
    song: { title: string; artist: string; durationMs: number; album?: string },
    result: SongResult,
    purpose: MatchScorePurpose = 'metadata',
): MatchScoreDetails {
    const searchTitle = result.name || '';
    const searchArtist = getArtistText(result);
    const searchAlbum = getAlbumText(result);
    const targetDurationMs = normalizeLyricMatchDurationMs(song.durationMs);
    const searchDurationMs = normalizeLyricMatchDurationMs(createProviderSongMetadata(result).durationMs);

    const duration = calculateDurationScore(targetDurationMs, searchDurationMs);
    // The best of the readings that count for this candidate (titleReadingsFor): the title as it is is always one, so
    // reading it never scores a title lower than it did.
    const plainTitleSimilarity = stringSimilarity(song.title, searchTitle, normalizeTitleForMatch);
    const titleSimilarity = Math.max(plainTitleSimilarity, ...titleReadingsFor(song, searchArtist)
        .slice(1)
        .map(title => stringSimilarity(title, searchTitle, normalizeTitleForMatch)));
    const titleScore = titleSimilarity * SCORE_WEIGHTS.title;

    const artistSimilarity = song.artist.trim()
        ? calculateArtistSimilarity(song.artist, searchArtist)
        : 1;
    const artistScore = artistSimilarity * SCORE_WEIGHTS.artist;

    const hasTargetAlbum = Boolean(song.album?.trim());
    const hasSearchAlbum = Boolean(searchAlbum.trim());
    const albumSimilarity = hasTargetAlbum && hasSearchAlbum
        ? stringSimilarity(song.album || '', searchAlbum, normalizeTitleForMatch)
        : null;
    const albumScore = albumSimilarity === null
        ? (hasTargetAlbum ? 0 : SCORE_WEIGHTS.album)
        : albumSimilarity * SCORE_WEIGHTS.album;

    const identityScore = titleScore + artistScore + albumScore;
    // For lyrics a title that matches only as read must match in length too.
    const titleMatched = titleSimilarity >= TITLE_MATCH_MIN_SIMILARITY && (
        purpose === 'metadata' || plainTitleSimilarity >= TITLE_MATCH_MIN_SIMILARITY || duration.matched === true
    );
    const artistMatched = !song.artist.trim() || artistSimilarity >= 0.5;
    const albumMatched = !hasTargetAlbum ? null : (hasSearchAlbum ? (albumSimilarity ?? 0) >= 0.65 : null);
    const hasReliableIdentityMatch = artistMatched || albumMatched === true;
    // A title read as a cover's on the timing alone is no identity and leaves the score as it is: it is kept only for
    // autoMatchBestLyric's last resort.
    const coverTimingMatched = purpose === 'lyrics' && duration.matched === true && isCoverOfTitle(song, searchTitle, searchArtist);
    const cappedIdentityScore = (!titleMatched || !hasReliableIdentityMatch)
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
        durationMatched: duration.matched,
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
