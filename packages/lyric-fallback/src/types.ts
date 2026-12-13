// packages/lyric-fallback/src/types.ts
// What a platform's fallback is given (FallbackEnv) and what it answers (FallbackPlatform). The song and lyric shapes
// are those of a Folium 2.0 source's DTOs (FoliumSourceSong, FoliumSourceLyricsResult in mods/folium.d.ts), written out
// here because the package imports nothing outside itself but the kit: the host turns them into its own song and lyric
// result the way it turns a source mod's, so a song found through a platform's fallback and the same song found through
// its source mod are one song to the host (the ids it is stored and matched by).

/** One request a platform makes. The host sends it through its relay, which lets it through by its own table only. */
export interface FallbackRequest {
    url: string;
    method?: 'GET' | 'POST';
    /** Only Content-Type and the headers the relay's table lets pass for the address reach the platform. */
    headers?: Record<string, string>;
    body?: string;
}

/** The platform's answer to a request: a 2xx (anything else the host throws, with a `kind` its breaker reads). */
export interface FallbackResponse {
    status: number;
    text: string;
}

/** What the host gives the package. The package sends nothing itself and reads no setting. */
export interface FallbackEnv {
    request(request: FallbackRequest): Promise<FallbackResponse>;
    /**
     * Whether a lyric's text is only a pure-music notice, by the host's rule (as a source mod's folium.lyrics
     * .isPureMusicText): for a platform whose source answers such a lyric as pure music. Left out, none is.
     */
    isPureMusicText?(text: string): boolean;
}

export type FallbackJsonValue = string | number | boolean | null | FallbackJsonValue[] | { [key: string]: FallbackJsonValue };

/** An artist or an album; `ref: false` where the platform gave no id it can be opened by. */
export interface FallbackRef {
    id: string;
    name: string;
    ref?: boolean;
}

export interface FallbackAlbumRef extends FallbackRef {
    coverUrl?: string;
}

/** A song of a platform, shaped as a source mod's song DTO (FoliumSourceSong). */
export interface FallbackSong {
    /** The song's id at the platform, as the platform's source mod gives it. */
    id: string;
    /** The id the host and other mods know the song by, where the source mod keeps one apart from `id`. */
    publicId?: string;
    title: string;
    artists: FallbackRef[];
    album?: FallbackAlbumRef;
    /** Milliseconds. */
    durationMs?: number;
    /**
     * Other names of the song (a platform's aliases), and its title translated: stored with the host's song and shown
     * beside its title (and found by the queue's search); the lyric match does not score by them.
     */
    aliases?: string[];
    translatedTitles?: string[];
    /** The ids other sources know the song by: `{ '<source id>': '<the song's id there>' }`. */
    lyricIds?: Record<string, string>;
    /** The platform's own data of the song, handed back with it. */
    data?: Record<string, FallbackJsonValue>;
}

/** A lyric track's format, by the host's names (FoliumSourceLyricFormat). */
export type FallbackLyricFormat = 'lrc' | 'enhanced-lrc' | 'yrc' | 'qrc' | 'krc' | 'ttml' | 'vtt';

/** One track: the platform's raw text, which the host parses. */
export interface FallbackLyricsTrack {
    format: FallbackLyricFormat;
    text: string;
    translationText?: string;
    romanizationText?: string;
    /** A translation or romanization in a format of its own (a KRC one), laid onto the lines by start time. */
    translationFormat?: 'lrc' | 'krc';
    romanizationFormat?: 'lrc' | 'krc';
}

/** A chorus range, in seconds. */
export interface FallbackChorusRange {
    startTime: number;
    endTime: number;
}

/** A song's lyrics, shaped as a source mod's answer (FoliumSourceLyricsResult). */
export interface FallbackLyrics {
    /** Timed by line. */
    main?: FallbackLyricsTrack;
    /** Timed by word. */
    wordByWord?: FallbackLyricsTrack;
    chorusRanges?: FallbackChorusRange[];
    isPureMusic?: boolean;
}

/** The platforms the package knows: the short ids their source mods claim. */
export type FallbackPlatformId = 'netease' | 'qq' | 'kugou';

/** One platform's anonymous fallback. Every member may make requests (env.request) and throws what they throw. */
export interface FallbackPlatform {
    id: FallbackPlatformId;
    /** The platform's songs for `query`, `limit` of them at most (fewer where the platform pages less). */
    search(query: string, limit: number): Promise<FallbackSong[]>;
    /** A song's lyrics; null where the platform has none or the song cannot be asked for (no id the platform takes). */
    lyrics(song: FallbackSong): Promise<FallbackLyrics | null>;
    /** A song by its id (either id the platform's source mod gives, `id` or `publicId`); null where there is none. */
    detail(id: string): Promise<FallbackSong | null>;
    /** A song's chorus ranges, in seconds; none where the platform has no chorus data. */
    chorus(id: string): Promise<FallbackChorusRange[]>;
    /**
     * True where the chorus ranges its lyrics come with are the platform's own data, to be lent to a source asked after
     * it (lyricSources.ts `sharesChorusRanges`).
     */
    sharesChorusRanges?: boolean;
    /**
     * Set where a song's id alone is enough to fetch its lyrics, as its source mod's `lyrics@1.songIdOf`: the id to fetch
     * with, or null where `songId` cannot be one of the platform's.
     */
    knownById?(songId: string): string | null;
}

/** Why a platform's answer was refused: the platform's risk control ('rate-limited'), or an answer that is not one. */
export type FallbackErrorKind = 'rate-limited' | 'invalid-response';

/**
 * A failure the platform's answer says. `kind` is what the host's breaker reads (lyricFallback/gate.ts): 'rate-limited'
 * pauses the platform's fallback for a while, any other only fails the call.
 */
export class FallbackError extends Error {
    constructor(
        public readonly kind: FallbackErrorKind,
        message: string,
        /** The platform's own code, where it gave one. */
        public readonly code?: number,
    ) {
        super(message);
        this.name = 'FallbackError';
    }
}
