import type { AmllDbPlatform, SongResult } from '../../types';
import type { ChorusRange, ProviderLyricsResult } from '../../types/onlineMusic';

// src/utils/lyrics/lyricSources.ts
// The registry of lyric sources: one entry for each place a song's lyric can be taken from. Every
// list of sources, their order, their names and every check about a source is read from here.
// This file imports nothing at run time, so that a store and the types can read it; how a source is
// searched and fetched is in lyricMatchSources.ts.
//
// Folium 2.0 seam (S1): the registry is open (`registerLyricSource`), and a source's id is an open
// string, stored as it is. Today it is fed from the table below, in this order; a platform adds how it is
// reached where that differs from its provider (`registerLyricSourceAccess`, from the platform's own
// folder). In S3 a source mod registers its entry and access itself, through its lyrics capability, and
// the platform rows of the table go. A source that is not registered, or whose platform is not there, is a
// missing entry: a stored choice of it is kept and is in force again once it is back; meanwhile the next
// source is used (crossSource.ts).
//
// Two layers: the main one (the host's entries and the source mods') and the fallback one (the host's anonymous
// stand-in for a platform, under the platform's own id: `registerLyricSourceFallback`). LYRIC_SOURCES and
// getLyricSource read both, a main entry hiding the fallback's of its id; crossSource.ts decides which of the two
// is asked for a feature, lyricMatchSources.ts hands out that one's access.
//
// To add a source: register its entry, and its name to each locale file under its `labelKey`.
// A source that is an online platform is searched and fetched through that platform's registered
// provider; it registers access of its own only where it is reached another way.
// A source that is not a platform (as AMLL DB) needs two more things: its access in
// lyricMatchSources.ts, and a step of its own in autoMatchBestLyric.ts, where the automatic pick
// passes it over until it has one.

export interface LyricSourceEntry {
    /** Stored as text with the preferred-source setting and with a song's lyric choice: never rename one. */
    id: string;
    /** Locale key of the name shown for the source. */
    labelKey: string;
    /**
     * True when the source is an online platform's own catalogue, under that platform's provider
     * id: a song of the platform has these lyrics as its own, and the match windows search the
     * source by the words typed. False for AMLL DB, which keeps lyrics under NetEase and QQ song
     * ids and is reached through those two.
     */
    platform: boolean;
    /** Selected local-song metadata from this source may resume automatic matching and refresh legacy lyrics. */
    localMetadataIdentity?: boolean;
    /**
     * True when the source's search matches a local song's online details (the metadata match: the automatic
     * one, in this order, and the tabs of the match dialog). Folium 2.0 S3: the source's `songs@1.metadataMatch`.
     */
    metadataMatch?: boolean;
    /** True when the source answers only with the listener's own account: it is on offer only while one is signed in. */
    needsAccount?: boolean;
    /** True when this source requires its provider's runtime bridge or configuration. */
    needsConfiguredProvider?: boolean;
    /**
     * True when its lyrics are timed by line only and come with no chorus data. The automatic pick
     * asks such a source only while no other source has given lines, keeps what it gives as the
     * fallback and nothing more, and takes no chorus data from a song of that platform.
     */
    linesOnly?: boolean;
}

// In the order the automatic pick asks them after the preferred one, which is also the order of
// the tabs in the match windows and of the choices in settings.
const BUILT_IN_ENTRIES = [
    { id: 'amll', labelKey: 'lyricProvider.amll', platform: false },
] as const satisfies readonly LyricSourceEntry[];

/** The ids of the sources the host knows by name. Any other id is a source all the same. */
export type KnownLyricProviderSource = (typeof BUILT_IN_ENTRIES)[number]['id'];
/** A lyric source's id: stored as text, open to sources registered later. */
export type LyricProviderSource = KnownLyricProviderSource | (string & {});
/**
 * A platform's lyric source: one a source mod registers (lyrics@1.crossSource), which the host does not know by name.
 * The host's own table lists no platform since the last one moved into its source mod (Folium 2.0, 2026-11-20).
 */
export type PlatformLyricSource = string & {};

export interface LyricSource extends LyricSourceEntry {
    id: LyricProviderSource;
}

// What a source gives for one song. A lyric from AMLL DB names the platform it was kept under.
export type LyricSourceLyrics = ProviderLyricsResult & { matchedLyricsProviderPlatform?: AmllDbPlatform };

export type LyricMatchSearchTarget = {
    title: string;
    artist: string;
    durationMs: number;
    album?: string;
};

