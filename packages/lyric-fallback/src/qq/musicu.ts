import { FallbackError, type FallbackEnv } from '../types';

// packages/lyric-fallback/src/qq/musicu.ts
// One call to QQ Music's musicu entry as the anonymous lite client. The request is this fallback's own copy of what the
// QQ source sends anonymously (sources/qq/core/qqLyricProvider.ts requestQQ), not shared with it: the source signs in and
// changes its client, this never does. The relay lets musicu through for three calls only (search, lyric, song detail)
// and keeps only the lite client's `comm` keys, its ids only as 0 (shared/lyricFallbackHosts.mjs): what is sent here
// has to fit that, or the relay refuses it.

const MUSICU_URL = 'https://u.y.qq.com/cgi-bin/musicu.fcg';

// The lite client's description with no account (uid / udid 0); the relay drops any other key.
const LITE_CLIENT = Object.freeze({
    ct: 11,
    cv: '1003006',
    v: '1003006',
    os_ver: '15',
    phonetype: '24122RKC7C',
    rom: 'Redmi/miro/miro:15/AE3A.240806.005/OS2.0.102.0.VOMCNXM:user/release-keys',
    tmeAppID: 'qqmusiclight',
    nettype: 'NETWORK_WIFI',
    udid: '0',
    uid: '0',
});

/** The calls this fallback makes, the three the relay lets through. */
export type MusicuCall =
    | { module: 'music.search.SearchCgiService'; method: 'DoSearchForQQMusicLite' }
    | { module: 'music.musichallSong.PlayLyricInfo'; method: 'GetPlayLyricInfo' }
    | { module: 'music.pf_song_detail_svr'; method: 'get_song_detail_yqq' };

// QQ's answer to an anonymous client it has marked (seen most on the lite search, at times for a while on end): its
// risk control, so the fallback pauses rather than asking again at once.
const RISK_CODES: ReadonlySet<number> = new Set([2001]);

export type Fields = Record<string, unknown>;

export const fieldsOf = (value: unknown): Fields | undefined => (
    value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Fields : undefined
);

/** The call's own code (0, or one the caller accepts) and its data. */
export interface MusicuAnswer {
    code: number;
    data: Fields | undefined;
}

const refusal = (what: string, code: unknown): FallbackError => {
    const number = typeof code === 'number' ? code : undefined;
    return number !== undefined && RISK_CODES.has(number)
        ? new FallbackError('rate-limited', `QQ ${what}: refused by risk control (code ${number})`, number)
        : new FallbackError('invalid-response', `QQ ${what}: code ${String(code ?? 'missing')}`, number);
};

/**
 * Makes one call. Throws a FallbackError where QQ refuses it (rate-limited for a risk code) or answers something that is
 * not musicu's; answers the call's code and data where its code is 0 or one of `accept` (a code that answers "none").
 */
export const callMusicu = async (
    env: FallbackEnv,
    call: MusicuCall,
    param: Fields,
    accept: readonly number[] = [],
): Promise<MusicuAnswer> => {
    const response = await env.request({
        url: MUSICU_URL,
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ comm: LITE_CLIENT, request: { ...call, param } }),
    });
    let body: Fields | undefined;
    try {
        body = fieldsOf(JSON.parse(response.text));
    } catch {
        body = undefined;
    }
    if (!body) throw new FallbackError('invalid-response', `QQ ${call.method}: the answer is not musicu's`);
    // The whole answer's refusal first: a risk code there comes with no call's answer at all.
    if (typeof body.code === 'number' && body.code !== 0) throw refusal(call.method, body.code);
    const request = fieldsOf(body.request);
    if (body.code !== 0 || !request) throw new FallbackError('invalid-response', `QQ ${call.method}: the answer is not musicu's`);
    const code = request.code;
    if (code !== 0 && !(typeof code === 'number' && accept.includes(code))) throw refusal(call.method, code);
    return { code: code as number, data: fieldsOf(request.data) };
};
