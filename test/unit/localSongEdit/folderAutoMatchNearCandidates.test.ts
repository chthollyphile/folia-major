// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FolderAutoMatchEditor } from '@/components/local-library-entity/FolderAutoMatchEditor';
import {
    batchApplyConfirmedLocalSongMetadata,
    batchAutoMatchLocalSongMetadata,
    type FolderMetadataBatchOptions,
} from '@/services/localSongMetadataMatchService';
import type { OnlineMetadataCandidate } from '@/services/onlineMetadataSearchService';
import { EMBEDDED_METADATA_VERSION } from '@/utils/localSongMetadata';
import type { LocalSong } from '@/types';

// test/unit/localSongEdit/folderAutoMatchNearCandidates.test.ts
// The folder batch offers the songs found only under another artist (near candidates) for the user to take, and takes
// only those still ticked, without searching again; a song reported again no longer counts as one.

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

const song = (id: string): LocalSong => ({
    id,
    fileName: `${id}.flac`,
    filePath: `Folder/${id}.flac`,
    title: id,
    titleOrigin: 'import',
    importedMetadata: { title: id, titleSource: 'filename', artistNames: ['minori'], artistSource: 'filename' },
    duration: 1,
    fileSize: 1,
    fileSignature: `sig-${id}`,
    mimeType: 'audio/flac',
    addedAt: 1,
    embeddedMetadataVersion: EMBEDDED_METADATA_VERSION,
});

const near = { source: 'qq', songId: 'near', title: 'a', artists: [{ name: '天門' }] } as OnlineMetadataCandidate;
const songs = [song('a'), song('b')];

let root: Root | null = null;
let host: HTMLElement | null = null;

const button = (key: string) => [...host!.querySelectorAll('button')].find(item => item.textContent?.includes(key));
const click = async (element: HTMLElement | undefined) => {
    expect(element).toBeDefined();
    await act(async () => { element!.click(); });
};

beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(batchAutoMatchLocalSongMetadata).mockImplementation(async (_songs, options: FolderMetadataBatchOptions = {}) => {
        options.onUpdate?.({ songId: 'a', status: 'no-match', nearCandidate: near });
        options.onUpdate?.({ songId: 'b', status: 'no-match' });
        return { updates: [], cancelled: false };
    });
    vi.mocked(batchApplyConfirmedLocalSongMetadata).mockImplementation(async (confirmed, options: FolderMetadataBatchOptions = {}) => {
        confirmed.forEach(({ song: item }) => options.onUpdate?.({ songId: item.id, status: 'matched', changed: true, candidate: near }));
        return { updates: [], cancelled: false };
    });
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    act(() => root!.render(React.createElement(FolderAutoMatchEditor, {
        songs, assignments: [], isDaylight: false, onManualMatch: vi.fn(), onChanged: vi.fn(async () => {}), onOpenLocalLibrarySettings: vi.fn(),
    })));
});

afterEach(() => {
    act(() => root?.unmount());
    host?.remove();
    root = null;
    host = null;
});

describe('folder batch near candidates', () => {
    it('offers the near candidates after the search and takes them without searching again', async () => {
        expect(button('folderMatch.applyNear')).toBeUndefined();
        await click(button('localMusic.startAutoMatch'));
        expect(host!.textContent).toContain('localLibrarySettings.folderMatch.nearHint:1');

        await click(button('localLibrarySettings.folderMatch.applyNear:1'));
        expect(batchAutoMatchLocalSongMetadata).toHaveBeenCalledOnce();
        expect(batchApplyConfirmedLocalSongMetadata).toHaveBeenCalledWith([{ song: songs[0], candidate: near }], expect.any(Object));
        // Reported again (filled): no longer offered.
        expect(button('folderMatch.applyNear')).toBeUndefined();
    });

    it('stops offering a pending candidate after a rescan replaces the file', async () => {
        await click(button('localMusic.startAutoMatch'));
        expect(button('folderMatch.applyNear')).toBeDefined();
        act(() => root!.render(React.createElement(FolderAutoMatchEditor, {
            songs: songs.map(item => ({ ...item, fileSignature: 'changed' })),
            assignments: [], isDaylight: false, onManualMatch: vi.fn(), onChanged: vi.fn(async () => {}), onOpenLocalLibrarySettings: vi.fn(),
        })));
        expect(button('folderMatch.applyNear')).toBeUndefined();
    });

    it('withdraws a cover-only candidate when replacement is unticked after select all', async () => {
        const complete = {
            ...songs[0], localCoverAssetId: 'sha256:cover',
            importedMetadata: { title: 'a', titleSource: 'embedded' as const, artistNames: ['Artist'], artistSource: 'embedded' as const, albumName: 'Album' },
        };
        act(() => root!.render(React.createElement(FolderAutoMatchEditor, {
            songs: [complete, songs[1]], assignments: [], isDaylight: false, onManualMatch: vi.fn(), onChanged: vi.fn(async () => {}), onOpenLocalLibrarySettings: vi.fn(),
        })));
        const replace = [...host!.querySelectorAll('label')].find(label => label.textContent?.includes('replaceCover'))!.querySelector('input')!;
        await act(async () => { replace.click(); });
        await click(button('localMusic.startAutoMatch'));
        expect(button('folderMatch.applyNear')).toBeDefined();
        await act(async () => { replace.click(); });
        expect(button('folderMatch.applyNear')).toBeUndefined();
    });

    it('offers none of the songs the user unticked', async () => {
        await click(button('localMusic.startAutoMatch'));
        const selectAll = [...host!.querySelectorAll('label')]
            .find(label => label.textContent?.includes('AllSongs'))!
            .querySelector<HTMLInputElement>('input[type="checkbox"]')!;
        await act(async () => { selectAll.click(); });
        expect(button('folderMatch.applyNear')).toBeUndefined();
        expect(batchApplyConfirmedLocalSongMetadata).not.toHaveBeenCalled();
    });
});
