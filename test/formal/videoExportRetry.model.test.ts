import { afterEach, expect, it, vi } from 'vitest';
import type { RemoteControlCommand } from '@/types/remoteControl';
import type { VideoExportState } from '@/types/videoExport';
import { useElectronVideoExportController as createController } from '@/hooks/useElectronVideoExportController';
import { explore } from './explorer';

// Drive the real export controller with controllable recorder, player and file-writer events.
const mock = vi.hoisted(() => ({
    store: { currentSong: { id: 'a', name: 'Original' }, duration: 24, audioSrc: 'original.wav' },
    publish: null as ((state: VideoExportState) => void) | null,
}));
vi.mock('react', () => ({
    useCallback: (callback: unknown) => callback,
    useEffect: () => {},
    useRef: (current: unknown) => ({ current }),
    useState: (initial: () => VideoExportState) => {
        let state = initial();
        return [state, (next: VideoExportState | ((previous: VideoExportState) => VideoExportState)) => {
            state = typeof next === 'function' ? next(state) : next;
            mock.publish?.(state);
        }];
    },
}));
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock('@/stores/usePlaybackStore', () => ({
    usePlaybackStore: Object.assign((select: (value: typeof mock.store) => unknown) => select(mock.store), {
        getState: () => mock.store,
    }),
}));
vi.mock('@/stores/useAppChromeStore', () => ({
    useAppChromeStore: (select: (state: { setIsPlayerChromeHidden: () => void }) => unknown) =>
        select({ setIsPlayerChromeHidden: () => {} }),
}));
vi.mock('@/stores/useAppViewStore', () => ({ setIsPanelOpen: () => {} }));
vi.mock('@/stores/useAudioSettingsStore', () => ({ useAudioSettingsStore: { getState: () => ({ loopMode: 'one' }) } }));
vi.mock('@/stores/motionSignals', () => ({ currentTime: { set: () => {} } }));
vi.mock('@/services/hifi/hifiPlayback', () => ({ isHifiRoute: () => false }));
vi.mock('@/services/onlineMusic/externalPlayback', () => ({ isExternalRoute: () => false }));
vi.mock('@/utils/appPlaybackGuards', () => ({
    isSamePlaybackSong: (left: { id: string }, right: { id: string }) => left.id === right.id,
}));
vi.mock('@/hooks/useAlphaVideoExport', () => ({
    useAlphaVideoExport: () => ({ cancelAlphaExport: () => false }),
}));
vi.mock('@/hooks/useOpaqueVideoExport', () => ({
    useOpaqueVideoExport: () => ({ cancelOpaqueExport: () => false }),
}));
vi.mock('@/services/videoExportFramePipeline', () => ({
    createPresetSizedVideoStream: (stream: MediaStream) => ({ stream, cleanup: () => {} }),
    isVideoExportFramePipelineSupported: () => true,
}));

const flush = () => new Promise<void>(resolve => { setImmediate(resolve); });
const preset = { id: '1080p', label: '1080p', width: 1920, height: 1080, orientation: 'landscape' } as const;
const modelName = 'windowVideoExportRetry';

