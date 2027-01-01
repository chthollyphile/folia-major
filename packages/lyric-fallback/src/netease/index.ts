import { FallbackError, type FallbackEnv, type FallbackPlatform, type FallbackSong } from '../types';
import { fetchNeteaseChorus, fetchNeteaseLyrics } from './lyrics';
import { detailRequest, fieldsOf, readAnswer, searchRequest } from './requests';
import { neteaseIdOf, toNeteaseSong, toNeteaseSongs } from './songs';

// packages/lyric-fallback/src/netease/index.ts
// NetEase Cloud Music's anonymous fallback, over NetEase's plain-text web API (requests.ts has the requests).
// - search: cloudsearch/pc, at most 100 a page and 200 characters a query.
// - lyrics: song/lyric/v1 by the song's id, with its chorus beside it (lyrics.ts).
// - detail: song/detail/ by the id.
// - chorus: song/chorus, NetEase's own chorus data, lent to a source asked after it (`sharesChorusRanges`), as the
//   NetEase source's was.
// - knownById: a song's id alone is enough to fetch its lyrics (the NetEase source's lyrics@1.songIdOf), so a local song
//   matched to a NetEase song is fetched again by its stored id, with no search.
// This directory is the whole of the NetEase fallback: a build without it (FOLIA_LYRIC_FALLBACK_PLATFORMS, the public
// web site's default) bundles none of it, and its relay lets nothing of NetEase's through.

const SEARCH_MAX_PAGE_SIZE = 100;
const SEARCH_MAX_QUERY_LENGTH = 200;

const search = async (env: FallbackEnv, query: string, limit: number): Promise<FallbackSong[]> => {
    const keyword = query.trim().slice(0, SEARCH_MAX_QUERY_LENGTH);
    if (!keyword) return [];
    const answer = readAnswer(await env.request(searchRequest(keyword, Math.max(1, Math.min(Math.floor(limit), SEARCH_MAX_PAGE_SIZE)))), 'search');
    // A result that is not an object is NetEase's ciphertext (the hex its other search answers with): no answer.
    const result = fieldsOf(answer.result);
    if (!result) throw new FallbackError('invalid-response', 'NetEase search: the result is not readable');
    // No `songs` at all is how NetEase answers a search with no song.
    return Array.isArray(result.songs) ? toNeteaseSongs(result.songs) : [];
};

const detail = async (env: FallbackEnv, id: string): Promise<FallbackSong | null> => {
    const songId = neteaseIdOf(id);
    if (!songId) return null;
    const answer = readAnswer(await env.request(detailRequest(songId)), 'detail');
    const songs = Array.isArray(answer.songs) ? answer.songs.map(toNeteaseSong) : [];
    return songs.find(song => song.id === songId) ?? null;
};

/** The platform's fallback, by the name every `src/<id>/index.ts` gives it (the build's platform list imports it). */
export const createFallback = (env: FallbackEnv): FallbackPlatform => ({
    id: 'netease',
    search: (query, limit) => search(env, query, limit),
    lyrics: async (song) => {
        const songId = neteaseIdOf(song.id) ?? neteaseIdOf(song.publicId);
        return songId ? fetchNeteaseLyrics(env, songId) : null;
    },
    detail: id => detail(env, id),
    chorus: async (id) => {
        const songId = neteaseIdOf(id);
        return songId ? fetchNeteaseChorus(env, songId) : [];
    },
    sharesChorusRanges: true,
    knownById: neteaseIdOf,
});
