import { describe, expect, it } from 'vitest';
import type { SongResult } from '@/types';
import {
    AUTO_MATCH_MIN_SCORE,
    calculateMatchScore,
    calculateMatchScoreDetails,
    normalizeLyricMatchText,
    type MatchScoreDetails,
} from '@/utils/lyrics/matchScore';
import { acceptsAutomaticMetadataCandidate, normalizeOnlineMetadataCandidate } from '@/services/onlineMetadataSearchService';

// test/unit/lyrics/matchScore.test.ts

describe('calculateMatchScore', () => {
    it('keeps non-Chinese international letters while removing punctuation', () => {
        expect(normalizeLyricMatchText('さよならの夏 - Café!')).toBe('sayonarano夏 café');
        expect(normalizeLyricMatchText('안녕, мир?')).toBe('안녕 мир');
    });

    it('normalizes accidental ms * 1000 durations before scoring', () => {
        const score = calculateMatchScore(
            {
                title: 'Night of Bloom (feat. nayuta)',
                artist: 'Kirara Magic/Xomu/nayuta',
                durationMs: 286000000
            },
            {
                id: 201,
                name: 'Night of Bloom',
                artists: [
                    { id: 1, name: 'Kirara Magic' },
                    { id: 2, name: 'Xomu' },
                    { id: 3, name: 'nayuta' }
                ],
                album: { id: 1, name: 'Night of Bloom' },
                durationMs: 286000
            }
        );

        expect(score).toBeGreaterThanOrEqual(85);
    });

    it('keeps same-title same-duration candidates below the threshold when both artist and album miss', () => {
        const score = calculateMatchScore(
            {
                title: 'Night of Bloom (feat. nayuta)',
                artist: 'Kirara Magic/Xomu/nayuta',
                album: 'Night of Bloom',
                durationMs: 286000
            },
            {
                id: 202,
                name: 'Night of Bloom',
                artists: [{ id: 1, name: 'Ayrex' }],
                album: { id: 1, name: 'First Love' },
                durationMs: 286000
            }
        );

        expect(score).toBeLessThan(75);
    });

    it('allows a strong album hit to identify providers with unreliable artist fields', () => {
        const details = calculateMatchScoreDetails(
            {
                title: 'SAKURAスキップ',
                artist: '高田憂希/山口愛/戸田めぐみ/竹尾歩美',
                album: 'TVアニメ「NEW GAME!」オープニングテーマ「SAKURAステップ」',
                durationMs: 249000
            },
            {
                id: 401,
                name: 'SAKURAスキップ',
                artists: [{ id: 1, name: 'fourfolium' }],
                album: { id: 1, name: 'TVアニメ「NEW GAME!」オープニングテーマ「SAKURAステップ」' },
                durationMs: 249000
            }
        );

        expect(details.titleMatched).toBe(true);
        expect(details.artistMatched).toBe(false);
        expect(details.albumMatched).toBe(true);
        expect(details.durationMatched).toBe(true);
        expect(details.score).toBeGreaterThanOrEqual(75);
    });

    it('treats parenthesized title translations as aliases but keeps version markers significant', () => {
        const aliasDetails = calculateMatchScoreDetails(
            {
                title: 'SAKURAスキップ',
                artist: '高田憂希/山口愛/戸田めぐみ/竹尾歩美',
                album: 'TVアニメ「NEW GAME!」オープニングテーマ「SAKURAステップ」',
                durationMs: 249000
            },
            {
                id: 402,
                name: 'SAKURAスキップ (樱花跳)',
                artists: [{ id: 1, name: 'fourfolium' }],
                album: { id: 1, name: 'TVアニメ「NEW GAME!」オープニングテーマ「SAKURAステップ」' },
                durationMs: 249000
            }
        );
        const instrumentalDetails = calculateMatchScoreDetails(
            {
                title: 'SAKURAスキップ',
                artist: '高田憂希/山口愛/戸田めぐみ/竹尾歩美',
                album: 'TVアニメ「NEW GAME!」オープニングテーマ「SAKURAステップ」',
                durationMs: 249000
            },
            {
                id: 403,
                name: 'SAKURAスキップ (instrumental)',
                artists: [{ id: 1, name: 'fourfolium' }],
                album: { id: 1, name: 'TVアニメ「NEW GAME!」オープニングテーマ「SAKURAステップ」' },
                durationMs: 249000
            }
        );

        expect(aliasDetails.titleMatched).toBe(true);
        expect(aliasDetails.score).toBeGreaterThanOrEqual(75);
        expect(instrumentalDetails.score).toBeLessThan(aliasDetails.score);
    });

    it('gives duration enough weight to penalize otherwise similar wrong-length results', () => {
        const exactDurationScore = calculateMatchScore(
            {
                title: 'Song Title',
                artist: 'Artist Name',
                album: 'Album Name',
                durationMs: 200000
            },
            {
                id: 301,
                name: 'Song Title',
                artists: [{ id: 1, name: 'Artist Name' }],
                album: { id: 1, name: 'Album Name' },
                durationMs: 200000
            }
        );
        const wrongDurationScore = calculateMatchScore(
            {
                title: 'Song Title',
                artist: 'Artist Name',
                album: 'Album Name',
                durationMs: 200000
            },
            {
                id: 302,
                name: 'Song Title',
                artists: [{ id: 1, name: 'Artist Name' }],
                album: { id: 1, name: 'Album Name' },
                durationMs: 245000
            }
        );

        expect(exactDurationScore).toBe(100);
        expect(wrongDurationScore).toBeLessThan(75);
    });

    it('marks duration as matched only when the difference is at most three seconds', () => {
        const target = {
            title: 'Song Title',
            artist: 'Artist Name',
            durationMs: 200000
        };
        const result = {
            id: 303,
            name: 'Song Title',
            artists: [{ id: 1, name: 'Artist Name' }],
            album: { id: 1, name: 'Album Name' }
        };

        expect(calculateMatchScoreDetails(target, { ...result, durationMs: 203000 }).durationMatched).toBe(true);
        expect(calculateMatchScoreDetails(target, { ...result, durationMs: 203001 }).durationMatched).toBe(false);
    });

    it('strips feat. tags from album and handles partial artist arrays safely', () => {
        const details = calculateMatchScoreDetails(
            {
                title: 'イグニッション',
                artist: '*Luna, ゆある, ねんね',
                album: 'イグニッション',
                durationMs: 200000
            },
            {
                id: 501,
                name: 'イグニッション (feat. Yuaru、Nenne)',
                artists: [{ id: 1, name: '*Luna' }],
                album: { id: 1, name: 'イグニッション (feat. Yuaru、Nenne)' },
                durationMs: 200000
            }
        );

        expect(details.titleMatched).toBe(true);
        expect(details.artistMatched).toBe(true);
        expect(details.albumMatched).toBe(true);
        expect(details.score).toBeGreaterThanOrEqual(90);
    });

    it('normalizes traditional chinese to simplified and katakana to romaji', () => {
        const details = calculateMatchScoreDetails(
            {
                title: '深藍',
                artist: 'ルルティア',
                album: 'NODE from R',
                durationMs: 200000
            },
            {
                id: 601,
                name: '深蓝',
                artists: [{ id: 1, name: 'RURUTIA' }],
                album: { id: 1, name: 'NODE from R' },
                durationMs: 200000
            }
        );

        expect(details.titleMatched).toBe(true);
        expect(details.artistMatched).toBe(true);
        expect(details.score).toBeGreaterThanOrEqual(95);
    });
});


