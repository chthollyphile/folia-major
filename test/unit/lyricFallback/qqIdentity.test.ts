// @builtin-sources
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { FallbackRequest } from '@folia/lyric-fallback';
import { createFallback } from '../../../packages/lyric-fallback/src/qq';
import type { SongResult } from '@/types';
import type { FoliumSourceDef } from '@/mods/folium/sources/contract';
import { toHostSong } from '@/mods/folium/registries/sourceDtos';
import { normalizeOnlineMetadataCandidate } from '@/services/onlineMetadataSearchService';
import { fallbackAccessOf } from '@/services/lyricFallback/register';
import { toFallbackSong, toHostFallbackSong } from '@/services/lyricFallback/toProviderResult';
import { getLyricSourceAccess } from '@/utils/lyrics/lyricMatchSources';
import { metadataIdentityOf } from '@/utils/lyrics/metadataIdentity';
import { fetchQQLyrics, searchQQSongs } from '../../../sources/qq/core/qqLyricProvider';
import { createQqCore } from '../helpers/qqSource';
import searchAnswer from './fixtures/qq/search.json';
import lyricAnswer from './fixtures/qq/lyric.json';

// test/unit/lyricFallback/qqIdentity.test.ts
// The contract between QQ's fallback and the QQ source mod (spec §3.4): a song found through either is one host song.
// The same recorded search answer goes through the source's own anonymous search (sources/qq/core, the web build's core,
// its requests to a stubbed fetch) and through the fallback; the host turns each into its song as it does for that way.
// The ids a match is stored and found by must come out the same: the song's id (the numeric songid), `qqMid`, the
// source reference, the data the lyric request reads, the key a lyric source knows a song by (whatever the source's
// route makes it), the metadata match's stored id (the songmid), by which the lyric match recognises the stored song again
// (metadataIdentity.ts; the match itself in qqExactMatch.test.ts). Neither has a way to fetch by id alone (knownById): the
// source mod gives no lyrics@1.songIdOf.
// And a song of either way asks QQ for its lyrics by the same songid.

let sourceDef: FoliumSourceDef;

beforeAll(async () => {
    sourceDef = (await createQqCore()).def as FoliumSourceDef;
});

const answering = (answer: unknown) => vi.fn<typeof fetch>(async () => new Response(JSON.stringify(answer)));

const fallbackQq = (answer: unknown) => {
    const requests: FallbackRequest[] = [];
    const qq = createFallback({
        request: async (request) => {
            requests.push(request);
            return { status: 200, text: JSON.stringify(answer) };
        },
    });
    return { qq, requests };
};

/** Both ways' host songs for the recorded search answer, in its order. */
const bothWays = async (): Promise<Array<{ source: SongResult; fallback: SongResult }>> => {
    vi.stubGlobal('fetch', answering(searchAnswer));
    const fromSource = (await searchQQSongs('晴天', 1, 20)).map(song => toHostSong('qq', song));
    const fromFallback = (await fallbackQq(searchAnswer).qq.search('晴天', 20)).map(song => toHostFallbackSong('qq', song));
    expect(fromFallback).toHaveLength(fromSource.length);
    return fromSource.map((source, index) => ({ source, fallback: fromFallback[index] }));
};

const TARGET = { title: '晴天', artist: '周杰伦', album: '叶惠美', durationMs: 269_000 };

// What only the source keeps (the media file's id, for playing) and the cover, which the fallback asks at 300 px (with no
// source there is no rule to size QQ's original); neither is an id a match is stored or found by.
const withoutPlayback = (song: SongResult) => {
    const ref = song.sourceRef?.kind === 'online' ? song.sourceRef : null;
    const data = { ...ref?.providerData };
    delete data.mediaMid;
    delete data.takenDown;
    return { ...song, album: { ...song.album, coverUrl: undefined }, sourceRef: { ...ref, providerData: data } };
};

describe('QQ fallback and the QQ source give one song', () => {
    afterEach(() => {
        vi.unstubAllGlobals();
        vi.restoreAllMocks();
    });

    it('as the same host song, ids and all', async () => {
        const pairs = await bothWays();
        expect(pairs.length).toBeGreaterThan(0);
        for (const { source, fallback } of pairs) {
            expect(fallback.id).toBe(source.id);
            expect(fallback.qqMid).toBe(source.qqMid);
            expect(fallback.sourceRef).toMatchObject({ kind: 'online', providerId: 'qq' });
            expect(fallback.sourceRef?.kind === 'online' && fallback.sourceRef.mediaId)
                .toBe(source.sourceRef?.kind === 'online' && source.sourceRef.mediaId);
            expect(withoutPlayback(fallback)).toEqual(withoutPlayback(source));
        }
        expect(pairs[0].fallback).toMatchObject({ id: '97773', qqMid: '0039MnYb0qxYhV' });
    });

    it('known by the same key, and stored by a metadata id it is recognised by again', async () => {
        const fallbackAccess = fallbackAccessOf(fallbackQq(searchAnswer).qq);
        // The QQ source's own route (the built-in QQ source is registered here, so no fallback stands in).
        const sourceAccess = getLyricSourceAccess('qq');
        for (const { source, fallback } of await bothWays()) {
            expect(fallbackAccess.songKey(fallback)).toBe(sourceAccess.songKey(source));
            expect(fallbackAccess.songKey(source)).toBe(sourceAccess.songKey(source));
            const fromSource = normalizeOnlineMetadataCandidate('qq', source, TARGET);
            const fromFallback = normalizeOnlineMetadataCandidate('qq', fallback, TARGET);
            expect(fromFallback.songId).toBe(fromSource.songId);
            // What is stored is what the lyric match looks for, in a song of either way.
            expect(metadataIdentityOf('qq', fallback)).toBe(fromFallback.songId);
            expect(metadataIdentityOf('qq', source)).toBe(fromSource.songId);
        }
    });

    it('with no way to fetch by id alone on either side', () => {
        const lyrics = sourceDef.capabilities['lyrics@1'] as { songIdOf?: unknown } | undefined;
        expect(lyrics).toBeDefined();
        expect(lyrics?.songIdOf).toBeUndefined();
        const { qq } = fallbackQq({});
        expect(qq.knownById).toBeUndefined();
        expect(fallbackAccessOf(qq).knownById).toBeUndefined();
    });

    it('whose lyrics either asks QQ for by the same songid', async () => {
        for (const { source, fallback } of (await bothWays()).slice(0, 2)) {
            for (const song of [source, fallback]) {
                const fetchMock = answering(lyricAnswer);
                vi.stubGlobal('fetch', fetchMock);
                vi.spyOn(console, 'error').mockImplementation(() => {});
                await fetchQQLyrics(toFallbackSong(song) as Parameters<typeof fetchQQLyrics>[0]);
                const sourceParam = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body)).request.param as Record<string, unknown>;
                const { qq, requests } = fallbackQq(lyricAnswer);
                await qq.lyrics(toFallbackSong(song));
                const fallbackParam = JSON.parse(requests[0].body ?? '{}').request.param as Record<string, unknown>;
                expect(fallbackParam.songID).toBe(sourceParam.songID);
                expect(fallbackParam.songID).toBe(Number(source.id));
            }
        }
    });
});
