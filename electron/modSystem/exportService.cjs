// electron/modSystem/exportService.cjs
// Off-screen transparent-window renderer that drives the in-app visualizer on a
// synthetic clock and pipes per-frame captures into ffmpeg to produce a MOV
// with an alpha channel (ProRes 4444). The window is shown but parked off-screen
// so the compositor/rAF run at full speed while staying invisible to the user.
// Designed for stability first: every spawned process and window is torn down
// deterministically on success, failure, or cancellation.

'use strict';

const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { ALPHA_FORMAT_IDS, OPAQUE_FORMAT_IDS, findAlphaFormat, findOpaqueFormat, resolveOpaqueFormat } = require('../alphaExport/ffmpegCapabilities.cjs');
const { analyzeAudioForExport } = require('../opaqueExport/audioAnalysis.cjs');

const EXPORT_LIMITS = {
    minWidth: 320,
    maxWidth: 3840,
    minHeight: 180,
    maxHeight: 2160,
    minFps: 10,
    maxFps: 60,
    maxDurationSec: 15 * 60, // Guard against accidental full-album renders eating disk.
};

const sanitizeFileName = (value) => String(value ?? 'folia-export')
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80) || 'folia-export';

// How long the wait for the export window to be ready to draw may last before the user is told
// which mod it waits for. A mod that starts as usual answers well within it.
const WAIT_NOTICE_MS = 1000;

const isElectronDevRuntime = () => process.env.ELECTRON_DEV === 'true' || process.env.NODE_ENV === 'development';

/**
 * Builds the ffmpeg argument list for one render: raw video frames on stdin, plus an optional
 * audio file trimmed to the same start/duration range as the synthetic video clock.
 */
const buildExportFfmpegArgs = ({
    format,
    rawPixelFormat,
    width,
    height,
    fps,
    startSec,
    endSec,
    totalFrames,
    audioPath = null,
    outputPath,
}) => {
    const durationSec = endSec - startSec;
    const encoderArgs = [...format.args, '-f', format.muxer];
    const audioInputArgs = audioPath
        ? ['-ss', String(startSec), '-t', String(durationSec), '-i', audioPath]
        : [];
    const audioOutputArgs = audioPath
        ? ['-map', '0:v:0', '-map', '1:a:0', '-t', String(durationSec)]
        : [];
    return [
        '-hide_banner', '-loglevel', 'error',
        '-y',
        '-f', 'rawvideo',
        '-pixel_format', rawPixelFormat,
        '-video_size', `${width}x${height}`,
        '-framerate', String(fps),
        '-i', 'pipe:0',
        ...audioInputArgs,
        '-frames:v', String(totalFrames),
        ...encoderArgs,
        ...audioOutputArgs,
        outputPath,
    ];
};

/*
 * createExportService({
 *   app, BrowserWindow,
 *   resolveFfmpeg()      -> cached resolver from ffmpeg.cjs,
 *   getModClients()      -> client entry descriptors of loaded mods for the export page,
 * })
 */