const scored = (name: string, artists: string[], album = '', durationMs = 200_000): SongResult => ({
    id: 1,
    name,
    artists: artists.map((artistName, index) => ({ id: index + 1, name: artistName })),
    album: { id: 0, name: album },
    durationMs,
});
// What the lyric match takes on identity (autoMatchBestLyric's selectBestCandidate).
const takenForLyrics = (details: MatchScoreDetails): boolean => (
    details.titleMatched && details.identityMatched && details.score >= AUTO_MATCH_MIN_SCORE
);
const takenForMetadata = (target: { title: string; artist: string; album?: string; durationMs: number }, result: SongResult): boolean => (
    acceptsAutomaticMetadataCandidate(target, normalizeOnlineMetadataCandidate('qq', result, target))
);

describe('text similarity', () => {
    it('tells apart Latin titles with the same letters in another order', () => {
        const target = { title: 'Lemon', artist: '米津玄師', durationMs: 200_000 };
        for (const other of ['Melon', 'Lemonade', 'Mole']) {
            const details = calculateMatchScoreDetails(target, scored(other, ['米津玄師']));
            expect(details.titleMatched).toBe(false);
            expect(details.score).toBeLessThan(AUTO_MATCH_MIN_SCORE);
        }
        expect(calculateMatchScoreDetails({ ...target, title: 'Love' }, scored('Lovely', ['米津玄師'])).titleMatched).toBe(false);
    });

    it('still matches a Latin title written with other spacing, case or punctuation', () => {
        const target = { title: "Sayuri's Melody", artist: 'TENMON', durationMs: 200_000 };
        for (const other of ['Sayuri’s Melody', 'SAYURIS MELODY', 'Sayuri\'s  Melody']) {
            expect(calculateMatchScoreDetails(target, scored(other, ['TENMON'])).titleSimilarity).toBe(1);
        }
        expect(calculateMatchScoreDetails({ ...target, title: 'Night of Bloom' }, scored('Nightof Bloom', ['TENMON'])).titleMatched).toBe(true);
    });

    it('does not take an artist for another one that shares its letters', () => {
        const target = { title: 'Target Song', artist: 'TENMON', durationMs: 200_000 };
        const details = calculateMatchScoreDetails(target, scored('Target Song', ['Someone Else']));
        expect(details.artistSimilarity).toBe(0);
        expect(details.artistMatched).toBe(false);
        expect(takenForMetadata(target, scored('Target Song', ['Someone Else']))).toBe(false);
    });

    it('still matches an artist written with its words in another order or spacing', () => {
        const target = { title: 'Lemon', artist: 'Kenshi Yonezu', durationMs: 200_000 };
        for (const name of ['Yonezu Kenshi', 'KenshiYonezu', 'kenshi yonezu', 'Kenshi Yonezu (米津玄師)']) {
            expect(calculateMatchScoreDetails(target, scored('Lemon', [name])).artistMatched).toBe(true);
        }
        expect(calculateMatchScoreDetails({ ...target, artist: 'Ado' }, scored('Lemon', ['Adorable'])).artistMatched).toBe(false);
    });

    it('scores titles written in Han characters by their characters, as before', () => {
        const target = { title: '深藍', artist: '周深', durationMs: 200_000 };
        expect(calculateMatchScoreDetails(target, scored('深蓝', ['周深'])).titleSimilarity).toBe(1);
        expect(calculateMatchScoreDetails({ ...target, title: '紅蓮華' }, scored('紅蓮華 (《鬼灭之刃》TV动画片头曲)', ['LiSA'])).titleSimilarity).toBe(1);
        expect(calculateMatchScoreDetails({ ...target, title: '千本桜' }, scored('千本樱', ['周深'])).titleSimilarity).toBe(0.5);
        expect(calculateMatchScoreDetails({ ...target, title: '小幸运' }, scored('小幸运 (Live)', ['周深'])).titleMatched).toBe(false);
    });

    // Issue #1395: a local "Main Theme" by TENMON was given another artist's album. "Main Theme" is a track on many
    // soundtracks, whose album names share "Original Soundtrack".
    it('does not take another artist\'s Main Theme from another soundtrack', () => {
        const target = { title: 'Main Theme', artist: 'TENMON', album: 'Kumo no Mukou, Yakusoku no Basho Original Soundtrack', durationMs: 200_000 };
        for (const [artist, album] of [
            ['Nobuo Uematsu', 'Final Fantasy Original Soundtrack'],
            ['Toshio Masuda', 'Naruto Original Soundtrack'],
            ['Masaru Yokoyama', 'Kumo no Mukou, Yakusoku no Basho Original Soundtrack'],
        ]) {
            const other = scored('Main Theme', [artist], album, 200_000);
            expect(takenForMetadata(target, other)).toBe(false);
            expect(takenForLyrics(calculateMatchScoreDetails(target, other, 'lyrics'))).toBe(false);
        }
        expect(takenForMetadata(target, scored('Main Theme', ['TENMON'], 'Kumo no Mukou, Yakusoku no Basho Original Soundtrack'))).toBe(true);
    });

    it('does not take an album for another one whose name shares its letters', () => {
        const target = { title: 'Main Theme', artist: 'TENMON', album: 'Kumo no Mukou, Yakusoku no Basho Original Soundtrack', durationMs: 200_000 };
        expect(calculateMatchScoreDetails(target, scored('Main Theme', ['天門'], 'Final Fantasy Original Soundtrack')).albumMatched).toBe(false);
    });
});

