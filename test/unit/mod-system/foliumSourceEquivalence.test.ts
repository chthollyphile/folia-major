// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
    const items = new Map<string, string>();
    Object.defineProperty(globalThis, 'localStorage', {
        configurable: true,
        value: {
            getItem: (key: string) => items.get(key) ?? null,
            setItem: (key: string, value: string) => { items.set(key, String(value)); },
            removeItem: (key: string) => { items.delete(key); },
            clear: () => items.clear(),
            key: (index: number) => Array.from(items.keys())[index] ?? null,
            get length() { return items.size; },
        },
    });
});

// Both paths parse in the lyrics worker; run the same parser inline for both.
vi.mock('@/utils/lyrics/workerClient', async () => {
    const { parseLyricsByFormat } = await import('@/utils/lyrics/parserCore');
    return {
        parseLyricsAsync: vi.fn(async (
            format: Parameters<typeof parseLyricsByFormat>[0],
            content: string,
            translation: string,
            options: Parameters<typeof parseLyricsByFormat>[3],
            romanization: string,
        ) => parseLyricsByFormat(format, content, translation, options, romanization)),
    };
});

import type { ModRuntimeInfo } from '@/mods/types';
import type { FoliumSourceDef } from '@/mods/folium/sources/contract';
import { OnlineProviderError, type ProviderLyricsResult } from '@/types/onlineMusic';
import { registerFoliumSource, sourcesRegistry } from '@/mods/folium/registries/sources';
import { toHostCollection, toHostSong, toSourceSong } from '@/mods/folium/registries/sourceDtos';
import { createFoliumSourceError } from '@/mods/folium/sources/errors';
import { resolveFoliumSourceLyricsResult } from '@/mods/folium/lyricsSource';
import { markFoliumSourceMod } from '@/mods/runtime/guard';
import { omni } from '@/services/onlineMusic/omni';
import { onlineFailureOf } from '@/services/onlineMusic/failure/onlineFailureCase';
import type { ProviderCollection } from '@/types/onlineMusic';
import type { UnifiedSong } from '@/types';
import { processNeteaseLyrics } from '@/utils/lyrics/neteaseProcessing';
import { resolveProviderLyricsChorus } from '@/utils/lyrics/chorusResolver';
import { parseAwlrc, parseLyricsByFormat } from '@/utils/lyrics/parserCore';
import { applyDetectedChorusEffects } from '@/utils/lyrics/chorusEffects';
import { isPureMusicLyricText } from '@/utils/lyrics/pureMusic';
import { buildFoliaLyricDocument, parseFoliaLyricDocument, serializeFoliaLyricDocument } from '@/utils/lyrics/foliaLyricDocument';

// test/unit/mod-system/foliumSourceEquivalence.test.ts
// Gate 5 of Folium 2.0 S3 (plan §11, "契约等价"): for one operation, a source made by the adapter and a built-in
// provider give the same shape of identity, result and error. The lyrics are held to it with platform answers
// as the built-in providers get them (recorded payload shapes): the built-in path's LyricData against the one
// the new path parses from the same text handed over as a source's tracks.

// The built-in Bodian provider's lyric step as it was before Bodian became a source mod (src/utils/lyrics/bodianLyrics.ts
// until Folium 2.0 S5): the old path the source's tracks are held to.
const parseBodianLyrics = ({ mainText, wordByWordText }: { mainText: string; wordByWordText: string | null }): ProviderLyricsResult => {
    const wordLyrics = wordByWordText ? parseAwlrc(wordByWordText) : null;
    const lyrics = wordLyrics?.lines.length ? wordLyrics : parseLyricsByFormat('lrc', mainText);
    return {
        lyrics: lyrics.lines.length ? lyrics : null,
        mainText, wordByWordText: wordLyrics?.lines.length ? wordByWordText : undefined,
        isPureMusic: isPureMusicLyricText(mainText),
    };
};

const MOD_ID = 'equiv-mod';
const mod: ModRuntimeInfo = {
    id: MOD_ID, name: 'E', version: '1.0.0', author: null, description: null, permissions: [], status: 'loaded', error: null,
    enabled: true, trustStale: false, signature: { status: 'unsigned', reason: null, keyId: null, keyLabel: null, signedAt: null },
    devSource: false, experimental: [], embedOrigins: [], folia: null, hasMain: false, clientUrl: null,
    folium: 2, kind: 'source', sources: [{ id: 'folium.equiv-mod.src', localId: 'src', name: 'src', state: 'enabled', keepForMatching: false, takeover: false, requires: [] }],
};
const register = (def: Omit<FoliumSourceDef, 'id' | 'displayName'>) => registerFoliumSource({ mod, stopped: () => false }, { id: 'src', displayName: 'Equivalence', ...def });

