import { describe, expect, it } from 'vitest';
import type { SongResult } from '@/types';
import { AUTO_MATCH_MIN_SCORE, calculateMatchScoreDetails, isSameSongTitleVersion } from '@/utils/lyrics/matchScore';
import { buildLyricSearchQuery } from '@/utils/lyrics/searchQuery';

// test/unit/lyrics/localMatchPreprocess.test.ts
// Titles that name their performer ("Song / Singer") or mark a cover, and channel-style artist names, as scored and searched.

const candidate = (name: string, artists: string[], album = '', durationMs = 240_000): SongResult => ({
    id: 1,
    name,
    artists: artists.map((artistName, index) => ({ id: index + 1, name: artistName })),
    album: { id: 0, name: album },
    durationMs,
});

// A local cover whose file title names its singer and marks the cover; the artist tag is the singer's channel name.
const henceforth = { title: 'Henceforth / 結城さくな(Cover)', artist: 'Sakuna Ch. 結城さくな', album: '', durationMs: 240_000 };

describe('a title naming its performer', () => {
    it('matches the singer\'s own recording of a cover whose title names the singer', () => {
        const details = calculateMatchScoreDetails(henceforth, candidate('Henceforth', ['結城さくな']));
        expect(details.titleMatched).toBe(true);
        expect(details.artistMatched).toBe(true);
        expect(details.durationMatched).toBe(true);
        expect(details.score).toBeGreaterThanOrEqual(AUTO_MATCH_MIN_SCORE);
    });

    it('searches the title without the singer, keeping the cover mark', () => {
        expect(buildLyricSearchQuery(henceforth.title, henceforth.artist, henceforth.album)).toBe('Henceforth (Cover) - Sakuna Ch. 結城さくな');
    });

    it('still matches a recording the named singer shares with others', () => {
        const target = { title: '千本桜／初音ミク', artist: '初音ミク', durationMs: 240_000 };
        expect(calculateMatchScoreDetails(target, candidate('千本桜', ['黒うさP', '初音ミク'])).titleSimilarity).toBe(1);
    });

    // Without the singer the title names, the title is the original's too: that reading counts only on a recording by
    // the singer it names, so another singer's song of the same name (on an album of the same name) stays as it was.
    it('reads the title without the singer only on that singer\'s recordings', () => {
        const sakunaYoru = { title: '夜に駆ける / 結城さくな', artist: 'Sakuna Ch. 結城さくな', album: '夜に駆ける', durationMs: 240_000 };
        expect(calculateMatchScoreDetails(sakunaYoru, candidate('夜に駆ける', ['YOASOBI'], '夜に駆ける')).score).toBeLessThan(AUTO_MATCH_MIN_SCORE);
        const daoko = { title: '打上花火 / DAOKO', artist: 'DAOKO', album: '打上花火', durationMs: 240_000 };
        expect(calculateMatchScoreDetails(daoko, candidate('打上花火', ['米津玄師'], '打上花火')).score).toBeLessThan(AUTO_MATCH_MIN_SCORE);
        const adoLemon = { title: 'Lemon / Ado', artist: '米津玄師, Ado', album: 'Lemon', durationMs: 240_000 };
        const original = calculateMatchScoreDetails(adoLemon, candidate('Lemon', ['米津玄師'], 'Lemon'));
        expect(original.titleMatched).toBe(false);
        expect(original.score).toBeLessThan(AUTO_MATCH_MIN_SCORE);
        expect(calculateMatchScoreDetails(adoLemon, candidate('Lemon', ['Ado'], 'Lemon')).titleSimilarity).toBe(1);
        // The same for a singer named before a dash.
        const prefixed = { title: 'Aimer - Song Title', artist: 'Aimer, Kenshi Yonezu', durationMs: 240_000 };
        expect(calculateMatchScoreDetails(prefixed, candidate('Song Title', ['Kenshi Yonezu'])).titleSimilarity).toBeLessThan(1);
        expect(calculateMatchScoreDetails(prefixed, candidate('Song Title', ['Aimer'])).titleSimilarity).toBe(1);
    });

    it('does not take the original singer\'s recording for the cover', () => {
        for (const artists of [['Orangestar', 'IA'], ['Kizuna AI']]) {
            const details = calculateMatchScoreDetails(henceforth, candidate('Henceforth', artists));
            expect(details.artistMatched).toBe(false);
            expect(details.score).toBeLessThan(AUTO_MATCH_MIN_SCORE);
        }
    });

    it('drops the performer only when it is one of the song\'s artists', () => {
        expect(buildLyricSearchQuery('Song / Mr.Children', 'Mr.Children')).toBe('Song - Mr.Children');
        expect(buildLyricSearchQuery('Fate/Zero / LiSA', 'LiSA')).toBe('Fate/Zero - LiSA');
        expect(buildLyricSearchQuery('Thunderstruck / AC/DC', 'AC/DC')).toBe('Thunderstruck - AC/DC');
        expect(buildLyricSearchQuery('Henceforth / Sakuna', henceforth.artist)).toBe('Henceforth - Sakuna Ch. 結城さくな');
        // What follows the slash is not the singer: the title keeps it.
        expect(buildLyricSearchQuery('Love / Hate', 'Someone')).toBe('Love / Hate - Someone');
        expect(buildLyricSearchQuery('AC/DC', 'AC/DC')).toBe('AC/DC - AC/DC');
        expect(buildLyricSearchQuery('Fate/Zero', 'LiSA')).toBe('Fate/Zero - LiSA');
    });

    it('keeps a slash that is part of the title when scoring', () => {
        const target = { title: 'Love / Hate', artist: 'Someone', durationMs: 240_000 };
        expect(calculateMatchScoreDetails(target, candidate('Love', ['Someone'])).titleMatched).toBe(false);
        expect(calculateMatchScoreDetails(target, candidate('Love / Hate', ['Someone'])).score).toBe(100);
        const selfTitled = { title: 'AC/DC', artist: 'AC/DC', durationMs: 240_000 };
        expect(calculateMatchScoreDetails(selfTitled, candidate('AC/DC', ['AC/DC'])).score).toBe(100);
        expect(calculateMatchScoreDetails(selfTitled, candidate('AC', ['AC/DC'])).titleMatched).toBe(false);
    });
});

