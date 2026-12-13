import type { LocalMetadataFillProgress } from '../../../../../services/localMetadataFillQueue';

// src/components/modal/settings/pages/localLibrary/fillStatus.ts
// The 本地曲库 page's status line once the background fill is idle: how it last ended, done, stopped by hand or given
// up on sources out of reach, are told apart.

export type LocalMetadataFillIdleStatusKey =
    | 'options.localLibraryFillDone'
    | 'options.localLibraryFillStopped'
    | 'options.localLibraryFillUnreachable'
    | 'options.localLibraryFillNever';

export const getLocalMetadataFillIdleStatusKey = (
    progress: Pick<LocalMetadataFillProgress, 'lastFinishedAt' | 'lastEnd'>,
): LocalMetadataFillIdleStatusKey => {
    if (progress.lastFinishedAt === null) return 'options.localLibraryFillNever';
    if (progress.lastEnd === 'stopped') return 'options.localLibraryFillStopped';
    if (progress.lastEnd === 'unreachable') return 'options.localLibraryFillUnreachable';
    return 'options.localLibraryFillDone';
};
