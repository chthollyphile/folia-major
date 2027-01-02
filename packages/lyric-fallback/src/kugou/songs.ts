import type { FallbackJsonValue, FallbackRef, FallbackSong } from '../types';
import { fieldsOf, type Fields } from './requests';

// packages/lyric-fallback/src/kugou/songs.ts
// The search answers' songs (the signed search's `lists`, the backup search's `info`) as the fallback's songs, written as
// the KuGou source writes them (sources/kugou/core/kugouProvider.ts normalizeKugouSong), so that the host keeps and
// matches a song found here as the same song as one found through the source (a contract test holds the two side by
// side). Only the fields these two answers carry are read:
// - `id` is the track hash in upper case, and so are `lyricIds.kugou` (the host writes it to the song's top as `kgHash`)
//   and `data.hash`; the lyric and chorus requests ask by it;
// - `data` keeps the catalogue ids (`mixSongId`, `albumAudioId`, `catalogLookupId`), the lyric search narrows by them;
// - an artist is never one that opens (`ref: false`), as the source gives them from these answers;
// - a title with a version suffix keeps its plain name beside it (`data.originalName`), for a second lyric search.

const COVER_SIZE = 1024;
const COVER_HOST = /(?:^|\.)(?:kugou\.com|kgimg\.com)$/i;
const COVER_PATH = /(\/(?:stdmusic|soft\/collection)\/)(\d+)(\/)/;

/** The first of `keys` that `raw` has a value for (null and undefined are none; an empty text is one). */
const valueOf = (raw: Fields | undefined, ...keys: string[]): unknown => {
    for (const key of keys) {
        const value = raw?.[key];
        if (value !== undefined && value !== null) return value;
    }
    return undefined;
};

const idText = (value: unknown): string => (
    typeof value === 'string' || typeof value === 'number' || typeof value === 'bigint' ? String(value) : ''
);

/** A cover address at 1024 px over https: KuGou writes its size as `{size}`, and some covers as http. */
const coverOf = (item: Fields): string | undefined => {
    const value = valueOf(fieldsOf(item.trans_param), 'union_cover')
        ?? valueOf(item, 'sizable_cover', 'Image', 'image', 'img', 'pic', 'picUrl', 'cover', 'coverUrl', 'sizable_avatar');
    if (!value) return undefined;
    const cover = String(value).trim().replace('{size}', String(COVER_SIZE));
    if (/^\d{8,}\.(?:jpe?g|png|webp)$/i.test(cover)) return `https://c1.kgimg.com/stdmusic/${COVER_SIZE}/${cover.slice(0, 8)}/${cover}`;
    const secure = cover.startsWith('//') ? `https:${cover}` : cover.replace(/^http:/i, 'https:');
    try {
        const url = new URL(secure);
        if (!COVER_HOST.test(url.hostname) || !COVER_PATH.test(url.pathname)) return secure;
        url.pathname = url.pathname.replace(COVER_PATH, `$1${COVER_SIZE}$3`);
        return url.toString();
    } catch {
        return secure;
    }
};

const artistsOf = (item: Fields): FallbackRef[] => {
    const singers = valueOf(item, 'Singers', 'singers', 'singerinfo', 'authors', 'artists');
    const usesSingerInfo = singers === valueOf(item, 'singerinfo');
    if (Array.isArray(singers)) {
        return singers.map((value: unknown, index: number): FallbackRef => {
            const artist = fieldsOf(value);
            const base = fieldsOf(valueOf(artist, 'base')) ?? artist;
            const id = idText(valueOf(base, 'author_id', 'authorId') ?? (usesSingerInfo ? valueOf(base, 'id') : undefined));
            return {
                id: id || `kugou-artist-${index}`,
                name: String(valueOf(base, 'name', 'author_name', 'singername') || ''),
                ...(id ? {} : { ref: false }),
            };
        }).filter(artist => artist.name);
    }
    return String(valueOf(item, 'SingerName', 'singername', 'author_name', 'Singer') || '')
        .split(/[、,&/]/).map(name => name.trim()).filter(Boolean)
        .map((name, index) => ({ id: `kugou-artist-${index}-${name}`, name, ref: false }));
};

// Names compared to drop a title's "artist - " prefix: lower case, without punctuation, symbols and spaces.
const nameIdentity = (value: string): string => value.normalize('NFKC').toLowerCase().replace(/[\p{P}\p{S}\s]+/gu, '');

/** A title of "artist - title" where the artists are given apart: the title alone. */
const titleWithoutArtist = (title: string, artist: string): string => {
    const trimmedTitle = title.trim();
    const trimmedArtist = artist.trim();
    if (!trimmedTitle || !trimmedArtist) return trimmedTitle;
    const separator = /^(.+?)\s+-\s+(.+)$/u.exec(trimmedTitle);
    if (!separator) return trimmedTitle;
    return nameIdentity(separator[1]) === nameIdentity(trimmedArtist) ? separator[2].trim() : trimmedTitle;
};

