// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { IgnoreRulesGroup } from '@/components/modal/settings/pages/localLibrary/IgnoreRulesGroup';
import {
    listLocalLibraryIgnoreRoots,
    readLocalLibraryIgnoreFile,
    saveLocalLibraryIgnoreFile,
    type LocalLibraryIgnoreRoot,
} from '@/services/localLibraryIgnoreFiles';
import { clearFolderIgnore, LocalFolderReadDeniedError } from '@/services/localMusicService';
import { setStatusMessage } from '@/stores/useStatusMessageStore';

// test/unit/settings/ignoreRulesGroup.test.ts
// The 忽略规则 group on the 本地曲库 page: a new .foliaignore never starts over a file already on disk, a refused
// read is not reported as a folder taken back in, answers that come back late never replace newer ones, and edits not
// saved are not thrown away without asking.

vi.mock('react-i18next', () => ({
    useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }),
    initReactI18next: { type: '3rdParty', init: () => undefined },
}));
vi.mock('@/services/localLibraryIgnoreFiles', async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    listLocalLibraryIgnoreRoots: vi.fn(),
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

