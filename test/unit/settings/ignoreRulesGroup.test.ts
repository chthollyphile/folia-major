// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { IgnoreRulesGroup } from '@/components/modal/settings/pages/localLibrary/IgnoreRulesGroup';
import {
    listLocalLibraryIgnoreRoots,
    previewLocalLibraryIgnoreFile,
    readLocalLibraryIgnoreFile,
    saveLocalLibraryIgnoreFile,
    type LocalLibraryIgnoreRoot,
} from '@/services/localLibraryIgnoreFiles';
import { clearFolderIgnore, LocalFolderReadDeniedError } from '@/services/localMusicService';
import { LOCAL_MUSIC_UPDATED_EVENT } from '@/services/localMusicEvents';
import { setStatusMessage } from '@/stores/useStatusMessageStore';

// test/unit/settings/ignoreRulesGroup.test.ts
// The 忽略规则 group on the 本地曲库 page: a new .foliaignore never starts over a file already on disk, a refused
// read is not reported as a folder taken back in, answers that come back late never replace newer ones, edits not
// saved are not thrown away without asking, and a save that would take songs out of the library is confirmed first.

vi.mock('react-i18next', () => ({
    // Counts are spelled out after the key, so the tests can see the numbers a message names.
    useTranslation: () => ({
        t: (key: string, options?: { count?: number; inPlaylists?: number }) => (
            options?.count === undefined ? key : `${key} count=${options.count} inPlaylists=${options.inPlaylists}`
        ),
        i18n: { language: 'en' },
    }),
    initReactI18next: { type: '3rdParty', init: () => undefined },
}));
vi.mock('@/services/localLibraryIgnoreFiles', async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    listLocalLibraryIgnoreRoots: vi.fn(),
    previewLocalLibraryIgnoreFile: vi.fn(),
    readLocalLibraryIgnoreFile: vi.fn(),
    saveLocalLibraryIgnoreFile: vi.fn(),
}));
vi.mock('@/services/localMusicService', () => ({
    clearFolderIgnore: vi.fn(),
    LocalFolderReadDeniedError: class LocalFolderReadDeniedError extends Error {},
    LocalFolderUnavailableError: class LocalFolderUnavailableError extends Error {},
}));
vi.mock('@/stores/useStatusMessageStore', () => ({ setStatusMessage: vi.fn() }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const deferred = <T,>() => {
    let resolve!: (value: T) => void;
    let reject!: (error: unknown) => void;
    const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
    return { promise, resolve, reject };
};

const musicRoot = (patch: Partial<LocalLibraryIgnoreRoot> = {}): LocalLibraryIgnoreRoot => ({
    rootFolderName: 'Music',
    ignoreFilePaths: ['Music/.foliaignore', 'Music/Album/.foliaignore'],
    ignoreFilesRecorded: true,
    ignoredFolderPaths: [],
    folderPaths: ['Music', 'Music/Album'],
    ...patch,
});

let root: Root | null = null;
let host: HTMLElement | null = null;

const flush = () => act(async () => {
    await new Promise(resolve => setTimeout(resolve, 0));
});

const mount = async () => {
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    act(() => root!.render(React.createElement(IgnoreRulesGroup)));
    await flush();
    return host;
};

const buttons = (label: string) => [...document.body.querySelectorAll('button')].filter(button => button.textContent?.trim() === label);

const click = async (element: Element | undefined) => {
    expect(element).toBeDefined();
    act(() => { element!.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
    await flush();
};

const type = async (element: HTMLInputElement | HTMLTextAreaElement | null, value: string) => {
    expect(element).not.toBeNull();
    const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(element), 'value')!.set!;
    act(() => {
        setter.call(element, value);
        element!.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await flush();
};

const textarea = () => document.body.querySelector('textarea');
const statusTexts = () => vi.mocked(setStatusMessage).mock.calls.map(([message]) => (message as { text: string }).text);

beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(listLocalLibraryIgnoreRoots).mockResolvedValue([musicRoot()]);
    vi.mocked(readLocalLibraryIgnoreFile).mockImplementation(async path => ({ access: 'granted', text: `rules of ${path}\n` }));
    vi.mocked(saveLocalLibraryIgnoreFile).mockResolvedValue({ status: 'saved', rescanned: true });
    vi.mocked(previewLocalLibraryIgnoreFile).mockResolvedValue({ status: 'ready', removedSongIds: [], inPlaylistCount: 0 });
    vi.mocked(clearFolderIgnore).mockResolvedValue(undefined);
});

afterEach(() => {
    act(() => root?.unmount());
    host?.remove();
    root = null;
    host = null;
});

describe('starting a new .foliaignore', () => {
    it('opens what is already on disk when the last scan did not record it, and saving keeps those rules', async () => {
        // A snapshot from before the paths were recorded, or a file made outside since the last scan.
        vi.mocked(listLocalLibraryIgnoreRoots).mockResolvedValue([musicRoot({ ignoreFilePaths: [], ignoreFilesRecorded: false })]);
        vi.mocked(readLocalLibraryIgnoreFile).mockResolvedValue({ access: 'granted', text: 'Cache/\n' });
        await mount();

        await click(buttons('options.localLibraryIgnoreNewCreate')[0]);

        expect(readLocalLibraryIgnoreFile).toHaveBeenCalledWith('Music/.foliaignore');
        expect(textarea()?.value).toBe('Cache/\n');

        await type(textarea(), 'Cache/\n*.tmp\n');
        await click(buttons('options.localLibraryIgnoreSave')[0]);
        expect(saveLocalLibraryIgnoreFile).toHaveBeenCalledWith('Music/.foliaignore', 'Cache/\n*.tmp\n');
    });

    it('says the files can only be listed after a rescan when the snapshot never recorded them', async () => {
        vi.mocked(listLocalLibraryIgnoreRoots).mockResolvedValue([musicRoot({ ignoreFilePaths: [], ignoreFilesRecorded: false })]);
        const page = await mount();

        expect(page.textContent).toContain('options.localLibraryIgnoreNotRecorded');
        expect(page.textContent).not.toContain('options.localLibraryIgnoreNoFiles');
    });

    it('says the scan found none when it recorded an empty list', async () => {
        vi.mocked(listLocalLibraryIgnoreRoots).mockResolvedValue([musicRoot({ ignoreFilePaths: [], ignoreFilesRecorded: true })]);
        const page = await mount();

        expect(page.textContent).toContain('options.localLibraryIgnoreNoFiles');
        expect(page.textContent).not.toContain('options.localLibraryIgnoreNotRecorded');
    });
});

describe('taking an ignored folder back in', () => {
    it('reports a refused read as refused, not as done', async () => {
        vi.mocked(listLocalLibraryIgnoreRoots).mockResolvedValue([musicRoot({ ignoredFolderPaths: ['Music/Hidden'] })]);
        vi.mocked(clearFolderIgnore).mockRejectedValue(new LocalFolderReadDeniedError('Music'));
        await mount();

        await click(buttons('options.localLibraryUnignore')[0]);

        expect(statusTexts()).toEqual(['options.localLibraryIgnoreReadDenied']);
    });

    it('reports a folder taken back in once it is', async () => {
        vi.mocked(listLocalLibraryIgnoreRoots).mockResolvedValue([musicRoot({ ignoredFolderPaths: ['Music/Hidden'] })]);
        await mount();

        await click(buttons('options.localLibraryUnignore')[0]);

        expect(clearFolderIgnore).toHaveBeenCalledWith('Music/Hidden');
        expect(statusTexts()).toEqual(['options.localLibraryUnignoreDone']);
    });
});

describe('answers that come back out of order', () => {
    it('keeps the file opened last when an earlier read fails late', async () => {
        const first = deferred<{ access: 'granted'; text: string }>();
        vi.mocked(readLocalLibraryIgnoreFile).mockImplementation(path => (
            path === 'Music/.foliaignore' ? first.promise : Promise.resolve({ access: 'granted', text: 'album rules\n' })
        ));
        await mount();

        await click(buttons('options.localLibraryIgnoreEdit')[0]);
        await click(buttons('options.localLibraryIgnoreEdit')[0]);
        expect(textarea()?.value).toBe('album rules\n');

        await act(async () => { first.reject(new Error('gone')); });
        await flush();

        expect(textarea()?.value).toBe('album rules\n');
        // The late failure is about a file no longer asked for: nothing to tell the user.
        expect(statusTexts()).toEqual([]);
    });

    it('shows the listing asked for last when an earlier one answers after it', async () => {
        await mount();
        const older = deferred<LocalLibraryIgnoreRoot[]>();
        const newer = deferred<LocalLibraryIgnoreRoot[]>();
        vi.mocked(listLocalLibraryIgnoreRoots).mockReturnValueOnce(older.promise).mockReturnValueOnce(newer.promise);

        act(() => { window.dispatchEvent(new Event(LOCAL_MUSIC_UPDATED_EVENT)); });
        act(() => { window.dispatchEvent(new Event(LOCAL_MUSIC_UPDATED_EVENT)); });
        await act(async () => { newer.resolve([musicRoot({ ignoreFilePaths: ['Music/New/.foliaignore'] })]); });
        await act(async () => { older.resolve([musicRoot({ ignoreFilePaths: ['Music/Old/.foliaignore'] })]); });
        await flush();

        expect(host!.textContent).toContain('Music/New/.foliaignore');
        expect(host!.textContent).not.toContain('Music/Old/.foliaignore');
    });
});

describe('edits not saved yet', () => {
    it('asks before opening another file over them, and opens it once confirmed', async () => {
        await mount();
        await click(buttons('options.localLibraryIgnoreEdit')[0]);
        await type(textarea(), 'changed\n');

        await click(buttons('options.localLibraryIgnoreEdit')[0]);

        expect(readLocalLibraryIgnoreFile).toHaveBeenCalledTimes(1);
        expect(textarea()?.value).toBe('changed\n');
        expect(document.body.textContent).toContain('options.localLibraryIgnoreDiscardConfirm');

        await click(buttons('options.localLibraryIgnoreDiscardAction')[0]);

        expect(readLocalLibraryIgnoreFile).toHaveBeenLastCalledWith('Music/Album/.foliaignore');
        expect(textarea()?.value).toBe('rules of Music/Album/.foliaignore\n');
    });

    it('asks before starting a new file over them, and keeps them when the answer is no', async () => {
        await mount();
        await click(buttons('options.localLibraryIgnoreEdit')[0]);
        await type(textarea(), 'changed\n');
        await type(document.body.querySelector('input'), 'Album');

        await click(buttons('options.localLibraryIgnoreNewCreate')[0]);
        expect(document.body.textContent).toContain('options.localLibraryIgnoreDiscardConfirm');

        await click(buttons('status.cancel')[0]);

        expect(readLocalLibraryIgnoreFile).toHaveBeenCalledTimes(1);
        expect(textarea()?.value).toBe('changed\n');
    });

    it('asks before closing over them', async () => {
        await mount();
        await click(buttons('options.localLibraryIgnoreEdit')[0]);
        await type(textarea(), 'changed\n');

        await click(buttons('options.localLibraryIgnoreClose')[0]);
        expect(textarea()?.value).toBe('changed\n');

        await click(buttons('options.localLibraryIgnoreDiscardAction')[0]);
        expect(textarea()).toBeNull();
    });

    it('opens another file straight away when nothing was changed', async () => {
        await mount();
        await click(buttons('options.localLibraryIgnoreEdit')[0]);

        await click(buttons('options.localLibraryIgnoreEdit')[0]);

        expect(readLocalLibraryIgnoreFile).toHaveBeenLastCalledWith('Music/Album/.foliaignore');
        expect(document.body.textContent).not.toContain('options.localLibraryIgnoreDiscardConfirm');
    });
});

describe('a save that takes songs out', () => {
    const openAndChange = async (text: string) => {
        await mount();
        await click(buttons('options.localLibraryIgnoreEdit')[0]);
        await type(textarea(), text);
        await click(buttons('options.localLibraryIgnoreSave')[0]);
    };

    it('asks first, naming how many songs leave the library and how many of them leave playlists', async () => {
        vi.mocked(previewLocalLibraryIgnoreFile).mockResolvedValue({ status: 'ready', removedSongIds: ['a', 'b', 'c'], inPlaylistCount: 2 });
        await openAndChange('*.flac\n');

        expect(previewLocalLibraryIgnoreFile).toHaveBeenCalledWith('Music/.foliaignore', '*.flac\n');
        expect(document.body.textContent).toContain('options.localLibraryIgnoreRemovalConfirm count=3 inPlaylists=2');
        expect(saveLocalLibraryIgnoreFile).not.toHaveBeenCalled();
    });

    it('says it is working out what would leave while it checks, and lets nothing else start meanwhile', async () => {
        const check = deferred<{ status: 'ready'; removedSongIds: string[]; inPlaylistCount: number }>();
        vi.mocked(previewLocalLibraryIgnoreFile).mockReturnValue(check.promise);
        await openAndChange('*.flac\n');

        expect(buttons('options.localLibraryIgnoreChecking')).toHaveLength(1);
        expect(buttons('options.localLibraryIgnoreSaving')).toHaveLength(0);
        expect(textarea()?.disabled).toBe(true);
        expect(buttons('options.localLibraryIgnoreEdit').every(button => button.disabled)).toBe(true);
        expect(buttons('options.localLibraryIgnoreClose')[0].disabled).toBe(true);

        await act(async () => { check.resolve({ status: 'ready', removedSongIds: [], inPlaylistCount: 0 }); });
        await flush();
        expect(saveLocalLibraryIgnoreFile).toHaveBeenCalled();
    });

    it('says none of them are in playlists when none are', async () => {
        vi.mocked(previewLocalLibraryIgnoreFile).mockResolvedValue({ status: 'ready', removedSongIds: ['a'], inPlaylistCount: 0 });
        await openAndChange('*.flac\n');

        expect(document.body.textContent).toContain('options.localLibraryIgnoreRemovalConfirmNoPlaylists count=1');
    });

    it('writes nothing when the answer is no, and keeps the edits', async () => {
        vi.mocked(previewLocalLibraryIgnoreFile).mockResolvedValue({ status: 'ready', removedSongIds: ['a'], inPlaylistCount: 1 });
        await openAndChange('*.flac\n');

        await click(buttons('status.cancel')[0]);

        expect(saveLocalLibraryIgnoreFile).not.toHaveBeenCalled();
        expect(textarea()?.value).toBe('*.flac\n');
        expect(textarea()?.disabled).toBe(false);
    });

    it('writes and rescans once confirmed', async () => {
        vi.mocked(previewLocalLibraryIgnoreFile).mockResolvedValue({ status: 'ready', removedSongIds: ['a'], inPlaylistCount: 1 });
        await openAndChange('*.flac\n');

        await click(buttons('options.localLibraryIgnoreRemovalAction')[0]);

        expect(saveLocalLibraryIgnoreFile).toHaveBeenCalledWith('Music/.foliaignore', '*.flac\n');
        expect(statusTexts()).toEqual(['options.localLibraryIgnoreSaved']);
        expect(textarea()).toBeNull();
    });

    it('saves straight away when no song would leave', async () => {
        await openAndChange('*.tmp\n');

        expect(document.body.textContent).not.toContain('options.localLibraryIgnoreRemovalConfirm');
        expect(saveLocalLibraryIgnoreFile).toHaveBeenCalledWith('Music/.foliaignore', '*.tmp\n');
    });

    it('writes nothing when the folder cannot be read for the check', async () => {
        vi.mocked(previewLocalLibraryIgnoreFile).mockResolvedValue({ status: 'unavailable' });
        await openAndChange('*.flac\n');

        expect(saveLocalLibraryIgnoreFile).not.toHaveBeenCalled();
        expect(statusTexts()).toEqual(['options.localLibraryIgnoreUnavailable']);
        expect(textarea()?.value).toBe('*.flac\n');
    });

    it('writes nothing when read-write access is refused at the check', async () => {
        vi.mocked(previewLocalLibraryIgnoreFile).mockResolvedValue({ status: 'denied' });
        await openAndChange('*.flac\n');

        expect(saveLocalLibraryIgnoreFile).not.toHaveBeenCalled();
        expect(statusTexts()).toEqual(['options.localLibraryIgnoreWriteDenied']);
    });
});
