import type { LyricData, LyricPaintSettings, Theme, VisualizerMode } from '@/types';
import type { FoliumPlaybackSnapshot } from './folium/contract';
import type { VisualizerTuningBundle } from '@/components/visualizer/tuningRegistry';

// src/mods/types.ts
// Shared contracts between the mod system renderer surfaces and the Electron
// main-process loader. These mirrors are kept serialization-safe: everything
// crossing the IPC boundary must stay plain JSON-compatible data.

/**
 * 'skipped': the mod is enabled, but this run of the app was started without mods (the answer to
 * the safe-start question, or "reopen without mods"), so it was not run. Nothing is stored.
 */
export type ModStatus = 'loaded' | 'disabled' | 'error' | 'dependency-failed' | 'skipped';

/** What the main-process gate counted for one mod's Node entry (electron/modSystem/guard.cjs). */
export interface ModMainCallStats {
    /** Calls into the entry: its load, its activate, its rpc handlers, its disposers. */
    calls: number;
    /** Synchronous time spent in them, milliseconds. */
    totalMs: number;
    /** The longest single call, milliseconds. */
    longestMs: number;
    /** Calls that threw, or whose promise rejected. */
    failures: number;
}

export interface ModLabelMap {
    [key: string]: string | undefined;
    'zh-CN'?: string;
    'zh-TW'?: string;
    'en'?: string;
    'in'?: string;
    'vi'?: string;
}

/**
 * Official signature state (electron/modSystem/modSignature.cjs). A label only:
 * it never enables a mod or skips the enable confirmation.
 *   - verified: signed by a Folium key over exactly the files on disk;
 *   - beta:     the same, by a preview-channel key: security-reviewed only, may not work;
 *   - unsigned: no signature (an unreviewed third-party mod);
 *   - invalid:  a signature that does not check out (see `reason`);
 *   - builtin:  Folium 2.0, a built-in copy (resources/builtin-mods): it carries no signature and none is
 *               checked, since the installation vouches for it (plan §5.2).
 */
export type ModSignatureStatus = 'verified' | 'beta' | 'unsigned' | 'invalid' | 'builtin';

export type ModSignatureInvalidReason =
    | 'malformed'
    | 'unknown-key'
    | 'revoked-key'
    | 'mod-mismatch'
    | 'bad-signature'
    | 'unverifiable'
    | 'digest-mismatch'
    | 'revoked-mod';

export interface ModSignatureInfo {
    status: ModSignatureStatus;
    reason: ModSignatureInvalidReason | null;
    keyId: string | null;
    keyLabel: string | null;
    signedAt: string | null;
}

/**
 * Folium 2.0 (plan §5.1): where a mod's copy comes from. 'builtin': resources/builtin-mods (dist-mods/ in a
 * development build); 'override': a signed, newer copy in the user's folder running instead of a built-in one
 * (or a claim that replaces a carried built-in source); 'user': userData/mods; 'repo': the source tree's mods/
 * (development builds); 'resources': resources/mods.
 */
export type ModTier = 'builtin' | 'override' | 'user' | 'repo' | 'resources';

/** Folium 2.0 (plan §5.3): how a source is switched. */
export type ModSourceState = 'enabled' | 'matching' | 'disabled';

/** Folium 2.0: one source a source mod provides, as the main process resolved it (electron/modSystem/sourceOwnership.cjs). */
export interface ModSourceInfo {
    /** The id the host knows it by: a short id of a built-in source or `folium.<mod id>.<name>`. */
    id: string;
    /** Its id inside the mod's manifest. */
    localId: string;
    name: string | Record<string, string>;
    state: ModSourceState;
    /** A built-in source that a new install keeps for matching when it is not picked (`sources[].keepForMatching`). */
    keepForMatching: boolean;
    /** Takes over a source this installation does not carry (the compliance plan). */
    takeover: boolean;
    requires: string[];
    /** The short id its manifest claims (`sources[].claims.id`), held or not; null without a claim. Absent from an older main process. */
    claims?: string | null;
}

/** Folium 2.0: where a mod's Node entry stands (a source used only for matching starts it like an enabled one). */
export type ModMainState = 'none' | 'activating' | 'ready';

/** Folium 2.0: one row of the source states (folia-mods:source-states). A source the host registers itself has no mod. */
export interface ModSourceStateRow {
    sourceId: string;
    modId: string | null;
    tier: ModTier | 'host';
    state: ModSourceState;
    /** The name its mod's manifest gives it (`sources[].name`), for a list that shows it while it is not registered; null for the host's. Absent from an older main process. */
    name?: string | Record<string, string> | null;
    keepForMatching: boolean;
    /** What its manifest says where it is switched on (`sources[].enableNotice`: one text, or one per language). Absent from an older main process. */
    enableNotice?: string | Record<string, string> | null;
    takeover: boolean;
    /** Its manifest says it accepts a self-signed certificate from a server the user enters (`sources[].selfSignedUserServers`). Absent from an older main process. */
    selfSignedUserServers?: boolean;
    loaded: boolean;
    mainState: ModMainState;
}

