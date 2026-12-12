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

describe('artist names in Han characters and kana', () => {
    // Japanese and Chinese catalogs write one name in their own forms of a character.
    it.each([
        ['茅原実里', '茅原实里'],
        ['沢野弘之', '泽野弘之'],
        ['桜井和寿', '樱井和寿'],
        ['斎藤千和', '斋藤千和'],
        ['水樹奈々', '水樹奈奈'],
        // Only one name once 桜 is folded to 樱: two of four characters in common otherwise.
        ['桜井翔', '樱井翔'],
        // Two Han characters and kana: one name only once 沢 is folded to 泽.
        ['沢城みゆき', '泽城みゆき'],
        // Three of five characters in common once 斉 and 斎 are folded: the least share taken (HAN_NAME_MIN_SHARE).
        ['斉藤壮馬', '斎藤壮馬'],
        // One of four characters other, taken for one name too: the cost of that least share.
        ['鈴木愛理', '鈴木愛奈'],
    ])('takes %s and %s for one artist', (name, other) => {
        const target = { title: 'Song Title', artist: name, durationMs: 200_000 };
        const result = scored('Song Title', [other]);
        expect(calculateMatchScoreDetails(target, result).artistMatched).toBe(true);
        expect(takenForMetadata(target, result)).toBe(true);
    });

    it.each([
        ['周杰伦', '周华健'],
        ['林俊杰', '林俊峰'],
    ])('does not take %s for %s, sharing two characters of four', (name, other) => {
        const target = { title: 'Song Title', artist: name, durationMs: 200_000 };
        expect(calculateMatchScoreDetails(target, scored('Song Title', [other])).artistMatched).toBe(false);
    });

    // Most of their characters in common, but two Han characters only: too short a name to tell by its characters.
    it.each([
        ['王菲', '王菲菲'],
        ['つるの剛士', 'つるの剛史'],
    ])('does not take %s for %s, with fewer than three Han characters', (name, other) => {
        const target = { title: 'Song Title', artist: name, durationMs: 200_000 };
        expect(calculateMatchScoreDetails(target, scored('Song Title', [other])).artistMatched).toBe(false);
    });

    // Written partly in Latin letters, partly in Han: compared as letters, which the romanized form does not match.
    it('does not take a name mixing Latin letters and Han for its romanized form', () => {
        const target = { title: 'Pretender', artist: 'Official髭男dism', durationMs: 200_000 };
        expect(calculateMatchScoreDetails(target, scored('Pretender', ['Official HIGE DANdism'])).artistMatched).toBe(false);
    });

    // A name in kana and its Chinese name in Han alone are not compared by name; the album stands in for them.
    it.each([
        ['中島みゆき', '中岛美雪'],
        ['宇多田ヒカル', '宇多田光'],
    ])('takes the album for %s written %s', (name, other) => {
        const target = { title: 'Song Title', artist: name, album: 'Album Title', durationMs: 200_000 };
        expect(takenForLyrics(calculateMatchScoreDetails(target, scored('Song Title', [other], 'Album Title'), 'lyrics'))).toBe(true);
    });

    // Names are paired one by one: the other singer's characters do not dilute the one name written two ways.
    it('takes the album for one of the song\'s artists written another way', () => {
        const target = { title: 'Song Title', artist: '中島みゆき, 坂本真綾', album: 'Album Title', durationMs: 200_000 };
        expect(takenForLyrics(calculateMatchScoreDetails(target, scored('Song Title', ['中岛美雪'], 'Album Title'), 'lyrics'))).toBe(true);
    });

    // Sharing no character, or no more than half of the shorter name's, a name in Han and one in kana are other
    // artists, as two names in Han would be.
    it.each([
        ['Lemon', '米津玄師', 'ゆいこんぬ'],
        ['夜に駆ける', '周深', '結城さくな'],
        ['ただ君に晴れ', 'ヨルシカ', '周深'],
        ['糸', '中島みゆき', '島津亜矢'],
        ['Song Title', '上坂すみれ', '坂本真綾'],
        ['Song Title', '水瀬いのり', '水樹奈々'],
        ['Song Title', '美空ひばり', '美波'],
        ['Song Title', '高田憂希/山口愛/戸田めぐみ/竹尾歩美', '山田太郎/田中'],
    ])('does not take the album of %s for %s when %s sings it', (title, artist, other) => {
        const target = { title, artist, album: title, durationMs: 255_000 };
        expect(takenForLyrics(calculateMatchScoreDetails(target, scored(title, [other], title, 255_000), 'lyrics'))).toBe(false);
    });
});

