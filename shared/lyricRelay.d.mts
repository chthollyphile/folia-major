// shared/lyricRelay.d.mts
// The types of shared/lyricRelay.mjs, for the TypeScript relays that import it (api-ts/, worker/, vite.config.ts).

/** What a query parameter's value may be (shared/lyricFallbackHosts.mjs, `query`): every constraint given holds. */
export interface LyricFallbackQueryParam {
    values?: readonly string[];
    /** [min, max]; max left out: any. */
    int?: readonly number[];
    pattern?: RegExp;
    maxLength?: number;
    optional?: boolean;
}

export interface LyricFallbackRule {
    platform: string;
    origin: string;
    paths: readonly string[];
    methods: readonly string[];
    headers?: Readonly<Record<string, string>>;
    pass?: readonly string[];
    /** The query parameters it takes, by name; none listed: no query string. */
    query?: Readonly<Record<string, LyricFallbackQueryParam>>;
    /** For a generic RPC entry: the calls its JSON body may hold. */
    bodyCalls?: ReadonlyArray<{ module: string; method: string }>;
    /** For a generic RPC entry: the keys of its `comm` that go on, and those that go on only as 0. */
    bodyComm?: { keys: readonly string[]; zero: readonly string[] };
}

export interface LyricRelayTable {
    timeoutMs: number;
    maxRequestBytes: number;
    maxResponseBytes: number;
    credentialHeaders: readonly string[];
    platforms: readonly string[];
    defaults: { desktop: readonly string[]; docker: readonly string[]; web: readonly string[] };
    rules: readonly LyricFallbackRule[];
}

export interface LyricFallbackRelayAnswer {
    status: number;
    relay: 'refused' | 'failed' | null;
    reason: string;
    retryAfter: string | null;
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
    rule: LyricFallbackRule,
    bodyText: string | undefined,
): { ok: true; body: string | undefined } | { ok: false; reason: string };
export function lyricFallbackRelayOwnAnswer(relay: 'refused' | 'failed', status: number, reason: string): LyricFallbackRelayAnswer;
export function lyricFallbackResponseHeaders(answer: LyricFallbackRelayAnswer): Record<string, string>;
export function lyricFallbackQuery(rule: LyricFallbackRule, url: URL): { ok: true; search: string } | { ok: false; reason: string };
export function lyricFallbackTarget(
    targetUrl: string,
    method: string,
    platforms: readonly string[],
): { ok: true; rule: LyricFallbackRule; href: string } | { ok: false; reason: string };
export function findLyricFallbackRule(targetUrl: string, method: string, platforms: readonly string[]): LyricFallbackRule | null;
export function isLyricRelayCredentialHeader(name: string): boolean;
export function lyricFallbackUpstreamHeaders(
    rule: LyricFallbackRule,
    readHeader: (name: string) => string | null | undefined,
    method: string,
): Record<string, string>;
export function relayLyricFallbackRequest(request: {
    targetUrl: string;
    method?: string;
    readHeader: (name: string) => string | null | undefined;
    body?: string | Uint8Array | null;
    platforms: readonly string[];
    fetchImpl?: typeof fetch;
}): Promise<LyricFallbackRelayAnswer>;
