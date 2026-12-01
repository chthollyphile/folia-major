import { readFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
import { installBaseState, mockNeteaseApi, neteaseFixtures, openApp, svgDataUrl } from './helpers/appFixtures';

// test/ui/heartbeatMode.spec.ts — real app controls, mocked NetEase responses, and locally cached playable audio.

test.use({ serviceWorkers: 'block', actionTimeout: 15_000 });

const seedId = 14001;
const recommendationId = 14002;
const nextId = 14003;
const likedPlaylistId = 14901;
const rawSong = (id: number, name: string) => ({
    id, name, ar: [{ id: 140, name: 'Heartbeat Artist' }],
    al: { id: 141, name: 'Heartbeat Album', picUrl: svgDataUrl('Heart', '#be185d') }, dt: 120_000,
});
const songs = [rawSong(seedId, 'Liked Seed'), rawSong(recommendationId, 'Heartbeat Recommendation'), rawSong(nextId, 'Heartbeat Refill')];
const ordinarySongs = [
    { id: 14101, name: 'Ordinary Previous' },
    { id: 14102, name: 'Ordinary Interrupted' },
    { id: 14103, name: 'Ordinary Next' },
].map(song => ({
    ...song,
    artists: [{ id: 142, name: 'Ordinary Artist' }],
    album: { id: 143, name: 'Ordinary Album' },
    durationMs: 120_000,
    sourceRef: { kind: 'online' as const, providerId: 'netease' as const, mediaId: String(song.id) },
}));
const likedPlaylist = {
    ...neteaseFixtures.playlists[0], id: likedPlaylistId, name: 'My Liked Songs', specialType: 5,
    creator: neteaseFixtures.profile, trackCount: 1,
};

type HeartbeatCall = { id: string | null; pid: string | null; sid: string | null };

const snapshot = (page: Page) => page.evaluate(async () => {
    const playbackPath = '/src/stores/usePlaybackStore.ts';
    const heartbeatPath = '/src/components/app/playback/likedRadio.ts';
    const audioPath = '/src/stores/useAudioSettingsStore.ts';
    const [{ usePlaybackStore }, { useLikedRadio }, { useAudioSettingsStore }] = await Promise.all([
        import(playbackPath), import(heartbeatPath), import(audioPath),
    ]);
    const playback = usePlaybackStore.getState();
    const heartbeat = useLikedRadio.getState();
    const audio = Array.from(document.querySelectorAll('audio')).find(element => element.getAttribute('src') === playback.audioSrc);
    return {
        songId: playback.currentSong ? String(playback.currentSong.id) : null,
        queue: playback.playQueue.map((song: { id: string | number }) => String(song.id)),
        audioSrc: playback.audioSrc as string | null,
        playerState: playback.playerState as string,
        active: heartbeat.session?.phase === 'playing',
        returning: heartbeat.session?.phase === 'returning',
        loading: heartbeat.session?.phase === 'loading',
        fm: playback.isFmMode as boolean,
        storedLoop: useAudioSettingsStore.getState().loopMode as string,
        audio: audio ? { src: audio.currentSrc, time: audio.currentTime, paused: audio.paused, loop: audio.loop } : null,
    };
});

/** Reuse the checked-in PCM fixture, padding its data with silence so automatic track-end cannot race UI assertions. */
async function cachePlayableSongs(page: Page) {
    const fixture = readFileSync(new URL('../manual/stage-client/fixtures/stage-demo-tone.wav', import.meta.url));
    const audio = Buffer.alloc(44 + fixture.readUInt32LE(28) * 120);
    fixture.copy(audio);
    audio.writeUInt32LE(audio.length - 8, 4);
    audio.writeUInt32LE(audio.length - 44, 40);
    await page.evaluate(async ({ bytes, length, ids }) => {
        const audioPath = '/src/services/audioCache.ts';
        const dbPath = '/src/services/db.ts';
        const keyPath = '/src/services/onlineMusic/resourceKeys.ts';
        const [{ saveAudioBlob }, { saveToCache }, { getSongResourceCacheKey }] = await Promise.all([
            import(audioPath), import(dbPath), import(keyPath),
        ]);
        const pcm = new Uint8Array(length);
        pcm.set(bytes);
        const blob = new Blob([pcm], { type: 'audio/wav' });
        await Promise.all(ids.map(async id => {
            const song = { id, sourceRef: { kind: 'online', providerId: 'netease', mediaId: String(id) } };
            await saveAudioBlob(getSongResourceCacheKey('audio', song), blob);
            await saveToCache(getSongResourceCacheKey('lyric', song), { lines: [] });
        }));
    }, { bytes: Array.from(audio.subarray(0, fixture.length)), length: audio.length, ids: [...songs, ...ordinarySongs].map(song => song.id) });
}

async function openHeartbeatApp(page: Page, mode: 'logged-in' | 'guest' = 'logged-in', tab: 'radio' | 'playlist' = 'radio') {
    const calls: HeartbeatCall[] = [];
    await installBaseState(page, { neteaseMode: mode, preserveNativeMediaQueries: true, remotePlayback: tab === 'playlist' });
    await page.addInitScript(initialTab => {
        localStorage.setItem('last_home_view_tab', initialTab);
        localStorage.setItem('playback_entry_view', 'player');
        localStorage.setItem('playback_entry_view_chosen', 'true');
        localStorage.setItem('visualizer_mode', 'classic');
        localStorage.setItem('auto_use_best_lyric', 'false');
        localStorage.setItem('player_loop_mode', 'one');
    }, tab);
    await mockNeteaseApi(page, mode);
    await page.route('**/__mock_netease__/**', async route => {
        const url = new URL(route.request().url());
        const endpoint = url.pathname.replace('/__mock_netease__', '');
        let body: unknown;
        if (endpoint === '/user/playlist') body = { code: 200, playlist: [likedPlaylist], more: false };
        else if (endpoint === '/playlist/track/all') body = { code: 200, songs: [songs[0]], privileges: [] };
        else if (endpoint === '/playmode/intelligence/list') {
            calls.push({ id: url.searchParams.get('id'), pid: url.searchParams.get('pid'), sid: url.searchParams.get('sid') });
            body = { code: 200, data: [{ songInfo: songs[calls.length === 1 ? 1 : 2] }] };
        } else if (endpoint === '/personal_fm') body = { code: 200, data: [songs[0]] };
        else if (endpoint === '/recommend/songs') body = { code: 200, data: { dailySongs: [] } };
        else if (endpoint === '/recommend/resource') body = { code: 200, recommend: [] };
        else { await route.fallback(); return; }
        await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
    });
    await openApp(page);
    if (mode === 'logged-in') {
        await expect.poll(() => page.evaluate(async () => {
            const storePath = '/src/stores/useOnlineProviderAccountStore.ts';
            const { useOnlineProviderAccountStore } = await import(storePath);
            return useOnlineProviderAccountStore.getState().accounts.netease?.status;
        })).toBe('authenticated');
        await cachePlayableSongs(page);
    }
    return calls;
}

const palette = (page: Page) => page.getByTestId('command-palette-panel');
const heartbeatHeading = (page: Page) => page.locator('[data-grid3d-index]').getByRole('heading', { name: 'Heartbeat', exact: true });
async function searchCommand(page: Page, query: string) {
    await expect.poll(async () => {
        if (!await palette(page).isVisible()) await page.keyboard.press('ControlOrMeta+k');
        return palette(page).isVisible();
    }).toBe(true);
    await palette(page).getByRole('combobox').fill(query);
}

/** Let the browser finish actual playable media: a synthetic event would miss a stuck loop attribute. */
async function finishCurrentAudio(page: Page) {
    const endedNaturally = await page.evaluate(async () => {
        const playbackPath = '/src/stores/usePlaybackStore.ts';
        const { usePlaybackStore } = await import(playbackPath);
        const audio = Array.from(document.querySelectorAll('audio')).find(element => element.getAttribute('src') === usePlaybackStore.getState().audioSrc);
        if (!audio || !Number.isFinite(audio.duration)) throw new Error('Missing loaded Heartbeat audio');
        return new Promise<boolean>((resolve, reject) => {
            const timeout = window.setTimeout(() => reject(new Error('Heartbeat audio did not end naturally')), 10_000);
            audio.addEventListener('ended', event => {
                window.clearTimeout(timeout);
                resolve(event.isTrusted);
            }, { once: true });
            audio.currentTime = audio.duration - 0.2;
        });
    });
    expect(endedNaturally).toBe(true);
}

test('stopping Heartbeat finishes the current song then resumes the original queue and repeat setting', async ({ page }) => {
    const calls = await openHeartbeatApp(page);
    // Start with a known ordinary queue and a cursor in its middle, before using real Heartbeat controls.
    await page.evaluate(async queue => {
        const playbackPath = '/src/stores/usePlaybackStore.ts';
        const { usePlaybackStore } = await import(playbackPath);
        usePlaybackStore.getState().setPlayQueue(queue);
        usePlaybackStore.getState().setCurrentSong(queue[1]);
    }, ordinarySongs);
    // The carousel's first click centers a non-focused card; its second click activates it.
    await heartbeatHeading(page).click();
    if (await heartbeatHeading(page).isVisible() && !calls.length) await heartbeatHeading(page).click();
    await expect.poll(async () => (await snapshot(page)).songId).toBe(String(seedId));
    await expect.poll(async () => (await snapshot(page)).active).toBe(true);
    expect(calls[0]).toEqual({ id: String(seedId), pid: String(likedPlaylistId), sid: String(seedId) });
    await expect.poll(async () => (await snapshot(page)).audioSrc).toMatch(/^blob:/);
    await expect.poll(async () => (await snapshot(page)).playerState).toBe('PLAYING');
    expect(await snapshot(page)).toMatchObject({ fm: false, storedLoop: 'one' });

    await searchCommand(page, 'next track');
    await palette(page).getByText('Next track', { exact: true }).click();
    await expect(palette(page)).toBeHidden();
    await expect.poll(async () => (await snapshot(page)).songId).toBe(String(recommendationId));
    expect(calls.slice(0, 2)).toEqual([
        { id: String(seedId), pid: String(likedPlaylistId), sid: String(seedId) },
        { id: String(recommendationId), pid: String(likedPlaylistId), sid: String(seedId) },
    ]);
    await expect.poll(async () => (await snapshot(page)).queue).toEqual(songs.map(song => String(song.id)));
    await expect.poll(async () => (await snapshot(page)).playerState).toBe('PLAYING');
    // A non-zero playback position makes an accidental restart visible in the exit assertion.
    await page.evaluate(async () => {
        const playbackPath = '/src/stores/usePlaybackStore.ts';
        const { usePlaybackStore } = await import(playbackPath);
        const audio = Array.from(document.querySelectorAll('audio')).find(element => element.getAttribute('src') === usePlaybackStore.getState().audioSrc);
        if (!audio) throw new Error('Missing active Heartbeat audio element');
        audio.currentTime = 30;
    });
    await page.getByTestId('panel-toggle').getByRole('button').last().click();
    await page.locator('[data-ponder-panel-tab-button="queue"]').click();
    const heartbeatStatus = page.getByRole('button', { name: 'Exit Heartbeat', exact: true });
    await expect(heartbeatStatus).toBeVisible();
    await page.screenshot({ path: test.info().outputPath('heartbeat-active-queue.png'), animations: 'disabled' });
    const beforeStop = await snapshot(page);
    await heartbeatStatus.click();
    await expect.poll(async () => (await snapshot(page)).active).toBe(false);
    await expect(heartbeatStatus).toBeHidden();
    const afterStop = await snapshot(page);
    expect(afterStop).toMatchObject({
        songId: beforeStop.songId,
        audioSrc: beforeStop.audioSrc,
        playerState: 'PLAYING',
        returning: true,
        storedLoop: 'one',
        queue: [String(ordinarySongs[0].id), String(recommendationId), ...ordinarySongs.slice(1).map(song => String(song.id))],
        audio: { src: beforeStop.audio?.src, paused: false, loop: false },
    });
    expect(afterStop.audio!.time).toBeGreaterThanOrEqual(beforeStop.audio!.time);
    await expect(page.getByText('Ordinary Interrupted', { exact: true })).toBeVisible();
    await expect(page.getByText('Heartbeat Refill', { exact: true })).toHaveCount(0);
    await expect(page.getByText('Liked Seed', { exact: true })).toHaveCount(0);
    await page.screenshot({ path: test.info().outputPath('heartbeat-exit-return-queue.png'), animations: 'disabled' });

    await finishCurrentAudio(page);
    await expect.poll(async () => (await snapshot(page)).songId).toBe(String(ordinarySongs[1].id));
    await expect.poll(async () => (await snapshot(page)).playerState).toBe('PLAYING');
    await expect.poll(async () => (await snapshot(page)).audio?.loop).toBe(true);
    expect(await snapshot(page)).toMatchObject({
        active: false,
        returning: false,
        queue: ordinarySongs.map(song => String(song.id)),
        storedLoop: 'one',
        audio: { paused: false, loop: true },
    });
    expect(calls.length).toBeGreaterThanOrEqual(2);
});

test('command palette exits Heartbeat without an original queue and stops after the current song', async ({ page }) => {
    const calls = await openHeartbeatApp(page);
    await searchCommand(page, 'heartbeat');
    await palette(page).getByText('Start liked-song radio', { exact: true }).click();
    await expect(palette(page)).toBeHidden();
    await expect.poll(async () => (await snapshot(page)).active).toBe(true);
    await expect.poll(async () => (await snapshot(page)).songId).toBe(String(seedId));
    await expect.poll(async () => (await snapshot(page)).playerState).toBe('PLAYING');
    expect(calls.length).toBeGreaterThanOrEqual(1);
    await searchCommand(page, 'heartbeat');
    await expect(palette(page).getByText('Exit liked-song radio', { exact: true })).toBeVisible();
    await palette(page).getByText('Exit liked-song radio', { exact: true }).click();
    await expect.poll(async () => (await snapshot(page)).active).toBe(false);
    expect(await snapshot(page)).toMatchObject({
        songId: String(seedId),
        queue: [String(seedId)],
        playerState: 'PLAYING',
        returning: true,
        storedLoop: 'one',
        audio: { paused: false, loop: false },
    });
    await finishCurrentAudio(page);
    await expect.poll(async () => (await snapshot(page)).playerState).toBe('IDLE');
    expect(await snapshot(page)).toMatchObject({ active: false, returning: false, queue: [], storedLoop: 'one' });
    expect(calls.length).toBeGreaterThanOrEqual(1);
});

test('Bravais radio shortcut starts Heartbeat through the real home surface', async ({ page }) => {
    const calls = await openHeartbeatApp(page);
    await page.getByTestId('dev-library-renderer-switch').locator('[data-renderer="bravais"]').click();
    const stage = page.locator('[data-library-stage="bravais"]');
    await expect(stage).toBeAttached();
    await expect(stage).not.toHaveAttribute('data-bravais-settling', /.*/);
    await page.locator('[data-bravais-shortcut="fm-station"]:visible').click();
    await expect.poll(async () => (await snapshot(page)).songId).toBe(String(seedId));
    await expect.poll(async () => (await snapshot(page)).active).toBe(true);
    await expect.poll(async () => (await snapshot(page)).playerState).toBe('PLAYING');
    expect(calls[0]).toEqual({ id: String(seedId), pid: String(likedPlaylistId), sid: String(seedId) });
    await searchCommand(page, 'heartbeat');
    await palette(page).getByText('Exit liked-song radio', { exact: true }).click();
    await expect.poll(async () => (await snapshot(page)).active).toBe(false);
});

test('guests cannot start Heartbeat from the home card or command palette', async ({ page }) => {
    const calls = await openHeartbeatApp(page, 'guest');
    await expect(heartbeatHeading(page)).toHaveCount(0);
    await searchCommand(page, 'heartbeat');
    await expect(palette(page).getByText('Start liked-song radio', { exact: true })).toHaveCount(0);
    expect(calls).toHaveLength(0);
});

test('switching to an authenticated unsupported provider removes Heartbeat entry points', async ({ page }) => {
    const calls = await openHeartbeatApp(page);
    await expect(heartbeatHeading(page)).toBeVisible();
    await page.evaluate(async () => {
        const storePath = '/src/stores/useOnlineProviderAccountStore.ts';
        const { useOnlineProviderAccountStore } = await import(storePath);
        useOnlineProviderAccountStore.getState().updateAccount('kugou', {
            status: 'authenticated', user: { id: 'unsupported-user', nickname: 'Other Platform' },
            collections: [], hydration: 'ready', freshness: 'fresh',
        });
        useOnlineProviderAccountStore.getState().setActiveProviderId('kugou');
    });
    await expect(heartbeatHeading(page)).toHaveCount(0);
    await searchCommand(page, 'heartbeat');
    await expect(palette(page).getByText('Start liked-song radio', { exact: true })).toHaveCount(0);
    expect(calls).toHaveLength(0);
});

test('the liked playlist starts Heartbeat and the player cycles through four distinct modes', async ({ page }) => {
    await openHeartbeatApp(page, 'logged-in', 'playlist');
    await page.getByTestId('dev-library-renderer-switch').locator('[data-renderer="bravais"]').click();
    await page.locator('[data-bravais-shortcut="liked"]:visible').first().click();
    const playlistButton = page.locator('[data-bravais-seam-action="shuffle-scope"] + [data-liked-radio-toggle]:visible').first();
    await expect(playlistButton).toHaveAccessibleName('Heartbeat');
    await page.screenshot({ path: test.info().outputPath('heartbeat-playlist.png'), animations: 'disabled' });
    await playlistButton.click();
    await expect.poll(async () => (await snapshot(page)).active).toBe(true);
    await expect.poll(async () => (await snapshot(page)).playerState).toBe('PLAYING');
    await page.locator('[data-ponder="player-bar"]:visible').first().hover();
    const button = page.locator('[data-ponder-slot="loop"]:visible').first();
    const expectMode = async (label: string, icon: string) => {
        await expect(button).toHaveAccessibleName(label);
        await expect(button.locator('svg').first()).toHaveClass(new RegExp(`lucide-${icon}(?: |$)`));
    };
    await expectMode('Heartbeat', 'heart-pulse');
    await page.evaluate(() => {
        const audio = Array.from(document.querySelectorAll('audio')).find(element => !element.paused);
        if (!audio) throw new Error('Missing audible track');
        audio.currentTime = 35;
    });
    const beforeCycle = await snapshot(page);
    const remote = await page.context().newPage();
    await installBaseState(remote, { remotePlayback: true, preserveNativeMediaQueries: true });
    await remote.goto('/?remote=1');
    const remoteMode = (name: string) => remote.getByRole('button', { name, exact: true });
    await expect(remoteMode('Heartbeat')).toBeAttached();
    await expect(remoteMode('Heartbeat').locator('svg')).toHaveClass(/lucide-heart-pulse/);
    await page.screenshot({ path: test.info().outputPath('heartbeat-player.png'), animations: 'disabled' });
    await remoteMode('Heartbeat').evaluate(element => (element as HTMLButtonElement).click());
    await page.locator('[data-ponder="player-bar"]:visible').first().hover();
    await expectMode('Loop off', 'repeat-off');
    await expect.poll(async () => (await snapshot(page)).returning).toBe(true);
    await button.click();
    await expectMode('Loop all', 'repeat');
    await expect(remoteMode('Loop all').locator('svg')).toHaveClass(/lucide-repeat(?: |$)/);
    await button.click();
    await expectMode('Loop one', 'repeat-1');
    await expect(remoteMode('Loop one').locator('svg')).toHaveClass(/lucide-repeat-1/);
    await remoteMode('Loop one').evaluate(element => (element as HTMLButtonElement).click());
    await expectMode('Heartbeat', 'heart-pulse');
    await expect.poll(async () => (await snapshot(page)).active).toBe(true);
    const resumed = await snapshot(page);
    expect(resumed.songId).toBe(beforeCycle.songId);
    expect(resumed.audioSrc).toBe(beforeCycle.audioSrc);
    expect(resumed.audio!.time).toBeGreaterThanOrEqual(beforeCycle.audio!.time);
});