describe('a title marking a cover', () => {
    const cover = { title: 'Song Title (Cover)', artist: 'Aimer', album: 'Covers Vol.1', durationMs: 240_000 };

    it('is the same song as the cover singer\'s own recording, on another album', () => {
        const details = calculateMatchScoreDetails(cover, candidate('Song Title', ['Aimer'], 'Song Title'));
        expect(details.titleSimilarity).toBe(1);
        expect(details.score).toBeGreaterThanOrEqual(AUTO_MATCH_MIN_SCORE);
        for (const mark of ['Song Title (cover)', 'Song Title【翻唱】', 'Song Title（カバー）']) {
            expect(calculateMatchScoreDetails({ ...cover, title: mark }, candidate('Song Title', ['Aimer'])).titleSimilarity).toBe(1);
        }
    });

    it('is not the original singer\'s recording, even on an album of the same name', () => {
        const details = calculateMatchScoreDetails(cover, candidate('Song Title', ['Kenshi Yonezu'], 'Covers Vol.1'));
        expect(details.titleSimilarity).toBeLessThan(1);
        expect(details.artistMatched).toBe(false);
        expect(details.score).toBeLessThan(AUTO_MATCH_MIN_SCORE);
    });

    it('is the recording of the singer the title names, or else of the first artist, not of an original singer also listed', () => {
        const listingBoth = { ...cover, artist: 'Aimer, Kenshi Yonezu' };
        expect(calculateMatchScoreDetails(listingBoth, candidate('Song Title', ['Aimer'])).titleSimilarity).toBe(1);
        expect(calculateMatchScoreDetails(listingBoth, candidate('Song Title', ['Kenshi Yonezu'])).titleSimilarity).toBeLessThan(1);
        const naming = { ...listingBoth, artist: 'Kenshi Yonezu, Aimer', title: 'Song Title / Aimer (Cover)' };
        expect(calculateMatchScoreDetails(naming, candidate('Song Title', ['Aimer'])).titleSimilarity).toBe(1);
        expect(calculateMatchScoreDetails(naming, candidate('Song Title', ['Kenshi Yonezu'])).titleSimilarity).toBeLessThan(1);
    });

    it('takes the singer a "covered by" mark names as the cover\'s singer', () => {
        const byAdo = { title: 'Lemon (Covered by Ado)', artist: '米津玄師', durationMs: 240_000 };
        expect(calculateMatchScoreDetails(byAdo, candidate('Lemon', ['米津玄師'])).score).toBeLessThan(AUTO_MATCH_MIN_SCORE);
        expect(calculateMatchScoreDetails({ ...byAdo, artist: 'Ado' }, candidate('Lemon', ['Ado'])).titleSimilarity).toBe(1);
    });

    it('does not take the recording of the original a "Cover: X" or "X cover" mark names', () => {
        const ofYonezu = { title: 'Lemon (Cover：米津玄師)', artist: '米津玄師, Ado', durationMs: 240_000 };
        expect(calculateMatchScoreDetails(ofYonezu, candidate('Lemon', ['米津玄師'], 'Lemon')).score).toBeLessThan(AUTO_MATCH_MIN_SCORE);
        expect(calculateMatchScoreDetails(ofYonezu, candidate('Lemon', ['Ado'])).titleSimilarity).toBe(1);
        const yonezuCover = { title: 'Lemon (米津玄師 cover)', artist: '米津玄師, Ado', durationMs: 240_000 };
        expect(calculateMatchScoreDetails(yonezuCover, candidate('Lemon', ['米津玄師'])).titleSimilarity).toBeLessThan(1);
    });

    it('keeps a cover mark that names a version too, or reads otherwise', () => {
        for (const [title, artist] of [['Lemon (Piano Cover)', 'Animenz'], ['Song (Acoustic Cover)', 'X'], ['Song (Cover Me)', 'X']]) {
            const target = { title, artist, durationMs: 240_000 };
            const plain = candidate(title.replace(/\s*\(.*\)$/u, ''), [artist]);
            expect(calculateMatchScoreDetails(target, plain).titleSimilarity).toBeLessThan(1);
            expect(isSameSongTitleVersion(target, plain)).toBe(false);
        }
    });

    it('keeps a title that only has the word in it', () => {
        const target = { title: 'Take Cover', artist: 'Aimer', durationMs: 240_000 };
        expect(calculateMatchScoreDetails(target, candidate('Take', ['Aimer'])).titleMatched).toBe(false);
        expect(buildLyricSearchQuery('Take Cover', 'Aimer')).toBe('Take Cover - Aimer');
    });
});

