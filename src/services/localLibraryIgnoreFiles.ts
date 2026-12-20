import type { LocalLibrarySnapshot, LocalLibrarySnapshotNode } from '../types';
import { getDirHandles, getLocalLibrarySnapshot } from './db';
import { LocalFolderUnavailableError, previewFoliaIgnoreExclusions, querySavedHandlePermission, resyncFolder } from './localMusicService';
import { countLocalSongsLeavingFoliaPlaylists } from './foliaPlaylist/foliaPlaylistService';

// src/services/localLibraryIgnoreFiles.ts
// The .foliaignore files of each imported folder, for the 本地曲库 settings page: which ones the last scan read
// (LocalLibrarySnapshot.ignoreFilePaths), what one says, and writing one back to disk. A write asks for read-write
// access to the imported folder first (the import itself only asked to read); refused, nothing is written. A saved
// file only takes effect on a scan, so the folder is rescanned right after. Before a save the page works out, without
// writing, which library songs the new rules would take out (previewLocalLibraryIgnoreFile), to ask first.

export const FOLIA_IGNORE_FILE_NAME = '.foliaignore';

export interface LocalLibraryIgnoreRoot {
    rootFolderName: string;
    /** The .foliaignore files the last scan read, root-prefixed (`Root/sub/.foliaignore`). */
    ignoreFilePaths: string[];
    /**
     * False when no scan has recorded them yet (never scanned, or a snapshot saved before they were recorded): files
     * may be on disk all the same, and the list only fills in after a rescan. True with an empty list means none.
     */
    ignoreFilesRecorded: boolean;
    /** Subfolders ignored inside the app (deleted from the library), root-prefixed. */
    ignoredFolderPaths: string[];
    /** Folders the last scan went into, root first: where a new .foliaignore can be put. */
    folderPaths: string[];
}

export type LocalLibraryIgnoreFileAccess = 'granted' | 'denied' | 'unavailable';

export type SaveLocalLibraryIgnoreFileResult =
    | { status: 'saved'; rescanned: boolean }
    | { status: 'denied' }
    | { status: 'unavailable' };

export type PreviewLocalLibraryIgnoreFileResult =
    | { status: 'ready'; removedSongIds: string[]; inPlaylistCount: number }
    | { status: 'denied' }
    | { status: 'unavailable' };

type PermissionAwareHandle = FileSystemDirectoryHandle & {
    requestPermission?: (descriptor: { mode: 'read' | 'readwrite' }) => Promise<PermissionState>;
};

type WritableFileHandle = FileSystemFileHandle & {
    createWritable: () => Promise<{ write: (data: string) => Promise<void>; close: () => Promise<void>; abort: () => Promise<void> }>;
};

export const ignoreFilePathInFolder = (folderPath: string): string => `${folderPath}/${FOLIA_IGNORE_FILE_NAME}`;

const collectFolderPaths = (node: LocalLibrarySnapshotNode, target: string[]): string[] => {
    if (node.ignored) return target;
    target.push(node.relativePath);
    node.children.forEach(child => collectFolderPaths(child, target));
    return target;
};

const isInsideFolder = (path: string, folderPath: string): boolean => path.startsWith(`${folderPath}/`);

/**
 * What the page lists for one imported folder; a folder never scanned yet lists only itself. A .foliaignore inside
 * a folder ignored in the app is left out: ignoring keeps the last scan's paths until the next scan, but the scan
 * never goes into that folder, so the file does nothing there.
 */
export const describeIgnoreRoot = (rootFolderName: string, snapshot: LocalLibrarySnapshot | null): LocalLibraryIgnoreRoot => {
    const ignoredFolderPaths = [...(snapshot?.ignoredFolderPaths ?? [])].sort((a, b) => a.localeCompare(b));
    return {
        rootFolderName,
        ignoreFilesRecorded: Array.isArray(snapshot?.ignoreFilePaths),
        ignoreFilePaths: (snapshot?.ignoreFilePaths ?? [])
            .filter(path => !ignoredFolderPaths.some(folder => isInsideFolder(path, folder)))
            .sort((a, b) => a.localeCompare(b)),
        ignoredFolderPaths,
        folderPaths: snapshot ? collectFolderPaths(snapshot.tree, []) : [rootFolderName],
    };
};

/** Every imported folder with a saved handle, in name order. */
export const listLocalLibraryIgnoreRoots = async (): Promise<LocalLibraryIgnoreRoot[]> => {
    const rootFolderNames = Object.keys(await getDirHandles()).sort((a, b) => a.localeCompare(b));
    const snapshots = await Promise.all(rootFolderNames.map(getLocalLibrarySnapshot));
    return rootFolderNames.map((rootFolderName, index) => describeIgnoreRoot(rootFolderName, snapshots[index]));
};

/**
 * The folders on the way from the imported folder to a .foliaignore, refusing anything else: the path must be
 * `<root>/<folders…>/.foliaignore` with no empty, `.` or `..` part.
 */