export interface LyricSourceAccess {
    /**
     * The source's songs for `query`, `limit` of them at most. `target` is the song being matched,
     * for a source that has to choose its candidates itself.
     */
    search(query: string, limit: number, target: LyricMatchSearchTarget): Promise<SongResult[]>;
    /**
     * The lyrics of one of the source's songs, or null when the source cannot be asked.
     * `lent.chorusRanges` are chorus ranges found elsewhere, for a fetch that marks the chorus itself.
     */
    fetch(song: SongResult, lent: { chorusRanges: ChorusRange[] }): Promise<LyricSourceLyrics | null>;
    /** What the source knows a song by, as text: two songs with one key are the same song there. */
    songKey(song: Pick<SongResult, 'id' | 'qqMid' | 'kgHash'>): string;
    /**
     * Set when a song's id alone is enough to fetch its lyrics: gives the id to fetch with, or
     * null when `songId` cannot be one of the source's. Without it, a song picked for the source
     * is looked for among the source's search results.
     */
    knownById?(songId: number | string): number | string | null;
    /** True when the chorus ranges it gives are kept, to be lent to a fetch that marks the chorus itself. */
    sharesChorusRanges?: boolean;
    /** True when its fetch has marked the chorus already, from the ranges lent to it or from its own text. */
    marksChorusOnFetch?: boolean;
    /**
     * Set when the source lists other names of its artists (lyrics@1.getArtistAliases): those of the artists of
     * `songs`, by artist id. Asked through matchAliases.ts only.
     */
    artistAliases?(songs: SongResult[]): Promise<Record<string, string[]>>;
}

/*
 * Where each built-in source stands in the order (Folium 2.0 plan §10, the remaining stages, step 2, as the source
 * registry does it): whether the table below registers it or its source mod does once the mod's client starts, a
 * built-in platform keeps its place, so the automatic pick's fallback order, the match windows' tabs and the
 * settings' choices do not change when a platform moves to a mod. Every other source comes after these, in the
 * order it registered.
 */
const BUILT_IN_ORDER: readonly string[] = ['netease', 'amll', 'qq', 'kugou', 'spotify', 'appleMusic'];

// The main layer: the entries the host and the source mods register. A fallback (below) never goes in here.
const sources: LyricSource[] = [];
const sourcesById = new Map<unknown, LyricSource>();
// When each id outside BUILT_IN_ORDER first registered, for its place after them.
const registeredAt = new Map<string, number>();
let registrationCount = 0;

const rankOf = (id: string): number => {
    const builtIn = BUILT_IN_ORDER.indexOf(id);
    if (builtIn >= 0) return builtIn;
    if (!registeredAt.has(id)) registeredAt.set(id, (registrationCount += 1));
    return BUILT_IN_ORDER.length + (registeredAt.get(id) ?? 0);
};
const ownAccessById = new Map<string, Partial<LyricSourceAccess>>();
let registryVersion = 0;
const registryListeners = new Set<() => void>();

/** Puts `source` where its rank says among `list`, which is in rank order. */
const insertByRank = (list: LyricSource[], source: LyricSource) => {
    const rank = rankOf(source.id);
    const before = list.findIndex(known => rankOf(known.id) > rank);
    if (before >= 0) list.splice(before, 0, source);
    else list.push(source);
};

/*
 * The fallback layer: the host's anonymous stand-in for a platform, under the platform's own id, asked only while
 * the platform's source mod cannot be (crossSource.ts says when). Kept apart from the main layer: an entry of the
 * same id there always hides the fallback's from the merged view, and the fallback's comes back where it stood once
 * that entry goes.
 */
const fallbacksById = new Map<string, { source: LyricSource; access: LyricSourceFallbackAccess }>();
// The merged view: the main layer's entries, and the fallback's for an id the main layer has not, in rank order. A
// fallback's entry is in it whether or not the fallback may be asked now (its policy): as a source mod's entry is while
// its source is not ready. Whether it takes part in a feature is crossSource.ts's to say, not the view's.
const merged: LyricSource[] = [];
const mergedById = new Map<unknown, LyricSource>();

const changed = () => {
    registryVersion += 1;
    registryListeners.forEach((listener) => {
        try {
            listener();
        } catch (error) {
            console.warn('[lyricSources] a listener failed', error);
        }
    });
};

const rebuildMerged = () => {
    const next = [...sources];
    fallbacksById.forEach(({ source }) => {
        if (!sourcesById.has(source.id)) insertByRank(next, source);
    });
    merged.splice(0, merged.length, ...next);
    mergedById.clear();
    next.forEach(source => mergedById.set(source.id, source));
    changed();
};

/**
 * Adds a lyric source at its place in the order (a built-in one where BUILT_IN_ORDER puts it, any other after
 * them, in the order it registered), or replaces the entry of the same id where it stands.
 * Returns the function that takes it out again.
 */
