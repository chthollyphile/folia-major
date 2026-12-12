import { describe, expect, it } from 'vitest';
import type { SongResult } from '@/types';
import { AUTO_MATCH_MIN_SCORE, calculateMatchScoreDetails } from '@/utils/lyrics/matchScore';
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

    it('searches the title without the singer and the cover mark', () => {
        expect(buildLyricSearchQuery(henceforth.title, henceforth.artist, henceforth.album)).toBe('Henceforth - Sakuna Ch. 結城さくな');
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

    it('keeps names with dots whole', () => {
        const target = { title: 'Song', artist: 'Mr.Children', durationMs: 240_000 };
        expect(calculateMatchScoreDetails(target, candidate('Song', ['Mr.Children'])).artistMatched).toBe(true);
        expect(calculateMatchScoreDetails(target, candidate('Song', ['Mr'])).artistMatched).toBe(false);
        const dotted = { title: 'Song', artist: 'B.B. King', durationMs: 240_000 };
        expect(calculateMatchScoreDetails(dotted, candidate('Song', ['B.B. King'])).artistMatched).toBe(true);
    });
});
