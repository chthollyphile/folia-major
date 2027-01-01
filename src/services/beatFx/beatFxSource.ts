import type { SongResult } from '../../types';
import { mergeBeatFxEvents, type BeatFxEvent } from './clock';
import { getTrackBeatAccents, getTrackBeatGrid } from '../analysis/beatGrid';
import { getDrumHits, loadStoredDrumHits, loadTrackDrumHits } from '../analysis/drumHits';
import { claimStemTrack, stemRunGoing } from '../analysis/trackStemRun';
import { getVocalEnvelope, loadStoredVocalEnvelope } from '../analysis/vocalEnvelope';
import { loadTrackVocalEnvelope, releaseTrackVocals } from '../analysis/vocalStemRun';
import { getBeatFxLastHeard } from './beatFxLive';
import { BEAT_THIS_SAMPLE_RATE, canRunBeatThis } from '../analysis/beatThis';
import { decodeAtRate, readLocalTrackBytes, toMidSide } from '../analysis/trackAudio';
import { decodeTrackAtRate, loadTrackBytes, type TrackBytesSource } from '../analysis/trackBytes';
import { whyNotTheSong } from '../wholeSongCheck';
import { getPlaybackAnalysisTarget } from '../playbackRecovery/representationRegistry';
import { isCacheableAudioResponse } from '../playbackRecovery/mediaCacheGuard';
import { getPrefetchedData, isUrlValid } from '../prefetchService';
import { playingSourceOf } from '../analysis/playingTrackSource';
import { getPlaybackSourceRef } from '../../utils/appPlaybackGuards';
import type { PlaybackRepresentation } from '../../types/playbackRecovery';

// src/services/beatFx/beatFxSource.ts
// Where the beat FX get the playing track's beat list from.
//
// analysis/beatGrid.ts answers it: the list stored for this track by an earlier play, or the run of
// it already in flight, or a run now on the track's own bytes. The model is Beat This!'s final0,
// packaged with the app, and the list is automix's too: whichever of the two reaches a track first
// runs it, and the other reads the list.
//
// The bytes are what is already on this machine (analysis/trackAudio.ts): the playback
// representation, the media cache, the local file. An online track is only cached once played to the
// end, so one not cached yet is read once more from the stream URL its playback resolved (the
// prefetch entry for that very song, never another's): its beats arrive a few seconds into its first
// play instead of on its second (the user chose this over waiting, 2026-10-17). Only analysed, not
// cached: the media cache keeps its own rule of fully played tracks. Before playback has resolved
// that URL there are no bytes yet, and `retry` says so. The URL tried first is the one the player
// is playing for the track (analysis/playingTrackSource.ts), however long ago it was resolved: the
// prefetch entry's own expiry passed over a URL the element was still playing from (a track on
// single loop, or one left playing past 20 minutes), and the analysis then failed while playback
// did not. A stream that is not the whole song (a
// preview clip, wholeSongCheck.ts) is not analysed: its beats would be stored as the song's.
//
// The bytes are read once for the beats, the drum hits and automix alike (analysis/trackBytes.ts):
// whichever asks first reads them, the others are handed a copy.
//
// The run is on the renderer's GPU only - the beat FX never ask for the CPU fallback automix may use -
// so a machine whose GPU cannot take it gets no beats - and the visualizer its original picture - rather than a CPU inference competing
// with playback for the length of a track.
//
// The beats come with their accents (analysis/beatAccents.ts) when the list was stored with them. A
// list stored without them (by a CPU run of automix's, or before accents existed) answers at once
// without them - the beat FX as they were - and
// `accented` brings the same beats with accents once they are measured, for the caller to swap in.
//
// The track's drum hits (`loadBeatFxTrackDrums`, analysis/drumHits.ts: htdemucs' drum stem on the
// GPU) are read on their own, from the same bytes, only when a live effect
// on screen plays them (时计's 仿真鼓面), as they cost the track's bytes and seconds of GPU. They no
// longer wait on the beats: a picture that plays only drum hits never runs beat_this.
//
// Under 智能动感模式's `cached` (`storedOnly`) both are read from what is stored and nothing else: no
// bytes read, no decode, no model run - not even the accents of a list stored without them, which
// then plays without, as a CPU-stored list always did. A beat list automix is analysing right now is
// waited for, as it runs either way. A track with nothing stored answers 'none' and is not asked
// again during the play.

export type BeatFxSourceKind = 'beat_this' | 'none';

