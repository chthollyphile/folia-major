import type { ProviderAvailability } from '../../types/onlineMusic';
import { getOnlineMusicProvider, listOnlineMusicProviders } from './providerRegistry';
import { isSourceEnabled, isSourceMatchingOnly, sourceSwitchedOff, sourcesSettledNow } from './sourceReadiness';
import { useOnlineProviderAccountStore, type OnlineProviderAccountState } from '../../stores/useOnlineProviderAccountStore';
import {
    LYRIC_SOURCES,
    getLyricSourceFallback,
    getLyricSourceFallbackPolicy,
    getRegisteredLyricSource,
    listLyricSourceFallbacks,
    type LyricSourceFallbackAvailability,
} from '../../utils/lyrics/lyricSources';
import { getSourceDeclaration, listSourceDeclarations } from './sourceDeclarations';

// src/services/onlineMusic/crossSource.ts
// The one rule for the features that ask a platform that is not the song's own (Folium 2.0 plan §7.1):
// the federated search (the search page's other sources), the metadata match (online details for a local or
// Navidrome song) and the lyric match across sources (the automatic pick, the match windows, the preferred
// source). `participants(feature)` says which sources take part now (`ready`, in order) and which are left
// out and why (`skipped`). A source is judged in this order:
//
// | the source now                                              | then                                  |
// | ----------------------------------------------------------- | ------------------------------------- |
// | not enabled: not registered, turned off, failed to start    | skipped, `not-enabled`                |
// | used only for matching (§5.3), the lyric or metadata match, | takes part, anonymously: its account  |
// |   and the feature needs no account there                    |   is never read                       |
// | used only for matching, anything else (the federated search, | skipped, `matching-only`             |
// |   or a feature that needs an account there)                 |                                       |
// | its getAvailability says not configured / runtime-unavailable | skipped, for that reason            |
// | the feature needs an account there and none is signed in    | skipped, `needs-account`              |
// | otherwise (anonymous use, or signed in)                     | ready                                 |
//
// A skipped source is hidden (not drawn as a disabled row). A stored choice that names it is kept as it is:
// the next ready source stands in, and the stored one is in force again once it is ready. A flow that runs
// asks with `{ report: true }`: each skipped source is logged once for that run.
//
// What each source declares for a feature (`declaredParticipants`): a Folium 2 source mod declares it through its
// capabilities (sourceDeclarations.ts: `access` of search@1 / songs@1 / lyrics@1, `lyrics@1.crossSource` as an
// entry of the lyric source registry, `songs@1.metadataMatch`); the built-in platforms, still registered by
// the host, are read from the tables they always were (the lyric source registry's needsAccount /
// needsConfiguredProvider / metadataMatch, `capabilities.auth` for the federated search). "Enabled" and "used
// only for matching" are S2's per-source switch (sourceReadiness.isSourceEnabled / isSourceMatchingOnly, from
// the main process's state table). Callers do not change.
//
// The host's anonymous fallback of a platform (lyricSources.ts, the fallback layer) stands in for the lyric and the
// metadata match, never for the federated search, its songs being of no use to play. Where a fallback is registered
// for the feature, `routes` says for each ready source which of the two is asked, by this table:
//
// | the platform now                                                  | then                                   |
// | ----------------------------------------------------------------- | -------------------------------------- |
// | its source takes part by the table above                          | the source, `route: 'source'`          |
// | its source takes part, but its breaker has paused it              | the fallback while it can be asked;    |
// |                                                                   |   the source again while the fallback  |
// |                                                                   |   is off, paused or unsettled          |
// | its source does not declare the feature (or is not there at all)  | the fallback                           |
// | its source is skipped as not-configured, runtime-unavailable,     | the fallback                           |
// |   needs-account, or is not registered                             |                                        |
// | its source is kept for matching but the feature needs an account  | the fallback: the user allows the      |
// |   there (skipped as matching-only)                                |   anonymous match, which it is         |
// | the user switched it off                                          | skipped, `not-enabled`: no fallback    |
// | the fallback would stand in but its policy has it off (its        | skipped, `fallback-off`                |
// |   switch, the build, the first-run question not answered yet)     |                                        |
// | the fallback would stand in but its policy has it paused          | skipped, `fallback-paused`             |
// |   (its own breaker)                                               |                                        |
// | the fallback would stand in but the sources have not settled yet  | skipped, as the source is (as before)  |
// |   (sourceReadiness.sourcesSettledNow)                             |                                        |
//
// The last row keeps the first seconds of a start from asking the fallback just before the source registers. The
// source paused by its breaker is asked again rather than skipped while its fallback cannot be: the breaker spares a
// failing source, and turning the fallback off must not take the source away with it.

