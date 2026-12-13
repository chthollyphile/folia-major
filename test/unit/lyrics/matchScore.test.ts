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

// Other names of a candidate's artists, as its source lists them for the artist (lyrics@1.getArtistAliases), and the
// title a candidate's title gives in brackets ("メインテーマ (Main Theme)"). The songs are QQ's anonymous search
// answers of 2026-12-13, trimmed; the aliases are QQ's GetSingerDetail `foreign_name` of the same singers.
describe('names a candidate goes by elsewhere', () => {
    const candidate = (name: string, artists: Array<[string, string]>, album: string, durationMs: number): SongResult => ({
        id: name,
        name,
        artists: artists.map(([id, artistName]) => ({ id, name: artistName })),
        album: { id: 0, name: album },
        durationMs,
    });
    const aliasesOf = (entries: Record<string, string[]>) => ({ artists: new Map(Object.entries(entries)) });
    const AIMYON = '001YpeWE18tFes';
    const TENMON = '000wG7Zt1SVDBX';
    const MIYUKI = '001bsZns078Teb';
    const HIKARU = '002JptyK0sIn6P';
    const known = aliasesOf({ [AIMYON]: ['あいみょん'], [TENMON]: ['てんもん'], [MIYUKI]: ['中島みゆき'], [HIKARU]: ['宇多田ヒカル'] });
    const marigold = { title: 'マリーゴールド', artist: 'あいみょん', album: 'マリーゴールド', durationMs: 308_000 };
    const mainTheme = { title: 'Main Theme', artist: 'TENMON', album: 'Kumo no Mukou, Yakusoku no Basho Original Soundtrack', durationMs: 88_000 };
    const kumo = '劇場映画「雲のむこう、約束の場所 」SoundTracks';
    const takenBoth = (target: typeof mainTheme, result: SongResult, aliases?: ReturnType<typeof aliasesOf>) => {
        const metadata = calculateMatchScoreDetails(target, result, 'metadata', aliases);
        return {
            metadata: acceptsAutomaticMetadataCandidate(target, metadata),
            lyrics: takenForLyrics(calculateMatchScoreDetails(target, result, 'lyrics', aliases)),
            score: metadata.score,
        };
    };

    it('takes a singer QQ writes in Chinese for the file\'s name of her (マリーゴールド)', () => {
        const qq = candidate('マリーゴールド (金盏花)', [[AIMYON, '爱缪']], 'マリーゴールド', 308_000);
        const details = calculateMatchScoreDetails(marigold, qq, 'metadata', known);
        expect(details).toMatchObject({ artistMatched: true, identityMatched: true, artistAliasUsed: true, titleAliasUsed: false });
        expect(takenBoth(marigold, qq, known)).toEqual({ metadata: true, lyrics: true, score: 100 });
    });

    // #1395: the title is in the candidate's brackets and the singer goes by "てんもん", read as "tenmon".
    it('takes the OST\'s Main Theme by 天门 for the file\'s Main Theme by TENMON (#1395)', () => {
        const qq = candidate('メインテーマ (Main Theme)', [[TENMON, '天门']], kumo, 88_000);
        expect(calculateMatchScoreDetails(mainTheme, qq, 'metadata', known)).toMatchObject({
            titleMatched: true, artistMatched: true, titleAliasUsed: true, artistAliasUsed: true,
        });
        expect(takenBoth(mainTheme, qq, known)).toEqual({ metadata: true, lyrics: true, score: 85 });
    });

    it.each([
        ['糸', '中島みゆき', [MIYUKI, '中岛美雪'], 307_000],
        ['First Love', '宇多田ヒカル', [HIKARU, '宇多田光'], 257_000],
    ] as const)('takes %s by %s written in Han characters alone, with no album to go by', (title, artist, credit, durationMs) => {
        const target = { title, artist, durationMs };
        expect(takenBoth({ ...target, album: '' }, candidate(title, [[...credit]], 'Other Album', durationMs), known).metadata).toBe(true);
    });

    // The title alone, in the candidate's brackets: the artist matches as written.
    it('takes the title a candidate gives in brackets when the artist and the length match', () => {
        const target = { ...mainTheme, artist: '天門' };
        expect(takenBoth(target, candidate('メインテーマ (Main Theme)', [['x', '天门']], kumo, 88_000)).metadata).toBe(true);
    });

    // What an alias may take needs both lengths known and matching: the file of #1395 is cut to 5 s.
    it.each([0, 5_000, 120_000])('takes nothing on aliases when the file is %i ms long', (durationMs) => {
        const qq = candidate('メインテーマ (Main Theme)', [[TENMON, '天门']], kumo, 88_000);
        expect(takenBoth({ ...mainTheme, durationMs }, qq, known)).toMatchObject({ metadata: false, lyrics: false });
    });

    it.each([
        ['MainTheme', '「彼女と彼女の猫」-Soundtracks', 83_000],
        ['メインテーマ (Main Theme) (Live)', kumo, 88_000],
    ])('takes no %s for the 88 s Main Theme', (name, album, durationMs) => {
        expect(takenBoth(mainTheme, candidate(name, [[TENMON, '天门']], album, durationMs), known)).toMatchObject({ metadata: false, lyrics: false });
    });

    // Where the title and the artist both match only under other names, the lengths have to agree within a second;
    // one name written another way still takes the usual three seconds.
    it.each([86_000, 90_000])('takes no Main Theme on two aliases when the lengths are 2 s apart (%i ms)', (durationMs) => {
        const qq = candidate('メインテーマ (Main Theme)', [[TENMON, '天门']], kumo, durationMs);
        expect(calculateMatchScoreDetails(mainTheme, qq, 'metadata', known).durationMatched).toBe(true);
        expect(takenBoth(mainTheme, qq, known)).toMatchObject({ metadata: false, lyrics: false });
    });

    it.each([87_000, 88_000, 89_000])('takes the Main Theme on two aliases when the lengths are within 1 s (%i ms)', (durationMs) => {
        const qq = candidate('メインテーマ (Main Theme)', [[TENMON, '天门']], kumo, durationMs);
        expect(takenBoth(mainTheme, qq, known)).toMatchObject({ metadata: true, lyrics: true });
    });

    it('takes one name written another way when the lengths are 2 s apart', () => {
        const byAlias = candidate('マリーゴールド (金盏花)', [[AIMYON, '爱缪']], 'マリーゴールド', 310_000);
        expect(takenBoth(marigold, byAlias, known)).toMatchObject({ metadata: true, lyrics: true });
        const byBracket = candidate('メインテーマ (Main Theme)', [['x', '天門']], kumo, 90_000);
        expect(takenBoth({ ...mainTheme, artist: '天門' }, byBracket).metadata).toBe(true);
    });

    // A title in another language is read only for a file that names its artist: "Opening", "Prologue", "Theme" are in
    // many a catalog's brackets.
    it('takes no bracketed title for a file that names no artist', () => {
        const target = { title: 'Opening', artist: '', durationMs: 200_000 };
        const other = candidate('序章 (Opening)', [['x', 'Someone']], 'Some OST', 201_000);
        expect(calculateMatchScoreDetails(target, other, 'metadata')).toMatchObject({ titleMatched: false, titleAliasUsed: false });
        expect(acceptsAutomaticMetadataCandidate(target, calculateMatchScoreDetails(target, other, 'metadata'))).toBe(false);
    });

    it.each(['translatedNames', 'aliases'] as const)('takes no title listed in %s for a file that names no artist', (field) => {
        const target = { title: 'Main Theme', artist: '', durationMs: 88_000 };
        const other = { ...candidate('メインテーマ', [['x', '天門']], kumo, 88_000), [field]: ['Main Theme'] };
        expect(acceptsAutomaticMetadataCandidate(target, calculateMatchScoreDetails(target, other, 'metadata'))).toBe(false);
    });

    it('takes a bracketed title by the artist as written, the lengths within three seconds', () => {
        const target = { title: 'Lemon', artist: '米津玄師', durationMs: 255_000 };
        expect(takenBoth({ ...target, album: '' }, candidate('檸檬 (Lemon)', [['y', '米津玄師']], 'STRAY SHEEP', 257_000))).toMatchObject({ metadata: true, lyrics: true });
    });

    it.each(['translatedNames', 'aliases'] as const)('takes a title its source lists in %s, by the artist as written', (field) => {
        const target = { ...mainTheme, artist: '天門' };
        const listed = { ...candidate('メインテーマ', [['x', '天門']], kumo, 88_000), [field]: ['Main Theme'] };
        expect(calculateMatchScoreDetails(target, listed, 'metadata')).toMatchObject({ titleMatched: true, titleAliasUsed: true });
        expect(takenBoth(target, listed).metadata).toBe(true);
    });

    it.each(['translatedNames', 'aliases'] as const)('takes no title listed in %s for another cut of it', (field) => {
        const target = { ...mainTheme, artist: '天門' };
        const live = { ...candidate('メインテーマ (Live)', [['x', '天門']], kumo, 88_000), [field]: ['Main Theme'] };
        expect(takenBoth(target, live).metadata).toBe(false);
    });

    // The two rules every alias is held to: both lengths known, and the title the same whole.
    it('takes no artist alias when the file\'s length is not known', () => {
        const qq = candidate('マリーゴールド (金盏花)', [[AIMYON, '爱缪']], 'マリーゴールド', 308_000);
        const details = calculateMatchScoreDetails({ ...marigold, durationMs: 0 }, qq, 'metadata', known);
        expect(details).toMatchObject({ artistMatched: false, artistAliasUsed: false });
        expect(takenBoth({ ...marigold, durationMs: 0 }, qq, known)).toMatchObject({ metadata: false, lyrics: false });
    });

    it('takes no bracketed title that only has the file\'s title in it', () => {
        const target = { title: 'Love', artist: '宇多田ヒカル', durationMs: 280_000 };
        const qq = candidate('初恋 (First Love)', [[HIKARU, '宇多田光']], '初恋', 280_000);
        expect(calculateMatchScoreDetails(target, qq, 'metadata', known).titleAliasUsed).toBe(false);
        expect(takenBoth({ ...target, album: '' }, qq, known).metadata).toBe(false);
    });

    it('reads only the first eight names of an artist', () => {
        const qq = candidate('マリーゴールド (金盏花)', [[AIMYON, '爱缪']], 'マリーゴールド', 308_000);
        const many = aliasesOf({ [AIMYON]: [...Array.from({ length: 8 }, (_, index) => `Other Name ${index}`), 'あいみょん'] });
        expect(calculateMatchScoreDetails(marigold, qq, 'metadata', many).artistMatched).toBe(false);
        const first = aliasesOf({ [AIMYON]: [...Array.from({ length: 7 }, (_, index) => `Other Name ${index}`), 'あいみょん'] });
        expect(calculateMatchScoreDetails(marigold, qq, 'metadata', first).artistMatched).toBe(true);
    });

    // Two songs of one length whose bracketed titles happen to be alike, by artists of other names: not one song.
    it('takes no song of the same length whose bracketed title is alike, by an artist of another name', () => {
        const other = candidate('メインテーマ (Main Theme)', [['other', '某作曲家']], kumo, 88_000);
        expect(takenBoth(mainTheme, other, aliasesOf({ other: ['Someone Else', 'ぼうさっきょくか'] }))).toMatchObject({ metadata: false, lyrics: false });
    });

    it.each([
        ['First Love - From THE FIRST TAKE', 259_000],
        ['初恋 (First Love)', 280_000],
    ])('takes no %s for First Love', (name, durationMs) => {
        const target = { title: 'First Love', artist: '宇多田ヒカル', durationMs: 257_000 };
        expect(takenBoth({ ...target, album: '' }, candidate(name, [[HIKARU, '宇多田光']], name, durationMs), known).metadata).toBe(false);
    });

    it('reads an alias only for the artist it was given for', () => {
        const qq = candidate('マリーゴールド (金盏花)', [[AIMYON, '爱缪']], 'マリーゴールド', 308_000);
        expect(calculateMatchScoreDetails(marigold, qq, 'metadata', aliasesOf({ someoneElse: ['あいみょん'] })).artistMatched).toBe(false);
    });

    it('takes an alias as the name written alike, not as a name with the artist\'s in it', () => {
        const qq = candidate('マリーゴールド (金盏花)', [[AIMYON, '爱缪']], 'マリーゴールド', 308_000);
        expect(calculateMatchScoreDetails(marigold, qq, 'metadata', aliasesOf({ [AIMYON]: ['あいみょん Tribute Band'] })).artistMatched).toBe(false);
    });

    // An artist's record that names another artist of the same credit, or two of the song's artists, says more than
    // one artist's other names: none of it is read.
    it('reads nothing of aliases that name another artist of the credit', () => {
        const cover = candidate('マリーゴールド', [['cover', '浅葱喵asagiinyo'], [AIMYON, '爱缪']], '', 308_000);
        const details = calculateMatchScoreDetails(marigold, cover, 'metadata', aliasesOf({ cover: ['爱缪', 'あいみょん'] }));
        expect(details.artistMatched).toBe(false);
        expect(details.artistSimilarity).toBe(0);
    });

    it('reads nothing of aliases that name two of the song\'s artists', () => {
        const target = { ...marigold, artist: 'あいみょん, 中島みゆき' };
        const group = candidate('マリーゴールド', [['group', '某组合']], 'マリーゴールド', 308_000);
        expect(calculateMatchScoreDetails(target, group, 'metadata', aliasesOf({ group: ['あいみょん', '中島みゆき'] })).artistSimilarity).toBe(0);
    });

    it('reads no alias of a single letter', () => {
        const target = { title: 'Song', artist: 'A', durationMs: 200_000 };
        expect(calculateMatchScoreDetails(target, candidate('Song', [['x', 'Somebody']], '', 200_000), 'metadata', aliasesOf({ x: ['A'] })).artistMatched).toBe(false);
    });

    // Without aliases (a source that gives none) the scores are main's before aliases (recorded at 39730f2aa).
    it.each([
        [marigold, candidate('マリーゴールド (金盏花)', [[AIMYON, '爱缪']], 'マリーゴールド', 308_000), 74],
        [marigold, candidate('マリーゴールド (Live in Hanshin Koshien Stadium, 2022.11.05)', [[AIMYON, '爱缪']], 'AIMYON HIKIGATARI LIVE 2022 -Searchlight- in Hanshin Koshien Stadium', 307_000), 12],
        [{ title: '糸', artist: '中島みゆき', durationMs: 307_000 }, candidate('糸', [[MIYUKI, '中岛美雪']], 'East Asia', 307_000), 74],
        [{ title: 'First Love', artist: '宇多田ヒカル', durationMs: 257_000 }, candidate('First Love', [[HIKARU, '宇多田光']], 'First Love', 257_000), 74],
    ])('scores as before with no aliases given (%#)', (target, result, score) => {
        for (const purpose of ['metadata', 'lyrics'] as const) {
            expect(calculateMatchScoreDetails(target, result, purpose)).toMatchObject({ score, artistMatched: false, identityMatched: false });
            expect(calculateMatchScoreDetails(target, result, purpose, { artists: new Map() }).score).toBe(score);
        }
    });
});