export interface BeatFxTrackBeats {
    events: BeatFxEvent[];
    source: BeatFxSourceKind;
    /** Why there are no beats, when there are none. */
    note?: string;
    /** No beats only because the track's bytes are not to be had yet; worth asking again shortly. */
    retry?: boolean;
    /** The track's dynamics scale (0.45..1); 1 without accents. */
    trackScale: number;
    /** The same beats with accents, when these came without; null if they cannot be measured now. */
    accented?: Promise<BeatFxTrackBeats | null>;
}

const memory = new Map<string, Promise<BeatFxTrackBeats>>();

/** Why a track has no bytes to read, for what says so on screen (分轨调音台). */
export type TrackBytesMissing =
    /** Nothing here has it and no stream URL was there to read: an online track not cached, before playback resolved it. */
    | 'notCached'
    /** What there is is not the whole song: a preview clip. */
    | 'preview'
    /** A URL or file there was could not be read: a failed request, an answer that is not audio, a file gone. */
    | 'unreadable';

type StreamRead = { bytes: ArrayBuffer } | { missing: Exclude<TrackBytesMissing, 'notCached'> };

/**
 * An online track's bytes from its stream URL `url`: the file itself, the whole song - or why not.
 * Whether the URL still works is found by asking it, not by its age.
 */
const readStreamUrl = async (song: SongResult, url: string): Promise<StreamRead> => {
    try {
        const response = await fetch(url);
        const blob = await response.blob();
        // An error page or a cut-off download decoded would be stored as this track's beats.
        if (!isCacheableAudioResponse(response, blob)) return { missing: 'unreadable' };
        // Kept for automix too (trackBytes.ts), whose rule is the whole song only.
        const notTheSong = await whyNotTheSong(song, url, blob);
        if (notTheSong) {
            console.info(`[BeatFx] not analysing the stream: it is ${notTheSong}`);
            return { missing: 'preview' };
        }
        return { bytes: await blob.arrayBuffer() };
    } catch (error) {
        console.warn('[BeatFx] could not read the stream for beats', error);
        return { missing: 'unreadable' };
    }
};

/**
 * An online track's bytes from a stream URL: first the one the player is playing for it now
 * (analysis/playingTrackSource.ts), whatever its age - a URL the element still plays from after the
 * prefetch entry's 20 minutes is read rather than passed over; then the prefetch entry's, while it is
 * young, when that is another URL (a track not playing, or a pair the player could not vouch for).
 * Null when there was no URL to read; a URL that failed says why (the last one asked).
 */
const readStreamedTrackBytes = async (song: SongResult): Promise<StreamRead | null> => {
    if (getPlaybackSourceRef(song).kind !== 'online') return null;
    const playing = playingSourceOf(song);
    const tried = playing && /^https?:/.test(playing) ? playing : null;
    let failed: StreamRead | null = null;
    if (tried) {
        failed = await readStreamUrl(song, tried);
        if ('bytes' in failed) return failed;
    }
    const prefetched = getPrefetchedData(song);
    const url = prefetched?.audioUrl;
    if (!url || url === 'CACHED_IN_DB' || url === tried || !isUrlValid(prefetched.audioUrlFetchedAt) || !/^https?:/.test(url)) return failed;
    const second = await readStreamUrl(song, url);
    // The playing URL answered with a clip: that says more than the prefetch URL's failed request.
    return 'bytes' in second || failed?.missing !== 'preview' ? second : failed;
};
const MAX_TRACKS = 24;

interface TrackBytes {
    bytes: ArrayBuffer | null;
    /** Why there are none, when there are none. */
    note?: string;
    /** The same, as a kind, when there are none. */
    missing?: TrackBytesMissing;
    /** Where they came from (trackBytes.ts), for the decode's log line. */
    source: TrackBytesSource;
}

/**
 * Why the last read of each key had no bytes, until one has them: for a caller whose task joined a run
 * another caller's read started (trackStemRun.ts runs on the first task's read), so it never saw the
 * answer itself. Only keys whose read failed are here, and the oldest go past MAX_TRACKS.
 */
const missingByKey = new Map<string, TrackBytesMissing>();

/** Why the last read of `key` had no bytes; nothing when it had them, or none was tried. */
export const whyNoTrackBytes = (key: string): TrackBytesMissing | undefined => missingByKey.get(key);

/**
 * The track's bytes as `key` names them: the representation's, or the local copy, or its stream -
 * or another analyser's read of them (trackBytes.ts). 分轨调音台 reads through it too
 * (services/stemMixer/useStemMixer.ts): the same bytes, read once.
 */
