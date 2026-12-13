import React, { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useShallow } from 'zustand/react/shallow';
import ConfirmDialog from '../../../../shared/ConfirmDialog';
import { useCrossSourceParticipants } from '../../../../../hooks/useCrossSourceParticipants';
import {
    cancelLocalMetadataFill,
    canFillMissingLocalMetadata,
    fillAllMissingLocalMetadata,
    restoreAutoMatchedMetadata,
} from '../../../../../services/localMetadataFill';
import { useLocalLibrarySettingsStore, type LocalSongAutoMatchSettingKey } from '../../../../../stores/useLocalLibrarySettingsStore';
import { setStatusMessage } from '../../../../../stores/useStatusMessageStore';
import { isAnyLocalSongFieldSwitchOn } from '../../../../../utils/localSongFieldPlan';
import { Button, Group, Progress, Reveal, Row, Status, Toggle, useSettingsKitTheme, type SettingsOptionDef } from '../../kit';
import { getLocalMetadataFillIdleStatusKey } from './fillStatus';
import { FILL, O } from './options';
import { useLocalLibraryRestoreRequestStore } from './useLocalLibraryRestoreRequestStore';
import { useLocalMetadataCoverProgress, useLocalMetadataFillProgress, useLocalMetadataFillRate } from './useLocalMetadataFillProgress';

// src/components/modal/settings/pages/localLibrary/OnlineFillGroup.tsx
// The 在线补全 group: the five switches for what an online match may fill in on a local song, the background fill's
// progress (songs processed, speed, a pause after many failed searches, the cover downloads after it), "match all
// missing" and "restore all to the file's metadata" (asked first: it cannot be undone).

/** Whole songs from ten a minute up; one decimal below, where rounding would hide the pace. */
const formatRate = (rate: number) => (rate >= 10 ? String(Math.round(rate)) : rate.toFixed(1));

const SWITCHES: ReadonlyArray<{ key: LocalSongAutoMatchSettingKey; option: SettingsOptionDef; hintKey: string }> = [
    { key: 'autoMatchLyrics', option: O.autoMatchLyrics, hintKey: 'options.localLibraryAutoMatchLyricsDesc' },
    { key: 'autoMatchTitle', option: O.autoMatchTitle, hintKey: 'options.localLibraryAutoMatchMetadataDesc' },
    { key: 'autoMatchArtists', option: O.autoMatchArtists, hintKey: 'options.localLibraryAutoMatchMetadataDesc' },
    { key: 'autoMatchAlbum', option: O.autoMatchAlbum, hintKey: 'options.localLibraryAutoMatchAlbumDesc' },
    { key: 'autoMatchCover', option: O.autoMatchCover, hintKey: 'options.localLibraryAutoMatchCoverDesc' },
];

