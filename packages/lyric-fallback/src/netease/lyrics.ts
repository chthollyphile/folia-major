import type { FallbackChorusRange, FallbackEnv, FallbackLyrics, FallbackLyricsTrack } from '../types';
import { chorusRequest, fieldsOf, lyricRequest, readAnswer, type Fields } from './requests';

// packages/lyric-fallback/src/netease/lyrics.ts
// A song's NetEase lyrics and chorus, by its id. The lyric answer goes back raw, as the NetEase source handed it: the
// line-timed `lrc` (plain or enhanced LRC, by the rule the source used) with `tlyric` and `romalrc`, and the word-timed
// `yrc` with its own `ytlrc` / `yromalrc` where NetEase gave them (the host lends the line-timed ones to a word-timed
// track without its own). An instrumental the answer flags as one, or whose text is only a pure-music notice by the
// host's rule (env.isPureMusicText), is pure music with no tracks, as the source answered it. Otherwise a song NetEase
// has no lyric for (it answers `uncollected` with a placeholder line, "no lyrics yet"), or marks `nolyric`: none.
// The chorus is NetEase's own chorus data, asked beside the lyric (both by the id alone) so that the call stays within
// the gate's time limit; the platform lends it to a source asked after it (index.ts `sharesChorusRanges`).

/** `/api/song/chorus`'s ranges, in seconds; none where NetEase has none. */
export const chorusRangesOf = (answer: Fields): FallbackChorusRange[] => {
    const ranges = Array.isArray(answer.chorus) ? answer.chorus : Array.isArray(answer.data) ? answer.data : [];
    return ranges
        .map((value: unknown) => {
            const range = fieldsOf(value);
            return { startTime: Number(range?.startTime) / 1000, endTime: Number(range?.endTime) / 1000 };
        })
        .filter(range => Number.isFinite(range.startTime) && Number.isFinite(range.endTime) && range.endTime > range.startTime);
};

/** The chorus ranges of the song of `id` (NetEase's id), in seconds. */
export const fetchNeteaseChorus = async (env: FallbackEnv, id: string): Promise<FallbackChorusRange[]> => (
    chorusRangesOf(readAnswer(await env.request(chorusRequest(id)), 'chorus'))
);

// NetEase's lrc is at times an enhanced LRC (word times inside the line, as some uploaded lyrics are): the NetEase
// source told the two apart by these two rules, and so does this.
const ENHANCED_LRC_ANGLE = /<\d{2}:\d{2}[.:]\d{2,3}>/;
const ENHANCED_LRC_INLINE_BRACKET = /(?:^|\n)\s*\[\d{2}:\d{2}[.:]\d{2,3}\][^[\]\n]+(?:\[\d{2}:\d{2}[.:]\d{2,3}\][^[\]\n]*)+/m;
const lrcFormatOf = (text: string): 'lrc' | 'enhanced-lrc' => (
    ENHANCED_LRC_ANGLE.test(text) || ENHANCED_LRC_INLINE_BRACKET.test(text) ? 'enhanced-lrc' : 'lrc'
);

/** A branch's text (`{ lyric }`), '' where it has none. */
const branchText = (branch: unknown): string => {
    const lyric = fieldsOf(branch)?.lyric;
    return typeof lyric === 'string' ? lyric.trim() : '';
};

const flagged = (branch: unknown): boolean => fieldsOf(branch)?.pureMusic === true;