export const splitIgnoreFilePath = (path: string): { rootFolderName: string; folders: string[] } => {
    const parts = path.split('/');
    const valid = parts.length >= 2
        && parts[parts.length - 1] === FOLIA_IGNORE_FILE_NAME
        && parts.every(part => part !== '' && part !== '.' && part !== '..');
    if (!valid) throw new Error(`Not a .foliaignore path inside an imported folder: "${path}"`);
    return { rootFolderName: parts[0], folders: parts.slice(1, -1) };
};

const resolveDirectory = async (root: FileSystemDirectoryHandle, folders: readonly string[]): Promise<FileSystemDirectoryHandle> => {
    let directory = root;
    for (const folder of folders) directory = await directory.getDirectoryHandle(folder);
    return directory;
};

/**
 * The imported folder's saved handle with access in `mode`, asking for it when not yet given (call it from a click:
 * the browser shows its prompt only then). 'unavailable' when there is no saved handle or it no longer answers.
 */
const getRootWithAccess = async (
    rootFolderName: string,
    mode: 'read' | 'readwrite',
): Promise<{ access: LocalLibraryIgnoreFileAccess; root?: FileSystemDirectoryHandle }> => {
    const root = (await getDirHandles())[rootFolderName] as PermissionAwareHandle | undefined;
    if (!root) return { access: 'unavailable' };
    if (await querySavedHandlePermission(root, rootFolderName) === 'dead') return { access: 'unavailable' };
    // requestPermission answers at once without a prompt when the access is already there.
    const permission = root.requestPermission ? await root.requestPermission({ mode }) : 'granted';
    return permission === 'granted' ? { access: 'granted', root } : { access: 'denied' };
};

/** The text of a .foliaignore the scan read; null when it could not be reached (see `access`). */
export const readLocalLibraryIgnoreFile = async (path: string): Promise<{ access: LocalLibraryIgnoreFileAccess; text: string | null }> => {
    const { rootFolderName, folders } = splitIgnoreFilePath(path);
    const { access, root } = await getRootWithAccess(rootFolderName, 'read');
    if (!root) return { access, text: null };
    try {
        const directory = await resolveDirectory(root, folders);
        const file = await (await directory.getFileHandle(FOLIA_IGNORE_FILE_NAME)).getFile();
        return { access, text: await file.text() };
    } catch (error) {
        // Gone since the scan (deleted, folder moved): the editor starts empty and saving creates it again.
        if ((error as Error).name === 'NotFoundError') return { access, text: '' };
        throw error;
    }
};

/**
 * What saving `text` as this .foliaignore would do to the library, worked out without writing anything: the songs the
 * rescan after the save takes out because of the rules (see previewFoliaIgnoreExclusions), and how many of them are in
 * playlists (they are removed from those too). Asks for read-write access, as the save does, so confirming asks
 * nothing more; refused or unreachable, the save should not go ahead.
 */
export const previewLocalLibraryIgnoreFile = async (path: string, text: string): Promise<PreviewLocalLibraryIgnoreFileResult> => {
    const { rootFolderName } = splitIgnoreFilePath(path);
    const { access, root } = await getRootWithAccess(rootFolderName, 'readwrite');
    if (!root) return { status: access === 'denied' ? 'denied' : 'unavailable' };
    try {
        const removed = await previewFoliaIgnoreExclusions(root, rootFolderName, path, text);
        const removedSongIds = removed.map(song => song.id);
        return { status: 'ready', removedSongIds, inPlaylistCount: await countLocalSongsLeavingFoliaPlaylists(removedSongIds) };
    } catch (error) {
        if (error instanceof LocalFolderUnavailableError) return { status: 'unavailable' };
        throw error;
    }
};

/**
 * Writes a .foliaignore (creating it when it is not there; its folder must exist) after asking for read-write access
 * to the imported folder, then rescans that folder so the rules take effect. `rescanned` is false when the write went
 * through but the scan did not (the scan says why itself).
 */
export const saveLocalLibraryIgnoreFile = async (path: string, text: string): Promise<SaveLocalLibraryIgnoreFileResult> => {
    const { rootFolderName, folders } = splitIgnoreFilePath(path);
    const { access, root } = await getRootWithAccess(rootFolderName, 'readwrite');
    if (!root) return { status: access === 'denied' ? 'denied' : 'unavailable' };
    const directory = await resolveDirectory(root, folders);
    const handle = await directory.getFileHandle(FOLIA_IGNORE_FILE_NAME, { create: true }) as WritableFileHandle;
    const writable = await handle.createWritable();
    try {
        await writable.write(text);
        await writable.close();
    } catch (error) {
        // Abandoned, the file keeps what it had: close() is what replaces it, and abort() drops the swap file that
        // would otherwise stay locked until the stream is collected.
        await writable.abort().catch(() => undefined);
        throw error;
    }
    console.log(`[LocalLibraryIgnore] Wrote "${path}", rescanning "${rootFolderName}"`);
    try {
        // A lost handle would have failed above already; no picker opens from here.
        await resyncFolder(rootFolderName, { reauthorizeIfLost: false });
        return { status: 'saved', rescanned: true };
    } catch (error) {
        console.warn(`[LocalLibraryIgnore] Rescanning "${rootFolderName}" after writing its .foliaignore failed:`, error);
        return { status: 'saved', rescanned: false };
    }
};
