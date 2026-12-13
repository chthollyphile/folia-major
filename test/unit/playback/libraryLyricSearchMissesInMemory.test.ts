// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { describe, expect, it, vi } from 'vitest';

// test/unit/playback/libraryLyricSearchMissesInMemory.test.ts
// The library list (useLibraryPlaybackController's localSongs) holds its own copies of the records, and a copy is at
// times written back whole (a file handle found again in its folder, localMusicService). When a song's stopped lyric
// search is let go, the copy held must lose its misses too, in place and nothing else of it: written back, it would
// bring the stop back. The copy is not replaced, so nothing redraws (an open match window keeps its search).

vi.hoisted(() => {
    const entries = new Map<string, string>();
    Object.defineProperty(globalThis, 'localStorage', {
        value: {
            getItem: (key: string) => (entries.has(key) ? entries.get(key)! : null),
            setItem: (key: string, value: string) => { entries.set(key, String(value)); },
            removeItem: (key: string) => { entries.delete(key); },
            clear: () => { entries.clear(); },
            key: (index: number) => Array.from(entries.keys())[index] ?? null,
            get length() { return entries.size; },
        },
        configurable: true,
        writable: true,
    });
});

import React, { act, useRef } from 'react';
import { createRoot } from 'react-dom/client';
import { useLibraryPlaybackController } from '@/components/app/playback/start/useLibraryPlaybackController';
import { appDatabase } from '@/services/appDatabase';
import { saveLocalSong } from '@/services/db';
import { forgetLocalSongLyricSearchMisses } from '@/services/localLyricSearchStop';
import type { LocalSong } from '@/types';

const SONG_ID = 'quiet-song';
const stopped: LocalSong = {
    id: SONG_ID,
    fileName: 'x7k2q9.mp3',
    filePath: 'Library/x7k2q9.mp3',
    folderName: 'Library',
    title: 'x7k2q9',
    titleOrigin: 'import',
    importedMetadata: { title: 'x7k2q9', titleSource: 'filename', artistNames: [] },
    duration: 30000,
    fileSize: 1,
    mimeType: 'audio/mpeg',
    addedAt: 1,
    lyricSearchMisses: { inputs: 'what it searched', count: 2, sources: ['qq'], bestLyric: true, at: 1 },
};

describe('the library list after a song\'s lyric search is let go', () => {
    it('drops the misses from the copy it holds, in place, so writing that copy back keeps them gone', async () => {
        (globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
        await appDatabase.delete();
        await appDatabase.open();
        await appDatabase.local_music.put(stopped);

        let held: LocalSong[] = [];
        let loadLocalSongs: () => Promise<void> = async () => {};
        let renders = 0;
        const Probe: React.FC = () => {
            const anyRef = useRef<unknown>(null);
            const controller = useLibraryPlaybackController({
                setLyrics: () => {},
                setIsLyricsLoading: () => {},
                navigateToPlaybackView: () => {},
                persistLastPlaybackCache: async () => {},
                restoreCachedThemeForSong: async () => {},
                interruptStagePlaybackForMainTransition: () => null,
                blobUrlRef: anyRef,
                shouldAutoPlayRef: anyRef,
                currentOnlineAudioUrlFetchedAtRef: anyRef,
            } as never) as { localSongs: LocalSong[]; loadLocalSongs: () => Promise<void> };
            held = controller.localSongs;
            loadLocalSongs = controller.loadLocalSongs;
            renders += 1;
            return null;
        };

        const root = createRoot(document.createElement('div'));
        await act(async () => { root.render(React.createElement(Probe)); });
        await act(async () => { await loadLocalSongs(); });
        const copy = held.find(song => song.id === SONG_ID)!;
        expect(copy.lyricSearchMisses).toMatchObject({ count: 2 });
        const rendersBefore = renders;

        await act(async () => { await forgetLocalSongLyricSearchMisses([SONG_ID]); });
        await act(async () => { await vi.waitFor(() => expect(copy.lyricSearchMisses).toBeUndefined()); });
        // The same copy, changed in place: nothing redrew for it.
        expect(held.find(song => song.id === SONG_ID)).toBe(copy);
        expect(renders).toBe(rendersBefore);

        // The file handle found again: the copy written back whole.
        await saveLocalSong(copy);
        expect((await appDatabase.local_music.get(SONG_ID))!.lyricSearchMisses).toBeUndefined();

        await act(async () => { root.unmount(); });
    });
});