export const registerLyricSource = (entry: LyricSourceEntry): (() => void) => {
    const source: LyricSource = Object.freeze({ ...entry });
    const at = sources.findIndex(known => known.id === source.id);
    if (at >= 0) sources[at] = source;
    else insertByRank(sources, source);
    sourcesById.set(source.id, source);
    rebuildMerged();
    return () => {
        if (sourcesById.get(source.id) !== source) return;
        sources.splice(sources.indexOf(source), 1);
        sourcesById.delete(source.id);
        rebuildMerged();
    };
};

/** What a fallback gives besides a lyric source's access. */
export interface FallbackExtras {
    /** The chorus ranges of one of the platform's songs, in seconds; none where it has none. */
    getChorusRanges(songId: number | string): Promise<ChorusRange[]>;
    /** One of the platform's songs by its id, for its details and cover; null where there is none. */
    getSongDetail(songId: number | string): Promise<SongResult | null>;
}

/**
 * How a fallback is reached: a lyric source's access and the extras, but searched by the words and a limit only. A
 * fallback's answers are kept and shared (its gate, lyricFallback/gate.ts) by what it was asked, so its search cannot
 * depend on the song being matched (`target`): the host sorts the candidates for that song itself.
 */
export type LyricSourceFallbackAccess = Omit<LyricSourceAccess, 'search'> & FallbackExtras & {
    search(query: string, limit: number): Promise<SongResult[]>;
};

/**
 * Registers the fallback of the platform `entry.id`, or replaces the one of that id. Its entry is in the merged view
 * (LYRIC_SOURCES, getLyricSource) only while the main layer has no entry of that id. Returns the function that takes
 * it out again.
 */
export const registerLyricSourceFallback = (entry: LyricSourceEntry, access: LyricSourceFallbackAccess): (() => void) => {
    const fallback = { source: Object.freeze({ ...entry }) as LyricSource, access };
    fallbacksById.set(fallback.source.id, fallback);
    rebuildMerged();
    return () => {
        if (fallbacksById.get(fallback.source.id) !== fallback) return;
        fallbacksById.delete(fallback.source.id);
        rebuildMerged();
    };
};

/** The fallback entry of `id`, shown or hidden behind a main-layer entry; undefined where none is registered. */
export const getLyricSourceFallback = (id: string): LyricSource | undefined => fallbacksById.get(id)?.source;

/**
 * How urgent a call of a fallback is, for the policy's gate (`reach`) to order its calls by: 'foreground' (playback and
 * the match windows, the default), 'prefetch' (the next song's lyrics, ahead of time), 'background' (a batch fill).
 */
export type LyricSourceFallbackPriority = 'foreground' | 'prefetch' | 'background';

/** A fallback's access while the policy in force has no gate: every call refused, nothing sent; its key as registered. */
const refusedFallbackAccess = (id: string, access: LyricSourceFallbackAccess): LyricSourceFallbackAccess => {
    const refuse = () => Promise.reject(new Error(`[lyricSources] the fallback of ${id} has no gate in force: nothing is sent`));
    return { search: refuse, fetch: refuse, songKey: song => access.songKey(song), getChorusRanges: refuse, getSongDetail: refuse };
};

/**
 * How the fallback of `id` is reached, for a call of `priority`: through the policy in force's gate (`reach`), so that
 * every call of a fallback goes through it; refused, call by call, where the policy has none (the closed one before the
 * feature installs its own among them); undefined where none is registered.
 */
export const getLyricSourceFallbackAccess = (
    id: string,
    priority: LyricSourceFallbackPriority = 'foreground',
): LyricSourceFallbackAccess | undefined => {
    const access = fallbacksById.get(id)?.access;
    if (!access) return undefined;
    return fallbackPolicy.reach ? fallbackPolicy.reach(id, access, priority) : refusedFallbackAccess(id, access);
};

/** The registered fallbacks' entries, in rank order. */
export const listLyricSourceFallbacks = (): LyricSource[] => {
    const list: LyricSource[] = [];
    fallbacksById.forEach(({ source }) => insertByRank(list, source));
    return list;
};

/** Whether a fallback may be asked now: 'on'; 'off' (its switch, the build, the first-run question not answered yet); 'paused' for a while (its own breaker). */
export type LyricSourceFallbackAvailability = 'on' | 'off' | 'paused';

/** How one call of a source that a fallback stands by for ended: it answered (whatever it answered), or it threw. */
export type LyricSourceCallOutcome = { ok: true } | { ok: false; error: unknown };

/**
 * Whether each fallback may be asked now, and whether a source mod is paused by its breaker, so that its fallback stands
 * in for now. Installed by the fallback's feature. Until one is, and once it is taken out again, no fallback may be
 * asked (CLOSED_POLICY): nothing is sent before the feature has said it may be (the first-run question answered).
 */
