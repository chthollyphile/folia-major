import React, { useContext } from 'react';
import { Pencil } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { songToExportMetadata } from '../../services/lyricExport/lyricCacheMetadata';
import { untransformedLyrics } from '../../services/hostExtensionHooks';
import { getLyricSegmentationRecord } from '../../stores/useLyricSegmentationStore';
import { lyricsBeforeRules } from '../../utils/lyrics/lyricLineRules';
import { applyLyricWordSegmentation } from '../../utils/lyrics/lyricSegmentationRecord';
import type { LyricData } from '../../types';
import { usePlaybackStore } from '../../stores/usePlaybackStore';
import { getPlaybackSongKey, isLocalPlaybackSong, isNavidromePlaybackSong } from '../../utils/appPlaybackGuards';
import { PanelIconButton } from '../panelTab/shell/PanelIconButton';
import { FiaEditorContext } from './FiaEditorHost';

// Start before display filters unless a mod supplied the only lyrics on an empty song.
function editableSource(shown: LyricData | null) {
    const raw = lyricsBeforeRules(untransformedLyrics(shown));
    return raw?.lines.length ? raw : shown;
}

export function EditLyricsButton({ apply }: { apply?: (content: string, name: string) => Promise<boolean> }) {
    const open = useContext(FiaEditorContext);
    const { t } = useTranslation();
    const available = usePlaybackStore(state => Boolean(state.currentSong && !state.transitionDisplay && editableSource(state.lyrics)?.lines.length));
    if (!open) return null;
    const edit = () => {
        const { currentSong: song, lyrics: shown, activeLocalLyricsSource, lyricTimelineOffsetMs, transitionDisplay } = usePlaybackStore.getState();
        const lyrics = applyLyricWordSegmentation(editableSource(shown), getLyricSegmentationRecord());
        if (!song || !lyrics?.lines.length || transitionDisplay) return;
        const songKey = getPlaybackSongKey(song);
        open({
            entry: {
                songKey, lyrics,
                song: { ...songToExportMetadata(song), key: songKey },
                source: isLocalPlaybackSong(song) ? activeLocalLyricsSource ?? 'local'
                    : isNavidromePlaybackSong(song) ? 'navidrome' : song.onlineLyricsState?.lyricsSource === 'imported' ? 'imported' : 'online',
                offsetMs: lyricTimelineOffsetMs,
            },
            apply,
        });
    };
    return (
        <PanelIconButton label={t('fia.title')} size="s" onClick={edit} disabled={!available} aria-haspopup="dialog">
            <Pencil size={15} />
        </PanelIconButton>
    );
}
