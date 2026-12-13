import type { FallbackRef, FallbackSong } from '../types';
import { fieldsOf, type Fields } from './requests';

// packages/lyric-fallback/src/netease/songs.ts
// NetEase's songs (the search's `result.songs`, in the newer shape: `ar`, `al`, `dt`, `alia`, `tns`; the detail's
// `songs`, in the older one: `artists`, `album`, `duration`, `alias`, `transNames`) as the fallback's songs. NetEase has
// no source mod in this repo any more (a third-party mod takes the platform over), so the ids are written as the host
// keeps NetEase's songs (spec §1.3, §3.4; held by test/unit/lyricFallback/neteaseIdentity.test.ts):
// - `id` is NetEase's numeric song id written as decimal text, and nothing else: the host stores it as the song's id,
//   its source reference's media id, `matchedLyricsSongId` and a local song's `onlineMetadata.songId`, and AMLL DB keeps
//   its lyrics under the same number (its `ncm` ids). No `publicId`, no `lyricIds`: NetEase's id is the one id;
// - an artist or album is known by its numeric id, `ref: false` where NetEase gave none (0);
// - the cover is the album's picture over https.
// Nothing of NetEase's rights or fees is kept (`data`): the fallback's songs are for lyrics and details only, never
// played.

const text = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');

const textsOf = (value: unknown): string[] => (
    Array.isArray(value) ? value.map(text).filter(Boolean) : []
);

// NetEase's id: a positive whole number. Its ids pass 2^31, and stay below 2^53.
const NUMERIC_ID = /^\d+$/;

/**
 * The id `value` is as NetEase's song id, decimal text (a number, or the text of one with no sign and no fraction); null
 * where it cannot be one. As the NetEase source read a song id the host handed it.
 */
export const neteaseIdOf = (value: unknown): string | null => {
    const raw = typeof value === 'number' ? String(value) : text(value);
    if (!NUMERIC_ID.test(raw)) return null;
    const id = Number(raw);
    return Number.isSafeInteger(id) && id > 0 ? String(id) : null;
};

/** An artist or album by its numeric id, one that does not open (`ref: false`) where it has none. */
const refOf = (id: unknown, name: string): FallbackRef => {
    const known = neteaseIdOf(id);
    return known ? { id: known, name } : { id: '', name, ref: false };
};

const artistsOf = (item: Fields): FallbackRef[] => {
    const artists = item.ar ?? item.artists;
    if (!Array.isArray(artists)) return [];
    return artists.flatMap((value: unknown) => {
        const artist = fieldsOf(value);
        const name = text(artist?.name);
        return name ? [refOf(artist?.id, name)] : [];
    });
};

const coverOf = (album: Fields | undefined): string | undefined => {
    const cover = text(album?.picUrl);
    return cover ? cover.replace(/^http:/i, 'https:') : undefined;
};

/** One NetEase song as the fallback's song; its id is '' where the song has none. */
export const toNeteaseSong = (raw: unknown): FallbackSong => {
    const item = fieldsOf(raw) ?? {};
    const album = fieldsOf(item.al ?? item.album);
    const albumName = text(album?.name);
    const coverUrl = coverOf(album);
    const duration = Number(item.dt ?? item.duration);
    const aliases = textsOf(item.alia ?? item.alias);
    const translatedTitles = textsOf(item.tns ?? item.transNames);
    return {
        id: neteaseIdOf(item.id) ?? '',
        title: text(item.name),
        artists: artistsOf(item),
        ...(album && (albumName || neteaseIdOf(album.id)) ? {
            album: { ...refOf(album.id, albumName), ...(coverUrl ? { coverUrl } : {}) },
        } : {}),
        ...(Number.isFinite(duration) && duration > 0 ? { durationMs: duration } : {}),
        ...(aliases.length > 0 ? { aliases } : {}),
        ...(translatedTitles.length > 0 ? { translatedTitles } : {}),
    };
};

/** A list of NetEase songs as the fallback's songs, in its order: one an id, none without one. */
export const toNeteaseSongs = (items: readonly unknown[]): FallbackSong[] => {
    const seen = new Set<string>();
    return items.map(toNeteaseSong).filter((song) => {
        if (!song.id || seen.has(song.id)) return false;
        seen.add(song.id);
        return true;
    });
};