describe('a channel-style artist name', () => {
    it('matches either of its names', () => {
        for (const name of ['結城さくな', 'Sakuna', 'Sakuna Ch. 結城さくな']) {
            expect(calculateMatchScoreDetails(henceforth, candidate('Henceforth', [name])).artistMatched).toBe(true);
        }
    });

    it('lets the title name the singer by either name', () => {
        const byChannel = { ...henceforth, title: 'Henceforth / Sakuna (Cover)' };
        expect(calculateMatchScoreDetails(byChannel, candidate('Henceforth', ['結城さくな'])).titleSimilarity).toBe(1);
        expect(calculateMatchScoreDetails(byChannel, candidate('Henceforth', ['Kizuna AI'])).titleSimilarity).toBeLessThan(1);
    });

    // Two channels of one group share the second half: their names are each one singer's, not the group's.
    it('does not take another channel of the same group for the singer', () => {
        const gura = { title: 'Song Title (Cover)', artist: 'Gawr Gura Ch. hololive-EN', durationMs: 240_000 };
        const calli = calculateMatchScoreDetails(gura, candidate('Song Title', ['Mori Calliope Ch. hololive-EN']));
        expect(calli.artistSimilarity).toBeLessThan(1);
        expect(calli.titleSimilarity).toBeLessThan(1);
        expect(calli.score).toBeLessThan(AUTO_MATCH_MIN_SCORE);
    });

    it('keeps names with dots whole', () => {
        const target = { title: 'Song', artist: 'Mr.Children', durationMs: 240_000 };
        expect(calculateMatchScoreDetails(target, candidate('Song', ['Mr.Children'])).artistMatched).toBe(true);
        expect(calculateMatchScoreDetails(target, candidate('Song', ['Mr'])).artistMatched).toBe(false);
        const dotted = { title: 'Song', artist: 'B.B. King', durationMs: 240_000 };
        expect(calculateMatchScoreDetails(dotted, candidate('Song', ['B.B. King'])).artistMatched).toBe(true);
    });
});

