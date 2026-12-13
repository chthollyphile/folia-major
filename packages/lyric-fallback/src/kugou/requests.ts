import { FallbackError, type FallbackRequest, type FallbackResponse } from '../types';
import { md5 } from './md5';

// packages/lyric-fallback/src/kugou/requests.ts
// KuGou's requests as the anonymous fallback makes them, and how an answer is read. Each address is one rule of the
// relay's table (shared/lyricFallbackHosts.mjs); what is sent has to fit it, or the relay refuses it.
// - The signed search is this fallback's own copy of the KuGou source's anonymous search (sources/kugou/core/
//   kugouRequests.ts buildKugouAnonymousSearch): the Android client's search, signed with MD5 over its sorted parameters.
//   Not shared with the source: the source signs in and changes its client, this never does. Its headers are the
//   source's; the relay lets the signature's ones pass (they cover the request) and sets the client's name and the
//   router itself.
// - The backup search (mobilecdn) is unsigned and answers over http only.
// - A lyric is two requests: the lyric search by the song's hash for a candidate (its id and access key), then the
//   download of that candidate's KRC.
// - The chorus is KuGou's climax data of the song's hash, in milliseconds.

const SEARCH_URL = 'http://complexsearch.kugou.com/v2/search/song';
const SEARCH_SALT = 'LnT6xpN3khm36zse0QzvmgTZ3waWdRSA';
const BACKUP_SEARCH_URL = 'http://mobilecdn.kugou.com/api/v3/search/song';
const LYRIC_SEARCH_URL = 'https://krcs.kugou.com/search';
const LYRIC_DOWNLOAD_URL = 'https://lyrics.kugou.com/download';
const CLIMAX_URL = 'https://expendablekmr.kugou.com/v1/audio_climax/audio';

export type Fields = Record<string, unknown>;

export const fieldsOf = (value: unknown): Fields | undefined => (
    value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Fields : undefined
);

const withQuery = (base: string, params: Record<string, string | number>): string => {
    const url = new URL(base);
    Object.entries(params).forEach(([key, value]) => { url.searchParams.set(key, String(value)); });
    return url.toString();
};

/** The signed search for `keyword`, page `page` of `pagesize`; `now` makes its client time and `mid`. */
export const signedSearchRequest = (keyword: string, page: number, pagesize: number, now: number = Date.now()): FallbackRequest => {
    const mid = md5(String(now));
    const params: Record<string, string | number> = {
        sorttype: '0',
        keyword,
        pagesize,
        page,
        userid: '0',
        appid: '3116',
        token: '',
        clienttime: Math.floor(now / 1000),
        iscorrection: '1',
        uuid: '-',
        mid,
        dfid: '-',
        clientver: '11070',
        platform: 'AndroidFilter',
    };
    const signed = Object.keys(params).sort().map(key => `${key}=${params[key]}`).join('');
    params.signature = md5(`${SEARCH_SALT}${signed}${SEARCH_SALT}`);
    return {
        url: withQuery(SEARCH_URL, params),
        method: 'GET',
        headers: {
            'User-Agent': 'Android14-1070-11070-201-0-SearchSong-wifi',
            'KG-Rec': '1',
            'KG-RC': '1',
            'KG-CLIENTTIMEMS': String(now),
            mid,
            'x-router': 'complexsearch.kugou.com',
        },
    };
};

/** The unsigned backup search. */
export const backupSearchRequest = (keyword: string, page: number, pagesize: number): FallbackRequest => ({
    url: withQuery(BACKUP_SEARCH_URL, { format: 'json', keyword, page, pagesize, showtype: 1 }),
    method: 'GET',
});

// A catalogue id as the relay's table takes it: KuGou's are numbers. Another is left out rather than refused.
const CATALOGUE_ID = /^\d{1,20}$/;
// A lyric candidate's access key as the relay's table takes it.
const ACCESS_KEY = /^[0-9A-Za-z]{1,64}$/;

/**
 * Whether a lyric search's candidate can be downloaded through the relay: its id a number and its access key letters
 * and digits, the formats of the relay's table. Another would be refused on every try.
 */
export const isDownloadableCandidate = (id: string, accessKey: string): boolean => CATALOGUE_ID.test(id) && ACCESS_KEY.test(accessKey);

/**
 * The lyric search for the song of `hash`: its best candidate only (`man: 'no'`), narrowed by the song's length and its
 * catalogue id where known, as the KuGou source asks it.
 */
export const lyricSearchRequest = (hash: string, durationMs?: number, albumAudioId?: string): FallbackRequest => ({
    url: withQuery(LYRIC_SEARCH_URL, {
        ver: 1,
        man: 'no',
        client: 'mobi',
        hash,
        ...(durationMs !== undefined && Number.isFinite(durationMs) && durationMs >= 1 ? { duration: Math.round(durationMs) } : {}),
        ...(albumAudioId && CATALOGUE_ID.test(albumAudioId) ? { album_audio_id: albumAudioId } : {}),
    }),
    method: 'GET',
});

/** The download of a lyric search's candidate, as KRC. */
export const lyricDownloadRequest = (id: string, accessKey: string): FallbackRequest => ({
    url: withQuery(LYRIC_DOWNLOAD_URL, { ver: 1, client: 'pc', id, accesskey: accessKey, fmt: 'krc', charset: 'utf8' }),
    method: 'GET',
});

/** The climax (chorus) data of the song of `hash`. */
export const climaxRequest = (hash: string): FallbackRequest => ({
    url: withQuery(CLIMAX_URL, { data: JSON.stringify([{ hash }]) }),
    method: 'GET',
});

/** KuGou's own code of an answer: `errcode` or `error_code`, whichever it gave. */
export const answerCodeOf = (answer: Fields): number | undefined => {
    const code = Number(answer.errcode ?? answer.error_code);
    return Number.isFinite(code) ? code : undefined;
};

// KuGou's answer to a client it wants to verify (a captcha) before it answers again: its risk control, so the fallback
// pauses rather than asking again at once (the KuGou source reads it the same way, kugouTransport.ts).
const VERIFY_CODE = 20028;
const VERIFY_TEXT = '本次请求需要验证';

const isRiskControl = (answer: Fields): boolean => {
    if (answerCodeOf(answer) === VERIFY_CODE) return true;
    return [answer.error_msg, answer.errmsg, answer.error, answer.msg].some(text => typeof text === 'string' && text.includes(VERIFY_TEXT));
};

/**
 * KuGou's answer as JSON fields. Throws a FallbackError for an answer that is not JSON ('invalid-response') or that is
 * KuGou's risk control ('rate-limited'); whether the answer is the one asked for is the caller's to read.
 */
export const readAnswer = (response: FallbackResponse, what: string): Fields => {
    let answer: Fields | undefined;
    try {
        answer = fieldsOf(JSON.parse(response.text));
    } catch {
        answer = undefined;
    }
    if (!answer) throw new FallbackError('invalid-response', `KuGou ${what}: the answer is not JSON`);
    if (isRiskControl(answer)) {
        throw new FallbackError('rate-limited', `KuGou ${what}: refused by risk control (code ${String(answerCodeOf(answer) ?? 'none')})`, answerCodeOf(answer));
    }
    return answer;
};

/** An answer that is not the one asked for, as the error a call throws. */
export const notAnswered = (what: string, answer: Fields): FallbackError => (
    new FallbackError('invalid-response', `KuGou ${what}: status ${String(answer.status ?? 'missing')}, code ${String(answerCodeOf(answer) ?? 'missing')}`, answerCodeOf(answer))
);
