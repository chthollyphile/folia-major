import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
    describeIgnoreRoot,
    listLocalLibraryIgnoreRoots,
    previewLocalLibraryIgnoreFile,
    readLocalLibraryIgnoreFile,
    saveLocalLibraryIgnoreFile,
    splitIgnoreFilePath,
} from '@/services/localLibraryIgnoreFiles';
import { getDirHandles, getLocalLibrarySnapshot } from '@/services/db';
import { LocalFolderUnavailableError, previewFoliaIgnoreExclusions, querySavedHandlePermission, resyncFolder } from '@/services/localMusicService';
import { countLocalSongsLeavingFoliaPlaylists } from '@/services/foliaPlaylist/foliaPlaylistService';
import type { LocalLibrarySnapshot } from '@/types';

// test/unit/services/localLibraryIgnoreFiles.test.ts
// The settings page's .foliaignore editing: listing what the scan recorded, read-write access asked before a write
// (refused means nothing written and no rescan), the write landing in the right folder, and the rescan after it.

vi.mock('@/services/db', () => ({
    getDirHandles: vi.fn(),
    getLocalLibrarySnapshot: vi.fn(),
}));
vi.mock('@/services/localMusicService', () => ({
    LocalFolderUnavailableError: class LocalFolderUnavailableError extends Error {},
    previewFoliaIgnoreExclusions: vi.fn(),
    querySavedHandlePermission: vi.fn(),
    resyncFolder: vi.fn(),
}));
vi.mock('@/services/foliaPlaylist/foliaPlaylistService', () => ({ countLocalSongsLeavingFoliaPlaylists: vi.fn() }));

class FakeFile {
    constructor(public name: string, public content: string) {}
    /** Set to make the next write fail, the way a full disk or a file locked by another program does. */
    failWrite: Error | null = null;
    /** Writables abandoned with abort(), which drops their swap file instead of leaving it locked. */
    aborted = 0;
    async getFile() { return new File([this.content], this.name); }
    async createWritable() {
        let next = '';
        return {
            write: async (data: string) => {
                if (this.failWrite) throw this.failWrite;
                next += data;
            },
            close: async () => { this.content = next; },
            abort: async () => { this.aborted += 1; },
        };
    }
}

const notFound = (name: string) => Object.assign(new Error(`Missing ${name}`), { name: 'NotFoundError' });

class FakeDirectory {
    constructor(public name: string, public entries: Array<FakeDirectory | FakeFile> = []) {}
    requestPermission = vi.fn<(descriptor: { mode: 'read' | 'readwrite' }) => Promise<PermissionState>>(async () => 'granted');
    async getDirectoryHandle(name: string) {
        const entry = this.entries.find(item => item instanceof FakeDirectory && item.name === name);
        if (!entry) throw notFound(name);
        return entry;
    }
    async getFileHandle(name: string, options?: { create?: boolean }) {
        let entry = this.entries.find(item => item instanceof FakeFile && item.name === name);
        if (!entry && options?.create) {
            entry = new FakeFile(name, '');
            this.entries.push(entry);
        }
        if (!entry) throw notFound(name);
        return entry;
    }
}

const snapshot = (overrides: Partial<LocalLibrarySnapshot> = {}): LocalLibrarySnapshot => ({
    rootFolderName: 'Music',
    scannedAt: 1,
    tree: {
        name: 'Music', relativePath: 'Music', hash: '', files: [], children: [
            { name: 'Album', relativePath: 'Music/Album', hash: '', files: [], children: [] },
            { name: 'Gone', relativePath: 'Music/Gone', ignored: true, hash: '', files: [], children: [] },
        ],
    },
    ...overrides,
});

let album: FakeDirectory;
let root: FakeDirectory;

beforeEach(() => {
    vi.clearAllMocks();
    album = new FakeDirectory('Album', [new FakeFile('.foliaignore', '*.flac\n')]);
    root = new FakeDirectory('Music', [album]);
    vi.mocked(getDirHandles).mockResolvedValue({ Music: root as unknown as FileSystemDirectoryHandle });
    vi.mocked(querySavedHandlePermission).mockResolvedValue('granted');
    vi.mocked(resyncFolder).mockResolvedValue([]);
});

