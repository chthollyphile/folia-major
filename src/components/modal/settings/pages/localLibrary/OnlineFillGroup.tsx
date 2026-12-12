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
import { FILL, O } from './options';
import { useLocalLibraryRestoreRequestStore } from './useLocalLibraryRestoreRequestStore';
import { useLocalMetadataFillProgress } from './useLocalMetadataFillProgress';

// src/components/modal/settings/pages/localLibrary/OnlineFillGroup.tsx
// The 在线补全 group: the five switches for what an online match may fill in on a local song, the background fill's
// progress, "match all missing" and "restore all to the file's metadata" (asked first: it cannot be undone).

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
    const progressText = progress.active
        ? t('options.localLibraryFillRunning', { running: progress.running, queued })
        : progress.lastFinishedAt
            ? t('options.localLibraryFillDone', { time: new Date(progress.lastFinishedAt).toLocaleString() })
            : t('options.localLibraryFillNever');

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
            <Row label={<Status tone={progress.active ? 'ok' : undefined}>{progressText}</Status>}>
                {progress.active && (
                    <>
                        <Progress value={progress.total > 0 ? progress.completed / progress.total : 0}>
                            {`${progress.completed} / ${progress.total}`}
                        </Progress>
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