afterEach(() => {
    sourcesRegistry.unregisterAll(MOD_ID);
    markFoliumSourceMod(MOD_ID, false);
});

describe('identity: a source song has the shape of a built-in one', () => {
    // The shapes a built-in provider normalized its tracks and playlists to before the platforms became source mods
    // (Folium 2.0 S5), written out: the DTO handed over by a source has to come out the same.
    it('a track handed over as a DTO comes out as a built-in provider normalized it', () => {
        const coverUrl = 'https://p3.example.test/cover/7111~tpl-image.image';
        const builtIn: UnifiedSong = {
            id: '7234567890123456789', name: '晚风', durationMs: 213000,
            artists: [{ id: '501', name: '甲', catalogRef: { providerId: 'demo', kind: 'artist', id: '501' } }, { id: '', name: '乙' }],
            album: { id: '7111', name: '晚风集', coverUrl },
            sourceRef: { kind: 'online', providerId: 'demo', mediaId: '7234567890123456789' },
        };
        const fromSource = toHostSong('demo', {
            id: '7234567890123456789',
            title: '晚风',
            durationMs: 213000,
            artists: [{ id: '501', name: '甲' }, { id: '', name: '乙' }],
            album: { id: '7111', name: '晚风集', coverUrl, ref: false },
        });
        expect(fromSource).toEqual(builtIn);
        // And back: what the source reads of it is what it gave.
        expect(toSourceSong(builtIn)).toMatchObject({ id: '7234567890123456789', title: '晚风', album: { id: '7111', ref: false } });
    });

    it('a playlist handed over as a DTO comes out as a built-in provider normalized it', () => {
        const builtIn: ProviderCollection = {
            providerId: 'demo', id: 'pl9', type: 'playlist', name: '夜行', coverUrl: 'https://p3.example.test/pl9.jpg', description: '一张歌单',
            trackCount: 12, creator: { id: 'u1', nickname: '我' }, isOwned: true, providerData: { ownerId: 'u1' },
        };
        const fromSource = toHostCollection('demo', {
            id: 'pl9', type: 'playlist', name: '夜行', coverUrl: 'https://p3.example.test/pl9.jpg', description: '一张歌单',
            trackCount: 12, creator: { id: 'u1', nickname: '我' }, isOwned: true, data: { ownerId: 'u1' },
        });
        expect(fromSource).toEqual(builtIn);
    });

    it('keeps old top-level platform fields and other sources\' ids on the way to the source and back', () => {
        const old = {
            ...toHostSong('netease', { id: '1', title: 'x', artists: [{ id: '2', name: 'y' }] }),
            fee: 8, privilege: { st: 0 }, qqMid: 'qqmid1', kgHash: 'hash1',
        };
        expect(toSourceSong(old)).toMatchObject({ data: { fee: 8, privilege: { st: 0 } }, lyricIds: { qq: 'qqmid1', kugou: 'hash1' } });
        const back = toHostSong('qq', { id: 'm1', title: 'x', artists: [], lyricIds: { qq: 'm1', kugou: 'h1', other: 'o1' } });
        expect(back).toMatchObject({ qqMid: 'm1', kgHash: 'h1', sourceRef: { providerData: { '@lyricIds': { qq: 'm1', kugou: 'h1', other: 'o1' } } } });
        expect(toSourceSong(back).lyricIds).toEqual({ qq: 'm1', kugou: 'h1', other: 'o1' });
        expect(toSourceSong(back).data).toBeUndefined();
    });
});

describe('results: pages and songs through omni', () => {
    it('a search page has the keys a built-in page has', async () => {
        markFoliumSourceMod(MOD_ID, true);
        register({
            capabilities: {
                'search@1': { searchSongs: async () => ({ items: [{ id: 'a', title: 'A', artists: [] }, { title: 'no id' } as never], total: 7, hasMore: true }) },
            },
        });
        const page = await omni.searchProviderSongs('folium.equiv-mod.src', 'q', { limit: 2, offset: 4 });
        expect(Object.keys(page).sort()).toEqual(['hasMore', 'items', 'nextOffset', 'total']);
        expect(page).toMatchObject({ total: 7, hasMore: true, nextOffset: 6 });
        expect(page.items.map((song) => song.id)).toEqual(['a']);
    });
});