export const readTrackBytes = async (song: SongResult, key: string, representation: PlaybackRepresentation | null): Promise<TrackBytes> => {
    let note: string | undefined;
    let missing: TrackBytesMissing | undefined;
    const { bytes, source } = await loadTrackBytes(key, async () => {
        const found = await readLocalTrackBytes(song, { representation });
        let read = found && 'bytes' in found ? found.bytes : null;
        // A representation's bytes are what the key names; an online track's stream is read only
        // when there is none.
        if (!read && !representation) {
            const streamed = await readStreamedTrackBytes(song);
            if (streamed && 'bytes' in streamed) read = streamed.bytes;
            else if (streamed) {
                missing = streamed.missing;
                note = streamed.missing === 'preview' ? 'the stream is not the whole song' : 'the stream could not be read';
            }
        }
        if (!read && !missing && found && 'skipped' in found) {
            // trackAudio.ts says so for a media-cache copy that is not the whole song.
            missing = found.skipped.startsWith('the copy in the media cache is') ? 'preview' : 'unreadable';
            note = found.skipped;
        }
        return read;
    });
    if (bytes) {
        missingByKey.delete(key);
        return { bytes, source };
    }
    const why = missing ?? 'notCached';
    missingByKey.delete(key);
    missingByKey.set(key, why);
    while (missingByKey.size > MAX_TRACKS) {
        const oldest = missingByKey.keys().next().value;
        if (oldest === undefined) break;
        missingByKey.delete(oldest);
    }
    return { bytes: null, note: note ?? 'track not cached yet, and no stream URL resolved', missing: why, source };
};

const resolveTrackBeats = async (
    song: SongResult,
    key: string,
    representation: PlaybackRepresentation | null,
    storedOnly: boolean,
): Promise<BeatFxTrackBeats> => {
    let note = storedOnly ? 'none stored (智能动感模式 uses stored results only)' : 'beat_this returned no beats (no usable GPU, or a failed run)';
    let retry = false;
    let grid: Awaited<ReturnType<typeof getTrackBeatGrid>>;
    const readBytes = async () => {
        const read = await readTrackBytes(song, key, representation);
        if (!read.bytes) {
            note = read.note ?? note;
            retry = true;
        }
        return read;
    };
    const readMid = async () => {
        // Asked before the read and the decode, which are seconds of work for nobody without one.
        if (typeof navigator === 'undefined' || !('gpu' in navigator)) {
            note = 'no WebGPU in this renderer';
            return null;
        }
        const read = await readBytes();
        if (!read.bytes) return null;
        const buffer = await decodeTrackAtRate(key, BEAT_THIS_SAMPLE_RATE, read.bytes, decodeAtRate, 'beats', read.source);
        if (!buffer) {
            note = 'decode failed';
            return null;
        }
        return toMidSide(buffer).mid;
    };
    try {
        // The picture on screen waits on these: ahead of automix's background profiles on the GPU.
        grid = await getTrackBeatGrid(key, readMid, { storedOnly, urgency: 'onScreen' });
    } catch (error) {
        // A throw here (a cache read, a worker, a GPU device lost mid-run) is "no beats" like any
        // other: answered, so the caller's frame falls back, and not remembered, so a later play retries.
        return { events: [], source: 'none', note: `beat lookup failed: ${String(error)}`, trackScale: 1 };
    }
    if (grid?.beats.length) {
        const found = grid;
        if (found.accents || storedOnly) {
            return {
                events: mergeBeatFxEvents(found.beats, found.downbeats, found.accents),
                source: 'beat_this',
                trackScale: found.accents?.trackScale ?? 1,
            };
        }
        // Measured on a worker after the fact; a failure only leaves the beats as they are.
        const accented = getTrackBeatAccents(key, found, readMid)
            .then((accents): BeatFxTrackBeats | null => (accents
                ? {
                    events: mergeBeatFxEvents(found.beats, found.downbeats, accents),
                    source: 'beat_this',
                    trackScale: accents.trackScale,
                }
                : null))
            .catch(() => null);
        return { events: mergeBeatFxEvents(found.beats, found.downbeats), source: 'beat_this', trackScale: 1, accented };
    }
    if (!storedOnly && !canRunBeatThis()) return { events: [], source: 'none', note: 'not the desktop app', trackScale: 1 };
    return { events: [], source: 'none', note, trackScale: 1, ...(retry ? { retry } : {}) };
};