/** `/api/song/lyric/v1`'s answer as the fallback's lyrics (the top of this file); null where it has none. */
export const neteaseLyricsOf = (env: FallbackEnv, answer: Fields): FallbackLyrics | null => {
    const mainText = branchText(answer.lrc);
    const yrcText = branchText(answer.yrc);
    // Pure music first (NetEase's flag, or the host's rule on the text), so an instrumental flagged as such is pure music
    // whatever else the answer says.
    const pure = answer.pureMusic === true || ['lrc', 'yrc', 'ytlrc', 'tlyric'].some(key => flagged(answer[key]))
        || (mainText !== '' && env.isPureMusicText?.(mainText) === true);
    if (pure) return { isPureMusic: true };
    // Then none: a song NetEase has no lyric of (`uncollected`, its lrc only a "none yet" placeholder), or one it marks
    // `nolyric`. The probe (test/manual/lyricFallbackProbe.mjs, 2026-12-13) found an anonymous answer for an instrumental
    // to be `pureMusic: true` with `nolyric: false` (and a one-line lrc), so it is the flag above that says pure music;
    // `nolyric` alone stays "no lyric".
    if (answer.uncollected === true || answer.nolyric === true) return null;
    const side = (key: string, value: string) => (value ? { [key]: value } : {});
    const main: FallbackLyricsTrack | undefined = mainText ? {
        format: lrcFormatOf(mainText),
        text: mainText,
        ...side('translationText', branchText(answer.tlyric)),
        ...side('romanizationText', branchText(answer.romalrc)),
    } : undefined;
    const wordByWord: FallbackLyricsTrack | undefined = yrcText ? {
        format: 'yrc',
        text: yrcText,
        ...side('translationText', branchText(answer.ytlrc)),
        ...side('romanizationText', branchText(answer.yromalrc)),
    } : undefined;
    if (!main && !wordByWord) return null;
    return { ...(main ? { main } : {}), ...(wordByWord ? { wordByWord } : {}) };
};

// How long a lyric in hand waits for its chorus. The chorus is asked beside the lyric, so this is only the time it may
// take past the lyric's answer; a chorus later than that is left out.
const CHORUS_GRACE_MS = 1_500;
// The gate gives the whole call 5 s; a lyric that was slow to come waits for its chorus only until this much of the call
// has passed (a margin under the gate's limit). Counted from when the gate starts the work, not from when the call was
// made: a foreground call that waited in the gate's queue can still run past its limit while waiting for the chorus, and
// then this round goes without the lyric (the gate keeps the answer, so the next ask has it).
const CALL_BUDGET_MS = 4_500;

type ChorusOutcome = { ranges: FallbackChorusRange[] } | { error: unknown } | { late: true };

/** `chorus`'s outcome, or late once `ms` have passed. */
const withinGrace = (chorus: Promise<ChorusOutcome>, ms: number): Promise<ChorusOutcome> => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<ChorusOutcome>((resolve) => { timer = setTimeout(() => resolve({ late: true }), ms); });
    return Promise.race([chorus, late]).finally(() => clearTimeout(timer));
};

/**
 * The lyrics of the song of `id` (NetEase's id); null where NetEase has none. The chorus is asked beside the lyric;
 * once the lyric is in hand it waits for the chorus CHORUS_GRACE_MS at most, and no longer than CALL_BUDGET_MS from the
 * call's start, and goes without it where the chorus is later, or failed. Pure music goes without it whatever came of it.
 */
export const fetchNeteaseLyrics = async (env: FallbackEnv, id: string): Promise<FallbackLyrics | null> => {
    const startedAt = Date.now();
    const lyricAnswer = env.request(lyricRequest(id));
    // Settled into an outcome at once: a chorus the lyric does not wait for never rejects unheard.
    const chorus: Promise<ChorusOutcome> = fetchNeteaseChorus(env, id).then(ranges => ({ ranges }), (error: unknown) => ({ error }));
    const lyrics = neteaseLyricsOf(env, readAnswer(await lyricAnswer, 'lyric'));
    if (!lyrics || lyrics.isPureMusic) return lyrics;
    const graceMs = Math.min(CHORUS_GRACE_MS, Math.max(0, CALL_BUDGET_MS - (Date.now() - startedAt)));
    const outcome = await withinGrace(chorus, graceMs);
    // A failure of the chorus, its risk control too, is only logged: the lyric is in hand, and failing the call for it
    // would throw the lyric away. NetEase's risk control on the lyric itself still fails the call, which is what the
    // fallback's breaker reads.
    if ('error' in outcome) console.warn('[LyricFallback] netease: the lyric goes without its chorus, the chorus was not had', outcome.error);
    if ('late' in outcome) console.warn(`[LyricFallback] netease: the lyric goes without its chorus, the chorus took over ${graceMs} ms more`);
    const chorusRanges = 'ranges' in outcome ? outcome.ranges : [];
    return { ...lyrics, ...(chorusRanges.length > 0 ? { chorusRanges } : {}) };
};
