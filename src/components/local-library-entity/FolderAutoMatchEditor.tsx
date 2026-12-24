import { useEffect, useMemo, useRef, useState } from 'react';
import { CheckCheck, HardDrive, Info, Loader2, Square, WandSparkles } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { LocalSong } from '../../types';
import type { LocalLibraryAssignment } from '../../types/localLibrary';
import { useCrossSourceParticipants } from '../../hooks/useCrossSourceParticipants';
import {
    batchApplyConfirmedLocalSongMetadata,
    batchAutoMatchLocalSongMetadata,
    useImportedSnapshotForLocalSong,
    type FolderMetadataBatchOptions,
    type LocalSongMetadataMatchUpdate,
} from '../../services/localSongMetadataMatchService';
import type { OnlineMetadataCandidate } from '../../services/onlineMetadataSearchService';
import { getLocalSongAutoMatchSettings, useLocalLibrarySettingsStore } from '../../stores/useLocalLibrarySettingsStore';
import { getLocalSongFieldsToFill, isAnyLocalSongFieldSwitchOn } from '../../utils/localSongFieldPlan';
import { FolderSongPicker } from './FolderSongPicker';
import { folderAutoMatchOutcome, partitionFolderAutoMatchSongs, type FolderAutoMatchOutcome } from './folderAutoMatchStatus';

// src/components/local-library-entity/FolderAutoMatchEditor.tsx
// Runs and reports the metadata-and-cover folder batch while keeping manual song matching available. Each song says
// what really happened (filled, nothing to add, nothing missing, found only under another artist, not found); with no
// metadata switch on or no source to ask, nothing runs and the editor says why, with the way to the 本地曲库 settings.
// The songs found only under another artist are taken only once the user confirms them, for the songs still ticked.
// An option, off each time the editor opens, lets the matches replace the covers the files bring.

interface FolderAutoMatchEditorProps {
    songs: LocalSong[];
    assignments: LocalLibraryAssignment[];
    isDaylight: boolean;
    onManualMatch: (song: LocalSong) => void;
    onChanged: () => Promise<void>;
    /** Leaves the folder panel for the 本地曲库 settings page, where the online fill switches are. */
    onOpenLocalLibrarySettings: () => void;
}

const OUTCOME_KEYS: Record<FolderAutoMatchOutcome, string> = {
    filled: 'localLibrarySettings.folderMatch.filled',
    'nothing-new': 'localLibrarySettings.folderMatch.nothingNew',
    near: 'localLibrarySettings.folderMatch.near',
    'nothing-to-fill': 'localLibrarySettings.folderMatch.nothingToFill',
    'not-found': 'localLibrarySettings.folderMatch.notFound',
    failed: 'localLibrarySettings.folderMatch.failed',
    skipped: 'localLibrarySettings.folderMatch.skipped',
    'passed-over': 'localLibrarySettings.folderMatch.passedOver',
    'not-ready': 'localLibrarySettings.folderMatch.notReady',
};

const formatMatchCandidate = (candidate: OnlineMetadataCandidate) => [
    candidate.title,
    candidate.artists.map(artist => artist.name).join(', '),
    candidate.album?.name,
].filter(Boolean).join(' · ');

