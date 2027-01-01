// @vitest-environment node
import { describe, expect, it } from 'vitest';
import type { FallbackRequest } from '@folia/lyric-fallback';
import { createFallback } from '../../../packages/lyric-fallback/src/netease';
import type { SongResult } from '@/types';
import { normalizeOnlineMetadataCandidate, normalizeLyricMatchMetadataCandidate } from '@/services/onlineMetadataSearchService';
import { fallbackAccessOf } from '@/services/lyricFallback/register';
import { toFallbackSong, toHostFallbackSong } from '@/services/lyricFallback/toProviderResult';
import { toAmllDbSongResult } from '@/utils/lyrics/amllDbCandidates';
import { metadataIdentityOf } from '@/utils/lyrics/metadataIdentity';
import searchAnswer from './fixtures/netease/search.json';
import detailAnswer from './fixtures/netease/detail.json';

// test/unit/lyricFallback/neteaseIdentity.test.ts
// The ids NetEase's fallback writes a song with (spec §1.3, §3.4). There is no NetEase source mod in this repo to hold
// the fallback against (a third-party mod takes the platform over), so the ids are held against the host's own
// conventions for NetEase's songs, which the NetEase source it had followed and which stored records carry:
// - a song's id is NetEase's numeric id as decimal text, and so is its source reference's media id; no other id (no
//   qqMid, no kgHash), so the key a lyric source knows it by is that text, for a song kept with its id as a number too;
// - the metadata match stores that id (`onlineMetadata.songId`), and the lyric match recognises the stored song by it;
//   an AMLL DB candidate kept under NetEase (`ncm`) is stored as a NetEase song by its AMLL id, the same number;
// - a song's id alone is enough to fetch its lyrics (knownById), by the NetEase source's rule (lyrics@1.songIdOf): the
//   text of a positive whole number, read as that number.
// Every song the search and the detail answer gives, through the host's conversion, has these.

const ID = '186016';
const TARGET = { title: '晴天', artist: '周杰伦', album: '叶惠美', durationMs: 269_000 };

const fallbackNetease = (answer: unknown) => {
    const sent: FallbackRequest[] = [];
    const netease = createFallback({
        request: async (request) => {
            sent.push(request);
            return { status: 200, text: JSON.stringify(answer) };
        },
    });
    return { netease, sent };
};

/** The host songs of the recorded search and detail answers. */
const hostSongs = async (): Promise<SongResult[]> => {
    const searched = await fallbackNetease(searchAnswer).netease.search('晴天', 30);
    const detailed = await fallbackNetease(detailAnswer).netease.detail(ID);
    return [...searched, ...(detailed ? [detailed] : [])].map(song => toHostFallbackSong('netease', song));
};

describe('NetEase\'s fallback writes a song as the host keeps NetEase\'s songs', () => {
    it('by NetEase\'s id as decimal text, its only id', async () => {
        const songs = await hostSongs();
        expect(songs.map(song => song.id)).toEqual([ID, '2668397359', '2653714443', ID]);
        for (const song of songs) {
            expect(typeof song.id).toBe('string');
            expect(song.id).toMatch(/^[1-9]\d*$/);
            expect(song.sourceRef).toEqual({ kind: 'online', providerId: 'netease', mediaId: song.id });
            expect(song).not.toHaveProperty('qqMid');
            expect(song).not.toHaveProperty('kgHash');
            // Handed back to the fallback, it is asked for by the same id.
            expect(toFallbackSong(song).id).toBe(song.id);
        }
    });

    it('known by that id as its key, a song kept with its id as a number too', async () => {
        const access = fallbackAccessOf(fallbackNetease({}).netease);
        for (const song of await hostSongs()) expect(access.songKey(song)).toBe(String(song.id));
        expect(access.songKey({ id: 186016 })).toBe(ID);
        expect(access.songKey({ id: ID })).toBe(ID);
    });

    it('stored by the metadata match under that id, by which the lyric match finds it again', async () => {
        for (const song of await hostSongs()) {
            const candidate = normalizeOnlineMetadataCandidate('netease', song, TARGET);
            expect(candidate.songId).toBe(song.id);
            expect(metadataIdentityOf('netease', song)).toBe(candidate.songId);
        }
        // An AMLL DB candidate kept under a NetEase id is stored as that NetEase song.
        const amll = toAmllDbSongResult({ id: 'x', ncmMusicIds: [ID], qqMusicIds: ['0039MnYb0qxYhV'], musicNames: ['晴天'], artistNames: ['周杰伦'] } as never)!;
        expect(amll).toMatchObject({ id: 186016, amllDbPlatform: 'ncm' });
        const stored = normalizeLyricMatchMetadataCandidate('amll', amll, TARGET);
        expect(stored).toMatchObject({ source: 'netease', songId: 186016 });
        expect(fallbackAccessOf(fallbackNetease({}).netease).songKey({ id: stored.songId })).toBe(ID);
    });

    it.each([
        [ID, ID],
        [186016, ID],
        [' 186016 ', ID],
        ['0186016', ID],
        ['3435393598', '3435393598'],
        ['', null],
        ['0', null],
        ['-1', null],
        ['1.5', null],
        ['1e5', null],
        ['abc', null],
        ['0039MnYb0qxYhV', null],
        ['9007199254740993', null],
    ])('fetches by id alone: %j is %j', (songId, expected) => {
        const { netease } = fallbackNetease({});
        expect(netease.knownById?.(String(songId))).toBe(expected);
        expect(fallbackAccessOf(netease).knownById?.(songId)).toBe(expected);
    });
});
