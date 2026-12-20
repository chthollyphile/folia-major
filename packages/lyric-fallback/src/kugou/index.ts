import { FallbackError, type FallbackEnv, type FallbackPlatform, type FallbackSong } from '../types';
import { fetchKugouChorus, fetchKugouLyrics } from './lyrics';
import { answerCodeOf, backupSearchRequest, fieldsOf, notAnswered, readAnswer, signedSearchRequest } from './requests';
import { kugouHashOfId, toKugouSongs } from './songs';

// packages/lyric-fallback/src/kugou/index.ts
// KuGou's anonymous fallback (requests.ts has the requests).
// - search: the signed search, by the title part of a "title - artist" query and at most 100 a page, as the KuGou source
//   asks it. Where its answer is not one (a changed signature, a broken answer), the unsigned backup search once; KuGou's
//   risk control is not asked around.
// - lyrics: the lyric search, then the download (lyrics.ts), with the climax as the chorus.
// - detail: none. KuGou has no anonymous song lookup by hash among the addresses the relay lets through (the source asks
//   its own API for one); the search's songs carry their details already.
// - chorus: KuGou's climax data, lent to a source asked after it (`sharesChorusRanges`).
// Neither has a way to fetch by id alone (knownById): the source gives no lyrics@1.songIdOf.

const SEARCH_MAX_PAGE_SIZE = 100;
// The KuGou source's main entry cuts a keyword at this length.
const SEARCH_MAX_KEYWORD_LENGTH = 200;

/** The title part of a "title - artist" query, which KuGou's search reads best (the KuGou source asks so too). */
const keywordOf = (query: string): string => {
    const trimmed = query.trim();
    return (trimmed.split(/\s+-\s+/u)[0]?.trim() || trimmed).slice(0, SEARCH_MAX_KEYWORD_LENGTH);
};

const itemsOf = (answer: Record<string, unknown>, key: 'lists' | 'info'): unknown[] | null => {
    const items = fieldsOf(answer.data)?.[key];
    return Array.isArray(items) ? items : null;
};

// The signed search's songs, read as the KuGou source reads its answer (kugouTransport.ts readAnonymousSearch): its
// error_code 0, 200 or none, whatever its status says.
const signedSongsOf = (answer: Record<string, unknown>): unknown[] | null => {
    const code = answerCodeOf(answer);
    return code === undefined || code === 0 || code === 200 ? itemsOf(answer, 'lists') : null;
};

// The backup search's songs: its status 1 and errcode 0, as it answers a search it read.
const backupSongsOf = (answer: Record<string, unknown>): unknown[] | null => (
    answer.status === 1 && answerCodeOf(answer) === 0 ? itemsOf(answer, 'info') : null
);

const search = async (env: FallbackEnv, query: string, limit: number): Promise<FallbackSong[]> => {
    const keyword = keywordOf(query);
    if (!keyword) return [];
    const pagesize = Math.max(1, Math.min(Math.floor(limit), SEARCH_MAX_PAGE_SIZE));
    let signed: unknown[] | null = null;
    try {
        signed = signedSongsOf(readAnswer(await env.request(signedSearchRequest(keyword, 1, pagesize)), 'search'));
    } catch (error) {
        // Only an answer that is not one goes on to the backup: risk control, or KuGou not reached, is thrown as it is.
        if (!(error instanceof FallbackError && error.kind === 'invalid-response')) throw error;
    }
    if (signed) return toKugouSongs(signed);
    const answer = readAnswer(await env.request(backupSearchRequest(keyword, 1, pagesize)), 'backup search');
    const backup = backupSongsOf(answer);
    if (!backup) throw notAnswered('backup search', answer);
    return toKugouSongs(backup).slice(0, pagesize);
};

/** The platform's fallback, by the name every `src/<id>/index.ts` gives it (the build's platform list imports it). */
export const createFallback = (env: FallbackEnv): FallbackPlatform => ({
    id: 'kugou',
    search: (query, limit) => search(env, query, limit),
    lyrics: song => fetchKugouLyrics(env, song),
    detail: async () => null,
    chorus: async (id) => {
        const hash = kugouHashOfId(id);
        return hash ? fetchKugouChorus(env, hash) : [];
    },
    sharesChorusRanges: true,
});
