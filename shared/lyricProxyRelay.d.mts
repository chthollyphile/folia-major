// shared/lyricProxyRelay.d.mts
// The types of shared/lyricProxyRelay.mjs, for the TypeScript relays that import it (api-ts/, worker/, vite.config.ts).
import type { LyricRelayAnswer, LyricRelayLimits, LyricRelayRule } from './lyricRelay.mjs';

export interface LyricProxyTable extends LyricRelayLimits {
    imageTypes: readonly string[];
    rules: readonly LyricRelayRule[];
}

export const LYRIC_PROXY_TABLE: LyricProxyTable;
export function lyricProxyTarget(
    targetUrl: string,
    method: string,
): { ok: true; rule: LyricRelayRule; href: string } | { ok: false; reason: string };
export function relayLyricProxyRequest(request: {
    targetUrl: string;
    method?: string;
    readHeader: (name: string) => string | null | undefined;
    body?: string | Uint8Array | null;
    fetchImpl?: typeof fetch;
}): Promise<LyricRelayAnswer>;