/**
 * Folium 2.0: a source Folia no longer ships whose replacement is a third-party source mod (the trusted table's
 * `external` rows, electron/modSystem/builtinSources.cjs).
 */
export interface ModExternalSource {
    /** The replacement's entry id in Awesome-Folia (the mod market's GitHub Release install); null when the row names none. */
    awesome: string | null;
}

export interface ModSourceStatesPayload {
    /** Every known source's state (no record reads as enabled). */
    states: Record<string, ModSourceState>;
    sources: ModSourceStateRow[];
    /** Whether the start prompt's sources page is still owed, as of these states (left out by an older main process). */
    sourcesOnboarding?: boolean;
}

/** Folium 2.0: what "clear data" of a source removes (folia-mods:source-data). */
export interface ModSourceDataResult {
    ok: boolean;
    error?: string;
    sourceId?: string;
    modId?: string;
    storeKeys?: string[];
    partitions?: string[];
    userDataDirs?: string[];
    /** Folders under the media cache folder the platform kept its cache in before it was a mod. */
    cacheDirs?: string[];
    modData?: string;
    modCache?: string;
    /** localStorage key prefixes the window clears itself (`online_provider:<id>:`, `online_provider_<id>_`). */
    pageStorePrefixes?: string[];
}

/**
 * Folium 2.0: how much one source keeps on disk (folia-mods:source-usage), in bytes, for its row in "Settings →
 * Sources". Counted from what its "clear data" removes: `data` is its mod data folder, the userData folders and old
 * store keys its row or claims name, and its on-disk partitions less Chromium's caches; `cache` is its mod cache
 * folder, its old folders under the media cache folder and those caches. Not ok when a folder could not be read.
 * Not counted: the renderer's page store entries (the prefixes clear data hands back), which live in the page's own
 * storage. Per source, not per mod: the sources of a mod that declares several each count the shared mod folders.
 */
export interface ModSourceUsageResult {
    ok: boolean;
    error?: string;
    data?: number;
    cache?: number;
}

export interface ModClearSourceDataResult {
    ok: boolean;
    error?: string;
    failed?: string[];
    pageStorePrefixes?: string[];
}

export interface ModRuntimeInfo {
    id: string;
    name: string;
    version: string | null;
    author: string | null;
    description: string | null;
    permissions: string[];
    status: ModStatus;
    error: string | null;
    enabled: boolean;
    /**
     * The mod had been enabled, but its files changed since that confirmation,
     * so the loader revoked the approval. The user has to confirm the new code
     * before it runs again.
     */
    trustStale: boolean;
    signature: ModSignatureInfo;
    /**
     * Development build only: the mod lives in the repository's mods/ directory,
     * so once confirmed, editing its files keeps the approval instead of
     * revoking it (see isDevSourceMod in electron/modSystem/approval.cjs).
     */
    devSource: boolean;
    /** Opted-in experimental surfaces (manifest `experimental`). */
    experimental: string[];
    /** Origins `folium.ui.embed` may load (manifest `embedOrigins`). */
    embedOrigins: string[];
    /** The Folia versions this mod needs (manifest `folia`); null when it names none. */
    folia: string | null;
    hasMain: boolean;
    /** folia-mod:// URL of the client entry, versioned by content digest; null unless loaded. */
    clientUrl: string | null;
    /** Position in the main process's dependency-resolved load plan; null when not in the plan. */
    loadOrder?: number | null;
    /**
     * Folium 1.6 only (electron/modSystem/deprecated.cjs): what the mod's mod.json and main entry use that
     * Folium 2 removes, one line each, e.g. "api.storage.data: removed in Folium 2, use api.storage".
     */
    warnings?: string[];
    /** Folium 2.0 fields below; a list from an older main process has none of them. */
    folium?: 1 | 2;
    tier?: ModTier;
    /** 'source' for a `folium: 2` mod with `sources` (plan §5.2). */
    kind?: 'standard' | 'source';
    /** Where the client runs (manifest `contexts`); null for everywhere. */
    contexts?: Array<'main' | 'export'> | null;
    /** The folder of the mod's own locale files (manifest `locales`, Folium 2); null without one. */
    locales?: string | null;
    sources?: ModSourceInfo[];
    /** Every source of this source mod is disabled: nothing of it runs (plan §5.3). */
    sourcesOff?: boolean;
    mainState?: ModMainState;
    /** The other copy of the same id (a built-in one and one from the user's folder), and why it is not the one running. */
    alternate?: { tier: ModTier; version: string | null; dirPath: string | null; reason: string | null; signature?: ModSignatureInfo } | null;
    /** A built-in copy that a claiming override replaces: that mod's id. */
    shadowedBy?: string | null;
    /** Reasons that do not stop the mod, e.g. 'claim-signature-invalid'. */
    notes?: string[];
    /** Folium 2.1 (manifest `repository` / `bugs`): the mod's source repository and where to report problems. */
    repository?: string | null;
    bugs?: string | null;
    /** Its `folia` range ran out above, and the user let it load anyway (bound to these files). */
    rangeOverridden?: boolean;
    /** It sits in the user mods folder, so the panel can uninstall it (a list from an older main process has no such field). */
    uninstallable?: boolean;
}