export const OnlineFillGroup: React.FC = () => {
    const { t } = useTranslation();
    const { isDaylight } = useSettingsKitTheme();
    const switches = useLocalLibrarySettingsStore(useShallow(state => ({
        autoMatchLyrics: state.autoMatchLyrics,
        autoMatchTitle: state.autoMatchTitle,
        autoMatchArtists: state.autoMatchArtists,
        autoMatchAlbum: state.autoMatchAlbum,
        autoMatchCover: state.autoMatchCover,
    })));
    const setSwitch = useLocalLibrarySettingsStore(state => state.setAutoMatchSetting);
    const progress = useLocalMetadataFillProgress();
    const covers = useLocalMetadataCoverProgress();
    // Only while songs are waiting or being searched: with just retry timers left, or paused, there is no pace to show.
    const searching = progress.pending + progress.running > 0 && progress.pausedUntil === null;
    const rate = useLocalMetadataFillRate(searching, progress.completed);
    // Re-renders when a source comes or goes; whether the button works is asked of the same predicate the command uses.
    const metadataSources = useCrossSourceParticipants('metadata');
    const canFill = canFillMissingLocalMetadata();
    const restoreRequested = useLocalLibraryRestoreRequestStore(state => state.requested);
    const clearRestoreRequest = useLocalLibraryRestoreRequestStore(state => state.clear);
    const [asking, setAsking] = useState(false);
    const [busy, setBusy] = useState<'filling' | 'restoring' | null>(null);

    const allOff = SWITCHES.every(({ key }) => !switches[key]);
    const metadataOff = !isAnyLocalSongFieldSwitchOn(switches);
    const fillUnavailableHint = metadataOff
        ? t('options.localLibraryFillMissingSwitchesOff')
        : metadataSources.ready.length === 0 ? t('options.localLibraryFillMissingNoSource') : null;

    const fillMissing = async () => {
        setBusy('filling');
        try {
            const count = await fillAllMissingLocalMetadata();
            setStatusMessage({
                type: count > 0 ? 'success' : 'info',
                text: count > 0 ? t('options.localLibraryFillQueued', { count }) : t('options.localLibraryFillNothingMissing'),
            });
        } catch (error) {
            console.error('[LocalLibrarySettings] Queueing the songs with missing metadata failed:', error);
            setStatusMessage({ type: 'error', text: t('options.localLibraryFillMissingFailed') });
        } finally {
            setBusy(null);
        }
    };

    const closeConfirm = () => {
        setAsking(false);
        clearRestoreRequest();
    };

    const restoreAll = async () => {
        closeConfirm();
        setBusy('restoring');
        try {
            const changed = await restoreAutoMatchedMetadata('all');
            setStatusMessage({
                type: changed.length > 0 ? 'success' : 'info',
                text: changed.length > 0 ? t('options.localLibraryRestoreAllDone', { count: changed.length }) : t('options.localLibraryRestoreAllNothing'),
            });
        } catch (error) {
            console.error('[LocalLibrarySettings] Restoring the file metadata failed:', error);
            setStatusMessage({ type: 'error', text: t('options.localLibraryRestoreAllFailed') });
        } finally {
            setBusy(null);
        }
    };

    const queued = progress.pending + progress.waitingRetry;
    const progressText = (() => {
        if (progress.pausedUntil !== null) {
            const time = new Date(progress.pausedUntil).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
            return t('options.localLibraryFillPaused', { time });
        }
        if (progress.active) return t('options.localLibraryFillRunning', { running: progress.running, queued });
        if (covers.active) return t('options.localLibraryFillCoversOnly');
        const key = getLocalMetadataFillIdleStatusKey(progress);
        return progress.lastFinishedAt === null ? t(key) : t(key, { time: new Date(progress.lastFinishedAt).toLocaleString() });
    })();
    // Songs processed are on the progress bar; the hint has the speed and the covers.
    const progressDetails = [
        searching
            ? rate === null ? t('options.localLibraryFillRateCalculating') : t('options.localLibraryFillRate', { rate: formatRate(rate) })
            : null,
        covers.active ? t('options.localLibraryFillCovers', { running: covers.running, waiting: covers.waiting }) : null,
        covers.failed > 0 ? t('options.localLibraryFillCoversFailed', { count: covers.failed }) : null,
    ].filter(Boolean).join(' · ');

    return (
        <Group def={FILL} foot={t('options.localLibraryOnlineFillFoot')}>
            {SWITCHES.map(({ key, option, hintKey }) => (
                <Row key={key} option={option} hint={t(hintKey)} note={key === 'autoMatchLyrics' ? undefined : t('options.localLibraryAutoMatchOffNote')}>
                    <Toggle checked={switches[key]} onChange={enabled => setSwitch(key, enabled)} />
                </Row>
            ))}
            <Reveal when={allOff}>
                <Row notice={t('options.localLibraryAllOff')} />
            </Reveal>
            <Row
                label={(
                    <Status tone={progress.pausedUntil !== null ? 'warn' : progress.active || covers.active ? 'ok' : undefined}>
                        {progressText}
                    </Status>
                )}
                hint={progressDetails || undefined}
            >
                {(progress.active || covers.active || progress.pausedUntil !== null) && (
                    <>
                        {progress.active && (
                            <Progress value={progress.total > 0 ? progress.completed / progress.total : 0}>
                                {`${progress.completed} / ${progress.total}`}
                            </Progress>
                        )}
                        <Button onClick={cancelLocalMetadataFill}>{t('options.localLibraryFillCancel')}</Button>
                    </>
                )}
            </Row>
            <Row option={O.fillMissing} hint={fillUnavailableHint ?? t('options.localLibraryFillMissingDesc')}>
                <Button onClick={() => void fillMissing()} disabled={!canFill || busy !== null}>
                    {t('options.localLibraryFillMissingAction')}
                </Button>
            </Row>
            <Row option={O.restoreAll} hint={t('options.localLibraryRestoreAllDesc')}>
                <Button onClick={() => setAsking(true)} disabled={busy !== null}>
                    {t(busy === 'restoring' ? 'options.localLibraryRestoreAllRunning' : 'options.localLibraryRestoreAllAction')}
                </Button>
            </Row>
            <ConfirmDialog
                isOpen={(asking || restoreRequested) && busy !== 'restoring'}
                title={t('options.localLibraryRestoreAll')}
                description={t('options.localLibraryRestoreAllConfirm')}
                confirmText={t('options.localLibraryRestoreAllAction')}
                confirmVariant="danger"
                isDaylight={isDaylight}
                onConfirm={() => void restoreAll()}
                onClose={closeConfirm}
            />
        </Group>
    );
};

export default OnlineFillGroup;