describe('artists written together', () => {
    it('splits at "feat" and "ft" only as words', () => {
        const song = (artist: string) => ({ title: 'Song', artist, durationMs: 240_000 });
        expect(calculateMatchScoreDetails(song('Daft Punk'), candidate('Song', ['Da'])).artistMatched).toBe(false);
        expect(calculateMatchScoreDetails(song('Daft Punk'), candidate('Song', ['Daft Punk'])).artistSimilarity).toBe(1);
        expect(calculateMatchScoreDetails(song('Taylor Swift'), candidate('Song', ['Taylor Swift'])).artistSimilarity).toBe(1);
        expect(calculateMatchScoreDetails(song('A featuring B'), candidate('Song', ['A', 'B'])).artistSimilarity).toBe(1);
        expect(calculateMatchScoreDetails(song('Daft Punk feat. Pharrell Williams'), candidate('Song', ['Daft Punk', 'Pharrell Williams'])).artistSimilarity).toBe(1);
    });
});

// The same songs matched for lyrics: a cover with no lyrics of its own may take the original's, when the lengths match.
describe('a cover matched for lyrics', () => {
    const covers: Array<[string, { title: string; artist: string; album: string; durationMs: number }, SongResult]> = [
        ['夜に駆ける (Cover)', { title: '夜に駆ける (Cover)', artist: 'Sakuna Ch. 結城さくな', album: '歌ってみた', durationMs: 240_000 }, candidate('夜に駆ける', ['YOASOBI'], '夜に駆ける')],
        ['打上花火 / DAOKO(Cover)', { title: '打上花火 / DAOKO(Cover)', artist: 'DAOKO', album: 'Covers', durationMs: 240_000 }, candidate('打上花火', ['米津玄師'], '打上花火')],
        ['Lemon（Cover：米津玄師）', { title: 'Lemon（Cover：米津玄師）', artist: 'Ado', album: 'Covers', durationMs: 240_000 }, candidate('Lemon', ['米津玄師'], 'Lemon')],
        ['Henceforth / 結城さくな(Cover)', { ...henceforth, album: 'Covers' }, candidate('Henceforth', ['Orangestar', 'IA'], 'Henceforth')],
    ];

    // Kept for autoMatchBestLyric's last resort only: no identity, so the score is not raised.
    it.each(covers)('reads the original\'s recording for %s as the cover\'s timing when the lengths match, not for metadata', (_title, cover, original) => {
        const forLyrics = calculateMatchScoreDetails(cover, original, 'lyrics');
        expect(forLyrics.coverTimingMatched).toBe(true);
        expect(forLyrics.score).toBeLessThan(AUTO_MATCH_MIN_SCORE);
        const forMetadata = calculateMatchScoreDetails(cover, original);
        expect(forMetadata.coverTimingMatched).toBe(false);
        expect(forMetadata.score).toBeLessThan(AUTO_MATCH_MIN_SCORE);
    });

    // Only a cover mark says the song is a cover: a title naming its singer alone ("Stay / Aimer", "YOASOBI - 夜に駆ける")
    // is as often the singer's own song, another singer's song of that name being someone else's.
    it.each([
        ['夜に駆ける / 結城さくな', 'Sakuna Ch. 結城さくな', candidate('夜に駆ける', ['YOASOBI'], '夜に駆ける')],
        ['Stay / Aimer', 'Aimer', candidate('Stay', ['Justin Bieber'], 'Stay')],
        ['YOASOBI - 夜に駆ける', 'YOASOBI', candidate('夜に駆ける', ['某翻唱'], '歌ってみた')],
        ['Lemon / Ado', '米津玄師, Ado', candidate('Lemon', ['米津玄師'], 'Lemon')],
    ])('does not read %s as a cover', (title, artist, other) => {
        const details = calculateMatchScoreDetails({ title, artist, album: 'Some Album', durationMs: 240_000 }, other, 'lyrics');
        expect(details.coverTimingMatched).toBe(false);
        expect(details.titleMatched && details.identityMatched).toBe(false);
    });

    // The title without the mark must be the candidate's, naming the same cut: a near title is another song, and a
    // backing track, a live take, a remix or a TV size has other lyrics or other timing.
    // A mark naming whose song it covers takes only that singer's recording: what it names may be a language, whose
    // cover sings other words.
    it.each([
        ['打上花火【中文翻唱】', '打上花火', 'DAOKO'],
        ['打上花火（中文翻唱）', '打上花火', 'DAOKO'],
        ['Lemon (English Cover)', 'Lemon', '米津玄師'],
        ['紅蓮華 (粤语翻唱)', '紅蓮華', 'LiSA'],
        ['Lemon (Cover：米津玄師)', 'Lemon', '別人'],
    ])('does not take %s for %s by %s on the lengths alone', (title, other, singer) => {
        const details = calculateMatchScoreDetails({ title, artist: 'Cover Singer', durationMs: 240_000 }, candidate(other, [singer], 'Other Album'), 'lyrics');
        expect(details.coverTimingMatched).toBe(false);
    });

    it('takes the recording by the singer a mark names as covered', () => {
        const details = calculateMatchScoreDetails({ title: 'Lemon (Cover：米津玄師)', artist: 'Ado', durationMs: 240_000 }, candidate('Lemon', ['米津玄師'], 'Lemon'), 'lyrics');
        expect(details.coverTimingMatched).toBe(true);
    });

    it.each([
        ['Song Title (Cover)', 'Song Title (Instrumental)'],
        ['Song Title (Cover)', 'Song Title (Remix)'],
        ['Song Title (Cover)', 'Song Title (Off Vocal)'],
        ['Lemon (Cover)', 'Lemon (Live)'],
        ['Lemon (Cover)', 'Lemon - Remix'],
        ['Lemon (Cover)', 'Lemon (TV Size)'],
        ['Lemon (Cover)', 'Lemon (伴奏)'],
        ['Lemon (Cover)', 'Lemon (カラオケ)'],
        ['Lemon (Cover)', 'Melon'],
        ['Hello (Cover)', 'Hole'],
        ['Stay (Cover)', 'Stray'],
        ['Song (TV size) / A(Cover)', 'Song'],
    ])('does not take %s for %s on the lengths alone', (title, other) => {
        const details = calculateMatchScoreDetails({ title, artist: 'Cover Singer', durationMs: 240_000 }, candidate(other, ['Someone Else'], 'Other Album'), 'lyrics');
        expect(details.coverTimingMatched).toBe(false);
        expect(details.titleMatched && details.identityMatched).toBe(false);
    });

    it.each(covers)('does not take the original\'s recording for %s when the lengths differ or are not known', (_title, cover, original) => {
        for (const durationMs of [original.durationMs! + 5_000, 0]) {
            const details = calculateMatchScoreDetails(cover, { ...original, durationMs }, 'lyrics');
            expect(details.coverTimingMatched).toBe(false);
            expect(details.titleMatched && details.identityMatched).toBe(false);
        }
    });

    it('does not read a song of the same name that is not marked as a cover', () => {
        const target = { title: 'Target Song', artist: 'Target Artist', album: 'Target Album', durationMs: 240_000 };
        const details = calculateMatchScoreDetails(target, candidate('Target Song', ['Someone Else'], 'Other Album'), 'lyrics');
        expect(details.coverTimingMatched).toBe(false);
        expect(details.artistMatched).toBe(false);
        expect(details.score).toBeLessThan(AUTO_MATCH_MIN_SCORE);
    });

    // "(Cover Me)" is another song; a piano or acoustic cover is another take, whose lyrics (often none) and timing differ.
    it('does not read away a mark that says more than whose cover it is', () => {
        for (const [title, plain] of [['Song (Cover Me)', 'Song'], ['Lemon (Piano Cover)', 'Lemon'], ['Song (Acoustic Cover)', 'Song']]) {
            const details = calculateMatchScoreDetails({ title, artist: 'Aimer', durationMs: 240_000 }, candidate(plain, ['Someone Else']), 'lyrics');
            expect(details.titleSimilarity).toBeLessThan(1);
            expect(details.coverTimingMatched).toBe(false);
        }
    });
});

