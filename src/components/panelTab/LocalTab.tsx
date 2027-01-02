import React, { useEffect, useMemo, useState } from 'react';
import { UnifiedSong, ReplayGainMode } from '../../types';
import { FileAudio, TriangleAlert } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import { getLyricProviderLabel } from '../../utils/lyrics/lyricSourceLabels';
import { detectLyricFileIssues } from '../../utils/lyrics/lyricFileIssues';
import { getLocalSong } from '../../services/db';
import { getLocalLibraryAssignment } from '../../services/localLibraryEntityRepository';
import { isLocalSongLyricSearchStopped } from '../../services/localLyricsMatch';
import { isSuppliedForNoLyrics } from '../../services/hostExtensionHooks';
import {
    LOCAL_LYRIC_SEARCH_STOP_EVENT,
    LOCAL_MUSIC_UPDATED_EVENT,
    LOCAL_SONGS_PATCHED_EVENT,
    type LocalSongsPatchedDetail,
} from '../../services/localMusicEvents';
import type { ActiveLocalLyricsSource, LocalSong } from '../../types';
import type { LocalLibraryAssignment } from '../../types/localLibrary';
import { isLocalPlaybackSong } from '../../utils/appPlaybackGuards';
import { usePlaybackStore } from '../../stores/usePlaybackStore';
import { useLyricSettingsStore } from '../../stores/useLyricSettingsStore';
import SourceTab from './SourceTab';
import { EmptyState } from './shell/EmptyState';
import { getEditableLocalSongId } from '../app/local-song-edit/localSongEdit';
import { useCrossSourceParticipants } from '../../hooks/useCrossSourceParticipants';
import { LocalSongMetadataGroup } from './local/LocalSongMetadataGroup';
import {
    listLocalLyricSources,
    resolveLocalLyricOrigin,
    resolveShownLocalSongFieldSources,
    type LocalLyricOrigin,
} from './local/localSongSources';

// src/components/panelTab/LocalTab.tsx
// The song's tab for a local file: reads the song's record and its assignment from the library and hands SourceTab
// what it shows for it, in groups by what they act on: the lyrics, the song's metadata (where its fields come from,
// matching, and the restore to the file's metadata), the audio gain and the file.

interface LocalTabProps {
    currentSong: UnifiedSong;
    onMatchOnline: () => void;
    onUpdateLocalLyrics: (content: string, isTranslation: boolean, fileName?: string) => Promise<boolean>;
    onChangeLyricsSource: (source: 'local' | 'embedded' | 'online') => void;
    replayGainMode: ReplayGainMode;
    onChangeReplayGainMode: (mode: ReplayGainMode) => void;
    lyricTimelineOffsetMs: number;
    onLyricTimelineOffsetChange: (offsetMs: number) => void;
    isDaylight: boolean;
}

type LoadedLocalSong = {
    songId: string;
    data: LocalSong | null;
    assignment?: LocalLibraryAssignment;
    /** Its automatic lyric search is stopped after misses in a row (services/localLyricSearchStop.ts). */
    lyricSearchStopped?: boolean;
};

const formatBytes = (bytes: number) => {
    if (bytes === 0) return '0 B';
    const k = 1024;
    const sizes = ['B', 'KB', 'MB', 'GB'];
    const i = Math.floor(Math.log(bytes) / Math.log(k));
    return parseFloat((bytes / Math.pow(k, i)).toFixed(2)) + ' ' + sizes[i];
};

/**
 * The name of the lyric source a song's online lyric came from. Empty when that source is not installed (its mod is
 * gone): the source has no name then.
 */
const matchedLyricSourceName = (song: LocalSong): string => (
    getLyricProviderLabel(song.matchedLyricsSource, song.matchedLyricsProviderPlatform)
);

/** A lyric source's name in the choice between several. */
const lyricSourceLabel = (song: LocalSong, source: ActiveLocalLyricsSource, t: TFunction): string => {
    if (source === 'local') return t('localMusic.statusLocal');
    if (source === 'embedded') return t('localMusic.statusEmbedded');
    return matchedLyricSourceName(song) || t('localMusic.statusOnline');
};

const lyricOriginText = (song: LocalSong, origin: LocalLyricOrigin, t: TFunction): string => {
    switch (origin) {
        case 'file': return t('localMusic.lyricOriginFile');
        case 'upload': return t('localMusic.lyricOriginUpload');
        case 'embedded': return t('localMusic.lyricOriginEmbedded');
        case 'online':
        case 'manual': {
            const how = origin === 'online' ? t('localMusic.lyricOriginOnline') : t('localMusic.lyricOriginManual');
            const source = matchedLyricSourceName(song);
            return source ? `${how} · ${source}` : how;
        }
        case 'pure-music': return t('localMusic.statusPureMusic');
        case 'mod': return t('localMusic.lyricOriginMod');
        case 'stopped': return t('localMusic.lyricOriginSearchStopped');
        case 'none': return t('localMusic.statusNone');
    }
};