describe('who a song is', () => {
    // A same-title song of the same length by another artist, on an album of the same name (a soundtrack, a cover
    // album named as the original), is not taken on the album: the artists say who sings it.
    it('does not take the album for the artist when both are written alike and differ', () => {
        const target = { title: 'Target Song', artist: 'Target Artist', album: 'Target Album', durationMs: 200_000 };
        const details = calculateMatchScoreDetails(target, scored('Target Song', ['Someone Else'], 'Target Album'), 'lyrics');
        expect(details.albumMatched).toBe(true);
        expect(details.identityMatched).toBe(false);
        expect(details.score).toBeLessThan(AUTO_MATCH_MIN_SCORE);
        const kana = { title: '夜に駆ける', artist: 'ヨルシカ', album: '夜に駆ける', durationMs: 200_000 };
        expect(takenForLyrics(calculateMatchScoreDetails(kana, scored('夜に駆ける', ['結城さくな'], '夜に駆ける'), 'lyrics'))).toBe(false);
    });

    it('takes the album for the artist when the two artists are written in other scripts', () => {
        const target = { title: 'Lemon', artist: '米津玄師', album: 'STRAY SHEEP', durationMs: 200_000 };
        const details = calculateMatchScoreDetails(target, scored('Lemon', ['Kenshi Yonezu'], 'STRAY SHEEP'), 'lyrics');
        expect(details.artistMatched).toBe(false);
        expect(details.identityMatched).toBe(true);
        expect(takenForLyrics(details)).toBe(true);
        // A character's name with its voice actor's ("CV.") is written in Han and kana alone.
        const character = { title: 'Song Title', artist: '小泉花陽(CV.久保ユリカ)', album: 'Album Title', durationMs: 200_000 };
        expect(calculateMatchScoreDetails(character, scored('Song Title', ['Printemps'], 'Album Title'), 'lyrics').identityMatched).toBe(true);
    });

    // Issue #1391: a song of the same title by another artist.
    it('does not take a song of the same title by another artist on another album', () => {
        const target = { title: 'Target Song', artist: 'Target Artist', album: 'Target Album', durationMs: 200_000 };
        const other = scored('Target Song', ['Someone Else'], 'Other Album');
        expect(takenForMetadata(target, other)).toBe(false);
        expect(takenForLyrics(calculateMatchScoreDetails(target, other, 'lyrics'))).toBe(false);
    });

    // Issue #1415: "I wish" by 来栖りん was given 椎名真昼's cover.
    it('does not take another singer\'s cover of the song', () => {
        const target = { title: 'I wish', artist: '来栖りん', durationMs: 192_000 };
        for (const other of [
            scored('I wish (Covered by 椎名真昼)', ['椎名真昼(CV.石見舞菜香)'], '夏祭り', 193_000),
            scored('I wish', ['椎名真昼（石見舞菜香）'], '夏祭り', 194_000),
        ]) {
            expect(takenForMetadata(target, other)).toBe(false);
            expect(takenForLyrics(calculateMatchScoreDetails(target, other, 'lyrics'))).toBe(false);
        }
    });
});

