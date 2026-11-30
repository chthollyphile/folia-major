// @vitest-environment jsdom
// 这一条用例同时钉住两个系统：Windows 上的转控，和非 Windows 上根本不做这一步，不跟着跑测试的机器走。
import { stubSpotifyClientPlatform } from '../helpers/spotifyClientPlatform';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// test/unit/spotify/spotifyClientPlatform.test.ts
// The system this page runs on decides whether Spotify's app can be steered at all: the steering is the
// Windows desktop app's alone (spotifyClientPlayback.ts). The page reads the system off navigator, and
// navigator follows the machine the tests run on - which made this suite say one thing on Windows and
// another on the Linux CI. Both systems are pinned here, so neither answer is the host's.

const request = vi.hoisted(() => vi.fn(async (operation: string): Promise<unknown> => (
    operation === 'client_play' ? 'loaded' : { available: true }
)));
vi.mock('../../../sources/spotify/client/spotifyTransport', () => ({
    requestSpotify: request,
    getSpotifyTransportAvailability: () => ({ configured: true }),
    spotifyError: (code: string, message: string, reason?: string) => {
        const error = Object.assign(new Error(message), { code });
        if (reason) Object.defineProperty(error, 'cause', { value: { reason }, enumerable: false });
        return error;
    },
    spotifyCodeOf: (error: unknown) => (error instanceof Error && typeof (error as unknown as { code?: unknown }).code === 'string'
        ? { code: String((error as unknown as { code: unknown }).code), message: error.message } : null),
    spotifyReasonOf: (error: unknown) => {
        const cause = error instanceof Error ? (error as { cause?: unknown }).cause : undefined;
        return typeof cause === 'object' && cause !== null && typeof (cause as { reason?: unknown }).reason === 'string'
            ? String((cause as { reason: unknown }).reason) : null;
    },
}));
import { spotifySongOf } from '../../../sources/spotify/client/spotifyNormalize';
import {
    canSteerSpotifyApp, resetSpotifyClientPlayback, spotifyClientPlayback,
} from '../../../sources/spotify/client/spotifyClientPlayback';
import { spotifyReasonOf } from '../../../sources/spotify/client/spotifyTransport';
import type { FoliumSourceSong } from '@folia/folium';

const id = (letter: string) => letter.repeat(22);
const songOf = (letter: string): FoliumSourceSong => spotifySongOf({
    __typename: 'Track', uri: `spotify:track:${id(letter)}`, name: `Song ${letter}`,
    artists: { items: [{ uri: `spotify:artist:${id('r')}`, profile: { name: 'Artist' } }] },
    albumOfTrack: { uri: `spotify:album:${id('m')}`, name: 'Album', coverArt: { sources: [] } },
    duration: { totalMilliseconds: 200000 },
} as never)!;

beforeEach(() => {
    stubSpotifyClientPlatform('win32');
    request.mockReset();
    request.mockImplementation(async (operation: string) => (
        operation === 'client_play' ? 'loaded' : { available: true }
    ));
    resetSpotifyClientPlayback();
});

afterEach(() => {
    stubSpotifyClientPlatform('win32');
});

describe('the system the steering is for', () => {
    it('steers the app on Windows', async () => {
        expect(canSteerSpotifyApp()).toBe(true);
        await expect(spotifyClientPlayback.play!(songOf('a'), 0)).resolves.toBeUndefined();
        expect(request).toHaveBeenCalledWith('client_probe');
    });

    it('does not steer it anywhere else, and asks the desktop side nothing', async () => {
        for (const platform of ['linux', 'darwin', 'unknown']) {
            stubSpotifyClientPlatform(platform);
            resetSpotifyClientPlayback();
            request.mockClear();

            expect(canSteerSpotifyApp()).toBe(false);
            const missing = await spotifyClientPlayback.play!(songOf('a'), 0).then(() => null, (error: unknown) => error);
            // The song fails with the reason that opens the setup checklist, never played in Folia's own player.
            expect(missing).toMatchObject({ code: 'unavailable' });
            expect(spotifyReasonOf(missing)).toBe('client-missing');
            // The question is not even asked: there is no desktop side to ask on this system.
            expect(request).not.toHaveBeenCalled();
        }
    });

    it('launches nothing on a system it cannot steer', async () => {
        stubSpotifyClientPlatform('linux');
        request.mockClear();

        await spotifyClientPlayback.warmUp!();

        expect(request).not.toHaveBeenCalled();
    });
});
