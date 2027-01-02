// src/services/lyricFallback/virtualModules.d.ts
// The fallback platforms this build carries (FOLIA_LYRIC_FALLBACK_PLATFORMS): the virtual module of
// dev/build/lyricFallbackPlatforms.mjs, which imports each one's packages/lyric-fallback/src/<id>/index.ts. No file for
// TS to read, hence this declaration.

declare module 'virtual:folia-lyric-fallback-platforms' {
    import type { FallbackPlatformFactory, FallbackPlatformId } from '@folia/lyric-fallback';
    const platforms: readonly { id: FallbackPlatformId; create: FallbackPlatformFactory }[];
    export default platforms;
}
