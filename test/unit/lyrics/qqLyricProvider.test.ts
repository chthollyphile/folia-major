import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { FoliumSourceSong } from '@/mods/folium/sources/contract';
import { qrcDecrypt } from '@folia/folium-source-kit';
import { fetchQQLyrics, searchQQSongs } from '../../../sources/qq/core/qqLyricProvider';
import { createQqCore, type QqTestCore } from '../helpers/qqSource';

// test/unit/lyrics/qqLyricProvider.test.ts
// Verifies QQ's anonymous lyric request hands over the optional romanization track (the host parses the tracks), and
// that the anonymous song search the lyric match uses stays anonymous. Only the core (createQqCore, the web build: the
// requests go through the lyric relay to the stubbed fetch).

vi.mock('@folia/folium-source-kit', async importOriginal => ({
    ...await importOriginal<Record<string, unknown>>(),
    qrcDecrypt: vi.fn(),
}));

// The lyric request needs the numeric songid (the song's data) beside the songmid (its id).
const song: FoliumSourceSong = {
    id: 'qq-mid',
    title: 'Test song',
    artists: [{ id: '', name: 'Artist' }],
    album: { id: '', name: 'Album' },
    durationMs: 60_000,
    data: { songId: 42 },
};

let qqCore: QqTestCore;

beforeAll(async () => {
    qqCore = await createQqCore();
});

describe('QQ lyric provider', () => {
    afterEach(() => {
        vi.unstubAllGlobals();
        vi.clearAllMocks();
    });

    it('fetches QQ romanization anonymously', async () => {
        const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({
                code: 0,
                request: { code: 0, data: { lyric: 'orig', trans: 'trans', roma: 'roma', roma_t: 1 } },
            })));
        vi.stubGlobal('fetch', fetchMock);
        vi.mocked(qrcDecrypt).mockImplementation(async value => ({
            orig: '[00:01.00]君のことが好き',
            trans: '[00:01.00]我喜欢你',
            roma: '[00:01.00]Kimi no koto ga suki',
        })[String(value)] || '');

        const lyrics = await fetchQQLyrics(song);

        expect(lyrics?.main).toMatchObject({
            format: 'lrc',
            text: '[00:01.00]君のことが好き',
            translationText: '[00:01.00]我喜欢你',
            romanizationText: '[00:01.00]Kimi no koto ga suki',
        });
        expect(fetchMock).toHaveBeenCalledTimes(1);

        const lyricRequestBody = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body));
        expect(lyricRequestBody.comm).toEqual(expect.objectContaining({ uid: '0' }));
        expect(lyricRequestBody.comm).not.toHaveProperty('sid');
        expect(lyricRequestBody.comm).not.toHaveProperty('userip');
        expect(lyricRequestBody.request.param).toMatchObject({ roma: 1, roma_t: 0 });
    });

    it('keeps QQ lyric searches anonymous', async () => {
        const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({
            code: 0,
            request: { code: 0, data: { body: { item_song: [] } } },
        })));
        vi.stubGlobal('fetch', fetchMock);

        await expect(searchQQSongs('test')).resolves.toEqual([]);

        expect(fetchMock).toHaveBeenCalledTimes(1);
        const searchRequestBody = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body));
        expect(searchRequestBody.request.method).toBe('DoSearchForQQMusicLite');
        // search_type 0 is answered 2001 with no items for every query; 7 is the one QQ still answers (#695).
        expect(searchRequestBody.request.param.search_type).toBe(7);
    });

    it('normalizes QQ search covers and duration for metadata matching', async () => {
        const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({
            code: 0,
            request: {
                code: 0,
                data: {
                    body: {
                        item_song: [{
                            id: 42,
                            mid: 'song-mid',
                            title: 'Test song',
                            interval: 60,
                            singer: [{ id: 1, name: 'Artist' }],
                            album: { id: 2, mid: 'album-mid', name: 'Album' },
                        }],
                    },
                },
            },
        })));
        vi.stubGlobal('fetch', fetchMock);

        const [result] = await searchQQSongs('Test song');

        expect(result).toMatchObject({
            durationMs: 60_000,
            album: {
                coverUrl: 'https://y.gtimg.cn/music/photo_new/T002M000album-mid.jpg?max_age=2592000',
            },
        });
    });

    it('returns null when QQ has no lyric or the text is neither QRC nor LRC', async () => {
        const fetchMock = vi.fn()
            .mockResolvedValueOnce(new Response(JSON.stringify({ code: 0, request: { code: 0, data: { lyric: '' } } })))
            .mockResolvedValueOnce(new Response(JSON.stringify({ code: 0, request: { code: 0, data: { lyric: 'plain' } } })));
        vi.stubGlobal('fetch', fetchMock);
        vi.mocked(qrcDecrypt).mockResolvedValueOnce('not a timed lyric');

        await expect(fetchQQLyrics(song)).resolves.toBeNull();
        await expect(fetchQQLyrics(song)).resolves.toBeNull();
    });

    it('throws network qqError when the request, relay, or upstream fails', async () => {
        vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(new Response('', { status: 429, headers: { 'Retry-After': '12' } })));
        await expect(fetchQQLyrics(song)).rejects.toMatchObject({ code: 'network', httpStatus: 429, retryAfterMs: 12_000 });

        vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(new Response('refused', {
            status: 502,
            headers: { 'X-Folia-Relay': 'refused' },
        })));
        const relayError = await fetchQQLyrics(song).catch(error => error);
        expect(relayError).toMatchObject({ code: 'network' });
        expect(relayError.httpStatus).toBeUndefined();

        vi.stubGlobal('fetch', vi.fn().mockRejectedValueOnce(new TypeError('network down')));
        await expect(fetchQQLyrics(song)).rejects.toMatchObject({ code: 'network' });

        vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(new Response('<html>error</html>', { status: 200 })));
        await expect(fetchQQLyrics(song)).rejects.toMatchObject({ code: 'invalid-response' });

        vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(new Response(JSON.stringify({
            code: 0,
            request: { code: -1, data: {} },
        }))));
        await expect(fetchQQLyrics(song)).rejects.toMatchObject({ code: 'network', message: expect.stringContaining('code -1') });

        vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(new Response(JSON.stringify({
            code: 2001,
        }))));
        await expect(fetchQQLyrics(song)).rejects.toMatchObject({ code: 'network', message: expect.stringContaining('code 2001') });
    });

    it('throws network qqError on desktop when musicu RPC is unreachable', async () => {
        const { musicu } = qqCore.desktop();
        try {
            musicu.mockRejectedValueOnce(new Error('socket closed'));
            await expect(fetchQQLyrics(song)).rejects.toMatchObject({ code: 'network' });
        } finally {
            qqCore.web();
        }
    });

    it('throws invalid-response qqError when lyric decryption fails', async () => {
        vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(new Response(JSON.stringify({
            code: 0,
            request: { code: 0, data: { lyric: 'corrupt-hex' } },
        }))));
        vi.mocked(qrcDecrypt).mockRejectedValueOnce(new Error('bad padding'));

        await expect(fetchQQLyrics(song)).rejects.toMatchObject({ code: 'invalid-response' });
    });
});