describe('errors: a source error reads as a built-in provider\'s', () => {
    it('is the host\'s OnlineProviderError of that source, and is sorted into the same case', async () => {
        markFoliumSourceMod(MOD_ID, true);
        register({
            capabilities: {
                'songs@1': { getSong: async () => null },
                'playback.audio@1': {
                    getAudioSource: async () => {
                        throw createFoliumSourceError('subscription-required', 'paying accounts only', { httpStatus: 402, retryAfterMs: 5 });
                    },
                },
            },
        });
        const song = toHostSong('folium.equiv-mod.src', { id: 'a', title: 'A', artists: [] });
        const failure = await omni.getAudioSource(song, 'high').catch((error: unknown) => error);
        expect(failure).toBeInstanceOf(OnlineProviderError);
        expect(failure).toMatchObject({ code: 'subscription-required', providerId: 'folium.equiv-mod.src', httpStatus: 402, retryAfterMs: 5 });
        const builtIn = new OnlineProviderError('subscription-required', 'paying accounts only', 'bodian', undefined, 402, 5);
        const asSource = onlineFailureOf({ operation: 'audio', providerId: 'folium.equiv-mod.src' }, { error: failure });
        const asBuiltIn = onlineFailureOf({ operation: 'audio', providerId: 'bodian' }, { error: builtIn });
        expect({ ...asSource, providerId: 'x' }).toEqual({ ...asBuiltIn, providerId: 'x' });
    });

    it('refuses a code the host does not have', () => {
        expect(() => createFoliumSourceError('teapot' as never, 'no')).toThrow(/code must be one of/);
    });
});

/* The new path, then the host's chorus step, as omni.getLyrics runs them. */
const throughHost = async (tracks: unknown, providerId: string): Promise<ProviderLyricsResult> => (
    (await resolveProviderLyricsChorus(await resolveFoliumSourceLyricsResult(tracks, providerId), { providerId, songId: 1 })).result
);
const builtInThroughHost = async (result: ProviderLyricsResult, providerId: string): Promise<ProviderLyricsResult> => (
    (await resolveProviderLyricsChorus(result, { providerId, songId: 1 })).result
);