describe('whose song a cover mark names', () => {
    // The original's channel-style name is read by either of its halves.
    it('takes the original a mark names when its recording gives the name as a channel', () => {
        const target = { title: 'Henceforth (Cover：結城さくな)', artist: 'Cover Singer', durationMs: 240_000 };
        const details = calculateMatchScoreDetails(target, candidate('Henceforth', ['Sakuna Ch. 結城さくな']), 'lyrics');
        expect(details.coverTimingMatched).toBe(true);
        expect(calculateMatchScoreDetails(target, candidate('Henceforth', ['Mori Calliope Ch. hololive-EN']), 'lyrics').coverTimingMatched).toBe(false);
    });

    // "X翻唱" and "X cover" are as often the singer's own cover as one of X's song: when X is all the song's artists,
    // there is no one else to sing it, and the mark names no original.
    it('reads a mark naming the song\'s only artist as naming the singer', () => {
        const zhouShen = { title: 'Lemon (周深 cover)', artist: '周深', durationMs: 240_000 };
        const own = calculateMatchScoreDetails(zhouShen, candidate('Lemon', ['周深']));
        expect(own.titleSimilarity).toBe(1);
        expect(own.score).toBeGreaterThanOrEqual(AUTO_MATCH_MIN_SCORE);
        const original = calculateMatchScoreDetails({ ...zhouShen, title: 'Lemon (周深翻唱)' }, candidate('Lemon', ['米津玄師'], 'Lemon'), 'lyrics');
        expect(original.coverTimingMatched).toBe(true);
        expect(original.score).toBeLessThan(AUTO_MATCH_MIN_SCORE);
    });
});

