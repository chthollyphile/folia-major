import React from 'react';
import { ChevronRight, Square } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { VideoExportFrameRate, VideoExportState } from '../../types/videoExport';
import { isAlphaVideoFormatId, isHardwareVideoEncoder, isOpaqueVideoFormatId, VIDEO_EXPORT_FRAME_RATES } from '../../types/videoExport';
import { useVideoExportFfmpegStatus } from '../../hooks/useVideoExportFfmpegStatus';
import { REMOTE_NO_DRAG_STYLE, sendRemoteCommand } from './remoteWindowBridge';
import { RemoteSeg } from './RemoteSheetControls';
import { formatRemoteSize } from './RemoteSizeRows';
import type { RemoteExportBackground, RemoteExportChoices, RemoteExportMode } from './useRemoteExportChoices';

// src/components/remote/RemoteExportTab.tsx
// The "export video" tab of the remote window's sheet. Before a recording: mode, range, size, and
// for a direct render the background and the format ffmpeg can write. While one is busy: a large
// line with the countdown number or the percent, and stop / cancel. The controls live only in this
// window, which the recording does not capture. Three ways to export: recording captures the main
// window in real time with sound; rendering drives the visualizer off-screen through ffmpeg, either
// opaque with the theme background and sound, or transparent with alpha and no sound.

const ALPHA_FORMAT_LABEL_KEYS = {
    prores: 'remote.formatProres',
    vp9: 'remote.formatVp9',
    qtrle: 'remote.formatQtrle',
} as const;

const OPAQUE_FORMAT_LABEL_KEYS = {
    mp4: 'remote.formatMp4',
    webm: 'remote.formatWebm',
} as const;

export const isRemoteExportBusy = (status: VideoExportState['status']) => (
    status === 'preparing'
    || status === 'countdown'
    || status === 'recording'
    || status === 'finalizing'
);

type RemoteExportTabProps = {
    exportState: VideoExportState;
    choices: RemoteExportChoices;
    /** No song, or the main window has the controls locked: a recording cannot start. */
    startDisabled: boolean;
    onOpenSize: () => void;
};

