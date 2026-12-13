// shared/lyricRelay.d.mts
// The types of shared/lyricRelay.mjs, for the TypeScript that imports it: the relays (api-ts/, worker/) and
// vite.config.ts (for the platform list; its dev relay is dev/lyricRelay/devLyricProxyPlugin.mjs).
// shared/lyricProxyRelay.d.mts types the relay's unmarked use on top of these.

/** What a query parameter's value may be (shared/lyricFallbackHosts.mjs, `query`): every constraint given holds. */
export interface LyricFallbackQueryParam {
    values?: readonly string[];
    /** [min, max]; max left out: any. */
    int?: readonly number[];
    pattern?: RegExp;
    maxLength?: number;
    optional?: boolean;
}

/** What a JSON call parameter's value may be (shared/lyricProxyHosts.mjs, `bodyCalls[].param`): every constraint given holds. */
export interface LyricRelayCallParam {
    values?: readonly unknown[];
    /** [min, max], an integer. */
    int?: readonly number[];
    /** A string, within `maxLength` and matching `pattern` where given. */
    text?: boolean;
    pattern?: RegExp;
    maxLength?: number;
    /** An array of `min` to `max` items, each meeting `of`. */
    list?: { min: number; max: number; of: LyricRelayCallParam };
    optional?: boolean;
}

/** One endpoint of either table: an exact origin and paths, or (a cover) host patterns and path prefixes. */
export interface LyricRelayRule {
    platform: string;
    origin?: string;
    paths?: readonly string[];
    hosts?: readonly string[];
    schemes?: readonly string[];
    pathPrefixes?: readonly string[];
    methods: readonly string[];
    headers?: Readonly<Record<string, string>>;
    pass?: readonly string[];
    /** The query parameters it takes, by name; none listed (and no `anyQuery`): no query string. */
    query?: Readonly<Record<string, LyricFallbackQueryParam>>;
    /** Any query, written out again, at most this long. */
    anyQuery?: { maxLength: number };
    /** For a generic RPC entry: the calls its JSON body may hold, and where listed the parameters each takes. */
    bodyCalls?: ReadonlyArray<{ module: string; method: string; param?: Readonly<Record<string, LyricRelayCallParam>> }>;
    /** For a generic RPC entry: the keys of its `comm` that go on, and those that go on only as 0. */
    bodyComm?: { keys: readonly string[]; zero: readonly string[] };
    maxBodyCalls?: number;
    /** 'image': only a picture of the table's image types goes back. */
    answer?: 'image';
    maxResponseBytes?: number;
    /** The rule's own time limit, over the table's. */
    timeoutMs?: number;
    /** For a GET: the most redirects followed, each to an address the same rule lets through. */
    followRedirects?: number;
}

/** A rule of the fallback table: always an exact origin and paths. */
export interface LyricFallbackRule extends LyricRelayRule {
    origin: string;
    paths: readonly string[];
}

/** What a request may take and its answer may be, by table. */
export interface LyricRelayLimits {
    timeoutMs: number;
    maxRequestBytes: number;
    maxResponseBytes: number;
    imageTypes?: readonly string[];
}

export interface LyricRelayTable extends LyricRelayLimits {
    credentialHeaders: readonly string[];
    platforms: readonly string[];
    defaults: { desktop: readonly string[]; docker: readonly string[]; web: readonly string[] };
    rules: readonly LyricFallbackRule[];
}

export interface LyricRelayAnswer {
    status: number;
    relay: 'refused' | 'failed' | null;
    reason: string;
    retryAfter: string | null;
    /** A picture's type, for a rule that answers pictures; any other answer is plain text. */
    contentType?: string;
    body: Uint8Array<ArrayBuffer>;
}

export const LYRIC_RELAY_TABLE: LyricRelayTable;
export const LYRIC_FALLBACK_RELAY_USE: 'fallback';
export const RELAY_OUTCOME_HEADER: string;
export const LYRIC_FALLBACK_PLATFORMS: readonly string[];
export function parseLyricFallbackPlatforms(value: string | null | undefined, defaults: readonly string[]): string[];
export function lyricFallbackDefaultsFor(env: Record<string, string | undefined>): readonly string[];
export function lyricFallbackRelayPlatforms(env: Record<string, string | undefined>): string[];
export function lyricFallbackBody(
    rule: LyricRelayRule,
    bodyText: string | undefined,
): { ok: true; body: string | undefined } | { ok: false; reason: string };
export function lyricRelayOwnAnswer(relay: 'refused' | 'failed', status: number, reason: string): LyricRelayAnswer;
export function lyricRelayResponseHeaders(answer: LyricRelayAnswer): Record<string, string>;
export const LYRIC_RELAY_CORS_HEADERS: Readonly<Record<string, string>>;
export function lyricFallbackQuery(rule: LyricRelayRule, url: URL): { ok: true; search: string } | { ok: false; reason: string };
export function lyricFallbackTarget(
    targetUrl: string,
    method: string,
    platforms: readonly string[],
): { ok: true; rule: LyricFallbackRule; href: string } | { ok: false; reason: string };
export function findLyricFallbackRule(targetUrl: string, method: string, platforms: readonly string[]): LyricFallbackRule | null;
export function isLyricRelayCredentialHeader(name: string): boolean;
export function lyricFallbackUpstreamHeaders(
    rule: LyricRelayRule,
    readHeader: (name: string) => string | null | undefined,
    method: string,
): Record<string, string>;
export function relayLyricRequestByRule(rule: LyricRelayRule, href: string, request: {
    method: string;
    readHeader: (name: string) => string | null | undefined;
    body?: string | Uint8Array | null;
    fetchImpl: typeof fetch;
    limits: LyricRelayLimits;
    redirectTarget?: (location: string) => { ok: true; rule: LyricRelayRule; href: string } | { ok: false; reason: string };
}): Promise<LyricRelayAnswer>;
export function relayLyricFallbackRequest(request: {
    targetUrl: string;
    method?: string;
    readHeader: (name: string) => string | null | undefined;
    body?: string | Uint8Array | null;
    platforms: readonly string[];
    fetchImpl?: typeof fetch;
}): Promise<LyricRelayAnswer>;
