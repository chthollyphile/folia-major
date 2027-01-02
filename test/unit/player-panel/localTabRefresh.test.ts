// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import LocalTab from '@/components/panelTab/LocalTab';
import i18n from '@/i18n/config';
import { getLocalSong } from '@/services/db';
import { getLocalLibraryAssignment } from '@/services/localLibraryEntityRepository';
import { notifyLocalMusicUpdated, notifyLocalSongsPatched } from '@/services/localMusicEvents';
import type { LocalSong, UnifiedSong } from '@/types';

// test/unit/player-panel/localTabRefresh.test.ts
// The local tab reads the song's record and assignment again when the library says they changed, also when what the
// song shows stays the same (the player then keeps its song as it is): a match that picked the values already shown
// changes only where they come from. A record that cannot be read leaves the tab saying the song is not in the library,
// unless it is the song already shown: a failed read of it again keeps what is on screen.

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('@/services/db', () => ({ getLocalSong: vi.fn() }));
vi.mock('@/services/localLibraryEntityRepository', () => ({ getLocalLibraryAssignment: vi.fn(async () => undefined) }));

const record = (patch: Partial<LocalSong> = {}): LocalSong => ({
    id: 'a',
    fileName: 'a.flac',
    filePath: 'Library/a.flac',
    title: 'Tag Title',
    titleOrigin: 'import',
    importedMetadata: { title: 'Tag Title', titleSource: 'embedded', artistNames: ['Tag Artist'], artistSource: 'embedded', albumName: 'Tag Album' },
    duration: 200000,
    fileSize: 1,
    mimeType: 'audio/flac',
    addedAt: 1,
    ...patch,
});

const playing = {
    id: 'a', name: 'Tag Title', artists: [], album: { id: '', name: '' }, durationMs: 1000,
    isLocal: true, localRef: { songId: 'a' }, sourceRef: { kind: 'local', mediaId: 'a' },
} as unknown as UnifiedSong;

let root: Root | null = null;
let host: HTMLElement | null = null;

const render = () => {
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    act(() => root!.render(React.createElement(LocalTab, {
        currentSong: playing,
        onMatchOnline: () => {},
        onUpdateLocalLyrics: async () => true,
        onChangeLyricsSource: () => {},
        replayGainMode: 'off',
        onChangeReplayGainMode: () => {},
        lyricTimelineOffsetMs: 0,
        onLyricTimelineOffsetChange: () => {},
        isDaylight: false,
    })));
};
const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
/** What the tab says the title comes from. */
const titleSource = () => host!.querySelector('dl dd')?.textContent;

beforeEach(() => {
    vi.mocked(getLocalSong).mockReset();
    vi.mocked(getLocalLibraryAssignment).mockClear();
});

afterEach(() => {
    act(() => root?.unmount());
    host?.remove();
    root = null;
    host = null;
});

describe('the local tab follows the library', () => {
    it('reads again when this song was patched, though the player kept its song', async () => {
        vi.mocked(getLocalSong).mockResolvedValue(record());
        render();
        await settle();
        expect(titleSource()).toBe(i18n.t('localMusic.fieldSourceTags'));

        // Picked in the match window, with the title it already had: only its origin changed.
        vi.mocked(getLocalSong).mockResolvedValue(record({ titleOrigin: 'manual-match' }));
        notifyLocalSongsPatched(['a']);
        await settle();
        expect(titleSource()).toBe(i18n.t('localMusic.fieldSourceManual'));
    });

    it('reads again when the library changed, and not for another song\'s patch', async () => {
        vi.mocked(getLocalSong).mockResolvedValue(record({ titleOrigin: 'auto-match' }));
        render();
        await settle();
        expect(titleSource()).toBe(i18n.t('localMusic.fieldSourceOnline'));
        const reads = vi.mocked(getLocalSong).mock.calls.length;

        vi.mocked(getLocalSong).mockResolvedValue(record());
        notifyLocalSongsPatched(['b']);
        await settle();
        expect(vi.mocked(getLocalSong).mock.calls.length).toBe(reads);

        notifyLocalMusicUpdated();
        await settle();
        expect(titleSource()).toBe(i18n.t('localMusic.fieldSourceTags'));
    });

    it('says the song is not in the library when its record cannot be read', async () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        vi.mocked(getLocalSong).mockRejectedValue(new Error('broken'));
        render();
        await settle();
        expect(host!.textContent).toContain(i18n.t('status.localSongNotInLibrary'));
        expect(warn).toHaveBeenCalledWith(expect.stringContaining('[LocalTab]'), expect.any(Error));
        warn.mockRestore();
    });

    it('keeps the record it shows when reading the same song again fails', async () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        vi.mocked(getLocalSong).mockResolvedValue(record({ titleOrigin: 'auto-match' }));
        render();
        await settle();
        expect(titleSource()).toBe(i18n.t('localMusic.fieldSourceOnline'));

        vi.mocked(getLocalSong).mockRejectedValue(new Error('broken'));
        notifyLocalSongsPatched(['a']);
        await settle();
        expect(warn).toHaveBeenCalledWith(expect.stringContaining('[LocalTab]'), expect.any(Error));
        expect(titleSource()).toBe(i18n.t('localMusic.fieldSourceOnline'));
        expect(host!.textContent).not.toContain(i18n.t('status.localSongNotInLibrary'));
        warn.mockRestore();
    });
});