export interface LyricSourceFallbackPolicy {
    availability(id: string): LyricSourceFallbackAvailability;
    sourcePaused?(id: string): boolean;
    /** The access a call of the fallback of `id` goes through (the feature's gate). Left out, every call is refused. */
    reach?(id: string, access: LyricSourceFallbackAccess, priority: LyricSourceFallbackPriority): LyricSourceFallbackAccess;
    /** Told how each call of the source of `id` ended while a fallback stands by for it (lyricMatchSources.ts), for its breaker. */
    noteSourceOutcome?(id: string, outcome: LyricSourceCallOutcome): void;
}

const CLOSED_POLICY: LyricSourceFallbackPolicy = { availability: () => 'off' };
let fallbackPolicy: LyricSourceFallbackPolicy = CLOSED_POLICY;

/** Puts `policy` in force; returns the function that takes it out again (unless another replaced it since). */
export const setLyricSourceFallbackPolicy = (policy: LyricSourceFallbackPolicy): (() => void) => {
    fallbackPolicy = policy;
    changed();
    return () => {
        if (fallbackPolicy !== policy) return;
        fallbackPolicy = CLOSED_POLICY;
        changed();
    };
};

/** The policy in force. */
export const getLyricSourceFallbackPolicy = (): LyricSourceFallbackPolicy => fallbackPolicy;

/** Tells the registry's readers that what the policy in force answers has changed (a switch, a breaker). */
export const noteLyricSourceFallbackPolicyChanged = (): void => changed();

/**
 * How a source is reached where it differs from searching and fetching through its platform's provider
 * (its own lyric service, ids it knows songs by). Registered from that platform's own folder; replaces an earlier one.
 */
export const registerLyricSourceAccess = (id: string, access: Partial<LyricSourceAccess>): void => {
    ownAccessById.set(id, access);
    changed();
};

/** Takes the access `registerLyricSourceAccess` gave `id` out again, unless another replaced it since (a source mod's, when it stops). */
export const unregisterLyricSourceAccess = (id: string, access: Partial<LyricSourceAccess>): void => {
    if (ownAccessById.get(id) !== access) return;
    ownAccessById.delete(id);
    changed();
};

/** The source's own access (registerLyricSourceAccess), if it registered one. */
export const getLyricSourceOwnAccess = (id: string): Partial<LyricSourceAccess> | undefined => ownAccessById.get(id);

/** Bumped by every registration and removal (entries of both layers, access) and by every change of the fallback policy. */
export const getLyricSourceRegistryVersion = (): number => registryVersion;

/** Calls `listener` whenever the version above is bumped; returns the function that stops it. */
export const subscribeLyricSourceRegistry = (listener: () => void): (() => void) => {
    registryListeners.add(listener);
    return () => {
        registryListeners.delete(listener);
    };
};

BUILT_IN_ENTRIES.forEach(entry => registerLyricSource(entry));

/** The registered sources, in order: the merged view of both layers. A live view: read it when needed. */
export const LYRIC_SOURCES: readonly LyricSource[] = merged;

/** The registered sources' ids, in order (both layers). */
export const getLyricSourceIds = (): LyricProviderSource[] => merged.map(source => source.id);

/** Whether `value` names a registered source (either layer). A stored id that is not registered is a missing entry, not an error. */
export const isLyricProviderSource = (value: unknown): value is LyricProviderSource => mergedById.has(value);

/** Whether `value` can be a source's id at all: a stored choice of one is kept, registered now or not. */
export const isLyricSourceId = (value: unknown): value is LyricProviderSource => (
    typeof value === 'string' && /^[A-Za-z][A-Za-z0-9_.-]{0,127}$/.test(value)
);

/**
 * The registered entry of `id` as the merged view has it (a fallback's where the main layer has none); undefined for a
 * missing one (its platform not there, a mod not loaded yet).
 */
export const getLyricSource = (id: LyricProviderSource): LyricSource | undefined => mergedById.get(id);

/** The main layer's entry of `id` (the host's or a source mod's), never a fallback's. */
export const getRegisteredLyricSource = (id: LyricProviderSource): LyricSource | undefined => sourcesById.get(id);

/**
 * The source that is the online platform `providerId`: the one whose lyrics a song of that
 * platform has as its own. None for a platform that is not a lyric source (Bodian, YouTube Music).
 */
export const getPlatformLyricSource = (
    providerId: string | null | undefined,
): (LyricSource & { id: PlatformLyricSource }) | undefined => {
    const source = mergedById.get(providerId);
    return source?.platform ? source : undefined;
};
