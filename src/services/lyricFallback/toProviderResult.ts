import type { FallbackLyrics, FallbackSong } from '@folia/lyric-fallback';
import type { SongResult } from '../../types';
import { resolveFoliumSourceLyricsResult } from '../../mods/folium/lyricsSource';
import { toHostSong, toSourceSong } from '../../mods/folium/registries/sourceDtos';
import type { LyricSourceLyrics } from '../../utils/lyrics/lyricSources';

// src/services/lyricFallback/toProviderResult.ts
// The fallback package's answers as the host's own, and the host's songs as the package takes them. A fallback's song
// and lyrics have the shapes of a source mod's DTOs (packages/lyric-fallback/src/types.ts), and go through the very
// conversions a source mod's do (sourceDtos.ts, lyricsSource.ts): a song found through a platform's fallback is then the
// same host song, ids and all, as the one its source mod gives, and a lyric is parsed and its chorus found the same way.

/** A song of the fallback of `platformId` as the host's song of that platform. */
export const toHostFallbackSong = (platformId: string, song: FallbackSong): SongResult => toHostSong(platformId, song);

/** A host song (of the platform, found through either way) as the fallback package takes it. */
export const toFallbackSong = (song: SongResult): FallbackSong => toSourceSong(song);

/** A fallback's lyrics (null: none) as the host's lyric result; `label` names the fallback in warnings. */
export const toProviderResult = (lyrics: FallbackLyrics | null, label: string): Promise<LyricSourceLyrics> => (
    resolveFoliumSourceLyricsResult(lyrics, label)
);