/*
 * Result of a toggle. Enabling goes through a main-process confirmation dialog,
 * so it can fail for reasons the panel has to report ('enable-declined' when
 * the user cancelled, 'mod-content-unverifiable' when the tree cannot be
 * hashed) rather than silently doing nothing.
 */
export interface ModSetEnabledResult {
    ok: boolean;
    error?: string;
    mods: ModRuntimeInfo[];
}

// 'waiting': the export has not drawn a frame yet because the mod of its lyric style is still starting.
export type ModExportPhase = 'waiting' | 'rendering' | 'done' | 'error' | 'cancelled';

export interface ModExportProgress {
    modId: string;
    phase: ModExportPhase;
    frame: number;
    totalFrames: number;
    percent: number;
    message?: string;
    /** With 'waiting': the name of the mod whose start the export waits for. */
    waitingFor?: string;
}

export interface ModExportResult {
    ok: boolean;
    outputPath?: string;
    frameCount?: number;
    sizeBytes?: number;
    durationSec?: number;
    warnings?: string[];
    error?: string;
    cancelled?: boolean;
}

export interface ModLogEntry {
    modId: string;
    level: 'info' | 'warn' | 'error';
    message: string;
    details?: string;
}

/**
 * A main entry's `api.rpc.send(name, payload)` on its way to that mod's client in the main window.
 * `json` is the payload as JSON text, checked (serializable, at most 64 KB) in the main process.
 */
export interface ModRpcMessage {
    modId: string;
    name: string;
    json: string;
}

/**
 * Folium 1.7: a mod's `secret` settings value was saved or cleared (`folia-mods:secret-changed`). The key
 * only: a value never travels with the notice.
 */
export interface ModSecretChange {
    modId: string;
    key: string;
}

/**
 * Folium 1.7: what the settings form knows about a mod's `secret` values (`state` on
 * `folia-mods:secrets`). `persistent` is false when the system has no credential encryption and values
 * last for this run only; `stored` lists the keys that hold a value, never the values.
 */
export interface ModSecretsState {
    persistent: boolean;
    stored: string[];
}

export interface ModFfmpegStatus {
    available: boolean;
    path: string | null;
    version: string | null;
    candidates: string[];
}

export interface ModsListPayload {
    mods: ModRuntimeInfo[];
    ffmpeg: ModFfmpegStatus;
    directories: string[];
    /** This run of the app was started (or its window reopened) without mods. */
    startSkipped: boolean;
}

/**
 * A mod's disk usage in bytes, for the mods panel (`folia-mods:storage-usage`). `data` is all of
 * `mods-data/<id>` (the storage file and `paths.data`), `cache` is `mods-cache/<id>`; a missing
 * directory counts 0. Works for disabled mods too.
 */
export interface ModStorageUsageResult {
    ok: boolean;
    data?: number;
    cache?: number;
    /**
     * Only when true: `mods-cache/<id>` is a stray file or a dead link. It counts 0, but `paths.cache`
     * throws on every read until "clear cache" removes the entry.
     */
    cacheBroken?: boolean;
    error?: string;
}

/**
 * The mods panel's "clear cache" (`folia-mods:clear-cache`): `cleared` entries removed from the top of
 * `mods-cache/<id>`, which itself stays. `cache-clear-partial` when a running mod held some open.
 */
export interface ModClearCacheResult {
    ok: boolean;
    cleared?: number;
    error?: string;
}

/*
 * What the renderer pushes to the main process whenever the playing song, its
 * lyrics, the theme or the visualizer settings change. Two halves that never mix:
 *   - `public`: the Folium DTO main-side mods read via runtime.getPlaybackSnapshot;
 *   - `internal`: host-private render state the export service replays verbatim.
 */
