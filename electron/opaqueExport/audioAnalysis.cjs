'use strict';

const { spawn } = require('child_process');

// electron/opaqueExport/audioAnalysis.cjs
// Offline twin of the live player analyser (usePlaybackAudioBridge.ts + usePlaybackVisualizerBridge.ts):
// the opaque direct render has no real-time audio graph, so the song is decoded by ffmpeg to mono
// 44.1 kHz PCM and pushed through the same 2048-point window, 0.6 smoothing, -100..-30 dB byte mapping
// and band/power transforms the live AnalyserNode feeds to the visualizer. One series is produced per
// export frame; the export page writes them into the app's audio signals before each rendered frame.

const FFT_SIZE = 2048;
const BIN_COUNT = FFT_SIZE / 2;
const SAMPLE_RATE = 44100;
const SMOOTHING_TIME_CONSTANT = 0.6;
const MIN_DECIBELS = -100;
const MAX_DECIBELS = -30;
// The live band split in usePlaybackVisualizerBridge.ts assumes this bin width for a 2048 FFT.
const BIN_WIDTH_HZ = 21.5;
const ANALYSIS_STEPS_PER_SECOND = 60;
// Chromium's AnalyserNode magnitude scale: a full-scale sine sits near 0 dB before the dB mapping.
const MAGNITUDE_SCALE = 2 / FFT_SIZE;

const BANDS = Object.freeze([
    { name: 'bass', minHz: 20, maxHz: 150, boost: 1.8 },
    { name: 'lowMid', minHz: 150, maxHz: 400, boost: 2 },
    { name: 'mid', minHz: 400, maxHz: 1200, boost: 2 },
    { name: 'vocal', minHz: 1000, maxHz: 3500, boost: 1.5 },
    { name: 'treble', minHz: 3500, maxHz: 12000, boost: 2 },
]);

const WINDOW = new Float32Array(FFT_SIZE);
for (let i = 0; i < FFT_SIZE; i += 1) {
    const angle = (2 * Math.PI * i) / (FFT_SIZE - 1);
    WINDOW[i] = 0.42 - 0.5 * Math.cos(angle) + 0.08 * Math.cos(2 * angle);
}

const BIT_REVERSE = new Uint16Array(FFT_SIZE);
for (let i = 0; i < FFT_SIZE; i += 1) {
    let reversed = 0;
    let value = i;
    for (let bit = 0; bit < 11; bit += 1) {
        reversed = (reversed << 1) | (value & 1);
        value >>= 1;
    }
    BIT_REVERSE[i] = reversed;
}

const COS_TABLE = new Float64Array(BIN_COUNT);
const SIN_TABLE = new Float64Array(BIN_COUNT);
for (let i = 0; i < BIN_COUNT; i += 1) {
    const angle = (-2 * Math.PI * i) / FFT_SIZE;
    COS_TABLE[i] = Math.cos(angle);
    SIN_TABLE[i] = Math.sin(angle);
}

const fft = (re, im) => {
    for (let i = 0; i < FFT_SIZE; i += 1) {
        const j = BIT_REVERSE[i];
        if (j > i) {
            const tr = re[i];
            re[i] = re[j];
            re[j] = tr;
            const ti = im[i];
            im[i] = im[j];
            im[j] = ti;
        }
    }
    for (let size = 2; size <= FFT_SIZE; size <<= 1) {
        const half = size >> 1;
        const stride = FFT_SIZE / size;
        for (let start = 0; start < FFT_SIZE; start += size) {
            for (let j = 0; j < half; j += 1) {
                const tableIndex = j * stride;
                const wr = COS_TABLE[tableIndex];
                const wi = SIN_TABLE[tableIndex];
                const a = start + j;
                const b = a + half;
                const tr = re[b] * wr - im[b] * wi;
                const ti = re[b] * wi + im[b] * wr;
                re[b] = re[a] - tr;
                im[b] = im[a] - ti;
                re[a] += tr;
                im[a] += ti;
            }
        }
    }
};

