'use strict';

const fs = require('fs');
const path = require('path');
const { createSenderGuardedHandler } = require('../ipcAccessGuard.cjs');
const { findOpaqueFormat, resolveOpaqueFormat } = require('../alphaExport/ffmpegCapabilities.cjs');
const { createTempAudioFileWriter } = require('./audioFileWriter.cjs');

// electron/opaqueExport/opaqueExportIpc.cjs
// The IPC of the host's opaque direct render: the renderer uploads the current song's audio in
// chunks, then asks for an export. The audio lands in a main-owned temp file (removed when the
// export ends); the export itself is the mod export service's off-screen render with a theme
// background and the song's audio muxed in, so the visualizer keeps its audio-reactive motion.
// The probed hardware encoder is used when there is one; if it still fails at runtime (driver
// reset, unsupported mode), the export retries once from the start with the software encoder.

const PROGRESS_CHANNEL = 'video-export-opaque-progress';

// Failures a software-encoder retry cannot fix (bad input, missing lyrics, cancellation, busy).
const NON_RETRYABLE_EXPORT_ERRORS = new Set([
    'export-no-lyrics',
    'export-invalid-duration',
    'export-duration-too-long',
    'export-unsupported-platform',
    'export-page-not-ready',
    'export-mod-style-not-started',
    'export-ffmpeg-not-found',
    'export-codec-unavailable',
    'export-audio-missing',
    'export-audio-unsupported',
    'export-already-running',
    'export-cancelled',
    'export-audio-analysis-failed',
    'export-unavailable',
]);

const sanitizeFileName = (value, extension) => {
    const base = String(value ?? '').replace(/[<>:"/\\|?*\x00-\x1F]/g, '_').trim() || 'folia-export';
    return `${base.slice(0, 120)}.${extension}`;
};

const registerOpaqueExportIpc = ({
    ipcMain,
    dialog,
    app,
    resolver,
    getModSystem,
    getMainWindow,
    isMainWindowSender,
    audioWriter = createTempAudioFileWriter(),
}) => {
    let hostExportStarting = false;
    let cancelWhileStarting = false;

    const mainOnly = (channel, handler) => createSenderGuardedHandler({ channel, isTrusted: isMainWindowSender, handler });

    ipcMain.handle('video-export-opaque-audio-open', mainOnly('video-export-opaque-audio-open', () => audioWriter.open()));

    ipcMain.handle('video-export-opaque-audio-append', mainOnly(
        'video-export-opaque-audio-append',
        (_event, sessionId, data) => audioWriter.append(sessionId, data),
    ));

    ipcMain.handle('video-export-opaque-audio-abort', mainOnly(
        'video-export-opaque-audio-abort',
        (_event, sessionId) => audioWriter.abort(sessionId),
    ));

    ipcMain.handle('video-export-opaque-start', mainOnly('video-export-opaque-start', async (_event, request) => {
        if (hostExportStarting) {
            return { ok: false, error: 'export-already-running' };
        }
        hostExportStarting = true;
        cancelWhileStarting = false;
        try {
            return await startHostExport(request);
        } finally {
            hostExportStarting = false;
            cancelWhileStarting = false;
        }
    }));

    const startHostExport = async (request) => {
        let audioPath = null;
        try {
            let modSystem = null;
            try {
                modSystem = getModSystem();
            } catch {
                modSystem = null;
            }
            if (!modSystem?.runHostExport) {
                return { ok: false, error: 'export-unavailable' };
            }
            try {
                audioPath = await audioWriter.take(request?.audioSessionId);
            } catch {
                return { ok: false, error: 'export-audio-missing' };
            }
            const status = await resolver.resolve();
            if (!status?.available) {
                return { ok: false, error: 'export-render-ffmpeg-not-found' };
            }
            const format = findOpaqueFormat(request?.codec);
            if (!format || !Array.isArray(status.opaqueFormats) || !status.opaqueFormats.includes(format.id)) {
                return { ok: false, error: 'export-render-codec-unavailable' };
            }
            const mainWindow = getMainWindow();
            if (!mainWindow || mainWindow.isDestroyed()) {
                return { ok: false, error: 'export-unavailable' };
            }
            const saved = await dialog.showSaveDialog(mainWindow, {
                title: 'Save video export',
                defaultPath: path.join(app.getPath('videos'), sanitizeFileName(request?.defaultName, format.extension)),
                filters: [{ name: format.extension.toUpperCase(), extensions: [format.extension] }],
            });
            if (saved.canceled || !saved.filePath) {
                return { ok: false, canceled: true };
            }
            if (cancelWhileStarting) {
                return { ok: false, cancelled: true, error: 'export-cancelled' };
            }
            // A typed name with another extension (or a dot inside it) still gets the format's own.
            const outputPath = path.extname(saved.filePath).toLowerCase() === `.${format.extension}`
                ? saved.filePath
                : `${saved.filePath}.${format.extension}`;
            const resolvedFormat = resolveOpaqueFormat(format.id, status.opaqueEncoders?.[format.id] ?? null);
            const usedHardware = Boolean(resolvedFormat?.hardware);
            const hasSoftwareFallback = Boolean(status.opaqueSoftwareEncoders?.[format.id]);
            console.info(`[VideoExportOpaque] start ${format.id}${resolvedFormat ? ` (${resolvedFormat.encoder})` : ''} ${request?.width}x${request?.height}@${request?.fps}`);
            const runExport = (preferSoftwareEncoder) => modSystem.runHostExport({
                spec: {
                    codec: format.id,
                    width: request?.width,
                    height: request?.height,
                    fps: request?.fps,
                    startSec: request?.startSec,
                    endSec: request?.endSec,
                    background: 'theme',
                    preferSoftwareEncoder,
                },
                outputPath,
                audioPath,
                onProgress: (progress) => {
                    const target = getMainWindow();
                    if (target && !target.isDestroyed()) {
                        target.webContents.send(PROGRESS_CHANNEL, progress);
                    }
                },
            });
            let result = await runExport(false);
            if (
                !result.ok
                && !result.cancelled
                && usedHardware
                && hasSoftwareFallback
                && !NON_RETRYABLE_EXPORT_ERRORS.has(result.error)
            ) {
                if (cancelWhileStarting) {
                    return { ok: false, cancelled: true, error: 'export-cancelled' };
                }
                console.info(`[VideoExportOpaque] ${resolvedFormat.encoder} failed (${result.error}); retrying with the software encoder`);
                result = await runExport(true);
            }
            if (result.ok) {
                console.info(`[VideoExportOpaque] done: ${result.frameCount} frames, ${result.sizeBytes} bytes`);
            } else if (!result.cancelled) {
                console.warn(`[VideoExportOpaque] failed: ${result.error}`);
            }
            return result;
        } catch (error) {
            console.warn('[VideoExportOpaque] export failed', error);
            return { ok: false, error: 'export-failed' };
        } finally {
            if (audioPath) {
                await fs.promises.unlink(audioPath).catch(() => {});
            }
        }
    };

    ipcMain.handle('video-export-opaque-cancel', mainOnly('video-export-opaque-cancel', () => {
        if (getModSystem()?.cancelExport?.()) {
            return { ok: true };
        }
        if (hostExportStarting) {
            cancelWhileStarting = true;
            return { ok: true };
        }
        return { ok: false };
    }));
};

module.exports = { registerOpaqueExportIpc, PROGRESS_CHANNEL };
