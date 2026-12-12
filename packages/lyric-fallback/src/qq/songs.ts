import type { FallbackJsonValue, FallbackRef, FallbackSong } from '../types';
import { fieldsOf, type Fields } from './musicu';

// packages/lyric-fallback/src/qq/songs.ts
// QQ's song entries (the lite search's `item_song`, the song detail's `track_info`: one shape) as the fallback's songs.
// The ids are written as the QQ source writes them (sources/qq/core/qqNormalize.ts normalizeQqSong), so that the host
// keeps and matches a song found here as the same song as one found through the source (a contract test holds the two
// side by side):
// - `id` is the songmid (the source's playback key), `publicId` the numeric songid (the host's song id), and both go into
//   `data` (`songMid`, `songId`), where the lyric request reads the songid back;
// - `lyricIds.qq` is the songmid (the host writes it to the song's top as `qqMid`);
// - an artist or album is known by its mid, `ref: false` where QQ gave none.
// The cover is the album's picture at 300 px: with no QQ source there is no cover rule to size it, and QQ's original
// runs to 3000 px; the source's rule, once it is back, sizes this address as it does its own.

const COVER_BASE = 'https://y.gtimg.cn/music/photo_new/T002R300x300M000';

const text = (value: unknown): string => (value === undefined || value === null ? '' : String(value).trim());

/** The first of `keys` that `raw` has a value for (not empty). */
const pick = (raw: Fields | undefined, ...keys: string[]): unknown => {
    for (const key of keys) {
        const value = raw?.[key];
        if (value !== undefined && value !== null && value !== '') return value;
    }
    return undefined;
};

const artistsOf = (item: Fields): FallbackRef[] => {
    const singers = pick(item, 'singer', 'singers', 'artists');
    if (!Array.isArray(singers)) return [];
    return singers.flatMap((value: unknown) => {
        const singer = fieldsOf(value);
        const name = text(pick(singer, 'name', 'title', 'singername'));
        if (!name) return [];
        const mid = text(pick(singer, 'mid', 'singermid', 'singerMID', 'singerMid'));
        return [{ id: mid, name, ...(mid ? {} : { ref: false }) }];
    });
};

/** One QQ song entry as the fallback's song. */
export const toQqSong = (raw: unknown): FallbackSong => {
    const item = fieldsOf(raw) ?? {};
    const album = fieldsOf(item.album);
    const songMid = text(pick(item, 'mid', 'songmid', 'qqMid'));
    const numericId = Number(pick(item, 'songid', 'songId', 'id'));
    const songId: number | string = Number.isFinite(numericId) && numericId > 0 ? numericId : songMid;
    const albumMid = text(pick(album, 'mid', 'albummid', 'albumMid', 'albumMID') ?? pick(item, 'albummid', 'albumMid'));
    const albumId = albumMid || text(pick(album, 'id', 'albumid'));
    const title = text(pick(item, 'title', 'name', 'songname')) || 'Unknown Song';
    // `title` carries a version or translation in brackets; `name` beside it is the plain name.
    const plainName = pick(item, 'title') !== undefined ? text(pick(item, 'name')) : '';
    const seconds = Number(pick(item, 'interval', 'duration'));
    const data: Record<string, FallbackJsonValue> = { songId, songMid, albumMid };
    if (plainName && plainName !== title) data.originalName = plainName;
    return {
        id: songMid || String(songId),
        ...(songMid && typeof songId === 'number' ? { publicId: String(songId) } : {}),
        title,
        artists: artistsOf(item),
        album: {
            id: albumId,
            name: text(pick(album, 'name', 'title', 'albumname')),
            ...(albumMid ? { coverUrl: `${COVER_BASE}${albumMid}.jpg?max_age=2592000` } : { ref: false }),
        },
        ...(Number.isFinite(seconds) && seconds > 0 ? { durationMs: seconds * 1000 } : {}),
        ...(songMid ? { lyricIds: { qq: songMid } } : {}),
        data,
    };
};

// A song without a mid has its numeric id as its id (toQqSong), and so do songs an older build kept.
const NUMERIC_ID = /^\d+$/;

/** A song's numeric songid (what the lyric request takes), where it has one: its data's, or its id where that is one. */
export const qqSongIdOf = (song: FallbackSong): number | null => {
    const value = Number(song.data?.songId ?? (NUMERIC_ID.test(text(song.id)) ? song.id : undefined));
    return Number.isSafeInteger(value) && value > 0 ? value : null;
};

// QQ's numeric songid: a positive integer with no leading 0, no larger than int32 (QQ reads song_id as one); a songmid is
// 14 letters and digits starting with 0, never read as one.
const SONG_ID_MAX = 2_147_483_647;

/** The numeric songid `id` is, or null where it is a songmid. */
export const numericSongIdOf = (id: string): number | null => {
    const value = id.trim();
    if (!/^[1-9]\d*$/.test(value)) return null;
    const songId = Number(value);
    return songId <= SONG_ID_MAX ? songId : null;
};