const energyOf = (spectrum, minHz, maxHz) => {
    const start = Math.floor(minHz / BIN_WIDTH_HZ);
    const end = Math.min(BIN_COUNT - 1, Math.floor(maxHz / BIN_WIDTH_HZ));
    if (end < start) return 0;
    let sum = 0;
    for (let index = start; index <= end; index += 1) {
        sum += spectrum[index];
    }
    return sum / (end - start + 1);
};

const processValue = (value, boost) => Math.pow(value / 255, boost) * 255;

/**
 * Computes the per-frame signals for `frameCount` export frames from PCM that starts at the export's
 * start time. The analyser is stepped at 60 Hz so its smoothing sees the same cadence as a display
 * frame loop, and each export frame samples the step nearest to its own timestamp.
 */
const computeAudioReactiveFrames = async ({
    samples,
    sampleRate = SAMPLE_RATE,
    fps = 30,
    frameCount,
    yieldEvery = 96,
    isCancelled = null,
} = {}) => {
    const count = Math.max(1, Math.floor(Number(frameCount) || 1));
    const spectrumFrames = new Uint8Array(count * BIN_COUNT);
    const power = new Float32Array(count);
    const bands = {};
    for (const band of BANDS) bands[band.name] = new Float32Array(count);

    if (!samples || samples.length === 0) {
        return { frameCount: count, binCount: BIN_COUNT, spectrum: spectrumFrames, power, bands };
    }

    const re = new Float32Array(FFT_SIZE);
    const im = new Float32Array(FFT_SIZE);
    const smoothedMagnitudes = new Float32Array(BIN_COUNT);
    const currentSpectrum = new Uint8Array(BIN_COUNT);
    let nextFrame = 0;
    const totalSteps = Math.round(((count - 1) * ANALYSIS_STEPS_PER_SECOND) / fps) + 1;
    const dbScale = 255 / (MAX_DECIBELS - MIN_DECIBELS);

    for (let step = 0; step < totalSteps; step += 1) {
        if (yieldEvery > 0 && step > 0 && step % yieldEvery === 0) {
            await new Promise((resolve) => setImmediate(resolve));
        }
        if (typeof isCancelled === 'function' && step > 0 && step % 32 === 0 && isCancelled()) {
            throw new Error('cancelled');
        }
        const tLocal = step / ANALYSIS_STEPS_PER_SECOND;
        const endSample = Math.floor(tLocal * sampleRate);
        const startSample = endSample - FFT_SIZE;
        for (let i = 0; i < FFT_SIZE; i += 1) {
            const index = startSample + i;
            re[i] = index >= 0 && index < samples.length ? samples[index] * WINDOW[i] : 0;
            im[i] = 0;
        }
        fft(re, im);
        for (let k = 0; k < BIN_COUNT; k += 1) {
            const magnitude = Math.sqrt(re[k] * re[k] + im[k] * im[k]) * MAGNITUDE_SCALE;
            smoothedMagnitudes[k] = SMOOTHING_TIME_CONSTANT * smoothedMagnitudes[k]
                + (1 - SMOOTHING_TIME_CONSTANT) * magnitude;
            const db = 20 * Math.log10(Math.max(smoothedMagnitudes[k], 1e-9));
            const byte = Math.round((db - MIN_DECIBELS) * dbScale);
            currentSpectrum[k] = Math.max(0, Math.min(255, byte));
        }

        while (
            nextFrame < count
            && Math.round((nextFrame * ANALYSIS_STEPS_PER_SECOND) / fps) <= step
        ) {
            spectrumFrames.set(currentSpectrum, nextFrame * BIN_COUNT);
            let bass = 0;
            let lowMid = 0;
            for (const band of BANDS) {
                const energy = energyOf(currentSpectrum, band.minHz, band.maxHz);
                if (band.name === 'bass') bass = energy;
                if (band.name === 'lowMid') lowMid = energy;
                bands[band.name][nextFrame] = processValue(energy, band.boost);
            }
            power[nextFrame] = processValue((bass + lowMid) / 2, 3);
            nextFrame += 1;
        }
    }

    return { frameCount: count, binCount: BIN_COUNT, spectrum: spectrumFrames, power, bands };
};