describe('artists written together', () => {
    it.each(['周深;王菲', '周深；王菲', '周深，王菲', '周深／王菲', '周深＆王菲'])('splits %s into its artists', (artist) => {
        const target = { title: '光年之外', artist, durationMs: 200_000 };
        expect(calculateMatchScoreDetails(target, scored('光年之外', ['周深', '王菲'])).artistSimilarity).toBe(1);
        const single = { title: '光年之外', artist: '周深', durationMs: 200_000 };
        expect(takenForMetadata(single, scored('光年之外', [artist]))).toBe(true);
    });

    it.each([
        ['Alice, Bobby, Carol', 'Carol'],
        ['高田憂希/山口愛/戸田めぐみ/竹尾歩美', '竹尾歩美'],
    ])('does not take %s for %s alone', (artist, other) => {
        const target = { title: 'Song Title', artist, durationMs: 200_000 };
        expect(takenForMetadata(target, scored('Song Title', [other]))).toBe(false);
    });

    // Split, neither is the other's name; whole, they are one credit with its names in another order.
    it('takes artists written together for one credit naming them in another order', () => {
        const target = { title: '光年之外', artist: '周深, 王菲', durationMs: 200_000 };
        expect(takenForMetadata(target, scored('光年之外', ['王菲 周深']))).toBe(true);
    });

    it('keeps a name with a middle dot whole', () => {
        const target = { title: 'Imagine', artist: 'ジョン・レノン', durationMs: 200_000 };
        expect(calculateMatchScoreDetails(target, scored('Imagine', ['ジョン'])).artistMatched).toBe(false);
    });
});

describe('an album that is not the song\'s', () => {
    // Counted half only when the artist and the length both match: then it is the same recording on another release.
    it.each([
        ['without an artist or a length', { title: 'Main Theme', artist: '', album: 'Kumo no Mukou OST', durationMs: 0 }],
        ['without an artist or a length, in Han characters', { title: '主题曲', artist: '', album: '云之彼端约定的地方 原声带', durationMs: 0 }],
        ['by the artist, of no known length', { title: 'Main Theme', artist: 'Nobuo Uematsu', album: 'Kumo no Mukou OST', durationMs: 0 }],
    ])('does not raise a same-titled song on another album %s', (_label, target) => {
        const other = target.title === '主题曲'
            ? scored('主题曲', ['别的作曲家'], '火影忍者 原声带', 240_000)
            : scored('Main Theme', ['Nobuo Uematsu'], 'Final Fantasy OST', 240_000);
        expect(takenForMetadata(target, other)).toBe(false);
        expect(takenForLyrics(calculateMatchScoreDetails(target, other, 'lyrics'))).toBe(false);
    });

    it('scores a candidate with no album as one on another album', () => {
        const target = { title: '晴天', artist: '周杰伦', album: '叶惠美', durationMs: 240_000 };
        const elsewhere = calculateMatchScoreDetails(target, scored('晴天', ['周杰伦'], '周杰伦精选', 240_000));
        const unnamed = calculateMatchScoreDetails(target, scored('晴天', ['周杰伦'], '', 240_000));
        expect(unnamed.score).toBe(elsewhere.score);
        expect(unnamed.score).toBeGreaterThanOrEqual(AUTO_MATCH_MIN_SCORE);
    });
});

describe('a take in another language', () => {
    it.each([
        ['Fancy (Japanese ver.)', 'FANCY -Japanese ver.-'],
        ['FANCY -Japanese ver.-', 'Fancy (Japanese ver.)'],
        ['Song (English Version)', 'Song - English Version'],
        ['Fancy (Japanese ver.)', 'FANCY ～Japanese ver.～'],
        ['Fancy (Japanese ver.)', 'FANCY 〜Japanese ver.〜'],
        ['Fancy (Japanese ver.)', 'FANCY – Japanese ver.'],
        ['Fancy (Japanese ver.)', 'FANCY —Japanese ver.—'],
    ])('is the same take written %s or %s', (title, other) => {
        expect(calculateMatchScoreDetails({ title, artist: 'TWICE', durationMs: 200_000 }, scored(other, ['TWICE'])).titleMatched).toBe(true);
    });

    it('is not the song itself when only a dash names the language', () => {
        expect(calculateMatchScoreDetails({ title: 'Song', artist: 'TWICE', durationMs: 200_000 }, scored('Song - English Version', ['TWICE'])).titleMatched).toBe(false);
    });
});

describe('names compared closely', () => {
    // A katakana loanword is not its English spelling: the title in Latin letters is found by the alias search.
    it('does not take a katakana title for its English spelling', () => {
        expect(calculateMatchScoreDetails({ title: 'レモン', artist: '米津玄師', durationMs: 200_000 }, scored('Lemon', ['米津玄師'])).titleMatched).toBe(false);
    });

    it('takes a long vowel written "ou" or "o" for one name', () => {
        expect(calculateMatchScoreDetails({ title: 'Song', artist: 'Kotarou Oshio', durationMs: 200_000 }, scored('Song', ['Kotaro Oshio'])).artistMatched).toBe(true);
    });

    it('does not take a name of two letters inside a longer one for the artist', () => {
        expect(calculateMatchScoreDetails({ title: 'Story', artist: 'Ai', durationMs: 200_000 }, scored('Story', ['Ai Otsuka'])).artistMatched).toBe(false);
    });
});