describe('lyrics: the built-in path and the new path parse the same answer to the same lyrics', () => {
    it('NetEase: LRC with translation and romanization, and YRC with its own translation', async () => {
        const answer = {
            type: 'netease' as const,
            lrc: { lyric: '[00:01.00]第一句\n[00:03.50]第二句\n[00:06.00]第三句' },
            tlyric: { lyric: '[00:01.00]one\n[00:03.50]two\n[00:06.00]three' },
            romalrc: { lyric: '[00:01.00]di yi ju\n[00:03.50]di er ju\n[00:06.00]di san ju' },
            yrc: { lyric: '[1000,2500](1000,800,0)第(1800,800,0)一(2600,900,0)句\n[3500,2500](3500,1200,0)第二(4700,1300,0)句\n[6000,2000](6000,2000,0)第三句' },
            ytlrc: { lyric: '[00:01.00]ONE\n[00:03.50]TWO\n[00:06.00]THREE' },
        };
        const processed = await processNeteaseLyrics(answer);
        const builtIn = await builtInThroughHost({
            lyrics: processed.lyrics, mainText: processed.mainLrc, wordByWordText: processed.yrcLrc,
            translationText: processed.transLrc, romanizationText: processed.romanizationLrc, isPureMusic: processed.isPureMusic,
        }, 'netease');
        const fromSource = await throughHost({
            main: { format: 'lrc', text: answer.lrc.lyric, translationText: answer.tlyric.lyric, romanizationText: answer.romalrc.lyric },
            wordByWord: { format: 'yrc', text: answer.yrc.lyric, translationText: answer.ytlrc.lyric },
        }, 'netease');
        expect(fromSource.lyrics).toEqual(builtIn.lyrics);
        expect(fromSource.lyrics?.isWordByWord).toBe(true);
        expect(fromSource.lyrics?.lines[0].translation).toBe('ONE');
        expect([fromSource.mainText, fromSource.wordByWordText, fromSource.translationText])
            .toEqual([builtIn.mainText, builtIn.wordByWordText, builtIn.translationText]);
    });

    it('NetEase: an LRC-only answer', async () => {
        const answer = { type: 'netease' as const, lrc: { lyric: '[00:00.50]只有\n[00:02.00]逐行' }, tlyric: { lyric: '[00:00.50]only\n[00:02.00]lines' } };
        const processed = await processNeteaseLyrics(answer);
        const fromSource = await throughHost({ main: { format: 'lrc', text: answer.lrc.lyric, translationText: answer.tlyric.lyric } }, 'netease');
        const builtIn = await builtInThroughHost({ lyrics: processed.lyrics, mainText: processed.mainLrc, isPureMusic: false }, 'netease');
        expect(fromSource.lyrics).toEqual(builtIn.lyrics);
        expect(fromSource.lyrics?.isWordByWord).toBe(false);
    });

    it('Bodian: a word-timed awlrc track with its line track, pure music marked from the text', async () => {
        const mainText = '[00:29.264]甲乙丙\n[00:32.000]丁戊';
        const wordByWordText = '[00:29.264]<0,390>甲<390,392>乙<782,448>丙\n[00:32.000]<0,500>丁<500,500>戊';
        const builtIn = await builtInThroughHost(parseBodianLyrics({ mainText, wordByWordText }), 'bodian');
        const fromSource = await throughHost({
            main: { format: 'lrc', text: mainText },
            wordByWord: { format: 'awlrc', text: wordByWordText },
            isPureMusic: isPureMusicLyricText(mainText),
        }, 'bodian');
        expect(fromSource.lyrics).toEqual(builtIn.lyrics);
        expect(fromSource.isPureMusic).toBe(builtIn.isPureMusic);
    });

    it('Bodian: pure music and lyrics together (plan §4.5, third rule)', async () => {
        const mainText = '[00:00.000]纯音乐，请欣赏';
        const builtIn = parseBodianLyrics({ mainText, wordByWordText: null });
        const fromSource = await resolveFoliumSourceLyricsResult({ main: { format: 'lrc', text: mainText }, isPureMusic: true }, 'bodian');
        expect(builtIn.isPureMusic).toBe(true);
        expect(fromSource.isPureMusic).toBe(true);
        expect(fromSource.lyrics?.lines.map((line) => line.fullText)).toEqual(builtIn.lyrics?.lines.map((line) => line.fullText));
    });

    it('QQ: QRC with translation; the host\'s chorus step marks the same lines QQ marks itself (plan §4.5, sixth rule)', async () => {
        const qrc = [
            '[0,2000]主(0,1000)歌(1000,1000)',
            '[2000,2000]副(2000,1000)歌(3000,1000)',
            '[4000,2000]第(4000,1000)二(5000,1000)',
            '[6000,2000]副(6000,1000)歌(7000,1000)',
            '[8000,2000]结(8000,1000)尾(9000,1000)',
            '[10000,2000]副(10000,1000)歌(11000,1000)',
        ].join('\n');
        const translation = '[00:00.00]verse\n[00:02.00]chorus\n[00:04.00]second\n[00:06.00]chorus\n[00:08.00]end\n[00:10.00]chorus';
        // QQ's built-in fetch (qqLyricProvider.fetchQQLyrics): parse, mark it word by word, find the chorus in the text.
        const parsed = parseLyricsByFormat('qrc', qrc, translation, {});
        parsed.isWordByWord = true;
        const builtIn = await builtInThroughHost({ lyrics: applyDetectedChorusEffects(parsed, qrc), isPureMusic: false }, 'qq');
        const fromSource = await throughHost({ wordByWord: { format: 'qrc', text: qrc, translationText: translation } }, 'qq');
        expect(fromSource.lyrics?.lines.map((line) => Boolean(line.isChorus))).toEqual([false, true, false, true, false, true]);
        expect(fromSource.lyrics?.lines.map((line) => Boolean(line.isChorus))).toEqual(builtIn.lyrics?.lines.map((line) => Boolean(line.isChorus)));
        // The effect of a chorus line is picked at random; everything else is the same.
        const withoutEffect = (lyrics: ProviderLyricsResult['lyrics']) => lyrics?.lines.map(({ chorusEffect: _effect, ...line }) => line);
        expect(withoutEffect(fromSource.lyrics)).toEqual(withoutEffect(builtIn.lyrics));
        expect(fromSource.lyrics?.isWordByWord).toBe(true);
    });

    it('fnmusic: a Folia lyric document', async () => {
        const source = parseLyricsByFormat('lrc', '[00:01.00]飞牛\n[00:02.00]文档');
        const text = serializeFoliaLyricDocument(buildFoliaLyricDocument(source));
        const builtIn = await builtInThroughHost({ lyrics: parseFoliaLyricDocument(text), mainText: text, isPureMusic: false }, 'fnmusic');
        const fromSource = await throughHost({ main: { format: 'folia', text } }, 'fnmusic');
        expect(fromSource.lyrics).toEqual(builtIn.lyrics);
    });
});