const encodeBase64 = (array) => Buffer.from(array.buffer, array.byteOffset, array.byteLength).toString('base64');

const serializeAudioAnalysis = (frames, startSec, fps) => ({
    fps,
    startSec,
    frameCount: frames.frameCount,
    binCount: frames.binCount,
    spectrum: encodeBase64(frames.spectrum),
    power: encodeBase64(frames.power),
    bass: encodeBase64(frames.bands.bass),
    lowMid: encodeBase64(frames.bands.lowMid),
    mid: encodeBase64(frames.bands.mid),
    vocal: encodeBase64(frames.bands.vocal),
    treble: encodeBase64(frames.bands.treble),
});

const decodePcm = (ffmpegPath, audioPath, startSec, durationSec, isCancelled) => new Promise((resolve, reject) => {
    const args = [
        '-hide_banner', '-loglevel', 'error',
        '-ss', String(startSec),
        '-t', String(durationSec),
        '-i', audioPath,
        '-vn', '-ac', '1', '-ar', String(SAMPLE_RATE),
        '-f', 'f32le',
        'pipe:1',
    ];
    const child = spawn(ffmpegPath, args, {
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
    });
    const chunks = [];
    let stderr = '';
    let settled = false;
    let cancelTimer = null;
    const finish = (error, buffer) => {
        if (settled) return;
        settled = true;
        if (cancelTimer) clearInterval(cancelTimer);
        cancelTimer = null;
        if (error) reject(error);
        else resolve(buffer);
    };
    child.stdout.on('data', (chunk) => chunks.push(chunk));
    child.stderr.on('data', (chunk) => {
        if (stderr.length < 4096) stderr += String(chunk);
    });
    child.on('error', (error) => finish(error));
    child.on('exit', (code) => {
        if (typeof isCancelled === 'function' && isCancelled()) {
            finish(new Error('cancelled'));
            return;
        }
        if (code !== 0) {
            finish(new Error(`ffmpeg audio decode failed (${code}): ${stderr.trim()}`));
            return;
        }
        finish(null, Buffer.concat(chunks));
    });
    if (typeof isCancelled === 'function') {
        cancelTimer = setInterval(() => {
            if (isCancelled()) {
                try {
                    child.kill('SIGKILL');
                } catch {
                    // Already exited.
                }
            }
        }, 100);
    }
});

/**
 * Decodes the export's audio range through the user's ffmpeg and returns the serialized analysis
 * payload the export page consumes. Throws Error('cancelled') when the export is cancelled while it runs.
 */
const analyzeAudioForExport = async ({
    ffmpegPath,
    audioPath,
    startSec,
    durationSec,
    fps,
    frameCount,
    isCancelled,
}) => {
    if (typeof isCancelled === 'function' && isCancelled()) {
        throw new Error('cancelled');
    }
    const buffer = await decodePcm(ffmpegPath, audioPath, startSec, durationSec, isCancelled);
    if (typeof isCancelled === 'function' && isCancelled()) {
        throw new Error('cancelled');
    }
    const usableBytes = buffer.length - (buffer.length % 4);
    const samples = new Float32Array(usableBytes / 4);
    for (let offset = 0; offset < usableBytes; offset += 4) {
        samples[offset / 4] = buffer.readFloatLE(offset);
    }
    const frames = await computeAudioReactiveFrames({ samples, fps, frameCount, isCancelled });
    return serializeAudioAnalysis(frames, startSec, fps);
};

module.exports = {
    BIN_COUNT,
    FFT_SIZE,
    SAMPLE_RATE,
    computeAudioReactiveFrames,
    serializeAudioAnalysis,
    analyzeAudioForExport,
};
