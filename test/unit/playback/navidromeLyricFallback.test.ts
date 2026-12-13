import { afterEach, describe, expect, it, vi } from 'vitest';

// test/unit/playback/navidromeLyricFallback.test.ts
// A Navidrome song's last try for lyrics (plan §7.1): it asks the first source ready to match, in the metadata
// order, instead of one named in the code; with none ready it searches nothing and fails nothing. Where the host's
// anonymous fallback stands in for that source (crossSource.ts routes it there), the fallback's access is asked.

const state = vi.hoisted(() => ({ ready: [] as string[], routes: {} as Record<string, 'source' | 'fallback'> }));
const omni = vi.hoisted(() => ({
    searchProviderSongs: vi.fn(),
    getLyrics: vi.fn(),
}));

vi.mock('@/services/onlineMusic/crossSource', () => ({
    participants: () => ({ ready: state.ready, skipped: [], routes: state.routes, standIns: {} }),
}));
vi.mock('@/services/onlineMusic/omni', () => ({ omni }));
const fallback = vi.hoisted(() => ({ search: vi.fn(), fetch: vi.fn(), songKey: (song: { id: unknown }) => String(song.id) }));
const getLyricSourceAccess = vi.hoisted(() => vi.fn(() => fallback));
vi.mock('@/utils/lyrics/lyricMatchSources', () => ({ getLyricSourceAccess }));

import { findNavidromeLyricFallback } from '@/components/app/playback/start/navidromeLyricFallback';

afterEach(() => {
    vi.restoreAllMocks();
    omni.searchProviderSongs.mockReset();
    omni.getLyrics.mockReset();
    fallback.search.mockReset();
    fallback.fetch.mockReset();
    getLyricSourceAccess.mockClear();
    state.routes = {};
});

describe('findNavidromeLyricFallback', () => {
    const hit = { id: 'm1', name: 'T', artists: [], album: { id: '', name: '' }, durationMs: 1 };
    const lyrics = { lyrics: { lines: [] }, isPureMusic: false };

    it('searches the first source ready to match, whichever it is', async () => {
        state.ready = ['qq', 'kugou'];
        omni.searchProviderSongs.mockResolvedValue({ items: [hit] });
        omni.getLyrics.mockResolvedValue(lyrics);
        await expect(findNavidromeLyricFallback('T A')).resolves.toEqual({ source: 'qq', song: hit, lyrics });
        expect(omni.searchProviderSongs).toHaveBeenCalledWith('qq', 'T A', { limit: 1, offset: 0 });
        expect(omni.getLyrics).toHaveBeenCalledWith(hit);
    });

    it('searches nothing when no source is ready, and is no failure', async () => {
        vi.spyOn(console, 'info').mockImplementation(() => {});
        state.ready = [];
        await expect(findNavidromeLyricFallback('T A')).resolves.toBeNull();
        expect(omni.searchProviderSongs).not.toHaveBeenCalled();
    });

    it('fetches no lyrics when the search finds nothing', async () => {
        state.ready = ['kugou'];
        omni.searchProviderSongs.mockResolvedValue({ items: [] });
        await expect(findNavidromeLyricFallback('T A')).resolves.toBeNull();
        expect(omni.getLyrics).not.toHaveBeenCalled();
    });

    it('asks the fallback through its access, not omni, where the fallback stands in for the first source', async () => {
        vi.spyOn(console, 'log').mockImplementation(() => {});
        state.ready = ['netease', 'qq'];
        state.routes = { netease: 'fallback', qq: 'source' };
        const target = { title: 'T', artist: 'A', durationMs: 1000 };
        fallback.search.mockResolvedValue([hit]);
        fallback.fetch.mockResolvedValue(lyrics);
        await expect(findNavidromeLyricFallback('T A', target)).resolves.toMatchObject({ source: 'netease', song: hit, lyrics: { isPureMusic: false } });
        expect(getLyricSourceAccess).toHaveBeenCalledWith('netease', 'metadata', 'foreground');
        expect(fallback.search).toHaveBeenCalledWith('T A', 1, target);
        expect(fallback.fetch).toHaveBeenCalledWith(hit, { chorusRanges: [] });
        expect(omni.searchProviderSongs).not.toHaveBeenCalled();
        expect(omni.getLyrics).not.toHaveBeenCalled();
    });

    // The next song's match, made ahead of time, waits behind playback's calls at the fallback's gate.
    it('asks the fallback at the priority given', async () => {
        vi.spyOn(console, 'log').mockImplementation(() => {});
        state.ready = ['netease'];
        state.routes = { netease: 'fallback' };
        fallback.search.mockResolvedValue([hit]);
        fallback.fetch.mockResolvedValue(lyrics);
        await findNavidromeLyricFallback('T A', { title: 'T', artist: 'A', durationMs: 1000 }, 'prefetch');
        expect(getLyricSourceAccess).toHaveBeenCalledWith('netease', 'metadata', 'prefetch');
    });
});