const RemoteExportTab: React.FC<RemoteExportTabProps> = ({ exportState, choices, startDisabled, onOpenSize }) => {
    const { t } = useTranslation();
    const { status } = exportState;
    const ffmpeg = useVideoExportFfmpegStatus().status;
    const alphaFormats = (ffmpeg?.formats ?? []).filter(isAlphaVideoFormatId);
    const opaqueFormats = (ffmpeg?.opaqueFormats ?? []).filter(isOpaqueVideoFormatId);
    const canExportAlpha = alphaFormats.length > 0;
    const canRenderOpaque = opaqueFormats.length > 0;
    const mode = choices.mode;
    const transparent = mode === 'render' && choices.background === 'transparent';
    const opaqueRender = mode === 'render' && choices.background === 'opaque';
    // A format the ffmpeg in use lacks falls back to its first available one.
    const alphaFormat = alphaFormats.includes(choices.alphaFormat) ? choices.alphaFormat : alphaFormats[0];
    const opaqueFormat = opaqueFormats.includes(choices.opaqueFormat) ? choices.opaqueFormat : opaqueFormats[0];
    const opaqueEncoder = opaqueFormat ? ffmpeg?.opaqueEncoders?.[opaqueFormat] : undefined;
    const isRender = exportState.kind === 'alpha' || exportState.kind === 'opaque';
    const selectedRenderUnavailable = (opaqueRender && !canRenderOpaque) || (transparent && !canExportAlpha);

    if (isRemoteExportBusy(status)) {
        const preset = choices.presets.find(item => item.id === exportState.presetId) ?? choices.selectedPreset;
        const sizeText = `${t(preset.orientation === 'portrait' ? 'remote.portrait' : 'remote.landscape')} ${formatRemoteSize(preset.width, preset.height)}`;
        const headline = status === 'recording'
            ? `${Math.round(exportState.progress * 100)}%`
            : status === 'countdown'
                ? `${exportState.countdown ?? ''}`
                : t(status === 'finalizing' ? 'remote.saving' : 'remote.preparing');
        const phase = status === 'recording'
            ? t(isRender ? 'remote.rendering' : 'remote.recording')
            : status === 'countdown' ? t('remote.startingSoon') : '';

        return (
            <>
                <div className="remote-sheet__status" aria-live="polite">
                    <div className="remote-sheet__hero">
                        <span className="remote-sheet__dot" data-tone={status === 'recording' ? 'live' : 'wait'} />
                        {headline}
                    </div>
                    <div className="remote-sheet__sub">{phase ? `${phase}　${sizeText}` : sizeText}</div>
                </div>
                <div className="remote-sheet__acts">
                    {/* A direct render ends at its end time; stopping early would leave half a file. */}
                    {!isRender && <button
                        type="button"
                        disabled={status !== 'recording'}
                        className="remote-btn remote-btn--primary"
                        style={REMOTE_NO_DRAG_STYLE}
                        onClick={() => sendRemoteCommand({ type: 'stop-export' })}
                    >
                        <Square size={9} fill="currentColor" />
                        {t('remote.stopAndSave')}
                    </button>}
                    <button
                        type="button"
                        className="remote-btn"
                        style={REMOTE_NO_DRAG_STYLE}
                        onClick={() => sendRemoteCommand({ type: 'cancel-export' })}
                    >
                        {t('remote.cancel')}
                    </button>
                </div>
            </>
        );
    }

    const onStart = () => {
        if (mode === 'record') {
            sendRemoteCommand({ type: 'start-export', preset: choices.selectedPreset, startMode: choices.startMode });
            return;
        }
        if (opaqueRender) {
            if (opaqueFormat) {
                sendRemoteCommand({
                    type: 'start-export',
                    preset: choices.selectedPreset,
                    startMode: choices.startMode,
                    opaqueFormat,
                    fps: choices.fps,
                });
            }
            return;
        }
        if (alphaFormat) {
            sendRemoteCommand({
                type: 'start-export',
                preset: choices.selectedPreset,
                startMode: choices.startMode,
                alphaFormat,
                fps: choices.fps,
            });
        }
    };

    const renderFormatOptions: ReadonlyArray<{ value: string; label: string }> = opaqueRender
        ? opaqueFormats.map(id => ({ value: id, label: t(OPAQUE_FORMAT_LABEL_KEYS[id]) }))
        : alphaFormats.map(id => ({ value: id, label: t(ALPHA_FORMAT_LABEL_KEYS[id]) }));
    const formatValue = opaqueRender ? (opaqueFormat ?? '') : (alphaFormat ?? '');

    // One status/explanation note, shown on the range row so the sheet keeps its three-row height.
    let note: { text: string; title?: string; error?: boolean } | null = null;
    if (status === 'error') {
        note = {
            text: exportState.error ? `${t('remote.error')}　${exportState.error}` : t('remote.error'),
            title: exportState.error ?? undefined,
            error: true,
        };
    } else if (status === 'done') {
        note = { text: t('remote.saved') };
    } else if (mode === 'record') {
        note = { text: t('remote.opaqueNote') };
    } else if (opaqueRender) {
        note = canRenderOpaque
            ? {
                text: t(isHardwareVideoEncoder(opaqueEncoder) ? 'remote.opaqueRenderGpuNote' : 'remote.opaqueRenderNote'),
                title: opaqueEncoder || undefined,
            }
            : { text: t('remote.opaqueNeedsFfmpeg'), title: t('remote.opaqueNeedsFfmpegHint') };
    } else if (!canExportAlpha) {
        note = { text: t('remote.alphaNeedsFfmpeg'), title: t('remote.alphaNeedsFfmpegHint') };
    }

    return (
        <>
            <div className="remote-rows">
                <div className="remote-row">
                    <span className="remote-row__label">{t('remote.rowExportMode')}</span>
                    <RemoteSeg<RemoteExportMode>
                        label={t('remote.rowExportMode')}
                        value={mode}
                        options={[
                            { value: 'record', label: t('remote.modeRecord') },
                            { value: 'render', label: t('remote.modeRender') },
                        ]}
                        onChange={choices.setMode}
                    />
                    {mode === 'render' && (
                        <RemoteSeg<RemoteExportBackground>
                            quiet
                            label={t('remote.rowBackground')}
                            value={transparent ? 'transparent' : 'opaque'}
                            options={[
                                { value: 'opaque', label: t('remote.exportOpaque') },
                                { value: 'transparent', label: t('remote.exportTransparent'), disabled: !canExportAlpha },
                            ]}
                            onChange={choices.setBackground}
                        />
                    )}
                    <span className="remote-row__space" />
                    <button
                        type="button"
                        disabled={startDisabled || selectedRenderUnavailable}
                        className="remote-btn remote-btn--primary"
                        style={REMOTE_NO_DRAG_STYLE}
                        onClick={onStart}
                    >
                        {t(mode === 'record'
                            ? 'remote.startRecording'
                            : opaqueRender ? 'remote.startOpaqueRendering' : 'remote.startRendering')}
                    </button>
                </div>
                <div className="remote-row">
                    <span className="remote-row__label">{t('remote.rowRange')}</span>
                    <RemoteSeg
                        label={t('remote.rowRange')}
                        value={choices.startMode}
                        options={[
                            { value: 'from-start', label: t('remote.exportFullSong') },
                            { value: 'current', label: t('remote.exportFromHere') },
                        ]}
                        onChange={choices.setStartMode}
                    />
                    {mode === 'render' && renderFormatOptions.length > 0 && (
                        <RemoteSeg<string>
                            quiet
                            label={t('remote.rowFormat')}
                            value={formatValue}
                            options={renderFormatOptions}
                            onChange={(value) => {
                                if (opaqueRender && isOpaqueVideoFormatId(value)) {
                                    choices.setOpaqueFormat(value);
                                } else if (!opaqueRender && isAlphaVideoFormatId(value)) {
                                    choices.setAlphaFormat(value);
                                }
                            }}
                        />
                    )}
                    {note && (
                        <>
                            <span className="remote-row__space" />
                            <span
                                className={note.error ? 'remote-row__note remote-row__note--error' : 'remote-row__note'}
                                role={note.error ? 'alert' : undefined}
                                title={note.title}
                            >
                                {note.text}
                            </span>
                        </>
                    )}
                </div>
                <div className="remote-row">
                    <span className="remote-row__label">{t('remote.rowSize')}</span>
                    <button
                        type="button"
                        className="remote-btn remote-btn--soft"
                        style={REMOTE_NO_DRAG_STYLE}
                        onClick={onOpenSize}
                    >
                        {formatRemoteSize(choices.selectedPreset.width, choices.selectedPreset.height)}
                        <ChevronRight size={12} />
                    </button>
                    {mode === 'render' && (
                        <>
                            <span className="remote-row__space" />
                            <span className="remote-row__label remote-row__label--trailing">{t('remote.rowFrameRate')}</span>
                            <RemoteSeg<VideoExportFrameRate>
                                label={t('remote.rowFrameRate')}
                                value={choices.fps}
                                options={VIDEO_EXPORT_FRAME_RATES.map(fps => ({ value: fps, label: String(fps) }))}
                                onChange={choices.setFps}
                            />
                        </>
                    )}
                </div>
            </div>
        </>
    );
};

export default RemoteExportTab;
