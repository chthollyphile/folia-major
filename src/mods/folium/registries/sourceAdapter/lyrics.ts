import type { ChorusRange, OnlineLyricsProvider } from '@/types/onlineMusic';
import type { SongResult } from '@/types';
import type { FoliumSourceLyrics } from '../../sources/contract';
import { resolveFoliumSourceLyricsResult } from '../../lyricsSource';
import { toSourceSong } from '../sourceDtos';
import { ARTIST_ALIASES_READ_PER_ARTIST } from '@/utils/lyrics/matchAliases';
import { finite, list, record, type SourceAdapterKit } from './kit';

// src/mods/folium/registries/sourceAdapter/lyrics.ts
// lyrics@1 as the host's internal `lyrics` (plan §4.5): the tracks the source hands are parsed by the host
// (lyricsSource.ts resolveFoliumSourceLyricsResult), `context.userId` goes on as the account's id, and the chorus
// ranges, the search alias, the other artist name, the artists' other names and `prefersOwnWordByWord` are kept.

const toChorusRanges = (value: unknown): ChorusRange[] => list(value).flatMap((item) => {
    const range = record(item);
    const startTime = finite(range?.startTime);
    const endTime = finite(range?.endTime);
    return startTime !== undefined && endTime !== undefined && startTime >= 0 && startTime < endTime ? [{ startTime, endTime }] : [];
});

// What is kept of an artist's other names: as many as the match reads (ARTIST_ALIASES_READ_PER_ARTIST); a name is a
// name, not a paragraph.
const ARTIST_ALIAS_MAX_LENGTH = 100;

/**
 * getArtistAliases' answer as the host reads it: only the ids of the songs' own artists, each with its names as
 * distinct non-empty text of a name's length. Anything else of the answer is dropped, and an answer that is not a
 * record is no aliases.
 */
const toArtistAliases = (value: unknown, songs: readonly SongResult[]): Record<string, string[]> => {
    const answer = record(value);
    if (!answer) return {};
    const ids = new Set(songs.flatMap((song) => list(song.artists)
        .map((artist) => {
            const id = record(artist)?.id;
            return typeof id === 'string' || typeof id === 'number' ? String(id) : '';
        })
        .filter(Boolean)));
    const aliases: Record<string, string[]> = {};
    for (const id of ids) {
        if (!Object.prototype.hasOwnProperty.call(answer, id)) continue;
        const names = [...new Set(list(answer[id])
            .flatMap((name) => (typeof name === 'string' ? [name.trim()] : []))
            .filter((name) => name !== '' && name.length <= ARTIST_ALIAS_MAX_LENGTH))]
            .slice(0, ARTIST_ALIASES_READ_PER_ARTIST);
        if (names.length > 0) aliases[id] = names;
    }
    return aliases;
};

export const buildLyrics = (kit: SourceAdapterKit, lyrics: FoliumSourceLyrics): OnlineLyricsProvider => {
    const getChorusRanges = lyrics.getChorusRanges?.bind(lyrics);
    const getSearchAlias = lyrics.getSearchAlias?.bind(lyrics);
    const getAlternateArtistName = lyrics.getAlternateArtistName?.bind(lyrics);
    const getArtistAliases = lyrics.getArtistAliases?.bind(lyrics);
    const built: OnlineLyricsProvider = {
        getLyrics: async (song, context) => resolveFoliumSourceLyricsResult(
            await kit.run('getLyrics', () => lyrics.getLyrics(toSourceSong(song), { userId: context?.userId == null ? null : String(context.userId) })),
            kit.label,
        ),
        ...(getChorusRanges ? {
            getChorusRanges: async (songId) => toChorusRanges(await kit.run('getChorusRanges', () => getChorusRanges(String(songId)))),
        } : {}),
        ...(getSearchAlias ? {
            getSearchAlias: async (song) => {
                const answer = record(await kit.run('getSearchAlias', () => getSearchAlias(toSourceSong(song))));
                if (!answer || typeof answer.title !== 'string' || typeof answer.artist !== 'string') return null;
                return { song, title: answer.title, artist: answer.artist, ...(typeof answer.album === 'string' ? { album: answer.album } : {}) };
            },
        } : {}),
        ...(getAlternateArtistName ? {
            getAlternateArtistName: async (song) => {
                const answer = await kit.run('getAlternateArtistName', () => getAlternateArtistName(toSourceSong(song)));
                return typeof answer === 'string' && answer ? answer : null;
            },
        } : {}),
        ...(getArtistAliases ? {
            getArtistAliases: async (songs) => toArtistAliases(
                await kit.run('getArtistAliases', () => getArtistAliases(songs.map(toSourceSong))),
                songs,
            ),
        } : {}),
    };
    Object.defineProperty(built, 'prefersOwnWordByWord', { enumerable: true, get: () => lyrics.prefersOwnWordByWord === true });
    return built;
};
