import fallbackPlatforms from 'virtual:folia-lyric-fallback-platforms';
import type { FallbackEnv, FallbackPlatform } from '@folia/lyric-fallback';
import {
    registerLyricSourceFallback,
    type LyricSourceEntry,
    type LyricSourceFallbackAccess,
} from '../../utils/lyrics/lyricSources';
import { isPureMusicLyricText } from '../../utils/lyrics/pureMusic';
import { lyricFallbackBuildPlatforms } from './policy';
import { toFallbackSong, toHostFallbackSong, toProviderResult } from './toProviderResult';
import { createLyricFallbackTransport } from './transport';

// src/services/lyricFallback/register.ts
// Puts the fallback package's platforms (packages/lyric-fallback) into the fallback layer of the lyric source registry
// (lyricSources.ts), each under its platform's own id: the platforms this build carries, nothing else. Only those are in
// the bundle at all (virtual:folia-lyric-fallback-platforms, dev/build/lyricFallbackPlatforms.mjs); the list is read
// again here, which leaves a test (with every platform in its bundle) to choose. Their requests go out through the app's
// relay (transport.ts). What is registered here is the bare access: whoever asks a fallback gets it through the policy's
// gate (lyricSources.ts getLyricSourceFallbackAccess, policy.ts `reach`), which checks the switch, the build and the
// first-run question and keeps the rate limit and the breaker, so nothing here asks anything on its own.
//
// Main window only (bootstrap.tsx), beside the policy: the other windows run no automatic match.

/** A fallback's entry: a platform's catalogue, matching local songs' details, under the name `lyricProvider.<id>`. */
const entryOf = (platform: FallbackPlatform): LyricSourceEntry => ({
    id: platform.id,
    labelKey: `lyricProvider.${platform.id}`,
    platform: true,
    metadataMatch: true,
    localMetadataIdentity: true,
});

/**
 * How a platform's fallback is reached, in the host's shapes. A song's key is its id, as a source mod's is
 * (lyricMatchSources.ts platformAccess): the fallback's songs have the ids its source mod gives (toProviderResult.ts).
 */
export const fallbackAccessOf = (platform: FallbackPlatform): LyricSourceFallbackAccess => {
    const label = `${platform.id} fallback`;
    const knownById = platform.knownById?.bind(platform);
    return {
        search: async (query, limit) => (await platform.search(query, limit)).map(song => toHostFallbackSong(platform.id, song)),
        fetch: async song => toProviderResult(await platform.lyrics(toFallbackSong(song)), label),
        songKey: song => String(song.id),
        getChorusRanges: songId => platform.chorus(String(songId)),
        getSongDetail: async (songId) => {
            const song = await platform.detail(String(songId));
            return song ? toHostFallbackSong(platform.id, song) : null;
        },
        ...(knownById ? { knownById: (songId: number | string) => knownById(String(songId)) } : {}),
        ...(platform.sharesChorusRanges ? { sharesChorusRanges: true } : {}),
    };
};

export interface LyricFallbackRegistrationOptions {
    /** The platforms to register; this build's (policy.ts lyricFallbackBuildPlatforms) where left out. */
    platforms?: readonly string[];
    /** How a request is sent; the app's relay (transport.ts) where left out. */
    request?: FallbackEnv['request'];
}

let registered: (() => void) | null = null;

/**
 * Registers the fallbacks of the platforms this build carries (once); returns the function that takes them out again.
 */
export const registerLyricFallbackPlatforms = (options: LyricFallbackRegistrationOptions = {}): (() => void) => {
    if (registered) return registered;
    const carried = options.platforms ?? lyricFallbackBuildPlatforms();
    const request = options.request ?? createLyricFallbackTransport();
    const env: FallbackEnv = { request, isPureMusicText: text => isPureMusicLyricText(text) };
    const platforms = fallbackPlatforms.filter(platform => carried.includes(platform.id)).map(platform => platform.create(env));
    const undo = platforms.map(platform => registerLyricSourceFallback(entryOf(platform), fallbackAccessOf(platform)));
    const unregister = () => {
        if (registered !== unregister) return;
        registered = null;
        undo.forEach(step => step());
    };
    registered = unregister;
    console.info(`[LyricFallback] registered ${platforms.map(platform => platform.id).join(', ') || 'no platform'}`);
    return unregister;
};