describe('a cover in another language', () => {
    // The language named in a bracket of its own: the original's words are not this cover's.
    it.each([
        'Lemon (Cover) (中文)',
        'Lemon (Cover) [English]',
        'Lemon【中文】(翻唱)',
        'Lemon (Cover) (中文版)',
    ])('does not take the original\'s recording for %s on the lengths alone', (title) => {
        const details = calculateMatchScoreDetails({ title, artist: 'Cover Singer', durationMs: 240_000 }, candidate('Lemon', ['米津玄師'], 'Lemon'), 'lyrics');
        expect(details.coverTimingMatched).toBe(false);
        expect(details.score).toBeLessThan(AUTO_MATCH_MIN_SCORE);
    });

    it('takes the original\'s recording for a cover in no other language', () => {
        const details = calculateMatchScoreDetails({ title: 'Lemon (Cover)', artist: 'Cover Singer', durationMs: 240_000 }, candidate('Lemon', ['米津玄師'], 'Lemon'), 'lyrics');
        expect(details.coverTimingMatched).toBe(true);
    });
});

describe('a candidate whose title brackets a language or an arrangement', () => {
    // Another language's words, or an arrangement with other timing or none: not the cover's lyrics.
    it.each(['Lemon (Japanese)', 'Lemon (English Ver.)', 'Lemon (Orchestra)', 'Lemon (Music Box)'])('is not taken for a cover on the lengths alone: %s', (other) => {
        const details = calculateMatchScoreDetails({ title: 'Lemon (Cover)', artist: 'Cover Singer', durationMs: 240_000 }, candidate(other, ['米津玄師']), 'lyrics');
        expect(details.coverTimingMatched).toBe(false);
    });

    // The same recording, moved about between the ears: its words and timing are the original's.
    it('is taken for a cover on the lengths alone when it is the recording itself (8D Audio)', () => {
        const details = calculateMatchScoreDetails({ title: 'Lemon (Cover)', artist: 'Cover Singer', durationMs: 240_000 }, candidate('Lemon (8D Audio)', ['米津玄師']), 'lyrics');
        expect(details.coverTimingMatched).toBe(true);
    });

    it('is not taken on identity for the song in another language', () => {
        const target = { title: 'Lemon', artist: 'TWICE', durationMs: 240_000 };
        for (const purpose of ['metadata', 'lyrics'] as const) {
            const details = calculateMatchScoreDetails(target, candidate('Lemon (Japanese)', ['TWICE']), purpose);
            expect(details.titleMatched).toBe(false);
            expect(details.score).toBeLessThan(AUTO_MATCH_MIN_SCORE);
        }
        expect(calculateMatchScoreDetails({ ...target, title: 'Lemon (Japanese)' }, candidate('Lemon (日本語)', ['TWICE'])).titleMatched).toBe(true);
    });
});
