// shared/lyricRelay.d.mts
// The types of shared/lyricRelay.mjs, for the TypeScript relays that import it (api-ts/, worker/, vite.config.ts).

export interface LyricFallbackRule {
    platform: string;
    origin: string;
    paths: string[];
    methods: string[];
    headers?: Record<string, string>;
    pass?: string[];
}

export interface LyricRelayTable {
    timeoutMs: number;
    maxRequestBytes: number;
    maxResponseBytes: number;
    credentialHeaders: string[];
    platforms: string[];
    defaults: { desktop: string[]; docker: string[]; web: string[] };
    rules: LyricFallbackRule[];
}

export interface LyricFallbackRelayAnswer {
    status: number;
    relay: 'refused' | 'failed' | null;
    reason: string;
    contentType: string;
    retryAfter: string | null;
    body: Uint8Array<ArrayBuffer>;
}

export const LYRIC_RELAY_TABLE: LyricRelayTable;
export const LYRIC_FALLBACK_RELAY_USE: 'fallback';
export const RELAY_OUTCOME_HEADER: string;
export const LYRIC_FALLBACK_PLATFORMS: readonly string[];
export function parseLyricFallbackPlatforms(value: string | null | undefined, defaults: readonly string[]): string[];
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