export type CrossSourceFeature = 'search' | 'metadata' | 'lyrics';
/** Whether a source does the feature with no one signed in ('anonymous') or only with an account ('account'). */
export type CrossSourceAccess = 'anonymous' | 'account';
export type CrossSourceSkipReason =
    | 'not-enabled' | 'not-configured' | 'runtime-unavailable' | 'needs-account' | 'matching-only' | 'fallback-off' | 'fallback-paused';
/** Which of the two is asked for a ready platform: its source, or the host's fallback in its stead. */
export type CrossSourceRoute = 'source' | 'fallback';
/** Why the fallback stands in: the source's skip reason, or that it does not declare the feature, or its breaker. */
export type CrossSourceStandInReason = Exclude<CrossSourceSkipReason, 'fallback-off' | 'fallback-paused'> | 'not-declared' | 'paused';

export interface CrossSourceDeclaration {
    sourceId: string;
    access: CrossSourceAccess;
    /** The platform's getAvailability is asked first (a source that needs its bridge or configuration). */
    checksAvailability: boolean;
    /** The host's own source, not a platform (AMLL DB): always enabled, needs nobody. */
    hostOwned?: boolean;
    /**
     * A fallback of this id is registered for the feature: 'standby' beside a source that declares the feature,
     * 'only' where no source declares it (not there, or there without it). Never for the federated search.
     */
    fallback?: 'standby' | 'only';
}

/** What is known of one source at the moment of asking. */
export interface CrossSourceState {
    enabled: boolean;
    /** Registered and used only for matching (plan §5.3); `enabled` is then false. */
    matchingOnly?: boolean;
    availability: ProviderAvailability;
    signedIn: boolean;
    /** The user switched the source off (not merely not there): its fallback does not stand in. */
    switchedOff?: boolean;
    /**
     * Read only where the declaration has a fallback: 'on' while it may be asked, 'off' or 'paused' as its policy says
     * (lyricSources.ts), 'unsettled' while the sources have not settled. Left out, it counts as 'unsettled'.
     */
    fallback?: LyricSourceFallbackAvailability | 'unsettled';
    /** The source's breaker has paused it: its fallback stands in while it may be asked. */
    paused?: boolean;
}

export interface CrossSourceSkip {
    sourceId: string;
    reason: CrossSourceSkipReason;
}

export interface CrossSourceParticipants {
    /** The sources that take part, in the declared order. */
    ready: string[];
    /** The ones left out, in the declared order, each with why. */
    skipped: CrossSourceSkip[];
    /** For each ready source, which of the two is asked (the second table at the top of this file). No prototype. */
    routes: Record<string, CrossSourceRoute>;
    /** For each ready source the fallback stands in for, why. No prototype. */
    standIns: Record<string, CrossSourceStandInReason>;
}

/** The first table at the top of this file, for the source itself: why it is skipped, or null while it takes part. */
const sourceSkipReason = (
    declaration: CrossSourceDeclaration,
    state: CrossSourceState,
    feature: CrossSourceFeature,
): Exclude<CrossSourceSkipReason, 'fallback-off' | 'fallback-paused'> | null => {
    // Used only for matching: the lyric and metadata match with no account, and nothing else.
    const matchingOnly = !state.enabled && Boolean(state.matchingOnly);
    if (!state.enabled && !matchingOnly) return 'not-enabled';
    if (matchingOnly && (feature === 'search' || declaration.access === 'account')) return 'matching-only';
    if (declaration.checksAvailability && !state.availability.configured) return state.availability.reason ?? 'not-configured';
    if (declaration.access === 'account' && !state.signedIn) return 'needs-account';
    return null;
};

type Judgement =
    | { route: CrossSourceRoute; because?: CrossSourceStandInReason }
    | { skip: CrossSourceSkipReason };

