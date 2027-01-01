import type { FallbackEnv, FallbackPlatform } from './types';

// packages/lyric-fallback/src/index.ts
// The host's anonymous lyric and metadata fallback, one directory a platform (src/<id>/): each builds its requests, reads
// the answers and hands back songs and lyrics in the shapes of types.ts. The host injects how a request is sent
// (`env.request`) and decides when a platform may be asked; this package sends nothing itself and reads no setting.
// Only src/services/lyricFallback/ imports it (Dedicatus D133).
//
// The entry lists no platform: which ones a build carries is the build's, and a platform it leaves out is not bundled at
// all. The host's build makes the list (the virtual module `virtual:folia-lyric-fallback-platforms`,
// dev/build/lyricFallbackPlatforms.mjs), importing `createFallback` from the `src/<id>/index.ts` of each one it carries.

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

/** What each `src/<id>/index.ts` exports as `createFallback`: its platform, sending its requests through `env`. */
export type FallbackPlatformFactory = (env: FallbackEnv) => FallbackPlatform;
