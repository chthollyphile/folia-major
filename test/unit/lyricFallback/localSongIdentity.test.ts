// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FallbackEnv } from '@folia/lyric-fallback';
import type { LocalSong } from '@/types';
import { createLyricFallbackGate } from '@/services/lyricFallback/gate';
import { createLyricFallbackPolicy } from '@/services/lyricFallback/policy';
import { registerLyricFallbackPlatforms } from '@/services/lyricFallback/register';
import { setBuiltinSourcesSettled } from '@/services/onlineMusic/sourceReadiness';
import { setSourceStates } from '@/services/onlineMusic/sourceStates';
import { buildLocalSongLyricMatchContext, shouldRefreshLocalSongLyricsFromMetadata, shouldRunLocalSongAutomaticMatch } from '@/utils/lyrics/localSongMatchContext';
import { setLyricSourceFallbackPolicy } from '@/utils/lyrics/lyricSources';

// test/unit/lyricFallback/localSongIdentity.test.ts
// A local song whose details were matched on QQ keeps that identity for its lyric match only while QQ takes part in
// lyric matching (localSongMatchContext.ts): the fallback's entry is registered for good, and an identity no one can be
// asked for would leave the song with no lyric (without "best lyric" only that platform is asked) and would override
// the song's no-auto-match flag. No QQ source here (a fresh install without the mod); the fallback's requests go to a
// fake and none is sent.

const qqSong = (patch: Partial<LocalSong> = {}): LocalSong => ({
    id: 'local-song',
    fileName: 'a.flac',
    filePath: 'Library/a.flac',
    title: '晴天',
    titleOrigin: 'manual-match',
    importedMetadata: { title: '晴天', titleSource: 'embedded', artistNames: ['周杰伦'], albumName: '叶惠美' },
    duration: 269_000,
    fileSize: 1,
    mimeType: 'audio/flac',
    addedAt: 1,
    onlineMetadata: { source: 'qq', songId: '0039MnYb0qxYhV', artists: [], matchMode: 'manual', matchedAt: 1 },
    ...patch,
});

const realClock = {
    now: () => Date.now(),
    schedule: (callback: () => void, ms: number) => {
        const timer = setTimeout(callback, ms);
        return () => clearTimeout(timer);
    },
};

const undo: Array<() => void> = [];
const conditions = { switchOn: true, onboardingOwed: false };
let gate: ReturnType<typeof createLyricFallbackGate>;

beforeEach(() => {
    vi.spyOn(console, 'info').mockImplementation(() => {});
    Object.assign(conditions, { switchOn: true, onboardingOwed: false });
    setSourceStates({}, { sourcesOnboarding: false });
    undo.push(setLyricSourceFallbackPolicy(createLyricFallbackPolicy({
        gate: (gate = createLyricFallbackGate({ clock: realClock })),
        buildPlatforms: ['qq'],
        switchOn: () => conditions.switchOn,
        onboardingOwed: () => conditions.onboardingOwed,
        sourceDisabled: () => false,
    })));
    const request = vi.fn<FallbackEnv['request']>(async () => {
        throw new Error('nothing is sent here');
    });
    undo.push(registerLyricFallbackPlatforms({ platforms: ['qq'], request }));
});

afterEach(async () => {
    undo.splice(0).reverse().forEach(step => step());
    setSourceStates({}, { sourcesOnboarding: false });
    const settled = Promise.resolve();
    setBuiltinSourcesSettled(settled);
    await settled;
    vi.restoreAllMocks();
});

describe('a local song matched on QQ, with no QQ source', () => {
    it('keeps its QQ identity while the fallback stands in for QQ', () => {
        expect(buildLocalSongLyricMatchContext(qqSong()).metadataCandidate).toEqual({ source: 'qq', songId: '0039MnYb0qxYhV' });
        expect(shouldRunLocalSongAutomaticMatch(qqSong({ noAutoMatch: true }))).toBe(true);
    });

    it.each([
        ['the fallback is switched off', () => { conditions.switchOn = false; }],
        ['the first-run question is not answered', () => { conditions.onboardingOwed = true; }],
        ['the user switched QQ off', () => { setSourceStates({ qq: 'disabled' }, { sourcesOnboarding: false }); }],
    ])('is matched as any song while %s, and its no-auto-match flag holds', (_name, change) => {
        change();
        expect(buildLocalSongLyricMatchContext(qqSong()).metadataCandidate).toBeUndefined();
        expect(shouldRunLocalSongAutomaticMatch(qqSong({ noAutoMatch: true }))).toBe(false);
        expect(shouldRunLocalSongAutomaticMatch(qqSong())).toBe(true);
    });

    it('keeps its identity before the sources settle, but does not override no-auto-match then', () => {
        setBuiltinSourcesSettled(new Promise(() => {}));
        expect(buildLocalSongLyricMatchContext(qqSong()).metadataCandidate).toEqual({ source: 'qq', songId: '0039MnYb0qxYhV' });
        expect(shouldRunLocalSongAutomaticMatch(qqSong({ noAutoMatch: true }))).toBe(false);
    });

    it('keeps its identity while the fallback is paused, but neither overrides no-auto-match nor spends its refresh then', async () => {
        const legacy = qqSong({ matchedLyrics: { lines: [] } as unknown as LocalSong['matchedLyrics'] });
        expect(shouldRefreshLocalSongLyricsFromMetadata(legacy)).toBe(true);
        await gate.run('qq', {
            kind: 'search', key: 'trip', priority: 'foreground',
            work: () => Promise.reject(Object.assign(new Error('429'), { kind: 'rate-limited' })),
        }).catch(() => undefined);
        expect(buildLocalSongLyricMatchContext(qqSong()).metadataCandidate).toEqual({ source: 'qq', songId: '0039MnYb0qxYhV' });
        expect(shouldRunLocalSongAutomaticMatch(qqSong({ noAutoMatch: true }))).toBe(false);
        expect(shouldRefreshLocalSongLyricsFromMetadata(legacy)).toBe(false);
    });
});
