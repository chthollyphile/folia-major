import { krcDecrypt } from '@folia/folium-source-kit';
import { FallbackError, type FallbackChorusRange, type FallbackEnv, type FallbackLyrics, type FallbackSong } from '../types';
import {
    answerCodeOf,
    climaxRequest,
    fieldsOf,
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
// the text has timed lines, from KuGou's climax data (the source does the same); the platform lends it to a source
// asked after it (index.ts `sharesChorusRanges`).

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

/** The lyric search's best candidate for the song: its id and access key, or null where KuGou has none. */
const candidateOf = async (env: FallbackEnv, song: FallbackSong, hash: string): Promise<{ id: string; accessKey: string } | null> => {
    const albumAudioId = text(song.data?.albumAudioId ?? song.data?.mixSongId ?? song.data?.catalogLookupId);
    const answer = readAnswer(await env.request(lyricSearchRequest(hash, song.durationMs, albumAudioId || undefined)), 'lyric search');
    if (answer.status !== 200 || !Array.isArray(answer.candidates)) throw notAnswered('lyric search', answer);
    const candidate = fieldsOf(answer.candidates[0]);
    const id = text(candidate?.id);
    const accessKey = text(candidate?.accesskey);
    return id && accessKey ? { id, accessKey } : null;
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

/**
 * The lyrics of `song`; null where KuGou has none, or the song has no hash to ask by. A pure-music notice is answered as
 * one (env.isPureMusicText). The chorus is left out where it cannot be had: the lyric is in hand, and a failure of the
 * climax alone does not fail it.
 */
export const fetchKugouLyrics = async (env: FallbackEnv, song: FallbackSong): Promise<FallbackLyrics | null> => {
    const hash = kugouHashOf(song);
    if (!hash) return null;
    const candidate = await candidateOf(env, song, hash);
    if (!candidate) return null;
    const lyric = await download(env, candidate.id, candidate.accessKey);
    if (!lyric) return null;
    const krc = { format: 'krc' as const, text: lyric };
    if (env.isPureMusicText?.(lyric)) return { main: krc, wordByWord: krc, isPureMusic: true };
    if (!KRC_TIMED_LINE.test(lyric)) return LRC_TIMED_LINE.test(lyric) ? { main: { format: 'lrc', text: lyric } } : null;
    let chorusRanges: FallbackChorusRange[] = [];
    try {
        chorusRanges = await fetchKugouChorus(env, hash);
    } catch (error) {
        console.warn('[LyricFallback] kugou: the lyric goes without its chorus, the climax was not had', error);
    }
    return { main: krc, wordByWord: krc, ...(chorusRanges.length > 0 ? { chorusRanges } : {}) };
};
