import type { CrossSourceRoute } from '../../../../../services/onlineMusic/crossSource';

// src/components/modal/settings/pages/sources/lyricFallbackStatus.ts
// What the 匿名保底 group of Settings → Sources says of each platform the fallback knows, and whether the 歌词 page marks a
// lyric source as anonymous: worked out from what the routing (crossSource.ts) and the fallback's gate answer now. No
// React here.

/** One platform's line: who answers its lyric and metadata match now, or why the fallback does not. */
export type LyricFallbackPlatformStatus =
    /** Its source mod answers; the fallback is not asked. */
    | { kind: 'source' }
    /** The fallback stands in, for the lyric match, the metadata match or both. */
    | { kind: 'fallback' }
    /** The listener switched the platform off: nothing asks it, the fallback neither. */
    | { kind: 'switched-off' }
    /** The fallback's breaker has paused it until `until` (ms since the epoch), the platform having limited it. */
    | { kind: 'paused'; until: number }
    /** This build does not carry the platform's fallback (FOLIA_LYRIC_FALLBACK_PLATFORMS). */
    | { kind: 'not-in-build' }
    /** Not decided yet: the sources are still starting, or the start prompt's sources page is not answered. */
    | { kind: 'waiting' };

export interface LyricFallbackPlatformInputs {
    /** Whether this build carries the platform's fallback. */
    carried: boolean;
    /** Whether the listener switched the platform off (its source state 'disabled'). */
    switchedOff: boolean;
    /** The platform's route in each feature the fallback stands in for (the lyric and the metadata match); null where it takes no part. */
    routes: readonly (CrossSourceRoute | null)[];
    /** When the fallback's breaker lets the platform be asked again; null while it is not paused. */
    pausedUntil: number | null;
}

/**
 * The line for one platform. A platform its source answers in one feature and the fallback in the other is 'fallback':
 * the line says whether anything is asked anonymously. A pause shows only where the source does not answer for it.
 */
export const lyricFallbackPlatformStatus = ({ carried, switchedOff, routes, pausedUntil }: LyricFallbackPlatformInputs): LyricFallbackPlatformStatus => {
    if (!carried) return { kind: 'not-in-build' };
    if (switchedOff) return { kind: 'switched-off' };
    if (routes.includes('fallback')) return { kind: 'fallback' };
    const sourceAnswersAll = routes.length > 0 && routes.every(route => route === 'source');
    if (pausedUntil !== null && !sourceAnswersAll) return { kind: 'paused', until: pausedUntil };
    if (routes.includes('source')) return { kind: 'source' };
    return { kind: 'waiting' };
};

/** Whether the lyric source `sourceId` is answered by the fallback now: the 歌词 page marks it 「匿名」. */
export const isLyricSourceAnonymous = (routes: Readonly<Record<string, CrossSourceRoute>>, sourceId: string): boolean => (
    routes[sourceId] === 'fallback'
);
