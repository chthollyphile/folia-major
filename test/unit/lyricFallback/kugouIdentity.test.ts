// @vitest-environment jsdom
// @builtin-sources
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FallbackRequest } from '@folia/lyric-fallback';
import { createFallback } from '../../../packages/lyric-fallback/src/kugou';
import type { SongResult } from '@/types';
import type { FoliumSourceDef } from '@/mods/folium/sources/contract';
import { normalizeOnlineMetadataCandidate } from '@/services/onlineMetadataSearchService';
import { fallbackAccessOf } from '@/services/lyricFallback/register';
import { toFallbackSong, toHostFallbackSong } from '@/services/lyricFallback/toProviderResult';
import { getLyricSourceAccess } from '@/utils/lyrics/lyricMatchSources';
import { metadataIdentityOf } from '@/utils/lyrics/metadataIdentity';
import { createSource } from '../../../sources/kugou/core';
import { answerKugouRequests, hostKugouSong, lazyKugou, signInKugouHint } from '../helpers/kugouSource';
import searchAnswer from './fixtures/kugou/search.json';
import backupAnswer from './fixtures/kugou/search-backup.json';
import candidatesAnswer from './fixtures/kugou/lyric-candidates.json';
import chorusAnswer from './fixtures/kugou/chorus.json';

// test/unit/lyricFallback/kugouIdentity.test.ts
// The contract between KuGou's fallback and the KuGou source mod (spec §3.4): a song found through either is one host
// song. The same recorded search answer goes through the source's own anonymous search (sources/kugou/core, the
// registered source with no account, its main entry's search answered by a stand-in) and through the fallback; the
// backup search's answer, which only the fallback asks, goes through the source's own song reading (normalizeKugouSong)
// too. The host turns each into its song as it does for that way. The ids a match is stored and found by must come out
// the same: the song's id (the hash), `kgHash`, the source reference, the data the lyric request reads, the key a lyric
// source knows a song by, the metadata match's stored id (the hash), by which the lyric match recognises the stored song
// again (metadataIdentity.ts; the match itself in kugouExactMatch.test.ts). Neither has a way to fetch by id alone
// (knownById): the source mod gives no lyrics@1.songIdOf. And a song of either way asks KuGou for its lyrics and its
// chorus by the same hash.

const kugouProvider = lazyKugou();
const requests = answerKugouRequests();

const fallbackKugou = (answers: Record<string, unknown> = {}) => {
    const sent: FallbackRequest[] = [];
    const kugou = createFallback({
        request: async (request) => {
            sent.push(request);
            const url = new URL(request.url);
            const answer = answers[`${url.origin}${url.pathname}`];
            if (answer === undefined) throw new Error(`no answer for ${url.origin}${url.pathname}`);
            return { status: 200, text: JSON.stringify(answer) };
        },
    });
    return { kugou, sent };
};

const SIGNED_SEARCH = 'http://complexsearch.kugou.com/v2/search/song';
const BACKUP_SEARCH = 'http://mobilecdn.kugou.com/api/v3/search/song';
const LYRIC_SEARCH = 'https://krcs.kugou.com/search';
const CLIMAX = 'https://expendablekmr.kugou.com/v1/audio_climax/audio';

/** Both ways' host songs for the recorded signed search, in its order. */
const bothWays = async (): Promise<Array<{ source: SongResult; fallback: SongResult }>> => {
    requests.anonymousSearch.mockResolvedValue(searchAnswer);
    const fromSource = (await kugouProvider.search!.searchSongs('晴天', 20, 0)).items;
    expect(requests.anonymousSearch).toHaveBeenCalledWith('晴天', 1, 20);
    const fromFallback = (await fallbackKugou({ [SIGNED_SEARCH]: searchAnswer }).kugou.search('晴天', 20))
        .map(song => toHostFallbackSong('kugou', song));
    expect(fromFallback).toHaveLength(fromSource.length);
    return fromSource.map((source, index) => ({ source, fallback: fromFallback[index] }));
};

/** Both ways' host songs for the recorded backup search: the source's own reading of its items, and the fallback's. */
const bothWaysOfBackup = async (): Promise<Array<{ source: SongResult; fallback: SongResult }>> => {
    const fromSource = backupAnswer.data.info.map(item => hostKugouSong(item));
    const fromFallback = (await fallbackKugou({ [SIGNED_SEARCH]: { status: 0, error_code: 20006 }, [BACKUP_SEARCH]: backupAnswer })
        .kugou.search('晴天', 20)).map(song => toHostFallbackSong('kugou', song));
    expect(fromFallback).toHaveLength(fromSource.length);
    return fromSource.map((source, index) => ({ source, fallback: fromFallback[index] }));
};

const TARGET = { title: '晴天', artist: '周杰伦', album: '叶惠美', durationMs: 269_000 };

