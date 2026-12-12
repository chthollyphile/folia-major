import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { LocalSong } from '@/types';

// test/unit/playback/localSongCoverMatch.test.ts
// When playing or prewarming a local song with no cover runs the automatic match again: a song left with AMLL DB
// lyrics and no online details is tried once per run of the app, not on every play.

const song = (patch: Partial<LocalSong> = {}): LocalSong => ({
    id: 'local-song',
    fileName: 'song.flac',
    filePath: 'Library/song.flac',
    title: 'Song Title',
    titleOrigin: 'import',
    importedMetadata: { title: 'Song Title', titleSource: 'embedded', artistNames: ['Artist Name'], albumName: 'Album' },
    duration: 200000,
    fileSize: 1,
    mimeType: 'audio/flac',
    addedAt: 1,
    ...patch,
});
const lyrics = { lines: [], isWordByWord: true };
const amllOnly = () => song({ matchedLyrics: lyrics, matchedLyricsSource: 'amll', matchedLyricsSongId: 555, matchedLyricsProviderPlatform: 'ncm' });

// A fresh copy of the module: its memory of the songs tried is the app's for one run.
const freshRun = async () => {
    vi.resetModules();
    return await import('@/components/app/playback/start/localSongCoverMatch');
};

describe('localSongCoverMatch', () => {
    beforeEach(() => {
        vi.resetModules();
    });

    it('matches a song with AMLL DB lyrics and no online details once in a run, and again in the next run', async () => {
        const run = await freshRun();
        expect(run.needsLocalSongCoverMatch(amllOnly())).toBe(true);

        run.noteLocalSongCoverMatchRun(amllOnly());
        expect(run.needsLocalSongCoverMatch(amllOnly())).toBe(false);

        const nextRun = await freshRun();
        expect(nextRun.needsLocalSongCoverMatch(amllOnly())).toBe(true);
    });

    it('keeps matching any other song without a cover, tried or not', async () => {
        const run = await freshRun();
        const unmatched = song();
        run.noteLocalSongCoverMatchRun(unmatched);
        expect(run.needsLocalSongCoverMatch(unmatched)).toBe(true);

        // Tried while it had AMLL DB lyrics only; since then a match by hand or online details changed it.
        run.noteLocalSongCoverMatchRun(amllOnly());
        expect(run.needsLocalSongCoverMatch({ ...amllOnly(), hasManualLyricSelection: true })).toBe(true);
        expect(run.needsLocalSongCoverMatch({
            ...amllOnly(),
            onlineMetadata: { source: 'qq', songId: 'mid', artists: [], matchMode: 'auto', matchedAt: 1 },
        })).toBe(true);
    });

    it('does not match a song with a cover of its own or online', async () => {
        const run = await freshRun();
        expect(run.needsLocalSongCoverMatch(song({ localCoverAssetId: 'asset' }))).toBe(false);
        expect(run.needsLocalSongCoverMatch(song({
            onlineMetadata: { source: 'qq', songId: 'mid', artists: [], coverUrl: 'https://cover.test/a.jpg', matchMode: 'auto', matchedAt: 1 },
        }))).toBe(false);
    });
});
