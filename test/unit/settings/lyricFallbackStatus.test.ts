// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import type { CommandPaletteContext } from '@/components/command-palette/types';
import {
    lyricFallbackPlatformStatus,
    type LyricFallbackPlatformInputs,
} from '@/components/modal/settings/pages/sources/lyricFallbackStatus';

// test/unit/settings/lyricFallbackStatus.test.ts
// 设置 → 音源「匿名保底」一组每个平台那一行（由音源提供 / 保底在用 / 你停用了这个平台 / 暂停到 hh:mm / 这个版本不带，
// 外加还没定的「还没开始」）怎么从路由和闸门得出；命令面板的总开关命令。「匿名」小标记见 test/unit/settings/anonymousSourceTag.test.ts。

const UNTIL = Date.UTC(2026, 11, 13, 7, 45);

const statusOf = (patch: Partial<LyricFallbackPlatformInputs> = {}) => lyricFallbackPlatformStatus({
    carried: true,
    switchedOff: false,
    routes: [null, null],
    pausedUntil: null,
    ...patch,
});

describe('the 匿名保底 line of a platform', () => {
    it('says the build does not carry it, unless its source answers', () => {
        expect(statusOf({ carried: false, pausedUntil: UNTIL })).toEqual({ kind: 'not-in-build' });
        expect(statusOf({ carried: false, routes: ['source', null] })).toEqual({ kind: 'source' });
        expect(statusOf({ carried: false, switchedOff: true })).toEqual({ kind: 'switched-off' });
    });

    it('says the listener switched it off before anything the routing says', () => {
        expect(statusOf({ switchedOff: true, routes: ['source', 'source'] })).toEqual({ kind: 'switched-off' });
        expect(statusOf({ switchedOff: true, pausedUntil: UNTIL })).toEqual({ kind: 'switched-off' });
    });

    it('says its source provides it while the source answers', () => {
        expect(statusOf({ routes: ['source', 'source'] })).toEqual({ kind: 'source' });
        // A source that answers everything is not held up by a pause of the fallback it does not need.
        expect(statusOf({ routes: ['source', 'source'], pausedUntil: UNTIL })).toEqual({ kind: 'source' });
        // A source that only declares one of the two features, with the fallback not standing in for the other yet.
        expect(statusOf({ routes: ['source', null] })).toEqual({ kind: 'source' });
    });

    it('says the fallback is in use where it stands in for either feature', () => {
        expect(statusOf({ routes: ['fallback', 'fallback'] })).toEqual({ kind: 'fallback' });
        expect(statusOf({ routes: ['source', 'fallback'] })).toEqual({ kind: 'fallback' });
        expect(statusOf({ routes: ['fallback', null] })).toEqual({ kind: 'fallback' });
    });

    it('says until when the fallback is paused where the source does not answer', () => {
        expect(statusOf({ pausedUntil: UNTIL })).toEqual({ kind: 'paused', until: UNTIL });
        expect(statusOf({ routes: ['source', null], pausedUntil: UNTIL })).toEqual({ kind: 'paused', until: UNTIL });
        expect(statusOf({ routes: [], pausedUntil: UNTIL })).toEqual({ kind: 'paused', until: UNTIL });
    });

    it('says it has not started while nothing takes part and nothing is paused', () => {
        expect(statusOf()).toEqual({ kind: 'waiting' });
        expect(statusOf({ routes: [] })).toEqual({ kind: 'waiting' });
    });
});

describe('the lyric-fallback-toggle command', () => {
    it('is registered as a settings command with Chinese and English words, no execute key, and flips the switch', async () => {
        const { settingsCommands } = await import('@/components/command-palette/commands/settingsCommands');
        const command = settingsCommands.find(item => item.id === 'lyric-fallback-toggle');
        expect(command).toBeDefined();
        expect(command?.group).toBe('settings');
        expect(command?.executeShortcut).toBeUndefined();
        expect(command?.keywords.some(word => /[一-鿿]/.test(word))).toBe(true);
        expect(command?.keywords.some(word => /^[a-z ]+$/i.test(word))).toBe(true);
        const toggleLyricFallback = vi.fn();
        const context = { settings: { toggleLyricFallback } } as unknown as CommandPaletteContext;
        expect(await command?.execute('', context)).toBe(true);
        expect(toggleLyricFallback).toHaveBeenCalledOnce();
    }, 30000);
});

describe('where the master switch is in the settings', () => {
    it('is in the 匿名保底 group of 音源 on the desktop, and in the 歌词 page\'s source group on the web', async () => {
        const { OPTIONS: SOURCES } = await import('@/components/modal/settings/pages/SourcesPage');
        const { OPTIONS: LYRICS } = await import('@/components/modal/settings/pages/LyricsPage');
        const desktop = SOURCES.find(option => option.id === 'lyricFallbackEnabled');
        const web = LYRICS.find(option => option.id === 'lyricFallbackEnabledWeb');
        expect(desktop?.group.electronOnly).toBe(true);
        expect(web?.labelKey).toBe('sourcesSettings.fallbackToggle');
        expect(web?.available?.()).toBe(true);
        const host = window as unknown as { electron?: unknown };
        host.electron = {};
        try {
            expect(web?.available?.()).toBe(false);
        } finally {
            delete host.electron;
        }
    });
});
