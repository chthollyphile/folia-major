import { createRequire } from 'module';
import { describe, expect, it } from 'vitest';

// test/unit/electron/opaqueExportArgs.test.ts
// The ffmpeg argument list for an opaque direct render: the raw video input on stdin, the song's
// audio as a trimmed second input, the format's encoder arguments and the explicit stream maps.

const require = createRequire(import.meta.url);
const { buildExportFfmpegArgs } = require('../../../electron/modSystem/exportService.cjs') as {
    buildExportFfmpegArgs: (input: {
        format: { args: readonly string[]; muxer: string };
        rawPixelFormat: string;
        width: number;
        height: number;
        fps: number;
        startSec: number;
        endSec: number;
        totalFrames: number;
        audioPath?: string | null;
        outputPath: string;
    }) => string[];
};
const capabilities = require('../../../electron/alphaExport/ffmpegCapabilities.cjs') as {
    resolveOpaqueFormat: (id: string, encoder?: string | null) => {
        id: string; encoder: string; hardware: boolean; args: readonly string[]; muxer: string;
    } | null;
    findAlphaFormat: (id: string) => { id: string; args: readonly string[]; muxer: string } | null;
};

const base = {
    rawPixelFormat: 'bgra',
    width: 1280,
    height: 720,
    fps: 30,
    startSec: 5,
    endSec: 17,
    totalFrames: 360,
    outputPath: '/out/song.mp4',
};

describe('opaque direct render ffmpeg arguments', () => {
    it('adds the audio input trimmed to the render range and maps both streams', () => {
        const args = buildExportFfmpegArgs({
            ...base,
            format: capabilities.resolveOpaqueFormat('mp4', 'libx264')!,
            audioPath: '/tmp/audio.bin',
        });
        expect(args.slice(0, 2)).toEqual(['-hide_banner', '-loglevel']);
        expect(args).toEqual(expect.arrayContaining(['-f', 'rawvideo']));
        expect(args).toEqual(expect.arrayContaining(['-i', 'pipe:0']));
        expect(args).toEqual(expect.arrayContaining(['-ss', '5', '-t', '12', '-i', '/tmp/audio.bin']));
        expect(args).toEqual(expect.arrayContaining(['-map', '0:v:0', '-map', '1:a:0']));
        expect(args).toEqual(expect.arrayContaining(['-c:v', 'libx264', '-c:a', 'aac']));
        expect(args.slice(-1)).toEqual(['/out/song.mp4']);
    });

    it('uses the hardware video encoder when one is resolved, falling back to libx264 otherwise', () => {
        const gpuFormat = capabilities.resolveOpaqueFormat('mp4', 'h264_nvenc')!;
        expect(gpuFormat).toMatchObject({ encoder: 'h264_nvenc', hardware: true });
        const args = buildExportFfmpegArgs({ ...base, format: gpuFormat, audioPath: '/tmp/audio.bin' });
        expect(args).toEqual(expect.arrayContaining(['-c:v', 'h264_nvenc', '-c:a', 'aac']));
        expect(args).toEqual(expect.arrayContaining(['-map', '0:v:0', '-map', '1:a:0']));

        const fallback = capabilities.resolveOpaqueFormat('mp4', 'h264_unknown')!;
        expect(fallback).toMatchObject({ encoder: 'libx264', hardware: false });
        expect(buildExportFfmpegArgs({ ...base, format: fallback, audioPath: '/tmp/audio.bin' }))
            .toEqual(expect.arrayContaining(['-c:v', 'libx264']));
    });

    it('leaves the transparent render without an audio input', () => {
        const args = buildExportFfmpegArgs({
            ...base,
            format: capabilities.findAlphaFormat('prores')!,
            audioPath: null,
            outputPath: '/out/song.mov',
        });
        expect(args).not.toContain('/tmp/audio.bin');
        expect(args).not.toContain('-map');
        expect(args).toEqual(expect.arrayContaining(['-c:v', 'prores_ks', '-f', 'mov']));
        expect(args.slice(-1)).toEqual(['/out/song.mov']);
    });
});