/** Both tables at the top of this file, for one declaration. */
const judge = (declaration: CrossSourceDeclaration, state: CrossSourceState, feature: CrossSourceFeature): Judgement => {
    const fallback = feature === 'search' ? undefined : declaration.fallback;
    // The fallback stands in for a source that cannot be asked, for `because`; else the source is skipped for `otherwise`.
    const standIn = (because: CrossSourceStandInReason, otherwise: CrossSourceSkipReason): Judgement => {
        if (state.fallback === 'on') return { route: 'fallback', because };
        if (state.fallback === 'off') return { skip: 'fallback-off' };
        if (state.fallback === 'paused') return { skip: 'fallback-paused' };
        return { skip: otherwise };
    };
    if (fallback === 'only') {
        if (state.switchedOff) return { skip: 'not-enabled' };
        return standIn(state.enabled || state.matchingOnly ? 'not-declared' : 'not-enabled', 'not-enabled');
    }
    const reason = sourceSkipReason(declaration, state, feature);
    if (!fallback) return reason ? { skip: reason } : { route: 'source' };
    if (!reason) {
        // A paused source is asked again while its fallback cannot be.
        return state.paused && state.fallback === 'on' ? { route: 'fallback', because: 'paused' } : { route: 'source' };
    }
    if (reason === 'not-enabled' && state.switchedOff) return { skip: reason };
    return standIn(reason, reason);
};

/** Applies both tables at the top of this file to `declarations`, asking `stateOf` about each. Pure. */
export const resolveParticipants = (
    declarations: readonly CrossSourceDeclaration[],
    stateOf: (declaration: CrossSourceDeclaration) => CrossSourceState,
    feature: CrossSourceFeature = 'lyrics',
): CrossSourceParticipants => {
    const ready: string[] = [];
    const skipped: CrossSourceSkip[] = [];
    // No prototype: a lookup by any id (`constructor`, `toString`) answers only what was put in.
    const routes = Object.create(null) as Record<string, CrossSourceRoute>;
    const standIns = Object.create(null) as Record<string, CrossSourceStandInReason>;
    const seen = new Set<string>();
    for (const declaration of declarations) {
        if (seen.has(declaration.sourceId)) continue;
        seen.add(declaration.sourceId);
        const judgement = declaration.hostOwned
            ? { route: 'source' as const }
            : judge(declaration, stateOf(declaration), feature);
        if ('skip' in judgement) {
            skipped.push({ sourceId: declaration.sourceId, reason: judgement.skip });
            continue;
        }
        ready.push(declaration.sourceId);
        routes[declaration.sourceId] = judgement.route;
        if (judgement.because) standIns[declaration.sourceId] = judgement.because;
    }
    return { ready, skipped, routes, standIns };
};

// A fallback declares only itself: it needs nobody and no setup.
const fallbackOnly = (sourceId: string): CrossSourceDeclaration => ({ sourceId, access: 'anonymous', checksAvailability: false, fallback: 'only' });

/**
 * What the sources declare for `feature`, in order (the seam S3 replaces, see the top of this file). A source
 * that is not registered is still declared where a table names it, so that it is reported as `not-enabled`.
 */
export const declaredParticipants = (feature: CrossSourceFeature): CrossSourceDeclaration[] => {
    if (feature === 'lyrics') {
        // The merged view: a main entry where there is one (with its fallback standing by), else the fallback's.
        return LYRIC_SOURCES.map((source): CrossSourceDeclaration => {
            if (!getRegisteredLyricSource(source.id)) return fallbackOnly(source.id);
            return {
                sourceId: source.id,
                access: source.needsAccount ? 'account' : 'anonymous',
                checksAvailability: Boolean(source.needsConfiguredProvider),
                ...(source.platform ? {} : { hostOwned: true }),
                ...(source.platform && getLyricSourceFallback(source.id) ? { fallback: 'standby' as const } : {}),
            };
        });
    }
    if (feature === 'metadata') {
        // Who takes part: the main entries the lyric registry marks `metadataMatch` (their search needs no account), the
        // sources that declare `songs@1.metadataMatch`, and the fallbacks that match metadata, each standing by beside
        // the one of its id or taking its place where there is none. All of them in one order, the lyric registry's
        // (a built-in platform keeps its place whether its mod or its fallback answers), the sources that are no lyric
        // source after them in the order they registered. One order and not "the registry's entries first": a fallback
        // is such an entry, and would otherwise jump ahead of a mod whose platform comes before its own in the order.
        const listed: CrossSourceDeclaration[] = LYRIC_SOURCES
            .filter(source => source.metadataMatch && getRegisteredLyricSource(source.id))
            .map(source => ({ sourceId: source.id, access: 'anonymous', checksAvailability: false }));
        const declared: CrossSourceDeclaration[] = [];
        for (const [sourceId, declaration] of listSourceDeclarations()) {
            if (!declaration.songs?.metadataMatch || listed.some(known => known.sourceId === sourceId)) continue;
            declared.push({ sourceId, access: declaration.songs.access, checksAvailability: declaration.checksAvailability });
        }
        const lyricRank = (sourceId: string) => {
            const at = LYRIC_SOURCES.findIndex(source => source.id === sourceId);
            return at < 0 ? LYRIC_SOURCES.length : at;
        };
        const all = [...listed, ...declared];
        for (const fallback of listLyricSourceFallbacks()) {
            if (!fallback.metadataMatch) continue;
            const at = all.findIndex(known => known.sourceId === fallback.id);
            if (at >= 0) all[at] = { ...all[at], fallback: 'standby' };
            else all.push(fallbackOnly(fallback.id));
        }
        // Stable: those of equal rank (the sources that are no lyric source) keep the order they registered in.
        return all.sort((a, b) => lyricRank(a.sourceId) - lyricRank(b.sourceId));
    }
    // The federated search lists a platform the listener can play from without signing in first: one with no
    // account at all, one whose search needs none (its `search@1.access`), or one signed in. A platform
    // declares it only while it is registered.
    return listOnlineMusicProviders().map(provider => {
        const declared = getSourceDeclaration(provider.id)?.search?.access;
        return {
            sourceId: provider.id,
            access: declared ?? (provider.capabilities.auth ? 'account' : 'anonymous'),
            checksAvailability: true,
        };
    });
};

