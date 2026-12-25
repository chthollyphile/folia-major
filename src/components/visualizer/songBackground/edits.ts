// Settle pending slider changes before replacing the displayed song.
const finishers = new Set<() => void>();
let layerInUse: ((id: string) => boolean) | undefined;
let waitForWrites: (() => Promise<void>) | undefined;

// If a desktop library is unavailable, keep the file until its references can be checked.
export const isLockedLayerImage = (id: string) => layerInUse?.(id)
    ?? (typeof window !== 'undefined' && !!window.electron?.lyricTimeline);

export function protectLayerImages(inUse: (id: string) => boolean, pending: () => Promise<void>) {
    layerInUse = inUse;
    waitForWrites = pending;
    return () => {
        if (layerInUse !== inUse) return;
        layerInUse = undefined;
        waitForWrites = undefined;
    };
}

export async function releaseLayerImage(id: string, remove: (id: string) => Promise<void>) {
    // A failed transaction leaves the last saved preset pointing at the old file.
    const owner = layerInUse;
    await waitForWrites?.();
    if (owner === layerInUse && !isLockedLayerImage(id)) await remove(id);
}

export function finishBackgroundEdits() {
    // A failed draft (e.g. a full localStorage) must not leave the lock on the outgoing song.
    for (const finish of finishers) {
        try { finish(); } catch (error) { console.warn('[SongStyle] Could not commit draft', error); }
    }
}

export function beforeBackgroundChange(finish: () => void) {
    finishers.add(finish);
    return () => { finishers.delete(finish); };
}
