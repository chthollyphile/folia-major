import { krcDecrypt } from '@folia/folium-source-kit';
import { FallbackError, type FallbackChorusRange, type FallbackEnv, type FallbackLyrics, type FallbackSong } from '../types';
import {
    answerCodeOf,
    climaxRequest,
    fieldsOf,
    isDownloadableCandidate,
    lyricDownloadRequest,
    lyricSearchRequest,
    notAnswered,
    readAnswer,
} from './requests';
import { kugouHashOf } from './songs';

// packages/lyric-fallback/src/kugou/lyrics.ts
// A song's KuGou lyrics and chorus. The lyric is the lyric search's best candidate for the song's hash, downloaded as
// KRC (encrypted unless the answer says it is plain text; the kit's krcDecrypt opens it). It goes back raw, as the KuGou
// source hands it: one KRC track as both the line-timed and the word-timed one, which the host parses (its translation
// and romanization are in the text's [language:] tag, read by the host's KRC parser). Its chorus comes with it where
// the text has timed lines, from KuGou's climax data, as the source's does; the source asks the climax after the
// download, this asks it beside the download so that the call stays within the gate's time limit (fetchKugouLyrics).
// The platform lends the chorus to a source asked after it (index.ts `sharesChorusRanges`).

// A KRC line with its timing ([start,duration]); a text without one has tags only.
const KRC_TIMED_LINE = /^\s*\[\d+,\d+\]/mu;
// An LRC line, for a lyric KuGou gives as plain text.
const LRC_TIMED_LINE = /^\s*\[\d{1,3}:\d{1,2}(?:[.:]\d{1,3})?\]/mu;

const text = (value: unknown): string => (typeof value === 'string' || typeof value === 'number' ? String(value).trim() : '');

const bytesOf = (base64: string): Uint8Array => {
    const binary = atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
    return bytes;
};

/** The chorus ranges of the song of `hash`, in seconds; none where KuGou has no climax for it. */
export const fetchKugouChorus = async (env: FallbackEnv, hash: string): Promise<FallbackChorusRange[]> => {
    const answer = readAnswer(await env.request(climaxRequest(hash)), 'climax');
    if (answer.status !== 1 || answerCodeOf(answer) !== 0 || !Array.isArray(answer.data)) throw notAnswered('climax', answer);
    // A hash KuGou has no climax for answers one empty entry.
    return answer.data
        .map((value: unknown) => {
            const range = fieldsOf(value);
            return { startTime: Number(range?.start_time) / 1000, endTime: Number(range?.end_time) / 1000 };
        })
        .filter(range => Number.isFinite(range.startTime) && Number.isFinite(range.endTime) && range.endTime > range.startTime);
};

/**
 * The lyric search's best candidate for the song: its id and access key, or null where KuGou has none, or one the relay
 * would not let the download of through (isDownloadableCandidate): asking it would be refused every time.
 */
const candidateOf = async (env: FallbackEnv, song: FallbackSong, hash: string): Promise<{ id: string; accessKey: string } | null> => {
    const albumAudioId = text(song.data?.albumAudioId ?? song.data?.mixSongId ?? song.data?.catalogLookupId);
    const answer = readAnswer(await env.request(lyricSearchRequest(hash, song.durationMs, albumAudioId || undefined)), 'lyric search');
    if (answer.status !== 200 || !Array.isArray(answer.candidates)) throw notAnswered('lyric search', answer);
    const candidate = fieldsOf(answer.candidates[0]);
    const id = text(candidate?.id);
    const accessKey = text(candidate?.accesskey);
    return isDownloadableCandidate(id, accessKey) ? { id, accessKey } : null;
};

/** The candidate's lyric text, or null where the download has none. */
const download = async (env: FallbackEnv, id: string, accessKey: string): Promise<string | null> => {
    const answer = readAnswer(await env.request(lyricDownloadRequest(id, accessKey)), 'lyric download');
    if (answer.status !== 200 || answerCodeOf(answer) !== 0) throw notAnswered('lyric download', answer);
    const content = typeof answer.content === 'string' ? answer.content.trim() : '';
    if (!content) return null;
    try {
        const bytes = bytesOf(content);
        // contenttype 0 is encrypted KRC; any other is the lyric's own text (KuGouMusicApi reads it the same way).
        return Number(answer.contenttype) === 0 ? await krcDecrypt(bytes) : new TextDecoder('utf-8').decode(bytes);
    } catch (error) {
        throw new FallbackError('invalid-response', `KuGou lyric download: the lyric did not decode (${error instanceof Error ? error.message : String(error)})`);
    }
};

// How long a lyric in hand waits for its chorus. The climax is asked beside the download, so this is only the time it
// may take past the download's answer; a chorus later than that is left out (the gate's time limit for the whole call
// is 5 s, and the lyric search and the download come first).
const CHORUS_GRACE_MS = 1_500;

type ChorusOutcome = { ranges: FallbackChorusRange[] } | { error: unknown } | { late: true };

/** `chorus`'s outcome, or late once `ms` have passed. */
const withinGrace = (chorus: Promise<ChorusOutcome>, ms: number): Promise<ChorusOutcome> => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<ChorusOutcome>((resolve) => { timer = setTimeout(() => resolve({ late: true }), ms); });
    return Promise.race([chorus, late]).finally(() => clearTimeout(timer));
};

/**
 * The lyrics of `song`; null where KuGou has none, or the song has no hash to ask by. A pure-music notice is answered as
 * one (env.isPureMusicText). The chorus is asked as soon as there is a candidate, beside the download; once the lyric
 * is in hand it waits for the chorus CHORUS_GRACE_MS at most, and goes without it where the chorus is later, or failed.
 * A lyric with no timed line (pure music, tags, LRC) goes without it whatever came of it.
 */
export const fetchKugouLyrics = async (env: FallbackEnv, song: FallbackSong): Promise<FallbackLyrics | null> => {
    const hash = kugouHashOf(song);
    if (!hash) return null;
    const candidate = await candidateOf(env, song, hash);
    if (!candidate) return null;
    const lyricAnswer = download(env, candidate.id, candidate.accessKey);
    // Settled into an outcome at once: a chorus the lyric does not wait for never rejects unheard.
    const chorus: Promise<ChorusOutcome> = fetchKugouChorus(env, hash).then(ranges => ({ ranges }), (error: unknown) => ({ error }));
    const lyric = await lyricAnswer;
    if (!lyric) return null;
    const krc = { format: 'krc' as const, text: lyric };
    if (env.isPureMusicText?.(lyric)) return { main: krc, wordByWord: krc, isPureMusic: true };
    if (!KRC_TIMED_LINE.test(lyric)) return LRC_TIMED_LINE.test(lyric) ? { main: { format: 'lrc', text: lyric } } : null;
    const outcome = await withinGrace(chorus, CHORUS_GRACE_MS);
    // A failure of the climax, its risk control too, is only logged: the lyric is in hand, and failing the call for it
    // would throw the lyric away. KuGou's risk control on the lyric search or the download still fails the call, which
    // is what the fallback's breaker reads.
    if ('error' in outcome) console.warn('[LyricFallback] kugou: the lyric goes without its chorus, the climax was not had', outcome.error);
    if ('late' in outcome) console.warn(`[LyricFallback] kugou: the lyric goes without its chorus, the climax took over ${CHORUS_GRACE_MS} ms`);
    const chorusRanges = 'ranges' in outcome ? outcome.ranges : [];
    return { main: krc, wordByWord: krc, ...(chorusRanges.length > 0 ? { chorusRanges } : {}) };
};
