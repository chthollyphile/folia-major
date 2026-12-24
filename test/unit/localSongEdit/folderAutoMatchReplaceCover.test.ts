// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FolderAutoMatchEditor } from '@/components/local-library-entity/FolderAutoMatchEditor';
import { batchAutoMatchLocalSongMetadata } from '@/services/localSongMetadataMatchService';
import { useLocalLibrarySettingsStore } from '@/stores/useLocalLibrarySettingsStore';
import { EMBEDDED_METADATA_VERSION } from '@/utils/localSongMetadata';
import type { LocalSong } from '@/types';

// test/unit/localSongEdit/folderAutoMatchReplaceCover.test.ts
// The folder batch's option to let the matches replace the files' own covers: ticking it picks the songs whose only
// gap it makes is their cover, the run asks for the replacement, and without the cover switch it cannot be ticked.

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('react-i18next', () => ({
    useTranslation: () => ({ t: (key: string, values?: { count?: number }) => (values?.count === undefined ? key : `${key}:${values.count}`) }),
}));
// The virtualized list needs a layout jsdom has not: the rows are not what is tested here.
vi.mock('@/components/local-library-entity/FolderSongPicker', () => ({ FolderSongPicker: () => null }));
vi.mock('@/hooks/useCrossSourceParticipants', () => ({ useCrossSourceParticipants: () => ({ ready: ['qq'], skipped: [] }) }));
vi.mock('@/services/localSongMetadataMatchService', () => ({
    batchAutoMatchLocalSongMetadata: vi.fn(),
    batchApplyConfirmedLocalSongMetadata: vi.fn(),
    useImportedSnapshotForLocalSong: vi.fn(),
}));

const ALL_ON = { autoMatchTitle: true, autoMatchArtists: true, autoMatchAlbum: true, autoMatchCover: true };

const song = (id: string, patch: Partial<LocalSong> = {}): LocalSong => ({
    id,
    fileName: `${id}.flac`,
    filePath: `Folder/${id}.flac`,
    title: id,
    titleOrigin: 'import',
    importedMetadata: { title: id, titleSource: 'filename', artistNames: ['Name'], artistSource: 'filename' },
    duration: 1,
    fileSize: 1,
    fileSignature: `sig-${id}`,
    mimeType: 'audio/flac',
    addedAt: 1,
    embeddedMetadataVersion: EMBEDDED_METADATA_VERSION,
    ...patch,
});

// Every tag there and a cover of its own: nothing to fill unless the cover may be replaced.
const complete = song('complete', {
    importedMetadata: { title: 'complete', titleSource: 'embedded', artistNames: ['Tag'], artistSource: 'embedded', albumName: 'Album' },
    localCoverAssetId: `sha256:${'c'.repeat(64)}`,
    localCoverSource: 'embedded',
});
const songs = [song('gaps'), complete];

let root: Root | null = null;
let host: HTMLElement | null = null;

const button = (key: string) => [...host!.querySelectorAll('button')].find(item => item.textContent?.includes(key));
const option = () => [...host!.querySelectorAll('label')]
    .find(label => label.textContent?.includes('folderMatch.replaceCover'))!
    .querySelector<HTMLInputElement>('input[type="checkbox"]')!;
const render = () => act(() => root!.render(React.createElement(FolderAutoMatchEditor, {
    songs, assignments: [], isDaylight: false, onManualMatch: vi.fn(), onChanged: vi.fn(async () => {}), onOpenLocalLibrarySettings: vi.fn(),
})));

beforeEach(() => {
    vi.resetAllMocks();
    useLocalLibrarySettingsStore.setState(ALL_ON);
    vi.mocked(batchAutoMatchLocalSongMetadata).mockResolvedValue({ updates: [], cancelled: false });
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
});

afterEach(() => {
    act(() => root?.unmount());
    host?.remove();
    root = null;
    host = null;
});

describe('folder batch: replace the files\' own covers', () => {
    it('picks the songs whose only gap is their cover, and asks the run to replace it', async () => {
        render();
        expect(option().checked).toBe(false);
        expect(button('localMusic.startAutoMatch:1')).toBeDefined();

        await act(async () => { option().click(); });
        expect(option().checked).toBe(true);
        await act(async () => { button('localMusic.startAutoMatch:2')!.click(); });

        expect(batchAutoMatchLocalSongMetadata).toHaveBeenCalledWith(songs, expect.objectContaining({ replaceLocalCover: true }));
    });

    it('lets those songs go again when unticked, and runs without the replacement', async () => {
        render();
        await act(async () => { option().click(); });
        await act(async () => { option().click(); });
        expect(button('localMusic.startAutoMatch:1')).toBeDefined();

        await act(async () => { button('localMusic.startAutoMatch:1')!.click(); });
        expect(batchAutoMatchLocalSongMetadata).toHaveBeenCalledWith([songs[0]], expect.objectContaining({ replaceLocalCover: false }));
    });

    it('preserves manual selections and resets the album exception after each pass', async () => {
        render();
        const selectAll = [...host!.querySelectorAll('label')].find(label => label.textContent?.includes('AllSongs'))!;
        await act(async () => { selectAll.querySelector('input')!.click(); });
        await act(async () => { option().click(); });
        await act(async () => { option().click(); });
        expect(button('localMusic.startAutoMatch:2')).toBeDefined();
        await act(async () => { option().click(); });
        const exception = [...host!.querySelectorAll('label')].find(label => label.textContent?.includes('allowDifferentAlbum'))!.querySelector('input')!;
        expect(exception.checked).toBe(false);
        await act(async () => { exception.click(); });
        await act(async () => { button('localMusic.startAutoMatch:2')!.click(); });
        expect(batchAutoMatchLocalSongMetadata).toHaveBeenCalledWith(songs, expect.objectContaining({ allowDifferentAlbum: true }));
        expect(exception.checked).toBe(false);
    });

    it('cannot be ticked while the cover switch is off', () => {
        useLocalLibrarySettingsStore.setState({ ...ALL_ON, autoMatchCover: false });
        render();
        expect(option().disabled).toBe(true);
        expect(host!.textContent).toContain('folderMatch.replaceCoverSwitchOff');
    });
});