export interface ModExportHostState {
    lyricData: LyricData | null;
    visualizerMode: VisualizerMode | null;
    visualizerTunings: VisualizerTuningBundle | null;
    theme: Theme | null;
    isDaylight?: boolean;
    lyricPaint?: LyricPaintSettings;
    /** `duration`: the song's length in seconds, 0 when unknown; the export window hands it to mod styles. */
    songMeta: { title: string; artist: string; duration: number };
    /** Folium parameter values by scope, so exports render with the user's settings and tunings. */
    foliumParams: Record<string, Record<string, unknown>>;
}

export interface ModRuntimeSnapshot {
    /** Epoch ms of the push; main extrapolates `public.position` from it while playing. */
    capturedAt: number;
    public: FoliumPlaybackSnapshot;
    internal: ModExportHostState;
}

// ---- The mod market (electron/modSystem/market.cjs): the catalog as the main process normalized it. ----

export interface ModMarketOwner {
    login: string;
    /** The owner's page (https), or null. */
    url: string | null;
}

export interface ModMarketEntry {
    id: string;
    name: string;
    version: string;
    author: string | null;
    description: string | null;
    origin: 'official' | 'community';
    channel: 'release' | 'beta';
    kind: 'standard' | 'source';
    category: string | null;
    tags: string[];
    permissions: string[];
    experimental: string[];
    embedOrigins: string[];
    depends: string[];
    folia: string | null;
    hasMain: boolean;
    owners: ModMarketOwner[];
    source: string | null;
    /** The source commit this catalog entry was signed for, when the market recorded one. */
    sourceCommit?: string | null;
    repository: string | null;
    bugs: string | null;
    readmeUrl: string | null;
    keyLabel: string | null;
    keyId: string | null;
    signedAt: string | null;
    addedAt: string | null;
    updatedAt: string | null;
    digest: string;
    download: { url: string; sha256: string; size: number | null };
    preview: { url: string; width: number | null; height: number | null } | null;
    /** The mod's page on the market site. */
    page: string;
    /** How its `folia` range reads on this Folia (the main process's classifyHostRange). */
    hostRange: ModHostRangeState;
    /** The community mods switch is off and keeps this one out. */
    communityBlocked: boolean;
}

export type ModHostRangeState = 'ok' | 'too-old' | 'expired' | 'invalid';

export type ModAwesomeKind = 'source' | 'plugin' | 'app' | 'tool' | 'other';

/*
 * The latest GitHub Release asset of an Awesome-Folia source mod (folium-compound's awesome-releases.json): the
 * market can download it from github.com and install it, unsigned, as `<id>` at `version`.
 */
export interface ModAwesomeDownload {
    url: string;
    sha256: string;
    size: number;
    version: string;
    tag: string;
    publishedAt: string | null;
    /** The release's page on GitHub, for installing by hand when the download does not get through. */
    releasePage: string;
}

/** An Awesome-Folia entry: a work kept elsewhere, offered as a link (and, for some source mods, as a GitHub release). */
export interface ModAwesomeEntry {
    id: string;
    name: string;
    kind: ModAwesomeKind;
    category: string | null;
    description: string | null;
    url: string;
    homepage: string | null;
    bugs: string | null;
    owners: ModMarketOwner[];
    tags: string[];
    addedAt: string | null;
    updatedAt: string | null;
    /** Its author's latest GitHub Release, when the entry offers in-app install. */
    download: ModAwesomeDownload | null;
    /** The community mods switch is off, and the release (unsigned) would not be let in. */
    communityBlocked?: boolean;
}

export interface ModMarketCategory {
    id: string;
    label: { 'zh-CN': string; en: string };
}

export interface ModMarketDelistedEntry {
    id: string;
    reason: string | null;
}

export interface ModMarketCatalog {
    version: number | null;
    commit: string | null;
    origin: string;
    categories: ModMarketCategory[];
    mods: ModMarketEntry[];
    awesome: ModAwesomeEntry[];
    /** Delisted market mods listed explicitly in catalog.json (always an array from the main process; absent from an older main process). */
    delisted?: ModMarketDelistedEntry[];
}

export type ModMarketCatalogResult =
    | { ok: true; catalog: ModMarketCatalog; fetchedAt: number | null; stale: boolean; error?: string; hostVersion?: string | null }
    | { ok: false; error: string };

export type ModMarketInstallPhase = 'download' | 'verify' | 'install' | 'done' | 'error';

export interface ModMarketProgress {
    id: string;
    phase: ModMarketInstallPhase;
    received?: number;
    total?: number | null;
    error?: string;
}
