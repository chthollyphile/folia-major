import { createQqFallback } from './qq';
import type { FallbackEnv, FallbackPlatform } from './types';

// packages/lyric-fallback/src/index.ts
// The host's anonymous lyric and metadata fallback, one directory a platform (src/<id>/): each builds its requests, reads
// the answers and hands back songs and lyrics in the shapes of types.ts. The host injects how a request is sent
// (`env.request`) and decides when a platform may be asked; this package sends nothing itself and reads no setting.
// Only src/services/lyricFallback/ imports it (Dedicatus D133).

export type {
    FallbackAlbumRef,
    FallbackChorusRange,
    FallbackEnv,
    FallbackJsonValue,
    FallbackLyricFormat,
    FallbackLyrics,
    FallbackLyricsTrack,
    FallbackPlatform,
    FallbackPlatformId,
    FallbackRef,
    FallbackRequest,
    FallbackResponse,
    FallbackSong,
} from './types';
export { FallbackError, type FallbackErrorKind } from './types';

/** Every platform this package has a fallback for, each sending its requests through `env`. */
export const createFallbackPlatforms = (env: FallbackEnv): FallbackPlatform[] => [
    createQqFallback(env),
];
