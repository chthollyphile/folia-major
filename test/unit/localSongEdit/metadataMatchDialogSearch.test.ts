// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LocalSongMetadataMatchDialog } from '@/components/modal/LocalSongMetadataMatchDialog';
import i18n from '@/i18n/config';
import { searchOnlineMetadata } from '@/services/onlineMetadataSearchService';
import type * as OnlineMetadataSearchService from '@/services/onlineMetadataSearchService';
import type { LocalSong } from '@/types';

// test/unit/localSongEdit/metadataMatchDialogSearch.test.ts
// The metadata match window searches once as it opens, with the search text it starts from and against what the song
// shows, and again when another source's tab is chosen, as the lyric match window does. Typing in the box searches
// nothing until it is sent; choosing the tab already shown searches nothing either.

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const shown = vi.hoisted(() => ({ resolve: null as ((value: unknown) => void) | null }));

vi.mock('@/hooks/useCrossSourceParticipants', () => ({
    useCrossSourceParticipants: () => ({ ready: ['qq', 'kugou'], routes: {} }),
}));
vi.mock('@/services/localSongShownMetadata', () => ({
    loadLocalSongShownMetadata: () => new Promise((resolve) => { shown.resolve = resolve; }),
}));
vi.mock('@/services/onlineMetadataSearchService', async (importOriginal) => ({
    ...await importOriginal<typeof OnlineMetadataSearchService>(),
    searchOnlineMetadata: vi.fn(async () => []),
}));
vi.mock('@/services/onlineMusic/omni', () => ({ omni: { getProviderLabel: (id: string) => id } }));

const song = {
    id: 'a',
    fileName: 'Someone - Song.flac',
    filePath: 'Library/Someone - Song.flac',
    title: 'Song',
    titleOrigin: 'import',
    importedMetadata: { title: 'Song', titleSource: 'embedded', artistNames: ['Someone'], artistSource: 'embedded', albumName: 'Album' },
    duration: 200000,
    fileSize: 1,
    mimeType: 'audio/flac',
    addedAt: 1,
} as LocalSong;

let root: Root | null = null;
let host: HTMLElement | null = null;

const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
const searches = () => vi.mocked(searchOnlineMetadata).mock.calls.map(([source, query, target]) => ({ source, query, artist: target.artist }));
const button = (label: string) => [...host!.querySelectorAll('button')].find(node => node.textContent === label)!;

beforeEach(() => {
    vi.mocked(searchOnlineMetadata).mockClear();
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    act(() => root!.render(React.createElement(LocalSongMetadataMatchDialog, {
        song, isDaylight: false, onClose: () => {}, onChanged: async () => {},
    })));
});

afterEach(() => {
    act(() => root?.unmount());
    host?.remove();
    root = null;
    host = null;
    shown.resolve = null;
});

describe('the metadata match window searches by itself', () => {
    it('searches the first source as it opens, once what the song shows is read', async () => {
        await settle();
        // The scores are counted against what the song shows: not before it is read.
        expect(searches()).toEqual([]);
        await act(async () => {
            shown.resolve!({ title: 'Song', artists: ['Someone Shown'], album: 'Album', usesOnlineMetadata: false, usesOnlineCover: false });
        });
        await settle();
        expect(searches()).toEqual([{ source: 'qq', query: 'Song - Someone - Album', artist: 'Someone Shown' }]);
    });

    it('searches another source when its tab is chosen, and not for typing or the tab already shown', async () => {
        await act(async () => { shown.resolve!({ title: 'Song', artists: ['Someone'], album: 'Album', usesOnlineMetadata: false, usesOnlineCover: false }); });
        await settle();
        expect(searches()).toHaveLength(1);

        const input = host!.querySelector('input')!;
        act(() => {
            Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'Other text');
            input.dispatchEvent(new Event('input', { bubbles: true }));
        });
        await settle();
        expect(searches()).toHaveLength(1);

        act(() => button(i18n.t('localMusic.qqSource')).click());
        await settle();
        expect(searches()).toHaveLength(1);

        act(() => button(i18n.t('localMusic.kugouSource')).click());
        await settle();
        expect(searches().at(-1)).toEqual({ source: 'kugou', query: 'Other text', artist: 'Someone' });
        expect(searches()).toHaveLength(2);
    });
});