/** The title and artists, the artists read from an "artist - title" title where the answer gave none apart. */
const titleAndArtists = (rawTitle: string, rawArtists: FallbackRef[]): { title: string; artists: FallbackRef[] } => {
    if (rawArtists.length > 0) {
        return { title: titleWithoutArtist(rawTitle, rawArtists.map(artist => artist.name).join(', ')), artists: rawArtists };
    }
    const combined = /^(.+?)\s+-\s+(.+)$/u.exec(rawTitle);
    if (!combined) return { title: rawTitle.trim(), artists: rawArtists };
    const names = combined[1]
        .split(/[、,&/]|\s+(?:feat\.?|ft\.?|featuring)\s+/iu)
        .map(name => name.trim())
        .filter(Boolean);
    if (names.length === 0) return { title: rawTitle.trim(), artists: rawArtists };
    return {
        title: combined[2].trim(),
        artists: names.map((name, index): FallbackRef => ({ id: `kugou-artist-${index}-${name}`, name, ref: false })),
    };
};

const jsonData = (entries: Array<[string, unknown]>): Record<string, FallbackJsonValue> => Object.fromEntries(
    entries.filter((entry): entry is [string, FallbackJsonValue] => (
        entry[1] === null || ['string', 'number', 'boolean'].includes(typeof entry[1])
    )),
);

/** One item of a search answer as the fallback's song; its id is '' where the item has no hash. */
export const toKugouSong = (raw: unknown): FallbackSong => {
    const item = fieldsOf(raw) ?? {};
    const hash = String(valueOf(item, 'FileHash', 'fileHash', 'hash', 'Hash', 'audio_hash', 'audioHash', 'kgHash') ?? '').toUpperCase();
    const albumId = valueOf(item, 'AlbumID', 'album_id', 'albumId') ?? '';
    const albumName = String(valueOf(item, 'AlbumName', 'album_name', 'albumName', 'albumname') ?? '');
    const durationValue = Number(valueOf(item, 'Duration', 'duration', 'timelen', 'timeLength', 'timelength', 'time_length') ?? 0);
    // Seconds, or milliseconds where it is a large number.
    const durationMs = durationValue > 0 && durationValue < 10000 ? durationValue * 1000 : durationValue;
    const mixSongId = valueOf(item, 'MixSongID', 'mixsongid', 'mixSongId');
    const albumAudioId = valueOf(item, 'album_audio_id', 'albumAudioId');
    const data = jsonData([
        ['hash', hash],
        ['mixSongId', mixSongId],
        ['albumAudioId', albumAudioId],
        ['catalogLookupId', albumAudioId ?? mixSongId],
        ['albumId', albumId],
        ['fileId', valueOf(item, 'FileID', 'fileid', 'file_id')],
    ]);
    const rawTitle = String(valueOf(
        item,
        'SongName', 'songname', 'songName',
        'ori_audio_name', 'oriAudioName',
        'OriSongName', 'ori_song_name', 'oriSongName',
        'FileName', 'filename', 'fileName',
        'name', 'audio_name',
    ) ?? '');
    const { title, artists } = titleAndArtists(rawTitle, artistsOf(item));
    // A version suffix ("(Live)") is in `Suffix` or the item's `trans_param`; the plain name in `OriSongName`, or the
    // title without its suffix.
    const suffix = String(valueOf(item, 'Suffix', 'suffix') ?? valueOf(fieldsOf(item.trans_param ?? item.transParam), 'songname_suffix') ?? '').trim();
    const originalName = String(
        valueOf(item, 'OriSongName', 'ori_song_name', 'oriSongName')
        ?? (suffix && title.endsWith(suffix) ? title.slice(0, -suffix.length) : ''),
    ).trim();
    if (originalName && originalName !== title) data.originalName = originalName;
    const albumIdText = idText(albumId);
    const coverUrl = coverOf(item);
    return {
        id: hash,
        title,
        artists,
        album: {
            id: albumIdText,
            name: albumName,
            ...(coverUrl ? { coverUrl } : {}),
            ...(albumIdText ? {} : { ref: false }),
        },
        ...(durationMs > 0 ? { durationMs } : {}),
        ...(hash ? { lyricIds: { kugou: hash } } : {}),
        data,
    };
};

/** A search answer's items as songs, in its order: one a hash, none without one. */
export const toKugouSongs = (items: readonly unknown[]): FallbackSong[] => {
    const seen = new Set<string>();
    return items.map(toKugouSong).filter((song) => {
        if (!song.id || seen.has(song.id)) return false;
        seen.add(song.id);
        return true;
    });
};

// A track hash as the requests take it: letters and digits only (KuGou's are 32 hex digits).
const HASH = /^[0-9A-Z]{1,64}$/;

/** The hash a song's lyrics and chorus are asked by, as the KuGou source reads it; null where it has none. */
export const kugouHashOf = (song: FallbackSong): string | null => {
    const hash = (song.lyricIds?.kugou ?? song.id).trim().toUpperCase();
    return HASH.test(hash) ? hash : null;
};

/** A hash given as an id (the chorus is asked by one), or null. */
export const kugouHashOfId = (id: string): string | null => {
    const hash = id.trim().toUpperCase();
    return HASH.test(hash) ? hash : null;
};
