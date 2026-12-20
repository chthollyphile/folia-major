import { create } from 'zustand';

// src/components/modal/settings/pages/localLibrary/useLocalLibraryRestoreRequestStore.ts
// The palette's "restore file metadata for all local songs" asks here, and the 本地曲库 page answers with its own
// confirm dialog: the restore cannot be undone, so the palette never runs it by itself.

type LocalLibraryRestoreRequestState = {
    /** A restore asked for from outside the page, waiting for the page's confirm dialog to be answered. */
    requested: boolean;
    request: () => void;
    clear: () => void;
};

export const useLocalLibraryRestoreRequestStore = create<LocalLibraryRestoreRequestState>(set => ({
    requested: false,
    request: () => set({ requested: true }),
    clear: () => set({ requested: false }),
}));