function fixture() {
    Object.assign(mock.store, { currentSong: { id: 'a', name: 'Original' }, duration: 24, audioSrc: 'original.wav' });
    let state: VideoExportState['status'] = 'idle';
    mock.publish = next => { state = next.status; };
    const attempts: string[] = [];
    const writes: string[] = [];
    const released: string[] = [];
    let aborts = 0;
    let finishes = 0;
    let closeCount = 0;
    let stoppedAfter: number | null = null;
    let discardSent = false;
    let crossedSource = false;
    let settings: MediaTrackSettings = {};
    let resumeAudio: (() => void) | null = null;
    let readyToPlay: (() => void) | null = null;
    let originalEndedAfter: number | null = null;
    let songEnded = false;

    class Track extends EventTarget {
        readyState = 'live';
        constructor(readonly id: string, readonly kind: string) { super(); }
        getSettings() { return this.id === 'raw' ? settings : {}; }
        stop() { this.readyState = 'ended'; released.push(this.id); }
    }

    class Stream {
        constructor(private readonly tracks: Track[]) {}
        getTracks() { return this.tracks; }
        getAudioTracks() { return this.tracks.filter(track => track.kind === 'audio'); }
        getVideoTracks() { return this.tracks.filter(track => track.kind === 'video'); }
    }

    class Deck extends EventTarget {
        paused = true;
        ended = false;
        currentSrc = 'original.wav';
        currentTime = 8;
        loop = true;
        pause() { this.paused = true; }
        captureStream() { return new Stream([original]); }
    }

    class Recorder {
        readonly track: Track;
        state = 'inactive';
        // Chromium queues the stop event; while held, other events can land before it.
        holdStop = false;
        private heldStop = false;
        onstop: (() => void) | null = null;
        onerror: ((event: { error: Error }) => void) | null = null;
        ondataavailable: ((event: { data: Blob }) => void) | null = null;
        static isTypeSupported(mime: string) { return mime.includes('mp4a.40.2'); }
        constructor(stream: Stream) { this.track = stream.getAudioTracks()[0]; }
        start() { this.state = 'recording'; attempts.push(this.track.id); recorders.push(this); }
        stop() {
            this.state = 'inactive';
            if (this.holdStop) this.heldStop = true;
            else this.onstop?.();
        }
        releaseStop() {
            this.holdStop = false;
            if (this.heldStop) { this.heldStop = false; this.onstop?.(); }
        }
        sendChunk() { this.ondataavailable?.({ data: new Blob([this.track.id]) }); }
        fail() {
            this.onerror?.({ error: new DOMException('unsupported native rate', 'EncodingError') });
            // A terminal chunk arrives after the encoder error, before stop.
            this.sendChunk();
            this.stop();
        }
    }

    class RecordingContext {
        state = 'suspended';
        resume() {
            return new Promise<void>(resolve => {
                resumeAudio = () => { resumeAudio = null; this.state = 'running'; resolve(); };
            });
        }
        createMediaStreamSource() { return { connect: () => {} }; }
        createMediaStreamDestination() { return { stream: new Stream([new Track('converted', 'audio')]) }; }
        async close() { resumeAudio = null; closeCount++; this.state = 'closed'; }
    }

    const recorders: Recorder[] = [];
    const recorder = () => recorders.at(-1);
    const original = new Track('raw', 'audio');
    const deck = new Deck();
    vi.stubGlobal('MediaRecorder', Recorder);
    vi.stubGlobal('MediaStream', Stream);
    vi.stubGlobal('AudioContext', RecordingContext);
    vi.stubGlobal('navigator', { mediaDevices: { getDisplayMedia: async () => new Stream([new Track('video', 'video')]) } });
    vi.stubGlobal('document', { createElement: () => ({ dataset: {}, remove: () => {} }), head: { appendChild: () => {} } });
    vi.stubGlobal('window', {
        devicePixelRatio: 1, innerWidth: 1920, innerHeight: 1080,
        setTimeout: (run: () => void) => queueMicrotask(run),
        setInterval: () => 1, clearInterval: () => {},
        electron: {
            platform: 'win32',
            chooseVideoExportPath: async () => ({ filePath: 'recording.mp4' }),
            openVideoExportFile: async () => 'export',
            appendVideoExportChunk: async (_id: string, data: ArrayBuffer) => { writes.push(new TextDecoder().decode(data)); },
            prepareVideoExportWindow: async () => ({ success: true }),
            restoreVideoExportWindow: async () => true,
            finishVideoExportFile: async () => { finishes++; },
            abortVideoExportFile: async () => { aborts++; },
        },
    });
    // React is mocked as a state cell, so the model can call the controller without a DOM render.
    const { handleExportCommand } = createController({
        isElectronWindow: true,
        audioRef: { current: deck as unknown as HTMLAudioElement },
        navigateToPlayer: () => {},
        pausePlayback: () => {
            deck.pause();
            readyToPlay?.();
        },
        resumePlayback: async () => {
            if (recorder()?.track.id === 'converted') {
                await new Promise<void>(resolve => {
                    readyToPlay = () => { readyToPlay = null; resolve(); };
                });
            } else {
                deck.paused = false;
            }
        },
    });
    const send = (type: 'stop-export' | 'cancel-export') => {
        stoppedAfter ??= attempts.length;
        discardSent ||= type === 'cancel-export';
        handleExportCommand({ type } as RemoteControlCommand);
    };
    return {
        start: async () => { handleExportCommand({ type: 'start-export', preset, startMode: 'from-start' }); await flush(); },
        snapshot: () => ({
            state, attempts: [...attempts], writes: [...writes], released: [...released].sort(),
            pendingAudio: resumeAudio !== null, pendingPlayback: readyToPlay !== null,
            recording: recorder()?.state === 'recording', originalEndedAfter, songEnded,
            aborts, finishes, closeCount, stoppedAfter, discardSent, crossedSource,
            position: deck.currentTime, paused: deck.paused, loop: deck.loop,
        }),
        stop: async () => { send('stop-export'); await flush(); },
        discard: async () => { send('cancel-export'); await flush(); },
        write: async () => { recorder()?.sendChunk(); await flush(); },
        fail: async () => { settings = { sampleRate: 96_000, channelCount: 2 }; recorder()?.fail(); await flush(); },
        resume: async () => { resumeAudio?.(); await flush(); },
        beginPlayback: async () => {
            if (readyToPlay) deck.paused = false;
            readyToPlay?.();
            await flush();
        },
        endCapture: async () => {
            originalEndedAfter = attempts.length;
            original.readyState = 'ended';
            original.dispatchEvent(new Event('ended'));
            await flush();
        },
        // The song plays out and the queue loads the next one before the recorder's stop event.
        endSong: async () => {
            const active = recorder();
            if (active) active.holdStop = true;
            songEnded = true;
            deck.ended = true;
            deck.dispatchEvent(new Event('ended'));
            deck.currentSrc = 'next.wav';
            deck.ended = false;
            original.readyState = 'ended';
            original.dispatchEvent(new Event('ended'));
            active?.releaseStop();
            await flush();
        },
        replace: async () => {
            crossedSource = true;
            mock.store.currentSong = { id: 'b', name: 'Replacement' };
            mock.store.audioSrc = 'replacement.wav';
            deck.currentSrc = 'replacement.wav';
            deck.currentTime = 2;
            deck.paused = false;
            await flush();
        },
    };
}

