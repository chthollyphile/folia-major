import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SongResult } from '@/types';
import {
    ARTIST_ALIAS_CACHE_LIMIT,
    ARTIST_ALIAS_TIMEOUT_MS,
    ARTIST_ALIASES_KEPT_MS,
    ARTIST_NO_ALIASES_KEPT_MS,
    getMatchArtistAliases,
    isNearAliasCandidate,
    keptArtistAliasCount,
    resetArtistAliasCache,
} from '@/utils/lyrics/matchAliases';

// test/unit/lyrics/matchAliases.test.ts
// Asking a source for its artists' other names (matchAliases.ts): kept by source and artist id, for a day when there
// are some and an hour when there are none, at most ARTIST_ALIAS_CACHE_LIMIT artists; a source that fails, times out
// or has no such member gives none and no error; only the caller's cancel is passed on.

const song = (id: string, ...artistIds: string[]): SongResult => ({
    id,
    name: 'Song',
    artists: artistIds.map(artistId => ({ id: artistId, name: artistId })),
    album: { id: 0, name: '' },
    durationMs: 200_000,
});

describe('getMatchArtistAliases', () => {
    beforeEach(() => {
        resetArtistAliasCache();
        vi.useFakeTimers();
        vi.setSystemTime(new Date('2026-12-13T00:00:00Z'));
    });
    afterEach(() => {
        vi.useRealTimers();
    });

    it('asks nothing of a source without the member', async () => {
        await expect(getMatchArtistAliases('qq', {}, [song('1', 'a')])).resolves.toBeUndefined();
    });

    it('asks once for the songs\' artists and gives the aliases by artist id', async () => {
        const ask = vi.fn(async () => ({ a: ['あいみょん'], b: [] as string[] }));
        const aliases = await getMatchArtistAliases('qq', { artistAliases: ask }, [song('1', 'a'), song('2', 'a', 'b')]);
        expect(ask).toHaveBeenCalledTimes(1);
        expect(aliases?.artists).toEqual(new Map([['a', ['あいみょん']]]));
    });

    it('asks only for the first ten songs', async () => {
        const ask = vi.fn(async (songs: SongResult[]) => Object.fromEntries(songs.map(item => [String(item.artists[0].id), ['x']])));
        await getMatchArtistAliases('qq', { artistAliases: ask }, Array.from({ length: 14 }, (_, index) => song(String(index), `artist-${index}`)));
        expect(ask.mock.calls[0][0]).toHaveLength(10);
    });

    it('keeps aliases for a day and "none" for an hour', async () => {
        const ask = vi.fn(async (songs: SongResult[]): Promise<Record<string, string[]>> => (songs.some(item => item.artists[0].id === 'a') ? { a: ['あいみょん'] } : {}));
        const access = { artistAliases: ask };
        await getMatchArtistAliases('qq', access, [song('1', 'a')]);
        await getMatchArtistAliases('qq', access, [song('2', 'none')]);
        expect(ask).toHaveBeenCalledTimes(2);

        vi.advanceTimersByTime(ARTIST_NO_ALIASES_KEPT_MS - 1);
        expect((await getMatchArtistAliases('qq', access, [song('1', 'a')]))?.artists?.get('a')).toEqual(['あいみょん']);
        await getMatchArtistAliases('qq', access, [song('2', 'none')]);
        expect(ask).toHaveBeenCalledTimes(2);

        vi.advanceTimersByTime(1);
        await getMatchArtistAliases('qq', access, [song('2', 'none')]);
        expect(ask).toHaveBeenCalledTimes(3);
        expect(ask.mock.calls[2][0].map(item => item.id)).toEqual(['2']);

        vi.advanceTimersByTime(ARTIST_ALIASES_KEPT_MS - ARTIST_NO_ALIASES_KEPT_MS);
        await getMatchArtistAliases('qq', access, [song('1', 'a')]);
        expect(ask).toHaveBeenCalledTimes(4);
    });

    it('keeps each source\'s answers apart', async () => {
        const ask = vi.fn(async () => ({ a: ['x'] }));
        await getMatchArtistAliases('qq', { artistAliases: ask }, [song('1', 'a')]);
        await getMatchArtistAliases('other', { artistAliases: ask }, [song('1', 'a')]);
        expect(ask).toHaveBeenCalledTimes(2);
    });

    it('keeps at most the limit of artists, dropping the least recently used', async () => {
        const ask = vi.fn(async (songs: SongResult[]) => Object.fromEntries(songs.map(item => [String(item.artists[0].id), ['alias']])));
        const access = { artistAliases: ask };
        for (let index = 0; index < ARTIST_ALIAS_CACHE_LIMIT; index += 1) await getMatchArtistAliases('qq', access, [song('s', `artist-${index}`)]);
        expect(keptArtistAliasCount()).toBe(ARTIST_ALIAS_CACHE_LIMIT);
        // artist-0 is read again, so artist-1 is now the least recently used.
        await getMatchArtistAliases('qq', access, [song('s', 'artist-0')]);
        await getMatchArtistAliases('qq', access, [song('s', 'one-more')]);
        expect(keptArtistAliasCount()).toBe(ARTIST_ALIAS_CACHE_LIMIT);
        const asked = ask.mock.calls.length;

        await getMatchArtistAliases('qq', access, [song('s', 'artist-0')]);
        expect(ask).toHaveBeenCalledTimes(asked);
        await getMatchArtistAliases('qq', access, [song('s', 'artist-1')]);
        expect(ask).toHaveBeenCalledTimes(asked + 1);
    });

    it('gives none, keeps nothing and logs nothing when the source fails', async () => {
        const log = vi.spyOn(console, 'warn');
        const error = vi.spyOn(console, 'error');
        const ask = vi.fn(async (): Promise<Record<string, string[]>> => { throw new Error('offline'); });
        await expect(getMatchArtistAliases('qq', { artistAliases: ask }, [song('1', 'a')])).resolves.toBeUndefined();
        await expect(getMatchArtistAliases('qq', { artistAliases: ask }, [song('1', 'a')])).resolves.toBeUndefined();
        expect(ask).toHaveBeenCalledTimes(2);
        expect(keptArtistAliasCount()).toBe(0);
        expect(log).not.toHaveBeenCalled();
        expect(error).not.toHaveBeenCalled();
    });

    it('gives none when the source throws at once', async () => {
        const ask = vi.fn((): Promise<Record<string, string[]>> => { throw new Error('not reached'); });
        await expect(getMatchArtistAliases('qq', { artistAliases: ask }, [song('1', 'a')])).resolves.toBeUndefined();
    });

    it('stops waiting at the time limit and keeps a late answer', async () => {
        let answer!: (value: Record<string, string[]>) => void;
        const ask = vi.fn(() => new Promise<Record<string, string[]>>((resolve) => { answer = resolve; }));
        const pending = getMatchArtistAliases('qq', { artistAliases: ask }, [song('1', 'a')]);
        await vi.advanceTimersByTimeAsync(ARTIST_ALIAS_TIMEOUT_MS);
        await expect(pending).resolves.toBeUndefined();

        answer({ a: ['あいみょん'] });
        await vi.advanceTimersByTimeAsync(0);
        await expect(getMatchArtistAliases('qq', { artistAliases: ask }, [song('1', 'a')])).resolves.toMatchObject({ artists: new Map([['a', ['あいみょん']]]) });
        expect(ask).toHaveBeenCalledTimes(1);
    });

    // A source that never answers does not keep the artist from being asked again.
    it('asks again after a request that never settles timed out', async () => {
        const ask = vi.fn(() => new Promise<Record<string, string[]>>(() => {}));
        const first = getMatchArtistAliases('qq', { artistAliases: ask }, [song('1', 'a')]);
        await vi.advanceTimersByTimeAsync(ARTIST_ALIAS_TIMEOUT_MS);
        await expect(first).resolves.toBeUndefined();
        const second = getMatchArtistAliases('qq', { artistAliases: ask }, [song('1', 'a')]);
        await vi.advanceTimersByTimeAsync(ARTIST_ALIAS_TIMEOUT_MS);
        await expect(second).resolves.toBeUndefined();
        expect(ask).toHaveBeenCalledTimes(2);
    });

    // B joins A's call and is cancelled: A's call is still the one asked, and C joins it rather than asking again.
    it('leaves a call another match started when a match that joined it is cancelled', async () => {
        const answers: Array<(aliases: Record<string, string[]>) => void> = [];
        const ask = vi.fn(() => new Promise<Record<string, string[]>>((resolve) => { answers.push(resolve); }));
        const a = getMatchArtistAliases('qq', { artistAliases: ask }, [song('1', 'a')]);
        const controller = new AbortController();
        const b = getMatchArtistAliases('qq', { artistAliases: ask }, [song('1', 'a')], { signal: controller.signal });
        controller.abort();
        await expect(b).rejects.toMatchObject({ name: 'AbortError' });
        const c = getMatchArtistAliases('qq', { artistAliases: ask }, [song('1', 'a')]);
        expect(ask).toHaveBeenCalledTimes(1);
        answers.forEach(answer => answer({ a: ['A'] }));
        await expect(a).resolves.toEqual({ artists: new Map([['a', ['A']]]) });
        await expect(c).resolves.toEqual({ artists: new Map([['a', ['A']]]) });
        expect(ask).toHaveBeenCalledTimes(1);
    });

    // A match that started a call and is cancelled lets the next one ask anew.
    it('asks again after the match that started a call is cancelled', async () => {
        const ask = vi.fn(() => new Promise<Record<string, string[]>>(() => {}));
        const controller = new AbortController();
        const first = getMatchArtistAliases('qq', { artistAliases: ask }, [song('1', 'a')], { signal: controller.signal });
        controller.abort();
        await expect(first).rejects.toMatchObject({ name: 'AbortError' });
        void getMatchArtistAliases('qq', { artistAliases: ask }, [song('1', 'a')]).catch(() => {});
        expect(ask).toHaveBeenCalledTimes(2);
    });

    it('rejects with an AbortError when cancelled, and keeps the answer that comes later', async () => {
        let answer!: (value: Record<string, string[]>) => void;
        const ask = vi.fn(() => new Promise<Record<string, string[]>>((resolve) => { answer = resolve; }));
        const controller = new AbortController();
        const pending = getMatchArtistAliases('qq', { artistAliases: ask }, [song('1', 'a')], { signal: controller.signal });
        controller.abort();
        await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
        answer({ a: ['x'] });
        await vi.advanceTimersByTimeAsync(0);
        expect(keptArtistAliasCount()).toBe(1);
    });

    it('rejects at once when cancelled before asking', async () => {
        const controller = new AbortController();
        controller.abort();
        const ask = vi.fn(async () => ({}));
        await expect(getMatchArtistAliases('qq', { artistAliases: ask }, [song('1', 'a')], { signal: controller.signal })).rejects.toMatchObject({ name: 'AbortError' });
    });

    it('asks once for an artist two matches want at the same time', async () => {
        const ask = vi.fn(async () => ({ a: ['x'] }));
        const [first, second] = await Promise.all([
            getMatchArtistAliases('qq', { artistAliases: ask }, [song('1', 'a')]),
            getMatchArtistAliases('qq', { artistAliases: ask }, [song('2', 'a')]),
        ]);
        expect(ask).toHaveBeenCalledTimes(1);
        expect(first?.artists?.get('a')).toEqual(['x']);
        expect(second?.artists?.get('a')).toEqual(['x']);
    });
});

describe('isNearAliasCandidate', () => {
    it('takes only a candidate whose title and length match while its artist does not', () => {
        expect(isNearAliasCandidate({ durationMatched: true, titleMatched: true, artistMatched: false })).toBe(true);
        expect(isNearAliasCandidate({ durationMatched: null, titleMatched: true, artistMatched: false })).toBe(false);
        expect(isNearAliasCandidate({ durationMatched: false, titleMatched: true, artistMatched: false })).toBe(false);
        expect(isNearAliasCandidate({ durationMatched: true, titleMatched: false, artistMatched: false })).toBe(false);
        expect(isNearAliasCandidate({ durationMatched: true, titleMatched: true, artistMatched: true })).toBe(false);
    });
});