const LocalTab: React.FC<LocalTabProps> = ({
    currentSong,
    onMatchOnline,
    onUpdateLocalLyrics,
    onChangeLyricsSource,
    replayGainMode,
    onChangeReplayGainMode,
    lyricTimelineOffsetMs,
    onLyricTimelineOffsetChange,
    isDaylight
}) => {
    const { t } = useTranslation();
    const activeSource = usePlaybackStore(state => state.activeLocalLyricsSource);
    const lyricsFromMod = usePlaybackStore(state => isSuppliedForNoLyrics(state.lyrics));
    const localLyricsPriority = useLyricSettingsStore(state => state.localLyricsPriority);

    const [loaded, setLoaded] = useState<LoadedLocalSong | null>(null);
    // Counts the library's word that this song's record or assignment changed; each one reads them again.
    const [revision, setRevision] = useState(0);
    // Whether the song's lyric search is stopped depends on the sources it would ask: one that joins lets it go again.
    // Read again when they come or go (a fallback turned on or off shows on the next read).
    const lyricSearchSources = useCrossSourceParticipants('lyrics').ready.join();
    // "Best lyric" turned on lets it go too.
    const autoUseBestLyric = useLyricSettingsStore(state => state.autoUseBestLyric);
    const localSongId = currentSong.localRef?.songId;
    const isLocalSong = isLocalPlaybackSong(currentSong);
    const editableLocalSongId = getEditableLocalSongId(currentSong);
    const isLocalDataLoading = Boolean(localSongId && loaded?.songId !== localSongId);
    // While the playing song's record is being read, the record read last stays on screen, out of
    // reach: the panel is as tall as its tab, so an empty moment would fold it and open it again.
    const localData = localSongId ? loaded?.data ?? null : null;
    const assignment = localSongId ? loaded?.assignment : undefined;

    // A write can change where the song's fields come from and leave what it shows as it was (a match that picked the
    // values already shown, a restore to file values equal to the online ones, an assignment moved to an entity of the
    // same name). The player then keeps its song as it is, so the tab listens to the library itself.
    useEffect(() => {
        if (!localSongId) return;
        const reread = () => setRevision(value => value + 1);
        const rereadIfThisSong = (event: Event) => {
            if ((event as CustomEvent<LocalSongsPatchedDetail>).detail.songIds.includes(localSongId)) reread();
        };
        window.addEventListener(LOCAL_MUSIC_UPDATED_EVENT, reread);
        window.addEventListener(LOCAL_SONGS_PATCHED_EVENT, rereadIfThisSong);
        window.addEventListener(LOCAL_LYRIC_SEARCH_STOP_EVENT, rereadIfThisSong);
        return () => {
            window.removeEventListener(LOCAL_MUSIC_UPDATED_EVENT, reread);
            window.removeEventListener(LOCAL_SONGS_PATCHED_EVENT, rereadIfThisSong);
            window.removeEventListener(LOCAL_LYRIC_SEARCH_STOP_EVENT, rereadIfThisSong);
        };
    }, [localSongId]);

    useEffect(() => {
        let active = true;
        if (!localSongId) {
            return;
        }
        Promise.all([
            getLocalSong(localSongId),
            // Without its assignment the song shows the file's artists and album, and the tab names them so.
            getLocalLibraryAssignment(localSongId).catch((error: unknown) => {
                console.warn('[LocalTab] Reading the song\'s assignment failed:', error);
                return undefined;
            }),
        ]).then(async ([data, readAssignment]) => {
            // Whether its lyric search is stopped reads what the search would ask now; a failure to tell says no.
            const lyricSearchStopped = data
                ? await isLocalSongLyricSearchStopped(data).catch((error: unknown) => {
                    console.warn('[LocalTab] Reading whether the song\'s lyric search is stopped failed:', error);
                    return false;
                })
                : false;
            if (active) {
                setLoaded({ songId: localSongId, data: data ?? null, assignment: readAssignment, lyricSearchStopped });
            }
        }, (error: unknown) => {
            // Unreadable: the tab says the song is not in the library rather than keep another song's record. Read again
            // for the song already shown (after a library event), it keeps what it shows.
            console.warn('[LocalTab] Reading the song\'s record failed:', error);
            if (active) {
                setLoaded(previous => (previous?.songId === localSongId ? previous : { songId: localSongId, data: null }));
            }
        });
        return () => { active = false; };
    // A lyric source change keeps the same song id; the controller refreshes the current-song snapshot after persisting
    // it, and that is read again here too.
    }, [localSongId, currentSong, revision, lyricSearchSources, autoUseBestLyric]);

    const lyricSources = useMemo(() => (
        localData ? listLocalLyricSources(localData).map(key => ({ key, label: lyricSourceLabel(localData, key, t) })) : []
    ), [localData, t]);
    const fieldSources = useMemo(
        () => (localData ? resolveShownLocalSongFieldSources(localData, assignment) : null),
        [localData, assignment],
    );
    const localLyricFileIssues = useMemo(
        () => detectLyricFileIssues(localData?.localLyricsContent, localData?.localLyricsFormat),
        [localData?.localLyricsContent, localData?.localLyricsFormat]
    );

    if (!isLocalSong) {
        return null;
    }

    // Nothing has been read yet.
    if (localSongId && !loaded) {
        return <div aria-busy="true" />;
    }

    if (!localData) {
        return (
            <EmptyState icon={<FileAudio size={28} />}>
                {t('status.localSongNotInLibrary')}
            </EmptyState>
        );
    }

    const lyricOriginKind = resolveLocalLyricOrigin(
        localData,
        activeSource,
        localLyricsPriority,
        lyricsFromMod,
        loaded?.lyricSearchStopped === true,
    );
    const lyricOrigin = lyricOriginText(localData, lyricOriginKind, t);
    const lyricOriginTitle = lyricOriginKind === 'stopped' ? t('localMusic.lyricOriginSearchStoppedHint') : undefined;
    // Several sources are a choice, which names them but not how the one in use came: that goes under the row's
    // name. One source or none is named by where it comes from, in the row itself.
    const isLyricChoice = lyricSources.length > 1;

    return (
        <div inert={isLocalDataLoading}>
            {activeSource === 'local' && localLyricFileIssues.includes('translation-shifted-to-end-time') && (
                <div
                    role="alert"
                    className={`mx-1 mb-2 space-y-1.5 rounded-[10px] px-3 py-2.5 text-xs leading-relaxed ${isDaylight ? 'bg-amber-500/15 text-amber-800' : 'bg-amber-400/10 text-amber-200'}`}
                >
                    <div className="flex items-center gap-1.5 font-semibold">
                        <TriangleAlert size={13} className="shrink-0" />
                        {t('localMusic.lyricFileIssueShiftedTitle')}
                    </div>
                    <p className="opacity-90">{t('localMusic.lyricFileIssueShiftedBody')}</p>
                    <p className="opacity-90">{t('localMusic.lyricFileIssueShiftedFix')}</p>
                </div>
            )}
            <SourceTab
                key={localSongId}
                // A lone entry is shown as a name, not as a choice, so its key is never picked.
                lyricSources={isLyricChoice ? lyricSources : [{ key: lyricSources[0]?.key ?? 'online', label: lyricOrigin, title: lyricOriginTitle }]}
                activeLyricSource={activeSource}
                lyricHint={isLyricChoice ? <span title={lyricOriginTitle}>{lyricOrigin}</span> : undefined}
                onChangeLyricSource={onChangeLyricsSource}
                onMatchOnline={onMatchOnline}
                onImportLyrics={(content, fileName) => onUpdateLocalLyrics(content, false, fileName)}
                metadataGroup={editableLocalSongId && fieldSources
                    ? <LocalSongMetadataGroup songId={editableLocalSongId} sources={fieldSources} />
                    : undefined}
                gainValues={{
                    trackGain: localData.replayGainTrackGain ?? localData.replayGain,
                    albumGain: localData.replayGainAlbumGain,
                }}
                replayGainMode={replayGainMode}
                onChangeReplayGainMode={onChangeReplayGainMode}
                lyricTimelineOffsetMs={lyricTimelineOffsetMs}
                onLyricTimelineOffsetChange={onLyricTimelineOffsetChange}
                facts={[
                    { label: t('localMusic.filename'), value: localData.fileName },
                    {
                        label: t('localMusic.size'),
                        value: `${formatBytes(localData.fileSize)}${localData.bitrate ? ` / ${Math.round(localData.bitrate / 1000)} kbps` : ''}`,
                    },
                ]}
                isDaylight={isDaylight}
            />
        </div>
    );
};

export default LocalTab;
