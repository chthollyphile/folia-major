import type { FallbackEnv, FallbackPlatform, FallbackSong } from '../types';
import { fetchQqLyrics } from './lyrics';
import { callMusicu, fieldsOf } from './musicu';
import { numericSongIdOf, toQqSong } from './songs';

// packages/lyric-fallback/src/qq/index.ts
// QQ Music's anonymous fallback: musicu as the lite client, three calls (musicu.ts).
// - search: DoSearchForQQMusicLite. The desktop client's search answers 2001 without a sign, so the lite one it is;
//   search_type 7 is songs (0 now answers 2001 to every search). At most 20 a page and 60 characters a query, as the
//   QQ source asks.
// - lyrics: GetPlayLyricInfo (lyrics.ts).
// - detail: get_song_detail_yqq, by the numeric songid or the songmid.
// - chorus: none. QQ has no chorus data; the host finds the chorus in the lyric text, as for the QQ source. The trial
//   segment of a song's details (try_begin / try_end) is a preview, not the chorus, and the source does not use it.

const SEARCH = { module: 'music.search.SearchCgiService', method: 'DoSearchForQQMusicLite' } as const;
const SONG_DETAIL = { module: 'music.pf_song_detail_svr', method: 'get_song_detail_yqq' } as const;

const SEARCH_MAX_PAGE_SIZE = 20;
const SEARCH_MAX_QUERY_LENGTH = 60;
// QQ's answer to a song detail it has no song for (a songmid it does not know, an id of none): an empty shell.
const NO_SUCH_SONG = 404;

const search = async (env: FallbackEnv, query: string, limit: number): Promise<FallbackSong[]> => {
    const keyword = query.trim().slice(0, SEARCH_MAX_QUERY_LENGTH);
    if (!keyword) return [];
    const { data } = await callMusicu(env, SEARCH, {
        search_id: String(Math.floor(Math.random() * 100_000_000_000_000 + Date.now() % 86_400_000)),
        remoteplace: 'search.android.keyboard',
        query: keyword,
        search_type: 7,
        num_per_page: Math.max(1, Math.min(Math.floor(limit), SEARCH_MAX_PAGE_SIZE)),
        page_num: 1,
        highlight: 0,
        nqc_flag: 0,
        page_id: 1,
        grp: 1,
    });
    const items = fieldsOf(data?.body)?.item_song;
    // An item with neither a songmid nor a songid is no song any way could ask for again.
    return Array.isArray(items) ? items.map(toQqSong).filter(song => song.id !== '') : [];
};

const detail = async (env: FallbackEnv, id: string): Promise<FallbackSong | null> => {
    const key = id.trim();
    if (!key) return null;
    const songId = numericSongIdOf(key);
    const { data } = await callMusicu(
        env,
        SONG_DETAIL,
        songId !== null ? { song_type: 0, song_id: songId } : { song_type: 0, song_mid: key },
        [NO_SUCH_SONG],
    );
    const track = fieldsOf(data?.track_info);
    if (!track) return null;
    const song = toQqSong(track);
    // The empty shell has a track with no mid.
    return song.lyricIds?.qq ? song : null;
};

/** QQ's fallback, its requests sent through `env`. */
/** The platform's fallback, by the name every `src/<id>/index.ts` gives it (the build's platform list imports it). */
export const createFallback = (env: FallbackEnv): FallbackPlatform => ({
    id: 'qq',
    search: (query, limit) => search(env, query, limit),
    lyrics: song => fetchQqLyrics(env, song),
    detail: id => detail(env, id),
    chorus: async () => [],
});
