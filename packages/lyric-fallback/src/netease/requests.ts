import { FallbackError, type FallbackRequest, type FallbackResponse } from '../types';

// packages/lyric-fallback/src/netease/requests.ts
// NetEase Cloud Music's requests as the anonymous fallback makes them, and how an answer is read. Four plain-text
// endpoints of NetEase's own web API (/api/*), each one exact path of the relay's table (shared/lyricFallbackHosts.mjs),
// which sets their fixed headers itself (a browser's User-Agent and NetEase's Referer): the requests here carry none.
// No weapi / eapi (NetEase's encrypted APIs are not re-implemented here), no cookie, no device id, no csrf token.
// - search: cloudsearch/pc, songs (type 1). /api/search/get/web answers an anonymous client with its `result` as hex
//   ciphertext, so it is not used; an answer of that kind from this one is read as no answer (`invalid-response`).
// - lyrics: song/lyric/v1 with every track asked for (-1): `lrc`, `tlyric` (translation), `romalrc` (romanization),
//   and with `yv=1` the word-timed `yrc` (`ytlrc` / `yromalrc` beside it) where NetEase has one for the song. The probe
//   (test/manual/lyricFallbackProbe.mjs, 2026-12-13) got no `yrc` anonymously (song 186016), so
//   the fallback's NetEase lyrics are line-timed in practice; `yv=1` stays, in case NetEase answers it again.
// - detail: song/detail/ by a JSON list of ids (the trailing slash is the endpoint's own).
// - chorus: song/chorus by a JSON list of ids, in milliseconds.

const ORIGIN = 'https://music.163.com';
const SEARCH_URL = `${ORIGIN}/api/cloudsearch/pc`;
const LYRIC_URL = `${ORIGIN}/api/song/lyric/v1`;
const DETAIL_URL = `${ORIGIN}/api/song/detail/`;
const CHORUS_URL = `${ORIGIN}/api/song/chorus`;

export type Fields = Record<string, unknown>;

export const fieldsOf = (value: unknown): Fields | undefined => (
    value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Fields : undefined
);

const withQuery = (base: string, params: Record<string, string | number>): string => {
    const url = new URL(base);
    Object.entries(params).forEach(([key, value]) => { url.searchParams.set(key, String(value)); });
    return url.toString();
};

/** The song search for `query`, its first `limit` songs. */
export const searchRequest = (query: string, limit: number): FallbackRequest => ({
    url: withQuery(SEARCH_URL, { s: query, type: 1, limit, offset: 0 }),
    method: 'GET',
});

/** The lyrics of the song of `id`, every track. */
export const lyricRequest = (id: string): FallbackRequest => ({
    url: withQuery(LYRIC_URL, { id, lv: -1, kv: -1, tv: -1, rv: -1, yv: 1 }),
    method: 'GET',
});

/** The details of the song of `id`. */
export const detailRequest = (id: string): FallbackRequest => ({
    url: withQuery(DETAIL_URL, { ids: `[${id}]` }),
    method: 'GET',
});

/** The chorus ranges of the song of `id`. */
export const chorusRequest = (id: string): FallbackRequest => ({
    url: withQuery(CHORUS_URL, { ids: `[${id}]` }),
    method: 'GET',
});

// NetEase's answers to a client it limits or wants to verify: -460 ("Cheating", its anti-abuse refusal), -462 (a
// verification it asks for), 405 (asked too often) and 429. Its risk control, so the fallback pauses rather than asking
// again at once. NetEase sends them as the answer's `code`, the HTTP status 200 or not.
const RISK_CODES: ReadonlySet<number> = new Set([-460, -462, 405, 429]);

/** NetEase's own code of an answer, where it gave one. */
export const answerCodeOf = (answer: Fields): number | undefined => {
    const code = Number(answer.code);
    return answer.code !== undefined && answer.code !== null && Number.isFinite(code) ? code : undefined;
};

/**
 * NetEase's answer as JSON fields, its code 200. Throws a FallbackError for an answer that is not JSON or has another
 * code ('invalid-response'), or that is NetEase's risk control ('rate-limited'); whether it holds what was asked for is
 * the caller's to read.
 */
export const readAnswer = (response: FallbackResponse, what: string): Fields => {
    let answer: Fields | undefined;
    try {
        answer = fieldsOf(JSON.parse(response.text));
    } catch {
        answer = undefined;
    }
    if (!answer) throw new FallbackError('invalid-response', `NetEase ${what}: the answer is not JSON`);
    const code = answerCodeOf(answer);
    if (code !== undefined && RISK_CODES.has(code)) {
        throw new FallbackError('rate-limited', `NetEase ${what}: refused by risk control (code ${code})`, code);
    }
    if (code !== 200) throw new FallbackError('invalid-response', `NetEase ${what}: code ${String(code ?? 'missing')}`, code);
    return answer;
};