const createExportService = ({ app, BrowserWindow, resolveFfmpeg, getModClients }) => {
    let activeSession = null;

    const getExportDirectory = () => path.join(app.getPath('videos'), 'Folia Exports');

    /*
     * Builds the render spec from two sources that never mix:
     *   - `spec`: the mod's output choices, the frozen Folium surface
     *     { codec, width, height, fps, startSec, endSec, background };
     *   - `hostState`: what the host is showing right now (lyrics, mode,
     *     tuning, theme, Folium parameter values), pushed by the renderer.
     * Mods never hand host-internal structures back in. All numbers are
     * clamped before any process is spawned; invalid specs reject with a code
     * the renderer can map to a localized message.
     */
    const normalizeSpec = (rawSpec, hostState) => {
        const errors = [];
        const spec = rawSpec && typeof rawSpec === 'object' ? rawSpec : {};
        const state = hostState && typeof hostState === 'object' ? hostState : {};
        const clampNumber = (value, min, max, fallback) => {
            const num = Number(value);
            return Number.isFinite(num) ? Math.min(max, Math.max(min, num)) : fallback;
        };
        const width = Math.round(clampNumber(spec.width, EXPORT_LIMITS.minWidth, EXPORT_LIMITS.maxWidth, 1920));
        const height = Math.round(clampNumber(spec.height, EXPORT_LIMITS.minHeight, EXPORT_LIMITS.maxHeight, 1080));
        const fps = Math.round(clampNumber(spec.fps, EXPORT_LIMITS.minFps, EXPORT_LIMITS.maxFps, 30));

        const lyricData = state.lyricData && typeof state.lyricData === 'object' ? state.lyricData : null;
        const lines = Array.isArray(lyricData && lyricData.lines) ? lyricData.lines.filter(
            (line) => line && Number.isFinite(line.startTime) && Number.isFinite(line.endTime) && line.endTime >= line.startTime
        ) : [];

        if (lines.length === 0) {
            errors.push('export-no-lyrics');
        }

        const lyricEndSec = lines.length > 0 ? Math.max(...lines.map((line) => line.endTime)) : 0;
        const startSec = Math.max(0, Number.isFinite(Number(spec.startSec)) ? Number(spec.startSec) : 0);
        // Default end is the lyrics end plus a 2s buffer, floored at start + 1 so
        // a clip always has non-zero length; an explicit end later than start wins.
        const fallbackEndSec = Math.max(startSec + 1, lyricEndSec + 2);
        const requestedEndSec = (Number.isFinite(Number(spec.endSec)) && Number(spec.endSec) > startSec)
            ? Number(spec.endSec)
            : fallbackEndSec;
        // Clamp the render *duration* (not the absolute end timestamp) to the
        // limit, so late segments of long tracks (mixes/podcasts) stay exportable.
        const endSec = Math.min(requestedEndSec, startSec + EXPORT_LIMITS.maxDurationSec);
        if (endSec <= startSec) {
            errors.push('export-invalid-duration');
        }
        if (!['win32', 'linux', 'darwin'].includes(process.platform)) {
            errors.push('export-unsupported-platform');
        }
        // Only Windows preserves the alpha channel on capturePage. Other
        // platforms keep rendering but the alpha channel may come out black.
        const alphaGuaranteed = process.platform === 'win32';
        // 'transparent' (default) renders lyrics-only on a fully transparent
        // window; 'theme' renders an opaque window filled with the song theme's
        // background color, which is usable on every platform.
        const backgroundMode = spec.background === 'theme' ? 'theme' : 'none';
        const transparent = backgroundMode === 'none';

        return {
            ok: errors.length === 0,
            errors,
            spec: {
                width, height, fps, startSec, endSec,
                lyricData,
                visualizerMode: typeof state.visualizerMode === 'string' ? state.visualizerMode : 'classic',
                visualizerTunings: state.visualizerTunings && typeof state.visualizerTunings === 'object' ? state.visualizerTunings : null,
                theme: state.theme && typeof state.theme === 'object' ? state.theme : null,
                songMeta: state.songMeta && typeof state.songMeta === 'object' ? state.songMeta : {},
                foliumParams: state.foliumParams && typeof state.foliumParams === 'object' ? state.foliumParams : {},
                alphaGuaranteed,
                backgroundMode,
                transparent,
                // Mods name vp9 or prores (the Folium contract); the host's own export also offers qtrle
                // and the opaque formats (mp4, webm) that carry the song's sound.
                codec: OPAQUE_FORMAT_IDS.includes(spec.codec)
                    ? spec.codec
                    : ALPHA_FORMAT_IDS.includes(spec.codec) ? spec.codec : 'vp9',
                // Set by the opaque export's retry after a hardware encoder failed at runtime.
                preferSoftwareEncoder: spec.preferSoftwareEncoder === true,
            },
        };
    };

    const buildDefaultOutputPath = (songMeta, codec) => {
        const titlePart = sanitizeFileName(songMeta && (songMeta.title || songMeta.name));
        const artistPart = sanitizeFileName(songMeta && (songMeta.artist || songMeta.artists?.[0]?.name));
        const stamp = new Date().toISOString().replace(/[:.]/g, '-');
        const base = artistPart ? `${artistPart} - ${titlePart}` : titlePart;
        const format = findAlphaFormat(codec) ?? findOpaqueFormat(codec) ?? findAlphaFormat('vp9');
        const extension = `.${format.extension}`;
        return path.join(getExportDirectory(), `${base} - ${stamp}${extension}`);
    };

    const waitForPageReady = async (win, timeoutMs = 15000) => {
        const deadline = Date.now() + timeoutMs;
        while (Date.now() < deadline) {
            try {
                const ready = await win.webContents.executeJavaScript('Boolean(window.__foliaModExport)');
                if (ready) {
                    return true;
                }
            } catch {
                // Page may still be booting; keep polling until the deadline.
            }
            await new Promise((resolve) => setTimeout(resolve, 100));
        }
        return false;
    };

    const getModExportPageUrl = () => {
        if (isElectronDevRuntime()) {
            // The same Vite the main window loads: FOLIA_DEV_SERVER_PORT when a second dev copy runs.
            const port = Number(process.env.FOLIA_DEV_SERVER_PORT);
            const origin = `http://localhost:${Number.isInteger(port) && port > 0 && port < 65536 ? port : 3000}`;
            return new URL('/mod-export.html', origin).toString();
        }
        return path.join(__dirname, '../../dist/mod-export.html');
    };

    /*
     * Mod client descriptors for the export page, never allowed to break an
     * export: a failure here just means a mod mode falls back to a builtin one.
     */
    const safeModClients = () => {
        try {
            const descriptors = typeof getModClients === 'function' ? getModClients() : [];
            return Array.isArray(descriptors) ? descriptors : [];
        } catch {
            return [];
        }
    };

    const renderFrame = (win, tSec) => win.webContents.executeJavaScript(
        `window.__foliaModExport.renderFrame(${tSec})`,
        true
    );

    /*
     * Runs one export session to completion. Returns { ok, outputPath?, error?,
     * cancelled?, warnings }. `onProgress` receives throttled updates.
     */
    const runExport = async ({
        modId,
        spec,
        hostState,
        onProgress,
        outputPath: chosenOutputPath = null,
        audioPath = null,
        audioAnalysis = null,
    }) => {
        const normalized = normalizeSpec(spec, hostState);
        if (!normalized.ok) {
            return { ok: false, error: normalized.errors[0] ?? 'export-invalid-spec' };
        }
        const renderSpec = normalized.spec;

        if (activeSession) {
            return { ok: false, error: 'export-already-running' };
        }

        const ffmpeg = await resolveFfmpeg();
        if (!ffmpeg || !ffmpeg.available) {
            return { ok: false, error: 'export-ffmpeg-not-found' };
        }

        const requestedEncoder = renderSpec.preferSoftwareEncoder
            ? (ffmpeg.opaqueSoftwareEncoders?.[renderSpec.codec] ?? null)
            : (ffmpeg.opaqueEncoders?.[renderSpec.codec] ?? null);
        if (renderSpec.preferSoftwareEncoder && findOpaqueFormat(renderSpec.codec) && !requestedEncoder) {
            // The build has only a hardware encoder for this format: no software retry is possible.
            return { ok: false, error: 'export-codec-unavailable' };
        }
        const opaqueFormat = resolveOpaqueFormat(renderSpec.codec, requestedEncoder);
        const alphaFormat = opaqueFormat ? null : findAlphaFormat(renderSpec.codec);
        if (!opaqueFormat && !alphaFormat) {
            return { ok: false, error: 'export-codec-unavailable' };
        }
        if (audioPath && !opaqueFormat) {
            return { ok: false, error: 'export-audio-unsupported' };
        }

        // A build that lacks this format's encoder would fail only after the window was up.
        const supportedFormats = [...(ffmpeg.formats ?? []), ...(ffmpeg.opaqueFormats ?? [])];
        if (Array.isArray(ffmpeg.formats) && !supportedFormats.includes(renderSpec.codec)) {
            return { ok: false, error: 'export-codec-unavailable' };
        }

        // The host's own export asks where to save first; a mod's export goes to Folia Exports.
        const outputPath = typeof chosenOutputPath === 'string' && chosenOutputPath
            ? chosenOutputPath
            : buildDefaultOutputPath(renderSpec.songMeta, renderSpec.codec);
        fs.mkdirSync(path.dirname(outputPath), { recursive: true });

        const totalFrames = Math.max(1, Math.ceil((renderSpec.endSec - renderSpec.startSec) * renderSpec.fps));
        // Raw-pixel pipe instead of PNG frames: skipping per-frame PNG
        // compression/decode removes the biggest synchronous CPU cost in the
        // main process (the UI jank source) and speeds the whole export up.
        // NativeImage.toBitmap() is BGRA on Windows/Linux and RGBA on macOS.
        const rawPixelFormat = process.platform === 'darwin' ? 'rgba' : 'bgra';
        // Encoder and pixel format per format (ffmpegCapabilities.cjs): ProRes 4444 is an intraframe
        // editing codec (large MOV, opens almost anywhere); VP9 carries alpha and is ~10x smaller (WebM),
        // but some editors don't import WebM alpha; QuickTime Animation is lossless RLE in a MOV.
        // libx265 in common builds has no alpha layer, so HEVC is not offered.
        const format = opaqueFormat ?? alphaFormat;
        const durationSec = renderSpec.endSec - renderSpec.startSec;
        // The audio is a second input, trimmed to the same range as the synthetic video clock.
        const ffmpegArgs = buildExportFfmpegArgs({
            format,
            rawPixelFormat,
            width: renderSpec.width,
            height: renderSpec.height,
            fps: renderSpec.fps,
            startSec: renderSpec.startSec,
            endSec: renderSpec.endSec,
            totalFrames,
            audioPath,
            outputPath,
        });
        // No +faststart here: moving the moov atom to the front forces ffmpeg
        // to rewrite the whole file at finalize. Alpha-enabled MOVs reach large
        // sizes (especially ProRes), so that rewrite adds extra I/O after the
        // progress bar is already at 100%. Editors read the trailing moov fine.

        let ffmpegProcess = null;
        let exportWindow = null;
        let cancelled = false;
        let keepOutput = false;
        // Resolves when the export is cancelled: for the one wait below that has no end of its own.
        let noteCancelled = () => {};
        const cancelRequested = new Promise((resolve) => { noteCancelled = resolve; });

        const session = {
            // null for the host's own export (alphaExportIpc.cjs): a cancel names whose export it ends.
            modId: modId ?? null,
            get cancelled() { return cancelled; },
            cancel: () => {
                cancelled = true;
                noteCancelled();
            },
        };
        activeSession = session;

        const finish = (result) => {
            activeSession = null;
            return result;
        };

        let resolvedAudioAnalysis = audioAnalysis && typeof audioAnalysis === 'object' ? audioAnalysis : null;
        // Stage timings are logged once per export so performance work can see where the time goes
        // (compositor readback vs. render settle vs. encoder backpressure). Negligible overhead.
        const exportStartedAt = performance.now();
        const timings = {
            renderMs: 0, captureMs: 0, resizeMs: 0, copyMs: 0, queueWaitMs: 0, writeMs: 0,
        };
        let loopStartedAt = 0;
        let audioAnalysisMs = 0;

        try {
            if (audioPath && !resolvedAudioAnalysis) {
                onProgress({ phase: 'waiting', frame: 0, totalFrames, percent: 0 });
                const analysisStartedAt = performance.now();
                try {
                    resolvedAudioAnalysis = await analyzeAudioForExport({
                        ffmpegPath: ffmpeg.path,
                        audioPath,
                        startSec: renderSpec.startSec,
                        durationSec,
                        fps: renderSpec.fps,
                        frameCount: totalFrames,
                        isCancelled: () => cancelled,
                    });
                } catch (error) {
                    if (cancelled || (error && error.message === 'cancelled')) {
                        return finish({ ok: false, cancelled: true, error: 'export-cancelled' });
                    }
                    console.warn('[VideoExport] Could not analyse the export audio', error);
                    return finish({ ok: false, error: 'export-audio-analysis-failed' });
                }
                audioAnalysisMs = performance.now() - analysisStartedAt;
            }
            if (cancelled) {
                return finish({ ok: false, cancelled: true, error: 'export-cancelled' });
            }
            ffmpegProcess = spawn(ffmpeg.path, ffmpegArgs, {
                stdio: ['pipe', 'ignore', 'pipe'],
                windowsHide: true,
            });
            // Consume stderr so the pipe buffer can never fill and stall ffmpeg.
            ffmpegProcess.stderr.on('data', () => {});
            const ffmpegExit = new Promise((resolve) => {
                ffmpegProcess.on('error', (error) => resolve({ code: -1, error }));
                ffmpegProcess.on('exit', (code, signal) => resolve({ code, signal }));
            });

            exportWindow = new BrowserWindow({
                // A shown window keeps GPU compositing and rAF running at full
                // speed (a `show:false` window throttles rAF and falls back to a
                // slow software readback on capturePage). We park it off-screen
                // below so it stays invisible while still rendering normally.
                show: true,
                frame: false,
                transparent: renderSpec.transparent,
                backgroundColor: renderSpec.transparent
                    ? '#00000000'
                    : (renderSpec.theme && renderSpec.theme.backgroundColor) || '#09090b',
                x: -32000,
                y: -32000,
                width: renderSpec.width,
                height: renderSpec.height,
                useContentSize: true,
                // Without this Windows adds an invisible WS_THICKFRAME border to the content
                // surface, so the captured bitmap is 16x8 px larger than the requested frame.
                thickFrame: false,
                resizable: false,
                minimizable: false,
                maximizable: false,
                skipTaskbar: true,
                focusable: false,
                webPreferences: {
                    nodeIntegration: false,
                    contextIsolation: true,
                    sandbox: true,
                    backgroundThrottling: false,
                },
            });
            // Windows clamps a newly created window to the display work area (a 1920x1080
            // window arrives as 1920x1032 with a 48px taskbar). The page would lay out at the
            // clamped size and every captured frame would then be stretched by the per-frame
            // resize. Apply the exact content size once now that the window exists.
            const [initialContentWidth, initialContentHeight] = exportWindow.getContentSize();
            if (initialContentWidth !== renderSpec.width || initialContentHeight !== renderSpec.height) {
                exportWindow.setContentSize(renderSpec.width, renderSpec.height);
            }
            // No setFrameRate here: capping the compositor also caps RAF, which
            // used to stretch the per-frame settle wait far beyond a frame.

            const exportPageUrl = getModExportPageUrl();
            if (isElectronDevRuntime()) {
                await exportWindow.loadURL(exportPageUrl);
            } else {
                await exportWindow.loadFile(exportPageUrl);
            }

            const pageReady = await waitForPageReady(exportWindow);
            if (!pageReady || cancelled) {
                throw new Error(cancelled ? 'cancelled' : 'export-page-not-ready');
            }

            // The export window deliberately has no preload, so it cannot
            // query the mod bridge. Client descriptors and Folium parameter
            // values ride along in the render config instead: the page
            // activates the clients in its 'export' context, which is what
            // makes a mod visualizerMode resolve here at all, and renders
            // with the same settings/tunings the user sees.
            const modClients = safeModClients();
            const injectedConfig = {
                lyricData: renderSpec.lyricData,
                visualizerMode: renderSpec.visualizerMode,
                visualizerTunings: renderSpec.visualizerTunings,
                theme: renderSpec.theme,
                songMeta: renderSpec.songMeta,
                startSec: renderSpec.startSec,
                backgroundMode: renderSpec.backgroundMode,
                transparent: renderSpec.transparent,
                modClients,
                foliumParams: renderSpec.foliumParams,
            };
            if (resolvedAudioAnalysis) {
                injectedConfig.audioAnalysis = resolvedAudioAnalysis;
            }
            const injected = JSON.stringify(injectedConfig);
            // configure() returns a promise (it imports the mod visualizer
            // modules); executeJavaScript resolves it, so the first frame is
            // only rendered once the requested mode is actually registered.
            // The page answers { ok: false, error } when it cannot draw what was
            // asked for (the style's mod did not start there): the export stops
            // instead of rendering a builtin style in its place.
            // A style whose mod is slow to start is waited for until that start
            // ends, which may be never: cancelling ends the wait. Once the wait
            // has lasted a moment the user is told which mod it is for (a
            // 'waiting' progress with the mod's name), so the cancel is in reach.
            // A style of Folia's own waits for nothing that has no end.
            const styleModId = renderSpec.visualizerMode.startsWith('mod:') ? renderSpec.visualizerMode.split(':')[1] : null;
            const styleMod = styleModId ? modClients.find((mod) => mod && mod.id === styleModId) : null;
            const configuring = exportWindow.webContents.executeJavaScript(
                `window.__foliaModExport.configure(${injected})`,
                true
            );
            // Left pending by a cancel, it fails when the window is closed: nobody waits for it then.
            configuring.catch(() => {});
            const waitNotice = styleMod ? setTimeout(() => {
                if (!cancelled) {
                    onProgress({ phase: 'waiting', frame: 0, totalFrames, percent: 0, waitingFor: styleMod.name || styleMod.id });
                }
            }, WAIT_NOTICE_MS) : null;
            let configured;
            try {
                configured = await Promise.race([configuring, cancelRequested]);
            } finally {
                clearTimeout(waitNotice);
            }
            if (cancelled) {
                throw new Error('cancelled');
            }
            if (configured && configured.ok === false) {
                throw new Error(configured.error || 'export-failed');
            }

            let lastPercent = -1;
            let alphaProbeDone = false;
            let resizedFrames = 0;
            const runtimeWarnings = [];
            loopStartedAt = performance.now();
            // Render the first frame up front so the loop below can overlap
            // each frame's settle RAF with the previous frame's pipe write:
            // the two slow steps (compositor settle, stdin drain) then run in
            // parallel instead of stacking.
            const firstRenderStartedAt = performance.now();
            await renderFrame(exportWindow, renderSpec.startSec);
            timings.renderMs += performance.now() - firstRenderStartedAt;
            // A small queue of writes keeps capture/next render overlapped with ffmpeg's stdin
            // drain when the encoder is slower than the renderer. Only a few frames are held in
            // memory at once; the old single-write tail blocked the whole loop on the first stall.
            const MAX_PENDING_WRITES = 3;
            const pendingWrites = new Set();
            let stdinFailure = null;
            const enqueueStdinWrite = (buffer) => {
                if (stdinFailure) {
                    throw stdinFailure;
                }
                let tracked = null;
                tracked = writeToStdin(ffmpegProcess, buffer)
                    .catch((error) => {
                        stdinFailure = stdinFailure ?? error;
                    })
                    .finally(() => {
                        pendingWrites.delete(tracked);
                    });
                pendingWrites.add(tracked);
            };
            const awaitStdinWriteSlot = async () => {
                while (pendingWrites.size >= MAX_PENDING_WRITES) {
                    await Promise.race(pendingWrites);
                }
                if (stdinFailure) {
                    throw stdinFailure;
                }
            };
            for (let frame = 0; frame < totalFrames; frame += 1) {
                if (cancelled) {
                    break;
                }
                const tSec = renderSpec.startSec + frame / renderSpec.fps;
                const captureStartedAt = performance.now();
                let image = await exportWindow.webContents.capturePage();
                timings.captureMs += performance.now() - captureStartedAt;
                if (!image || image.isEmpty()) {
                    throw new Error('export-capture-empty');
                }
                const capturedSize = image.getSize();
                if (capturedSize.width !== renderSpec.width || capturedSize.height !== renderSpec.height) {
                    const resizeStartedAt = performance.now();
                    image = image.resize({ width: renderSpec.width, height: renderSpec.height });
                    timings.resizeMs += performance.now() - resizeStartedAt;
                    resizedFrames += 1;
                }
                // toBitmap() already returns a fresh Buffer; wrapping it in Buffer.from copied the
                // whole 1080p frame (8 MB) once more on every frame for nothing.
                const copyStartedAt = performance.now();
                const bitmap = image.toBitmap();
                timings.copyMs += performance.now() - copyStartedAt;
                if (renderSpec.transparent && !alphaProbeDone) {
                    alphaProbeDone = true;
                    if (!probeBitmapAlpha(bitmap, renderSpec.width, renderSpec.height)) {
                        runtimeWarnings.push('export-alpha-unavailable');
                        onProgress({ phase: 'rendering', frame: frame + 1, totalFrames, percent: 0, message: 'export-alpha-unavailable' });
                    }
                }
                // Kick off the next frame's render before blocking on stdin so
                // its RAF settle overlaps this frame's pipe drain.
                const nextT = renderSpec.startSec + (frame + 1) / renderSpec.fps;
                const nextRender = frame + 1 < totalFrames ? renderFrame(exportWindow, nextT) : null;
                const queueStartedAt = performance.now();
                await awaitStdinWriteSlot();
                timings.queueWaitMs += performance.now() - queueStartedAt;
                const writeStartedAt = performance.now();
                enqueueStdinWrite(bitmap);
                timings.writeMs += performance.now() - writeStartedAt;

                const percent = Math.round(((frame + 1) / totalFrames) * 100);
                if (percent !== lastPercent) {
                    lastPercent = percent;
                    onProgress({
                        phase: 'rendering',
                        frame: frame + 1,
                        totalFrames,
                        percent,
                    });
                }

                if (nextRender) {
                    if (cancelled) {
                        nextRender.catch(() => {});
                        break;
                    }
                    const renderWaitStartedAt = performance.now();
                    await nextRender;
                    timings.renderMs += performance.now() - renderWaitStartedAt;
                }
            }
            const loopEndedAt = performance.now();

            if (cancelled) {
                ffmpegProcess.stdin.end();
                ffmpegProcess.kill('SIGKILL');
                await ffmpegExit;
                return finish({ ok: false, cancelled: true, error: 'export-cancelled' });
            }

            const tailStartedAt = performance.now();
            if (pendingWrites.size > 0) {
                await Promise.all(pendingWrites);
            }
            if (stdinFailure) {
                throw stdinFailure;
            }
            ffmpegProcess.stdin.end();
            const exitResult = await ffmpegExit;
            if (exitResult.code !== 0) {
                throw new Error('export-ffmpeg-failed');
            }
            const stat = fs.statSync(outputPath);
            keepOutput = true;
            const finishedAt = performance.now();
            const loopMs = loopEndedAt - loopStartedAt;
            const perFrame = (value) => (value / totalFrames).toFixed(2);
            console.info(
                `[VideoExport] ${format.id}/${format.encoder} ${renderSpec.width}x${renderSpec.height}@${renderSpec.fps} `
                + `${totalFrames} frames in ${((finishedAt - exportStartedAt) / 1000).toFixed(1)}s `
                + `(loop ${(loopMs / 1000).toFixed(1)}s, ${(totalFrames / Math.max(loopMs, 1) * 1000).toFixed(1)} fps) | `
                + `audio ${(audioAnalysisMs / 1000).toFixed(1)}s, setup ${((loopStartedAt - exportStartedAt - audioAnalysisMs) / 1000).toFixed(1)}s, `
                + `tail ${((finishedAt - tailStartedAt) / 1000).toFixed(1)}s | per frame: `
                + `render ${perFrame(timings.renderMs)}ms, capture ${perFrame(timings.captureMs)}ms, `
                + `resize ${perFrame(timings.resizeMs)}ms, copy ${perFrame(timings.copyMs)}ms, `
                + `queue ${perFrame(timings.queueWaitMs)}ms, write ${perFrame(timings.writeMs)}ms`
                + (resizedFrames > 0 ? ` | resized ${resizedFrames}/${totalFrames} frames` : '')
            );
            onProgress({ phase: 'done', frame: totalFrames, totalFrames, percent: 100 });
            // Platform hint plus the first-frame alpha probe decide the final
            // warning set; a successful probe beats a platform assumption.
            if (renderSpec.transparent && !renderSpec.alphaGuaranteed && !runtimeWarnings.includes('export-alpha-unavailable')) {
                runtimeWarnings.push('export-alpha-not-guaranteed');
            }
            return finish({
                ok: true,
                outputPath,
                frameCount: totalFrames,
                sizeBytes: stat.size,
                durationSec: renderSpec.endSec - renderSpec.startSec,
                backgroundMode: renderSpec.backgroundMode,
                transparent: renderSpec.transparent,
                warnings: runtimeWarnings,
            });
        } catch (error) {
            const message = error && error.message ? error.message : 'export-failed';
            const isCancellation = message === 'cancelled';
            if (!isCancellation) {
                onProgress({ phase: 'error', frame: 0, totalFrames, percent: 0, message });
            }
            return finish({
                ok: false,
                cancelled: isCancellation,
                error: message,
            });
        } finally {
            settleTeardown(exportWindow, ffmpegProcess, outputPath, keepOutput);
        }
    };

    const writeToStdin = (childProcess, buffer) => new Promise((resolve, reject) => {
        const { stdin } = childProcess;
        if (!stdin || stdin.destroyed) {
            reject(new Error('export-ffmpeg-stdin-closed'));
            return;
        }
        const onError = (error) => {
            stdin.removeListener('drain', onDrain);
            reject(error);
        };
        const onDrain = () => {
            stdin.removeListener('error', onError);
            resolve();
        };
        const canContinue = stdin.write(buffer);
        if (canContinue) {
            stdin.removeListener('error', onError);
            resolve();
        } else {
            stdin.once('drain', onDrain);
            stdin.once('error', onError);
        }
    });

    /*
     * Checks whether the captured bitmap actually carries an alpha channel:
     * samples the four corners (lyric-safe areas) and reports success only
     * when at least one of them is below opaque. BGRA layout puts alpha in the
     * 4th byte of each pixel; RGBA (macOS) puts it first.
     */
    const probeBitmapAlpha = (bitmap, width, height) => {
        if (!bitmap || bitmap.length < width * height * 4) {
            return false;
        }
        const stride = Math.floor(bitmap.length / (width * height)) >= 4 ? 4 : 0;
        if (stride === 0) {
            return false;
        }
        // Determine byte order from the resolved raw pixel format: bgra on
        // Windows/Linux puts alpha at offset 3, rgba on macOS at offset 0.
        const alphaOffset = process.platform === 'darwin' ? 0 : 3;
        const sampleAlpha = (x, y) => bitmap.readUInt8(((y * width) + x) * stride + alphaOffset);
        const corners = [
            sampleAlpha(0, 0),
            sampleAlpha(Math.max(0, width - 1), 0),
            sampleAlpha(0, Math.max(0, height - 1)),
            sampleAlpha(Math.max(0, width - 1), Math.max(0, height - 1)),
        ];
        const minAlpha = Math.min(...corners);
        return minAlpha < 250;
    };

    /*
     * Deterministic cleanup: kill ffmpeg when it is still alive, destroy the
     * hidden window, and remove a partial output file for cancelled/failed
     * runs so no half-encoded MOV is ever left behind.
     */
    const settleTeardown = (exportWindow, ffmpegProcess, outputPath, keepOutput) => {
        if (exportWindow && !exportWindow.isDestroyed()) {
            try {
                exportWindow.webContents.executeJavaScript('window.__foliaModExport && window.__foliaModExport.dispose?.()');
            } catch {
                // The page may already be gone; disposal is best-effort only.
            }
            exportWindow.destroy();
        }
        if (ffmpegProcess && !ffmpegProcess.killed) {
            try {
                ffmpegProcess.stdin.end();
                ffmpegProcess.kill('SIGKILL');
            } catch {
                // Process already exited.
            }
        }
        if (!keepOutput && ffmpegProcess) {
            try {
                if (fs.existsSync(outputPath)) {
                    fs.unlinkSync(outputPath);
                }
            } catch {
                // Partial file cleanup is best-effort.
            }
        }
    };

    const isExportRunning = () => Boolean(activeSession);

    /*
     * Cancels the running export. `owner`: 'host' ends only the host's own export, 'mod' only a
     * mod's, so the cancel of one never ends the other; left out (quit, teardown) it ends either.
     */
    const cancelActiveExport = (owner) => {
        if (!activeSession) {
            return false;
        }
        const isHost = activeSession.modId === null;
        if ((owner === 'host' && !isHost) || (owner === 'mod' && isHost)) {
            return false;
        }
        activeSession.cancel();
        return true;
    };

    return { runExport, cancelActiveExport, isExportRunning };
};

module.exports = { createExportService, buildExportFfmpegArgs, EXPORT_LIMITS, WAIT_NOTICE_MS };