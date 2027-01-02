// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { FallbackEnv } from '@folia/lyric-fallback';
import { createLyricFallbackGate } from '@/services/lyricFallback/gate';
import { createLyricFallbackPolicy } from '@/services/lyricFallback/policy';
import { registerLyricFallbackPlatforms } from '@/services/lyricFallback/register';
import { searchOnlineMetadata } from '@/services/onlineMetadataSearchService';
import { participants } from '@/services/onlineMusic/crossSource';
import { getLyricSourceAccess } from '@/utils/lyrics/lyricMatchSources';
import {
    getLyricSourceFallback,
    getLyricSourceFallbackAccess,
    listLyricSourceFallbacks,
    setLyricSourceFallbackPolicy,
} from '@/utils/lyrics/lyricSources';
import searchAnswer from './fixtures/qq/search.json';

// test/unit/lyricFallback/register.test.ts
// The fallback package's platforms in the lyric source registry (src/services/lyricFallback/register.ts): only those the
// build carries are registered, under their own id and the name lyricProvider.<id>; asked through the policy's gate,
// they send nothing while the policy has them off, and with it on a metadata search with no QQ source reaches the QQ
// fallback and comes back as QQ songs stored by their songmid. The requests go to a fake: nothing is reached.

const undo: Array<() => void> = [];

afterEach(() => {
    undo.splice(0).reverse().forEach(step => step());
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
});

const fakeRequest = () => vi.fn<FallbackEnv['request']>(async () => ({ status: 200, text: JSON.stringify(searchAnswer) }));

const realClock = {
    now: () => Date.now(),
    schedule: (callback: () => void, ms: number) => {
        const timer = setTimeout(callback, ms);
        return () => clearTimeout(timer);
    },
};

/** A policy as policy.ts installs it, over a fresh gate, with the switch as `switchOn` says. */
const usePolicy = (switchOn: { on: boolean }) => {
    undo.push(setLyricSourceFallbackPolicy(createLyricFallbackPolicy({
        gate: createLyricFallbackGate({ clock: realClock }),
        buildPlatforms: ['qq'],
        switchOn: () => switchOn.on,
        onboardingOwed: () => false,
        sourceDisabled: () => false,
    })));
};

describe('registerLyricFallbackPlatforms', () => {
    it('registers the platforms the build carries, and takes them out again', () => {
        vi.spyOn(console, 'info').mockImplementation(() => {});
        const unregister = registerLyricFallbackPlatforms({ platforms: ['qq'], request: fakeRequest() });
        undo.push(unregister);
        expect(listLyricSourceFallbacks().map(source => source.id)).toEqual(['qq']);
        expect(getLyricSourceFallback('qq')).toEqual({
            id: 'qq', labelKey: 'lyricProvider.qq', platform: true, metadataMatch: true, localMetadataIdentity: true,
        });
        // Once: a second call hands back the same registration.
        expect(registerLyricFallbackPlatforms({ platforms: [] })).toBe(unregister);
        unregister();
        expect(listLyricSourceFallbacks()).toEqual([]);
    });

    it('registers none the build does not carry, the build\'s list where none is given', () => {
        vi.spyOn(console, 'info').mockImplementation(() => {});
        undo.push(registerLyricFallbackPlatforms({ platforms: ['kugou'], request: fakeRequest() }));
        expect(listLyricSourceFallbacks()).toEqual([{
            id: 'kugou', labelKey: 'lyricProvider.kugou', platform: true, metadataMatch: true, localMetadataIdentity: true,
        }]);
        undo.splice(0).forEach(step => step());
        // A platform the build carries with no directory in the package (none of its code bundled) is not registered.
        undo.push(registerLyricFallbackPlatforms({ platforms: ['missing-platform'], request: fakeRequest() }));
        expect(listLyricSourceFallbacks()).toEqual([]);
        undo.splice(0).forEach(step => step());

        vi.stubGlobal('__LYRIC_FALLBACK_PLATFORMS__', ['qq']);
        undo.push(registerLyricFallbackPlatforms({ request: fakeRequest() }));
        expect(listLyricSourceFallbacks().map(source => source.id)).toEqual(['qq']);
    });

    it('sends nothing while the policy has the fallback off, through the access handed out or one taken before', async () => {
        vi.spyOn(console, 'info').mockImplementation(() => {});
        const request = fakeRequest();
        const switchOn = { on: false };
        usePolicy(switchOn);
        undo.push(registerLyricFallbackPlatforms({ platforms: ['qq'], request }));
        expect(participants('metadata').skipped).toContainEqual({ sourceId: 'qq', reason: 'fallback-off' });
        const access = getLyricSourceFallbackAccess('qq');
        await expect(access?.search('晴天', 10)).rejects.toMatchObject({ reason: 'off' });
        await expect(access?.getSongDetail('97773')).rejects.toMatchObject({ reason: 'off' });
        expect(request).not.toHaveBeenCalled();
    });

    it('with the policy on and no QQ source, answers a metadata search through the fallback as QQ songs', async () => {
        vi.spyOn(console, 'info').mockImplementation(() => {});
        const request = fakeRequest();
        usePolicy({ on: true });
        undo.push(registerLyricFallbackPlatforms({ platforms: ['qq'], request }));
        expect(participants('metadata').routes.qq).toBe('fallback');
        expect(participants('lyrics').routes.qq).toBe('fallback');

        const target = { title: '晴天', artist: '周杰伦', album: '叶惠美', durationMs: 269_000 };
        const candidates = await searchOnlineMetadata('qq', '晴天 周杰伦', target);
        expect(request).toHaveBeenCalledTimes(1);
        expect(request.mock.calls[0][0]).toMatchObject({ url: 'https://u.y.qq.com/cgi-bin/musicu.fcg', method: 'POST' });
        expect(candidates[0]).toMatchObject({ source: 'qq', songId: '0039MnYb0qxYhV', title: '晴天', durationMs: 269_000 });
        expect(candidates[0].raw).toMatchObject({ id: '97773', qqMid: '0039MnYb0qxYhV' });

        // The same search again is the gate's kept answer: nothing more is sent.
        await getLyricSourceAccess('qq', 'metadata').search('晴天 周杰伦', 10, target);
        expect(request).toHaveBeenCalledTimes(1);
    });
});