describe('listing', () => {
    it('lists the recorded files, the app-ignored folders and the folders a new file can go in', async () => {
        vi.mocked(getLocalLibrarySnapshot).mockResolvedValue(snapshot({
            ignoreFilePaths: ['Music/Album/.foliaignore'],
            ignoredFolderPaths: ['Music/Gone'],
        }));

        expect(await listLocalLibraryIgnoreRoots()).toEqual([{
            rootFolderName: 'Music',
            ignoreFilePaths: ['Music/Album/.foliaignore'],
            ignoreFilesRecorded: true,
            ignoredFolderPaths: ['Music/Gone'],
            folderPaths: ['Music', 'Music/Album'],
        }]);
    });

    it('leaves out a file inside a folder ignored in the app since the last scan', () => {
        const root = describeIgnoreRoot('Music', snapshot({
            ignoreFilePaths: ['Music/.foliaignore', 'Music/Gone/.foliaignore', 'Music/Gone/Deep/.foliaignore', 'Music/Gonear/.foliaignore'],
            ignoredFolderPaths: ['Music/Gone'],
        }));

        expect(root.ignoreFilePaths).toEqual(['Music/.foliaignore', 'Music/Gonear/.foliaignore']);
    });

    it('tells a snapshot that never recorded the files from one whose scan found none', () => {
        // Saved before the paths were recorded: files may well be on disk, the page cannot list them until a rescan.
        expect(describeIgnoreRoot('Music', snapshot()).ignoreFilesRecorded).toBe(false);
        expect(describeIgnoreRoot('Music', snapshot({ ignoreFilePaths: [] })).ignoreFilesRecorded).toBe(true);
        expect(describeIgnoreRoot('Music', null).ignoreFilesRecorded).toBe(false);
    });

    it('reads a snapshot saved before the paths were recorded as having none', () => {
        expect(describeIgnoreRoot('Music', snapshot()).ignoreFilePaths).toEqual([]);
        expect(describeIgnoreRoot('Music', null)).toEqual({
            rootFolderName: 'Music', ignoreFilePaths: [], ignoreFilesRecorded: false, ignoredFolderPaths: [], folderPaths: ['Music'],
        });
    });

    it('refuses paths that are not a .foliaignore inside an imported folder', () => {
        expect(splitIgnoreFilePath('Music/Album/.foliaignore')).toEqual({ rootFolderName: 'Music', folders: ['Album'] });
        expect(() => splitIgnoreFilePath('Music/../.foliaignore')).toThrow();
        expect(() => splitIgnoreFilePath('Music/Album/notes.txt')).toThrow();
        expect(() => splitIgnoreFilePath('.foliaignore')).toThrow();
    });
});

describe('reading', () => {
    it('reads the file through the saved handle', async () => {
        expect(await readLocalLibraryIgnoreFile('Music/Album/.foliaignore')).toEqual({ access: 'granted', text: '*.flac\n' });
        expect(root.requestPermission).toHaveBeenCalledWith({ mode: 'read' });
    });

    it('starts empty when the file is gone since the scan', async () => {
        expect(await readLocalLibraryIgnoreFile('Music/.foliaignore')).toEqual({ access: 'granted', text: '' });
    });

    it('reads nothing from a folder whose handle no longer answers', async () => {
        vi.mocked(querySavedHandlePermission).mockResolvedValue('dead');
        expect(await readLocalLibraryIgnoreFile('Music/Album/.foliaignore')).toEqual({ access: 'unavailable', text: null });
    });
});