/** The state of `sourceId` now. Signed in means a confirmed sign-in for the search, an account shown for the rest. */
const liveState = (feature: CrossSourceFeature, declaration: CrossSourceDeclaration): CrossSourceState => {
    const { sourceId } = declaration;
    const provider = getOnlineMusicProvider(sourceId);
    // A platform nobody has signed in to has no entry.
    const account = useOnlineProviderAccountStore.getState().accounts[sourceId] as OnlineProviderAccountState | undefined;
    const matchingOnly = isSourceMatchingOnly(sourceId);
    const state: CrossSourceState = {
        enabled: isSourceEnabled(sourceId),
        matchingOnly,
        availability: provider?.getAvailability?.() ?? { configured: true },
        // A source used only for matching counts as signed out: its account is not read (plan §5.3).
        signedIn: !matchingOnly && (feature === 'search' ? account?.status === 'authenticated' : Boolean(account?.user)),
    };
    if (!declaration.fallback || feature === 'search') return state;
    const policy = getLyricSourceFallbackPolicy();
    return {
        ...state,
        switchedOff: sourceSwitchedOff(sourceId),
        fallback: sourcesSettledNow() ? policy.availability(sourceId) : 'unsettled',
        paused: Boolean(policy.sourcePaused?.(sourceId)),
    };
};

/**
 * The sources taking part in `feature` now. `report` logs each skipped one, once: pass it from a run of the
 * feature (a match, a search), not from a render.
 */
export const participants = (
    feature: CrossSourceFeature,
    options: { report?: boolean } = {},
): CrossSourceParticipants => {
    const result = resolveParticipants(declaredParticipants(feature), declaration => liveState(feature, declaration), feature);
    if (options.report) {
        result.skipped.forEach(({ sourceId, reason }) => console.info(`[crossSource] ${feature}: ${sourceId} skipped (${reason})`));
        Object.entries(result.standIns).forEach(([sourceId, because]) => console.info(`[crossSource] ${feature}: ${sourceId} via fallback (${because})`));
    }
    return result;
};

/** `sourceId` alone, judged as participants() would. */
const resolveOne = (feature: CrossSourceFeature, sourceId: string): CrossSourceParticipants | null => {
    const declaration = declaredParticipants(feature).find(candidate => candidate.sourceId === sourceId);
    if (!declaration) return null;
    return resolveParticipants([declaration], () => liveState(feature, declaration), feature);
};

/** Whether `sourceId` takes part in `feature` now. One that is not declared for it does not. */
export const isParticipantReady = (feature: CrossSourceFeature, sourceId: string): boolean => (
    resolveOne(feature, sourceId)?.ready.length === 1
);

/** Why `sourceId` is left out of `feature` now; null while it takes part, or where it is not declared for it. */
export const participantSkipReason = (feature: CrossSourceFeature, sourceId: string): CrossSourceSkipReason | null => (
    resolveOne(feature, sourceId)?.skipped[0]?.reason ?? null
);

/** Which of the two is asked for `sourceId` in `feature` now; null while it does not take part. */
export const participantRoute = (feature: CrossSourceFeature, sourceId: string): CrossSourceRoute | null => (
    resolveOne(feature, sourceId)?.routes[sourceId] ?? null
);
