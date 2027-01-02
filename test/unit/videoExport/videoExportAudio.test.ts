import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
    getSupportedVideoExportFormat, needsVideoExportAudioResampling, prepareVideoExportAudio, type VideoExportFormat,
} from '../../../src/services/electronVideoExport';

// Exercises the recording-only audio graph without requesting browser capture devices.
const mp4Aac: VideoExportFormat = {
    mimeType: 'video/mp4;codecs=avc1,mp4a.40.2', extension: 'mp4', audioCodec: 'aac', displayName: 'MP4 Video',
};
const webm: VideoExportFormat = {
    mimeType: 'video/webm;codecs=vp8,opus', extension: 'webm', displayName: 'WebM Video',
};
const inputStream = (sampleRate?: number, channelCount?: number) => {
    const track = { getSettings: () => ({ sampleRate, channelCount }), stop: vi.fn() };
    return { track, stream: { getAudioTracks: () => [track] } as unknown as MediaStream };
};

const outputTrack = { stop: vi.fn() };
const outputStream = { getTracks: () => [outputTrack] };
const destination = { stream: outputStream, channelCount: 2 };
const source = { connect: vi.fn() };
const context = {
    state: 'running',
    createMediaStreamSource: vi.fn(),
    createMediaStreamDestination: vi.fn(),
    resume: vi.fn(),
    close: vi.fn(),
};
const createContext = vi.fn(function () { return context; });

beforeEach(() => {
    vi.resetAllMocks();
    destination.channelCount = 2;
    context.state = 'running';
    context.createMediaStreamSource.mockReturnValue(source);
    context.createMediaStreamDestination.mockReturnValue(destination);
    context.resume.mockResolvedValue(undefined);
    context.close.mockResolvedValue(undefined);
    createContext.mockImplementation(function () { return context; });
    vi.stubGlobal('AudioContext', createContext);
});

afterEach(() => vi.unstubAllGlobals());

describe('window video export audio', () => {
    it.each([
        [mp4Aac, 'win32', 44_100],
        [mp4Aac, 'win32', 48_000],
        [mp4Aac, 'win32', undefined],
        [mp4Aac, 'darwin', 96_000],
        [mp4Aac, 'linux', 96_000],
        [webm, 'win32', 96_000],
    ] as const)('passes through %s on %s at %s Hz', async (format, platform, rate) => {
        const { stream } = inputStream(rate);
        const audio = await prepareVideoExportAudio(stream, format, platform);
        expect(audio.stream).toBe(stream);
        expect(createContext).not.toHaveBeenCalled();
    });

    it('leaves Chromium to encode audio when only the bare MP4 MIME is supported', async () => {
        vi.stubGlobal('MediaRecorder', { isTypeSupported: (mimeType: string) => mimeType === 'video/mp4' });
        const format = getSupportedVideoExportFormat();
        expect(format?.mimeType).toBe('video/mp4');
        if (!format) throw new Error('Expected Chromium MP4 fallback');
        const { stream } = inputStream(96_000);
        const audio = await prepareVideoExportAudio(stream, format, 'win32');
        expect(audio.stream).toBe(stream);
        expect(createContext).not.toHaveBeenCalled();
    });

    it.each([[96_000, 2], [96_000, 1], [88_200, 2], [32_000, 2], [96_000, 6]] as const)('converts %s Hz with %s channel(s) for Windows MP4', async (rate, channels) => {
        const { stream, track } = inputStream(rate, channels);
        const audio = await prepareVideoExportAudio(stream, mp4Aac, 'win32');

        expect(createContext).toHaveBeenCalledExactlyOnceWith({ sampleRate: 48_000, sinkId: { type: 'none' } });
        expect(context.createMediaStreamSource).toHaveBeenCalledExactlyOnceWith(stream);
        expect(source.connect).toHaveBeenCalledExactlyOnceWith(destination);
        expect(destination.channelCount).toBe(channels === 1 ? 1 : 2);
        expect(audio.stream).toBe(outputStream);
        expect(context.resume).not.toHaveBeenCalled();

        audio.cleanup?.();
        expect(outputTrack.stop).toHaveBeenCalledTimes(1);
        expect(context.close).toHaveBeenCalledTimes(1);
        expect(track.stop).not.toHaveBeenCalled();
    });

    it('keeps the original paused 5.1 capture when the first audio samples report 48 kHz', async () => {
        let settings: MediaTrackSettings = {};
        const originalTrack = { getSettings: () => settings };
        const input = { getAudioTracks: () => [originalTrack] } as unknown as MediaStream;

        const prepared = await prepareVideoExportAudio(input, mp4Aac, 'win32');
        settings = { sampleRate: 48_000, channelCount: 6 };

        expect(prepared.stream.getAudioTracks()[0]).toBe(originalTrack);
        expect(prepared.stream.getAudioTracks()[0].getSettings().channelCount).toBe(6);
        expect(needsVideoExportAudioResampling(input, mp4Aac, 'win32')).toBe(false);
        expect(createContext).not.toHaveBeenCalled();
    });

    it('allows resampling after an originally unknown track reports an incompatible rate', async () => {
        let settings: MediaTrackSettings = {};
        const originalTrack = { getSettings: () => settings };
        const input = { getAudioTracks: () => [originalTrack] } as unknown as MediaStream;

        expect((await prepareVideoExportAudio(input, mp4Aac, 'win32')).stream).toBe(input);
        settings = { sampleRate: 96_000 };
        expect(needsVideoExportAudioResampling(input, mp4Aac, 'win32')).toBe(true);
        const retry = await prepareVideoExportAudio(input, mp4Aac, 'win32');
        expect(retry.stream).toBe(outputStream);
        retry.cleanup?.();
        expect(context.close).toHaveBeenCalledOnce();
    });

    it('resumes a suspended recording context before returning its track', async () => {
        context.state = 'suspended';
        const { stream } = inputStream(96_000);
        const audio = await prepareVideoExportAudio(stream, mp4Aac, 'win32');
        expect(context.resume).toHaveBeenCalledTimes(1);
        audio.cleanup?.();
    });

    it('releases a suspended context when the export is stopped before it can resume', async () => {
        context.state = 'suspended';
        context.resume.mockImplementation(() => new Promise(() => {}));
        const controller = new AbortController();
        const { stream } = inputStream(96_000);
        const audio = prepareVideoExportAudio(stream, mp4Aac, 'win32', controller.signal);
        controller.abort();

        await expect(audio).rejects.toMatchObject({ name: 'AbortError' });
        expect(outputTrack.stop).toHaveBeenCalledTimes(1);
        expect(context.close).toHaveBeenCalledTimes(1);
    });

    it('releases the recording track and context if resuming fails', async () => {
        const { stream } = inputStream(96_000);
        context.state = 'suspended';
        context.resume.mockRejectedValue(new Error('resume failed'));
        await expect(prepareVideoExportAudio(stream, mp4Aac, 'win32')).rejects.toThrow('resume failed');
        expect(outputTrack.stop).toHaveBeenCalledTimes(1);
        expect(context.close).toHaveBeenCalledTimes(1);
    });

    it('releases the context when graph allocation fails', async () => {
        const { stream } = inputStream(96_000);
        context.createMediaStreamDestination.mockImplementation(() => { throw new Error('no destination'); });
        await expect(prepareVideoExportAudio(stream, mp4Aac, 'win32')).rejects.toThrow('no destination');
        expect(context.close).toHaveBeenCalledTimes(1);
    });
});