beforeEach(() => {
    signInKugouHint(null);
    requests.request.mockReset();
    requests.anonymousSearch.mockReset();
});

afterEach(() => {
    vi.restoreAllMocks();
});

describe('KuGou fallback and the KuGou source give one song', () => {
    it('as the same host song, ids and all, from either search', async () => {
        for (const pairs of [await bothWays(), await bothWaysOfBackup()]) {
            expect(pairs.length).toBeGreaterThan(0);
            for (const { source, fallback } of pairs) {
                expect(fallback.id).toBe(source.id);
                expect(fallback.kgHash).toBe(source.kgHash);
                expect(fallback.sourceRef).toMatchObject({ kind: 'online', providerId: 'kugou' });
                expect(fallback).toEqual(source);
            }
            expect(pairs[0].fallback).toMatchObject({ id: 'B3A52A7A958BF0AED0EBFBA2E9A818B7', kgHash: 'B3A52A7A958BF0AED0EBFBA2E9A818B7' });
        }
    });

    it('known by the same key, and stored by a metadata id it is recognised by again', async () => {
        const fallbackAccess = fallbackAccessOf(fallbackKugou().kugou);
        // The KuGou source's own route (the built-in KuGou source is registered here, so no fallback stands in).
        const sourceAccess = getLyricSourceAccess('kugou');
        for (const { source, fallback } of [...await bothWays(), ...await bothWaysOfBackup()]) {
            expect(fallbackAccess.songKey(fallback)).toBe(sourceAccess.songKey(source));
            expect(fallbackAccess.songKey(source)).toBe(sourceAccess.songKey(source));
            const fromSource = normalizeOnlineMetadataCandidate('kugou', source, TARGET);
            const fromFallback = normalizeOnlineMetadataCandidate('kugou', fallback, TARGET);
            expect(fromFallback.songId).toBe(fromSource.songId);
            expect(fromFallback.songId).toBe(source.kgHash);
            // What is stored is what the lyric match looks for, in a song of either way.
            expect(metadataIdentityOf('kugou', fallback)).toBe(fromFallback.songId);
            expect(metadataIdentityOf('kugou', source)).toBe(fromSource.songId);
        }
    });

    it('with no way to fetch by id alone on either side', () => {
        const def = createSource({
            modId: 'kugou',
            call: async () => { throw new Error('not asked'); },
            text: key => ({ key }) as never,
            translate: key => key,
            error: (code, message) => Object.assign(new Error(message), { code }) as never,
            isPureMusicText: () => false,
            pageStore: () => ({}) as never,
        }) as FoliumSourceDef;
        const lyrics = def.capabilities['lyrics@1'] as { songIdOf?: unknown } | undefined;
        expect(lyrics).toBeDefined();
        expect(lyrics?.songIdOf).toBeUndefined();
        const { kugou } = fallbackKugou();
        expect(kugou.knownById).toBeUndefined();
        expect(fallbackAccessOf(kugou).knownById).toBeUndefined();
    });

    it('whose lyrics and chorus either asks KuGou for by the same hash and catalogue id', async () => {
        for (const { source, fallback } of (await bothWays()).slice(0, 2)) {
            for (const song of [source, fallback]) {
                requests.request.mockReset();
                // The source's lyric search answers no candidate: only what it asks by is looked at.
                requests.request.mockResolvedValue({ candidates: [] });
                await kugouProvider.lyrics!.getLyrics(song);
                const sourceLyricSearch = requests.request.mock.calls.find(([operation]) => operation === 'search_lyric')?.[1] ?? {};
                const { kugou, sent } = fallbackKugou({ [LYRIC_SEARCH]: { ...candidatesAnswer, candidates: [] } });
                await kugou.lyrics(toFallbackSong(song));
                const lyricSearch = Object.fromEntries(new URL(sent[0].url).searchParams);
                expect(lyricSearch.hash).toBe(sourceLyricSearch.hash);
                expect(lyricSearch.hash).toBe(source.kgHash);
                expect(lyricSearch.album_audio_id).toBe(String(sourceLyricSearch.album_audio_id));
                expect(Number(lyricSearch.duration)).toBe(sourceLyricSearch.duration);
            }
            // The chorus of a song is asked by its id, the hash (the source keeps it once asked, so it is asked once).
            requests.request.mockReset();
            requests.request.mockResolvedValue(chorusAnswer);
            const fromSource = await kugouProvider.lyrics!.getChorusRanges!(source.id);
            const sourceClimax = requests.request.mock.calls.find(([operation]) => operation === 'song_climax')?.[1] ?? {};
            const { kugou, sent } = fallbackKugou({ [CLIMAX]: chorusAnswer });
            expect(await kugou.chorus(String(fallback.id))).toEqual(fromSource);
            expect(JSON.parse(new URL(sent[0].url).searchParams.get('data') ?? '')).toEqual([{ hash: sourceClimax.hash }]);
        }
    });
});