describe('a backing track', () => {
    // Of the same length as the song and named after it, but with no words: not the song.
    it.each([
        ['Song Title', 'Song Title (Off Vocal)'],
        ['Song Title', 'Song Title (Instrumental)'],
        ['Song Title', 'Song Title - Instrumental'],
        ['Song Title', 'Song Title (伴奏)'],
        ['Song Title', 'Song Title (カラオケ)'],
        ['Song Title (Off Vocal)', 'Song Title'],
        ['Song Title (Cover)', 'Song Title (Off Vocal)'],
        ['Night of Bloom (feat. nayuta)', 'Night of Bloom (Instrumental)'],
    ])('is not taken for %s: %s', (title, other) => {
        const target = { title, artist: 'Aimer', album: 'Album', durationMs: 200_000 };
        const result = scored(other, ['Aimer'], 'Album', 200_000);
        for (const purpose of ['metadata', 'lyrics'] as const) {
            const details = calculateMatchScoreDetails(target, result, purpose);
            expect(details.titleMatched).toBe(false);
            expect(details.score).toBeLessThan(AUTO_MATCH_MIN_SCORE);
        }
    });

    it('is taken for a backing track of the same title', () => {
        const target = { title: 'Song Title (Off Vocal)', artist: 'Aimer', album: 'Album', durationMs: 200_000 };
        expect(calculateMatchScoreDetails(target, scored('Song Title (Off Vocal Ver.)', ['Aimer'], 'Album')).titleMatched).toBe(true);
    });
});