export const FolderAutoMatchEditor = ({ songs, assignments, isDaylight, onManualMatch, onChanged, onOpenLocalLibrarySettings }: FolderAutoMatchEditorProps) => {
    const { t } = useTranslation();
    const assignmentBySongId = useMemo(() => new Map(assignments.map(item => [item.songId, item])), [assignments]);
    // Picked at first: the songs a search could fill something in for, with the switches as they are now.
    const [selectedSongIds, setSelectedSongIds] = useState(() => new Set(songs
        .filter(song => !song.noAutoMatch
            && getLocalSongFieldsToFill(song, assignmentBySongId.get(song.id), getLocalSongAutoMatchSettings()).length > 0)
        .map(song => song.id)));
    const metadataSwitchOn = useLocalLibrarySettingsStore(isAnyLocalSongFieldSwitchOn);
    const coverSwitchOn = useLocalLibrarySettingsStore(state => state.autoMatchCover);
    const [replaceLocalCoverAsked, setReplaceLocalCoverAsked] = useState(false);
    const [allowDifferentAlbum, setAllowDifferentAlbum] = useState(false);
    const pickedByCover = useRef(new Set<string>());
    // Without the cover switch a match fills no cover at all, so there is nothing to replace with.
    const replaceLocalCover = replaceLocalCoverAsked && coverSwitchOn;
    const hasMetadataSource = useCrossSourceParticipants('metadata').ready.length > 0;
    const blockedReason = !metadataSwitchOn
        ? t('localLibrarySettings.folderMatch.switchesOff')
        : !hasMetadataSource ? t('localLibrarySettings.folderMatch.noSource') : null;
    const [running, setRunning] = useState(false);
    const [restoringLocalInfo, setRestoringLocalInfo] = useState(false);
    const [completed, setCompleted] = useState(0);
    const [progressTotal, setProgressTotal] = useState(0);
    const [statusBySongId, setStatusBySongId] = useState(new Map<string, string>());
    // The near candidates of the last search, kept until the song is reported again.
    const [nearBySongId, setNearBySongId] = useState(new Map<string, { candidate: OnlineMetadataCandidate; signature?: string }>());
    const abortControllerRef = useRef<AbortController | null>(null);
    const selectAllRef = useRef<HTMLInputElement | null>(null);
    const eligibleSongs = useMemo(() => songs.filter(song => !song.noAutoMatch), [songs]);
    const selectedCount = eligibleSongs.reduce((count, song) => count + Number(selectedSongIds.has(song.id)), 0);
    const allSelected = eligibleSongs.length > 0 && selectedCount === eligibleSongs.length;
    const localInfoCount = songs.length - eligibleSongs.length;
    const nearSongs = eligibleSongs.filter(song => {
        const near = nearBySongId.get(song.id);
        return selectedSongIds.has(song.id) && near && near.signature === song.fileSignature
            && getLocalSongFieldsToFill(song, assignmentBySongId.get(song.id), getLocalSongAutoMatchSettings(), { replaceLocalCover }).length > 0;
    });
    const busy = running || restoringLocalInfo;

    // Ticking the option picks the songs only it gives something to fill (their cover), unticking lets them go.
    const toggleReplaceLocalCover = () => {
        const next = !replaceLocalCoverAsked;
        setReplaceLocalCoverAsked(next);
        setAllowDifferentAlbum(false);
        const selected = new Set(selectedSongIds);
        if (next) {
            const settings = getLocalSongAutoMatchSettings();
            for (const song of eligibleSongs) {
                if (selected.has(song.id)) continue;
                const assignment = assignmentBySongId.get(song.id);
                if (getLocalSongFieldsToFill(song, assignment, settings).length === 0
                    && getLocalSongFieldsToFill(song, assignment, settings, { replaceLocalCover: true }).length > 0) {
                    pickedByCover.current.add(song.id);
                    selected.add(song.id);
                }
            }
        } else {
            pickedByCover.current.forEach(id => selected.delete(id));
            pickedByCover.current.clear();
        }
        setSelectedSongIds(selected);
    };

    useEffect(() => {
        if (selectAllRef.current) {
            selectAllRef.current.indeterminate = selectedCount > 0 && !allSelected;
        }
    }, [allSelected, selectedCount]);

    useEffect(() => {
        const eligibleSongIds = new Set(eligibleSongs.map(song => song.id));
        setSelectedSongIds(current => new Set([...current].filter(songId => eligibleSongIds.has(songId))));
    }, [eligibleSongs]);

    const describeUpdate = (update: LocalSongMetadataMatchUpdate): string => {
        const outcome = folderAutoMatchOutcome(update);
        const text = t(OUTCOME_KEYS[outcome]);
        const shownCandidate = outcome === 'filled' ? update.candidate : outcome === 'near' ? update.nearCandidate : undefined;
        const candidateText = shownCandidate ? formatMatchCandidate(shownCandidate) : '';
        const coverFailed = update.status === 'matched-cover-failed' ? t('localLibrarySettings.folderMatch.coverFailed') : '';
        return [text, candidateText, coverFailed].filter(Boolean).join(' · ');
    };

    const report = (update: LocalSongMetadataMatchUpdate, signature?: string) => {
        setCompleted(value => value + 1);
        setStatusBySongId(current => new Map(current).set(update.songId, describeUpdate(update)));
        setNearBySongId((current) => {
            if (!update.nearCandidate && !current.has(update.songId)) return current;
            const next = new Map(current);
            if (update.nearCandidate) next.set(update.songId, { candidate: update.nearCandidate, signature });
            else next.delete(update.songId);
            return next;
        });
    };

    // One cancellable pass over `total` songs, `done` of them already reported.
    const runPass = async (total: number, done: number, pass: (options: FolderMetadataBatchOptions) => Promise<unknown>) => {
        const controller = new AbortController();
        abortControllerRef.current = controller;
        setRunning(true);
        setProgressTotal(total);
        setCompleted(done);
        try {
            const signatures = new Map(songs.map(song => [song.id, song.fileSignature]));
            await pass({
                signal: controller.signal, concurrency: 2, replaceLocalCover, allowDifferentAlbum,
                onUpdate: update => report(update, signatures.get(update.songId)),
            });
            await onChanged();
        } finally {
            abortControllerRef.current = null;
            setAllowDifferentAlbum(false);
            setRunning(false);
        }
    };

    const run = async () => {
        const selectedSongs = songs.filter(song => selectedSongIds.has(song.id));
        if (selectedSongs.length === 0 || blockedReason) return;
        const { toSearch, settled } = partitionFolderAutoMatchSongs(
            selectedSongs,
            assignmentBySongId,
            getLocalSongAutoMatchSettings(),
            { replaceLocalCover },
        );
        // Known without a search: said at once, without asking any source.
        setStatusBySongId(new Map(settled.map(({ song, outcome }) => [song.id, t(OUTCOME_KEYS[outcome])])));
        setNearBySongId(new Map());
        await runPass(selectedSongs.length, settled.length, options => batchAutoMatchLocalSongMetadata(toSearch, options));
    };

    const takeNearCandidates = async () => {
        const confirmed = nearSongs.flatMap((song) => {
            const candidate = nearBySongId.get(song.id)?.candidate;
            return candidate ? [{ song, candidate }] : [];
        });
        if (confirmed.length === 0 || blockedReason) return;
        await runPass(confirmed.length, 0, options => batchApplyConfirmedLocalSongMetadata(confirmed, options));
    };

    const useLocalInfo = async () => {
        const songIds = eligibleSongs.filter(song => selectedSongIds.has(song.id)).map(song => song.id);
        if (songIds.length === 0) return;
        setRestoringLocalInfo(true);
        try {
            await Promise.all(songIds.map(useImportedSnapshotForLocalSong));
            const restoredIds = new Set(songIds);
            setSelectedSongIds(current => new Set([...current].filter(songId => !restoredIds.has(songId))));
            await onChanged();
        } catch (error) {
            console.error('[LocalMusic] Failed to restore imported snapshots:', error);
            window.alert(t('localMusic.entityOperationFailed'));
        } finally {
            setRestoringLocalInfo(false);
        }
    };

    return (
        <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                    <div className="text-sm font-bold">{t('localMusic.batchMetadataMatch')}</div>
                    <div className="mt-1 text-xs opacity-55">{t('localMusic.batchMetadataMatchHint')}</div>
                </div>
                {running ? (
                    <button type="button" onClick={() => abortControllerRef.current?.abort()} className="flex items-center gap-2 rounded-xl bg-red-500/15 px-4 py-2 text-sm font-bold text-red-500">
                        <Square size={14} /> {t('localMusic.cancelMatch')} ({completed}/{progressTotal})
                    </button>
                ) : (
                    <div className="flex flex-wrap items-center gap-2">
                        <button type="button" disabled={selectedCount === 0 || busy} onClick={() => void useLocalInfo()} className="flex items-center gap-2 rounded-xl border border-amber-500/35 bg-amber-500/10 px-4 py-2 text-sm font-bold text-amber-500 disabled:opacity-35">
                            {restoringLocalInfo ? <Loader2 size={15} className="animate-spin" /> : <HardDrive size={15} />}
                            {t('localMusic.useLocalInfoForSelected', { count: selectedCount })}
                        </button>
                        <button type="button" disabled={selectedCount === 0 || busy || blockedReason !== null} onClick={() => void run()} className="flex items-center gap-2 rounded-xl bg-blue-500 px-4 py-2 text-sm font-bold text-white disabled:opacity-35">
                            <WandSparkles size={15} /> {t('localMusic.startAutoMatch', { count: selectedCount })}
                        </button>
                    </div>
                )}
            </div>
            {blockedReason && (
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-xl border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-500">
                    <Info size={14} className="shrink-0" />
                    <span className="min-w-0 flex-1">{blockedReason}</span>
                    <button type="button" onClick={onOpenLocalLibrarySettings} className="font-bold underline underline-offset-2">
                        {t('localLibrarySettings.folderMatch.openSettings')}
                    </button>
                </div>
            )}
            {!running && nearSongs.length > 0 && (
                <div className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-xl border border-blue-500/30 bg-blue-500/10 px-3 py-2 text-xs">
                    <Info size={14} className="shrink-0 text-blue-500" />
                    <span className="min-w-0 flex-1">{t('localLibrarySettings.folderMatch.nearHint', { count: nearSongs.length })}</span>
                    <button type="button" disabled={busy || blockedReason !== null} onClick={() => void takeNearCandidates()} className="flex items-center gap-1.5 rounded-lg bg-blue-500 px-3 py-1.5 font-bold text-white disabled:opacity-35">
                        <CheckCheck size={14} /> {t('localLibrarySettings.folderMatch.applyNear', { count: nearSongs.length })}
                    </button>
                </div>
            )}
            <label className="flex w-fit flex-wrap items-center gap-x-2 gap-y-1 text-xs font-semibold">
                <input
                    type="checkbox"
                    checked={replaceLocalCover}
                    disabled={busy || !coverSwitchOn}
                    onChange={toggleReplaceLocalCover}
                    className="h-4 w-4 cursor-pointer accent-blue-500 disabled:cursor-not-allowed"
                />
                <span className={coverSwitchOn ? undefined : 'opacity-45'}>{t('localLibrarySettings.folderMatch.replaceCover')}</span>
                <span className="font-normal opacity-45">
                    {t(coverSwitchOn ? 'localLibrarySettings.folderMatch.replaceCoverHint' : 'localLibrarySettings.folderMatch.replaceCoverSwitchOff')}
                </span>
            </label>
            {replaceLocalCover && (
                <label className="ml-6 flex w-fit items-center gap-2 text-xs">
                    <input
                        type="checkbox"
                        checked={allowDifferentAlbum}
                        disabled={busy}
                        onChange={event => setAllowDifferentAlbum(event.target.checked)}
                        className="h-4 w-4 cursor-pointer accent-blue-500 disabled:cursor-not-allowed"
                    />
                    {t('localLibrarySettings.folderMatch.allowDifferentAlbum')}
                </label>
            )}
            {running && (
                <div className="h-1.5 overflow-hidden rounded-full bg-current/10">
                    <div className="h-full rounded-full bg-blue-500 transition-[width]" style={{ width: `${progressTotal ? completed / progressTotal * 100 : 0}%` }} />
                </div>
            )}
            <label className="flex w-fit items-center gap-2 text-xs font-semibold">
                <input
                    ref={selectAllRef}
                    type="checkbox"
                    checked={allSelected}
                    disabled={busy || eligibleSongs.length === 0}
                    onChange={() => {
                        pickedByCover.current.clear();
                        setSelectedSongIds(allSelected ? new Set() : new Set(eligibleSongs.map(song => song.id)));
                    }}
                    className="h-4 w-4 cursor-pointer accent-blue-500 disabled:cursor-not-allowed"
                />
                <span>{t(allSelected ? 'localMusic.deselectAllSongs' : 'localMusic.selectAllSongs')}</span>
                <span className="opacity-45">({selectedCount}/{eligibleSongs.length})</span>
                {localInfoCount > 0 && <span className="text-amber-500/90">{t('localMusic.localInfoSkippedCount', { count: localInfoCount })}</span>}
            </label>
            <FolderSongPicker
                songs={songs}
                selectedSongIds={selectedSongIds}
                onToggle={songId => {
                    pickedByCover.current.delete(songId);
                    const next = new Set(selectedSongIds);
                    if (next.has(songId)) next.delete(songId); else next.add(songId);
                    setSelectedSongIds(next);
                }}
                onManualMatch={onManualMatch}
                manualMatchLabel={t('localMusic.matchMetadataAction')}
                statusBySongId={statusBySongId}
                disabled={busy}
                isDaylight={isDaylight}
            />
            {running && <div className="flex items-center justify-center gap-2 text-xs opacity-55"><Loader2 size={13} className="animate-spin" />{t('localMusic.matchingMetadata')}</div>}
        </div>
    );
};