/**
 * The beat list for a track and the analysis key it belongs to, computed once per session and shared
 * by concurrent callers. The key and the representation whose bytes are read are resolved together,
 * so a transcode registering mid-analysis cannot file one's beats under the other's key. `storedOnly`
 * (智能动感模式's `cached`) is remembered apart: its answer may lack the accents an `on` lookup adds.
 */
export const loadBeatFxTrackBeats = (song: SongResult, { storedOnly = false } = {}): { key: string; beats: Promise<BeatFxTrackBeats> } => {
    const { key, representation } = getPlaybackAnalysisTarget(song);
    const remembered = storedOnly ? `stored:${key}` : key;
    const existing = memory.get(remembered);
    if (existing) return { key, beats: existing };
    const pending = resolveTrackBeats(song, key, representation, storedOnly);
    memory.set(remembered, pending);
    while (memory.size > MAX_TRACKS) {
        const oldest = memory.keys().next().value;
        if (oldest === undefined) break;
        memory.delete(oldest);
    }
    // A failed lookup is not remembered, so a later play (e.g. once the track is cached) retries.
    void pending.then((result) => {
        if (result.source === 'none' && memory.get(remembered) === pending) memory.delete(remembered);
    });
    return { key, beats: pending };
};

/** How a drum hit lookup ended: hits to play, none for this track, or no bytes yet (ask again). */
export type BeatFxTrackDrums = 'hits' | 'none' | 'retry';

/**
 * Starts reading a track's drum hits (analysis/drumHits.ts) - from the cache, or separated now on the
 * GPU - for a live effect that plays them, under the same analysis key as its beats. 'hits' once
 * `getDrumHits` answers for the key; 'none' for a drumless track, no htdemucs_gpu or no WebGPU;
 * 'retry' when the bytes are not to be had yet (an online track whose stream URL playback has not
 * resolved). The track asked for is the one a separation may run for; the caller says when it is
 * left (`claimStemTrack('beatFx', null)`) - on a track change or the switch going off, not a picture switch.
 * (Since the analysis service's 2b, a picture switch too: the separation stops and keeps where it was,
 * DrumResume in drumHits.ts; from the PR #750 review.)
 * `storedOnly` (智能动感模式's `cached`): the cache alone, 'hits' or 'none', and no track is wanted.
 * `vocals`: the vocal envelope is read too (analysis/vocalStemRun.ts, a task on the same stem run as
 * the drum hits), and 'hits' once either is in (`getVocalEnvelope` answers for the key). Without it, a
 * voice still being read for the track is let go there (雾笺 back to 时计): the drums carry on.
 */
export const loadBeatFxTrackDrums = (song: SongResult, { storedOnly = false, vocals = false } = {}): { key: string; drums: Promise<BeatFxTrackDrums> } => {
    const { key, representation } = getPlaybackAnalysisTarget(song);
    const found = () => Boolean(getDrumHits(key) || (vocals && getVocalEnvelope(key)));
    if (storedOnly) {
        const drums = Promise.all([loadStoredDrumHits(key), vocals ? loadStoredVocalEnvelope(key) : null])
            .then((): BeatFxTrackDrums => (found() ? 'hits' : 'none'));
        return { key, drums };
    }
    claimStemTrack('beatFx', key);
    let missing = false;
    let read = false;
    // Joining a run another claimant started (分轨调音台): the run reads through its bytes, not these, so
    // a missing stream shows here only as no hits - taken as one to retry, like a missing one of ours.
    const joined = stemRunGoing(key);
    const readBytes = async () => {
        read = true;
        const got = await readTrackBytes(song, key, representation);
        if (!got.bytes) missing = true;
        return got.bytes;
    };
    // The voice from where the track was heard when it was asked for (analysis/vocalStemRun.ts), or
    // from earlier if it was sought back before the separation started: what follows the switch is
    // what was asked for, and a run starts seconds later (a stop, a decode).
    const askedAt = getBeatFxLastHeard(key);
    if (!vocals) releaseTrackVocals(key);
    const voice = vocals ? loadTrackVocalEnvelope(key, readBytes, { at: () => Math.min(askedAt, getBeatFxLastHeard(key)), seconds: (song.durationMs || 0) / 1000 }) : null;
    const drums = Promise.all([loadTrackDrumHits(key, readBytes), voice])
        .then(([analysis, envelope]): BeatFxTrackDrums => ((analysis || envelope) && found() ? 'hits' : missing || (joined && !read && !analysis && !envelope) ? 'retry' : 'none'));
    return { key, drums };
};
