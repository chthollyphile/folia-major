import { beforeEach, describe, expect, it, vi } from 'vitest';

// test/unit/obs/currentObsUrl.test.ts
// What the copy-OBS-URL builder bakes into cfg per theme mode. Headline invariant: "static" always
// carries a theme, falling back to the built-in preset — a theme-less cfg is exactly what the
// overlay reads as "resolve per song", so a static link without one would silently animate.

vi.mock('@/utils/appearanceCodec', () => ({
    compressConfig: vi.fn(() => 'folia-theme://x'),
    readSavedCustomTheme: vi.fn(),
}));
vi.mock('@/services/themePreferences', () => ({
    readStoredLastAppliedThemePointer: vi.fn(),
    // Stand in for the real helper so the base-preset fallback's intensity pass is observable.
    applyStoredAnimationIntensityToDualTheme: vi.fn((dual: any) => ({
        light: { ...dual.light, animationIntensity: 'calm' },
        dark: { ...dual.dark, animationIntensity: 'calm' },
    })),
}));
vi.mock('@/services/themeCache', () => ({ getLastDualTheme: vi.fn() }));
vi.mock('@/services/obs/visualSettingsConfig', () => ({ buildVisualSettingsConfig: () => ({ visualizerMode: 'monet' }) }));

vi.mock('@/services/localTheme/modelClient', () => ({ generateLocalTheme: vi.fn() }));
vi.mock('@/stores/usePlaybackStore', () => ({ usePlaybackStore: { getState: () => ({ currentSong: { name: 'Evening' } }) } }));

import * as sdk from '../../../public/folia-models/Melanin-Fusion-5/foliaTheme.mjs';
import { generateLocalTheme } from '@/services/localTheme/modelClient';
import { createLocalInference } from '@/services/localTheme/inference';
import { asMelaninTheme } from '@/services/localTheme/melaninTheme';
import { buildCurrentObsUrl } from '@/services/obs/currentObsUrl';
import { compressConfig, readSavedCustomTheme } from '@/utils/appearanceCodec';
import { readStoredLastAppliedThemePointer } from '@/services/themePreferences';
import { getLastDualTheme } from '@/services/themeCache';
import { usePlayerChromeSettingsStore } from '@/stores/usePlayerChromeSettingsStore';
import { useThemeSettingsStore } from '@/stores/useThemeSettingsStore';
import { useStageSettingsStore } from '@/stores/useStageSettingsStore';

const compressMock = vi.mocked(compressConfig);
const pointerMock = vi.mocked(readStoredLastAppliedThemePointer);
const customMock = vi.mocked(readSavedCustomTheme);
const aiMock = vi.mocked(getLastDualTheme);

const CUSTOM = { light: { name: 'custom-l' }, dark: { name: 'custom-d' } } as never;

// The config handed to compressConfig is the cfg payload, so its theme is what the link burns in.
const bakedTheme = () => (compressMock.mock.calls.at(-1)?.[0] as any).theme;

describe('buildCurrentObsUrl', () => {
    beforeEach(() => {
        compressMock.mockClear();
        pointerMock.mockReset().mockReturnValue('default');
        customMock.mockReset().mockReturnValue(undefined);
        aiMock.mockReset().mockResolvedValue(null);
        useStageSettingsStore.setState({ webObsThemeMode: 'static' });
        useThemeSettingsStore.setState({ isDaylight: false });
        usePlayerChromeSettingsStore.setState({ transparentPlayerBackground: false });
    });

    it('bakes a verified intermediate SDK level into the static link without changing the saved palette', async () => {
        const song = { title: 'Evening', instrumental: true };
        const engine = createLocalInference();
        const result = engine.fusion(sdk, { song, seed: 1729, primary: '#884499', capture: true });
        const pair = asMelaninTheme({ ...result.theme, extensions: { melanin: result.melanin } });
        const original = structuredClone(pair);
        pointerMock.mockReturnValue('ai');
        aiMock.mockResolvedValue(pair);
        useThemeSettingsStore.setState({ melaninChromaPercent: 73 });
        vi.mocked(generateLocalTheme).mockImplementation(async input => engine.fusion(sdk, input));
        await buildCurrentObsUrl('now-playing');
        const chosen = sdk.generate({ ...song, seed: 1729, colors: ['#884499'], chroma: 0.73 });
        expect(compressMock.mock.calls.at(-1)?.[0]).toMatchObject({ obsAiSlot: true });
        expect(bakedTheme().extensions.melanin.level).toBe(73);
        for (const side of ['light', 'dark'] as const) {
            expect(bakedTheme()[side].accentColor).toBe(chosen.theme[side].accentColor);
        }
        expect(pair).toEqual(original);
    });

    it('bakes the applied custom theme in static mode', async () => {
        pointerMock.mockReturnValue('custom');
        customMock.mockReturnValue(CUSTOM);
        await buildCurrentObsUrl('now-playing');
        expect(bakedTheme()).toBe(CUSTOM);
    });

    // Names, not identity: if the base preset ever moves or is renamed, this fails loudly.
    it('falls back to the built-in preset when static has no applied theme', async () => {
        await buildCurrentObsUrl('now-playing');
        expect(bakedTheme().dark.name).toBe('Midnight Default');
        expect(bakedTheme().light.name).toBe('Daylight Default');
    });

    // The constant hardcodes 'normal'; the saved custom and cached AI themes already carry the
    // user's stored intensity, so the fallback has to pick it up too.
    it('applies the stored animation intensity to the base preset fallback', async () => {
        await buildCurrentObsUrl('now-playing');
        expect(bakedTheme().dark.animationIntensity).toBe('calm');
        expect(bakedTheme().light.animationIntensity).toBe('calm');
    });

    it('bakes no theme in the dynamic modes, even with one applied', async () => {
        pointerMock.mockReturnValue('custom');
        customMock.mockReturnValue(CUSTOM);
        for (const mode of ['builtin', 'ai'] as const) {
            useStageSettingsStore.setState({ webObsThemeMode: mode });
            await buildCurrentObsUrl('now-playing');
            expect(bakedTheme()).toBeNull();
        }
    });

    it('writes the theme mode marker to the query string and cfg to the fragment', async () => {
        useStageSettingsStore.setState({ webObsThemeMode: 'static' });
        useThemeSettingsStore.setState({ isDaylight: true });
        usePlayerChromeSettingsStore.setState({ transparentPlayerBackground: true });
        const url = new URL(await buildCurrentObsUrl('now-playing'), 'https://x.test');
        expect(url.searchParams.get('obsSource')).toBe('now-playing');
        expect(url.searchParams.get('daylight')).toBe('1');
        expect(url.searchParams.get('transparent')).toBe('1');
        expect(url.searchParams.get('obsTheme')).toBe('static');
        expect(url.searchParams.has('cfg')).toBe(false);
        expect(url.hash).toBe('#cfg=folia-theme%3A%2F%2Fx');
    });

    it('marks the dynamic mode it was copied in', async () => {
        useStageSettingsStore.setState({ webObsThemeMode: 'ai' });
        expect(await buildCurrentObsUrl('now-playing')).toContain('obsTheme=ai');
    });

    // The two params are not symmetric: daylight is omitted when off, transparent is always stated
    // so an absent value can never be mistaken for the toggle being on.
    it('omits daylight when off but still states transparent=0', async () => {
        const url = await buildCurrentObsUrl('now-playing');
        expect(url).not.toContain('daylight=');
        expect(url).toContain('transparent=0');
    });
});
