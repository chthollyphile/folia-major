// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LocalFolderSongInfoPanel } from '@/components/modal/LocalFolderSongInfoPanel';
import { notifyLocalSongsPatched } from '@/services/localMusicEvents';
import type { LocalSong } from '@/types';

// test/unit/localSongEdit/folderSongInfoPanelPatch.test.ts
// The folder's song info window: after a change from its batch matching or from one song's match window, the player is
// told which songs changed (LOCAL_SONGS_PATCHED_EVENT), so a playing one picks its cover again; the window's own
// onChanged only reloads the library views.

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

type ChangedProps = { onChanged: () => Promise<void>; onManualMatch?: (song: LocalSong) => void };
const children = vi.hoisted(() => ({ editor: null as ChangedProps | null, dialog: null as ChangedProps | null }));

vi.mock('@/services/localMusicEvents', () => ({ notifyLocalSongsPatched: vi.fn() }));
vi.mock('@/components/local-library-entity/FolderAutoMatchEditor', () => ({
    FolderAutoMatchEditor: (props: ChangedProps) => { children.editor = props; return null; },
}));
vi.mock('@/components/modal/LocalSongMetadataMatchDialog', () => ({
    LocalSongMetadataMatchDialog: (props: ChangedProps) => { children.dialog = props; return null; },
}));

const songs = [{ id: 'a' }, { id: 'b' }] as LocalSong[];

let root: Root | null = null;
let host: HTMLElement | null = null;

afterEach(() => {
    act(() => root?.unmount());
    host?.remove();
    root = null;
    host = null;
    children.editor = null;
    children.dialog = null;
});

describe('folder song info window', () => {
    it('tells the player which songs changed, after the library views were reloaded', async () => {
        const order: string[] = [];
        const onChanged = vi.fn(async () => { order.push('reload'); });
        vi.mocked(notifyLocalSongsPatched).mockImplementation((ids) => { order.push(`patched ${ids.join(',')}`); });
        host = document.createElement('div');
        document.body.appendChild(host);
        root = createRoot(host);
        act(() => root!.render(React.createElement(LocalFolderSongInfoPanel, {
            folderName: 'Folder', songs, assignments: [], isDaylight: false, onClose: vi.fn(), onChanged,
        })));

        await act(async () => { await children.editor!.onChanged(); });
        expect(order).toEqual(['reload', 'patched a,b']);

        act(() => children.editor!.onManualMatch!(songs[1]));
        await act(async () => { await children.dialog!.onChanged(); });
        expect(order.slice(2)).toEqual(['reload', 'patched b']);
    });
});