afterEach(() => vi.unstubAllGlobals());

it('finalizes at most one attempt and releases it across retry, stop, cancel and replacement', async () => {
    type System = ReturnType<typeof fixture>;
    const settle = async (system: System) => {
        await system.resume();
        await system.beginPlayback();
        const { recording, writes } = system.snapshot();
        if (recording && writes.length === 0) await system.write();
        if (recording) await system.stop();
    };
    const result = await explore({
        name: modelName,
        setup: async () => { const system = fixture(); await system.start(); return system; },
        teardown: settle,
        observe: system => system.snapshot(),
        actions: system => {
            const observed = system.snapshot();
            if (!observed.recording && !observed.pendingAudio) return [];
            const actions = [
                { label: 'stop', run: system.stop },
                { label: 'discard', run: system.discard },
            ];
            if (observed.pendingAudio) {
                actions.push({ label: 'resume conversion', run: system.resume });
                if (!observed.crossedSource) actions.push({ label: 'replace source', run: system.replace });
                if (observed.originalEndedAfter === null) actions.push({ label: 'end capture', run: system.endCapture });
            }
            if (observed.pendingPlayback) {
                actions.push({ label: 'begin playback', run: system.beginPlayback });
            }
            if (observed.recording) {
                if (observed.writes.length === 0) actions.push({ label: 'write chunk', run: system.write });
                if (observed.attempts.length === 1) actions.push({ label: 'encoder error', run: system.fail });
                if (observed.writes.length > 0 && !observed.songEnded) actions.push({ label: 'song ends', run: system.endSong });
            }
            return actions;
        },
        invariants: {
            'one retry at most before any output is queued': ({ attempts, writes }) =>
                attempts.length > 2 || (attempts.length === 2 && writes.includes('raw')) ? 'recordings were mixed' : null,
            'stop or discard prevents a later attempt': ({ attempts, stoppedAfter }) =>
                stoppedAfter !== null && attempts.length > stoppedAfter ? 'a later attempt ignored the stop' : null,
            'an ended original track is never replayed': ({ attempts, originalEndedAfter }) =>
                originalEndedAfter !== null && attempts.length > originalEndedAfter ? 'replayed an ended capture' : null,
            'at most one terminal file operation': ({ aborts, finishes, discardSent, writes }) =>
                aborts + finishes > 1 || (finishes > 0 && (discardSent || writes.length === 0)) ? 'file was not discarded as requested' : null,
            'a recording that reached the end of the song is saved': ({ songEnded, stoppedAfter, aborts, finishes }) =>
                songEnded && stoppedAfter === null && (aborts > 0 || finishes === 0) ? 'the finished recording was discarded' : null,
            'replacement playback is preserved': ({ crossedSource, position, paused, loop, aborts }) =>
                crossedSource && (position !== 2 || paused || (aborts > 0 && !loop)) ? 'replacement inherited old playback state' : null,
        },
        eventually: {
            'no open file, tracks or conversion context': {
                drive: settle,
                holds: ({ aborts, finishes, released, attempts, closeCount, pendingAudio, pendingPlayback, recording }) =>
                    aborts + finishes !== 1 || pendingAudio || pendingPlayback || recording || !released.includes('raw')
                    || !released.includes('video') || released.length !== new Set(released).size
                    || (attempts.includes('converted') && closeCount !== 1) ? 'export resources were not closed' : null,
            },
        },
        maxDepth: 8,
    });
    expect(result.exhausted).toBe(true);
});