describe('saving', () => {
    it('asks for read-write access, writes the file and rescans that folder', async () => {
        const result = await saveLocalLibraryIgnoreFile('Music/Album/.foliaignore', '*.wav\n');

        expect(result).toEqual({ status: 'saved', rescanned: true });
        expect(root.requestPermission).toHaveBeenCalledWith({ mode: 'readwrite' });
        expect((album.entries[0] as FakeFile).content).toBe('*.wav\n');
        expect(resyncFolder).toHaveBeenCalledWith('Music', { reauthorizeIfLost: false });
    });

    it('creates a .foliaignore where there was none', async () => {
        await saveLocalLibraryIgnoreFile('Music/.foliaignore', 'Album/\n');

        const created = root.entries.find(entry => entry instanceof FakeFile) as FakeFile;
        expect(created).toMatchObject({ name: '.foliaignore', content: 'Album/\n' });
    });

    it('writes nothing and does not rescan when read-write access is refused', async () => {
        root.requestPermission.mockResolvedValue('denied');

        const result = await saveLocalLibraryIgnoreFile('Music/Album/.foliaignore', '*.wav\n');

        expect(result).toEqual({ status: 'denied' });
        expect((album.entries[0] as FakeFile).content).toBe('*.flac\n');
        expect(resyncFolder).not.toHaveBeenCalled();
    });

    it('writes nothing to a folder that is no longer imported', async () => {
        vi.mocked(getDirHandles).mockResolvedValue({});
        expect(await saveLocalLibraryIgnoreFile('Music/.foliaignore', 'x\n')).toEqual({ status: 'unavailable' });
        expect(resyncFolder).not.toHaveBeenCalled();
    });

    it('abandons the write when it fails, leaving the file as it was and not rescanning', async () => {
        const file = album.entries[0] as FakeFile;
        file.failWrite = Object.assign(new Error('disk full'), { name: 'QuotaExceededError' });

        await expect(saveLocalLibraryIgnoreFile('Music/Album/.foliaignore', '*.wav\n')).rejects.toThrow('disk full');

        expect(file.aborted).toBe(1);
        expect(file.content).toBe('*.flac\n');
        expect(resyncFolder).not.toHaveBeenCalled();
    });

    it('reports a write whose rescan failed as saved but not rescanned', async () => {
        vi.mocked(resyncFolder).mockRejectedValue(new Error('unreadable'));
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

        expect(await saveLocalLibraryIgnoreFile('Music/Album/.foliaignore', '*.wav\n')).toEqual({ status: 'saved', rescanned: false });
        expect((album.entries[0] as FakeFile).content).toBe('*.wav\n');
        warn.mockRestore();
    });
});

describe('checking a save before it is made', () => {
    const songAt = (filePath: string) => ({ id: `id:${filePath}`, filePath }) as never;

    it('names the songs the new rules take out and how many of them are in playlists, writing nothing', async () => {
        vi.mocked(previewFoliaIgnoreExclusions).mockResolvedValue([songAt('Music/Album/a.flac'), songAt('Music/Album/b.flac')]);
        vi.mocked(countLocalSongsLeavingFoliaPlaylists).mockResolvedValue(1);

        const result = await previewLocalLibraryIgnoreFile('Music/Album/.foliaignore', '*.flac\n');

        expect(result).toEqual({ status: 'ready', removedSongIds: ['id:Music/Album/a.flac', 'id:Music/Album/b.flac'], inPlaylistCount: 1 });
        expect(previewFoliaIgnoreExclusions).toHaveBeenCalledWith(root, 'Music', 'Music/Album/.foliaignore', '*.flac\n');
        expect(countLocalSongsLeavingFoliaPlaylists).toHaveBeenCalledWith(['id:Music/Album/a.flac', 'id:Music/Album/b.flac']);
        // Asked for what the save needs, so confirming does not ask again.
        expect(root.requestPermission).toHaveBeenCalledWith({ mode: 'readwrite' });
        expect((album.entries[0] as FakeFile).content).toBe('*.flac\n');
        expect(resyncFolder).not.toHaveBeenCalled();
    });

    it('checks nothing when read-write access is refused', async () => {
        root.requestPermission.mockResolvedValue('denied');
        expect(await previewLocalLibraryIgnoreFile('Music/.foliaignore', 'x\n')).toEqual({ status: 'denied' });
        expect(previewFoliaIgnoreExclusions).not.toHaveBeenCalled();
    });

    it('reports a folder it cannot read through as unavailable', async () => {
        vi.mocked(previewFoliaIgnoreExclusions).mockRejectedValue(new LocalFolderUnavailableError('Music', 'unreadable'));
        expect(await previewLocalLibraryIgnoreFile('Music/.foliaignore', 'x\n')).toEqual({ status: 'unavailable' });

        vi.mocked(getDirHandles).mockResolvedValue({});
        expect(await previewLocalLibraryIgnoreFile('Music/.foliaignore', 'x\n')).toEqual({ status: 'unavailable' });
    });
});
