import { describe, expect, it } from 'vitest';
import { lyricPaintSettings } from '@/utils/aiThemeDecorations';
import { compressConfig } from '@/utils/appearanceCodec';
import { buildObsAppearanceFromShortcode, parseObsAiParams, parseObsWebParams } from '@/utils/obsWebAppearance';
import { buildObsSourceUrl, extractCfgFromInput } from '@/utils/obsUrl';

// test/unit/obs/obsWebAppearance.test.ts
// OBS web 外观：cfg shortcode 经 compressConfig→decompress→映射到 VisualizerRenderer props 的 round-trip，
// 以及 URL 入参解析、导入剥壳、复制链接组装。

const sampleConfig = {
    theme: {
        light: {
            name: 'Light X',
            backgroundColor: '#ffffff',
            primaryColor: '#000000',
            accentColor: '#ff0000',
            secondaryColor: '#888888',
            fontStyle: 'sans' as const,
            animationIntensity: 'normal' as const,
            wordColors: [],
            lyricsIcons: [],
            description: '',
        },
        dark: {
            name: 'Dark X',
            backgroundColor: '#000000',
            primaryColor: '#ffffff',
            accentColor: '#00ff00',
            secondaryColor: '#aaaaaa',
            fontStyle: 'serif' as const,
            animationIntensity: 'calm' as const,
            wordColors: [],
            lyricsIcons: [],
            description: '',
        },
    },
    visualizerMode: 'monet',
    visualizerBackgroundMode: 'monet',
    backgroundOpacity: 0.85,
    visualizerOpacity: 0.95,
    hidePlayerTranslationSubtitle: true,
    showSubtitleTranslation: false,
    subtitleContentMode: 'romanization' as const,
    subtitleOverlayLayout: 'current+next' as const,
    subtitleOverlayBackground: true,
    subtitleUpcomingLyricsBlur: false,
    subtitleOverlayOpacity: 0.45,
    showHarmonySubtitle: false,
    harmonySubtitleBackground: false,
    useCoverColorBg: true,
    disableVisualizerGeometricBackground: true,
    disableVisualizerVignette: true,
    staticMode: true,
    lyricsFontScale: 1.25,
    subtitleFontScale: 1.1,
    lyricsFontWeight: 650,
    subtitleFontWeight: 350,
};

describe('buildObsAppearanceFromShortcode', () => {
    it('keeps the static theme visible when a pasted highlight list is malformed', () => {
        const raw = JSON.stringify({
            ...sampleConfig,
            aiThemeWordColorsEnabled: false,
            theme: { ...sampleConfig.theme, dark: { ...sampleConfig.theme.dark, wordColors: { length: 3 } } },
        });
        const appearance = buildObsAppearanceFromShortcode(raw, { isDaylight: false, transparent: false });
        expect(appearance.theme).toMatchObject({ name: 'Dark X', wordColors: [] });
    });

    it('keeps supplemental lyrics only for a static link copied from the AI slot', () => {
        const theme = {
            light: { ...sampleConfig.theme.light, provider: 'Gemini' },
            dark: { ...sampleConfig.theme.dark, provider: 'Gemini', wordColors: [{ word: 'rain', color: '#aa88cc' }] },
        };
        const view = (obsAiSlot: boolean) => buildObsAppearanceFromShortcode(
            compressConfig({ theme, obsAiSlot, melaninHighlightPercent: 100 }),
            { isDaylight: false, transparent: false, themeMode: 'static' },
        ).theme!;
        expect(lyricPaintSettings(view(true))?.fill?.dark.wordColors).toEqual(theme.dark.wordColors);
        expect(lyricPaintSettings(view(false))).toBeUndefined();
    });

    const shortcode = compressConfig(sampleConfig);

    it('leaves uncalibrated imports and explicit Malvi words intact without an SDK baseline', () => {
        const dark = {
            ...sampleConfig.theme.dark, provider: 'Melanin', accentColor: '#d0cd9e',
            wordColors: [{ word: 'dawn', color: '#dda16d' }],
        };
        const read = (wordsOnly: boolean, melaninChromaPercent: number) => buildObsAppearanceFromShortcode(
            compressConfig({ theme: { ...sampleConfig.theme, dark, extensions: wordsOnly ? { melanin: { selection: { dark: 'words' } } } : undefined }, melaninChromaPercent }),
            { isDaylight: false, transparent: false },
        ).theme!;
        expect(read(false, 0)).toMatchObject(dark);
        const full = read(false, 50);
        expect(full.accentColor).toBe(dark.accentColor);
        expect(full.wordColors).toEqual(dark.wordColors);
        expect(read(true, 50)).toMatchObject({ accentColor: dark.accentColor, wordColors: full.wordColors });
    });

    it('maps cfg fields to renderer props (with store→prop renames)', () => {
        const a = buildObsAppearanceFromShortcode(shortcode, { isDaylight: false, transparent: true });
        expect(a.mode).toBe('monet');
        expect(a.visualizerOpacity).toBe(0.95);
        expect(a.lyricsFontScale).toBe(1.25);
        expect(a.lyricsFontWeight).toBe(650);
        expect(a.subtitleFontWeight).toBe(350);
        expect(a.hideTranslationSubtitle).toBe(true); // hidePlayerTranslationSubtitle → hideTranslationSubtitle
        expect(a.showSubtitleTranslation).toBe(false);
        expect(a.subtitleContentMode).toBe('romanization');
        expect(a.subtitleOverlayLayout).toBe('current+next');
        expect(a.subtitleOverlayBackground).toBe(true);
        expect(a.subtitleUpcomingLyricsBlur).toBe(false);
        expect(a.background.mode).toBe('monet');
        expect(a.background.common?.opacity).toBe(0.85);
        expect(a.background.transparent).toBe(true);
    });

    // These rode in cfg (or, for the background trio, did not ride at all) but were dropped on the way
    // out, so the overlay fell back to defaults while the main window showed something else. The two
    // negated background flags also change name on the way through: cfg speaks store field names, the
    // background layers speak shorter ones.
    it('maps the subtitle overlay, harmony and background settings the overlay used to drop', () => {
        const a = buildObsAppearanceFromShortcode(shortcode, { isDaylight: false, transparent: true });
        expect(a.subtitleFontScale).toBe(1.1);
        expect(a.subtitleOverlayOpacity).toBe(0.45);
        expect(a.showHarmonySubtitle).toBe(false);
        expect(a.harmonySubtitleBackground).toBe(false);
        expect(a.staticMode).toBe(true);
        expect(a.background.common?.useCoverColorBg).toBe(true);
        expect(a.background.common?.disableGeometricBackground).toBe(true); // disableVisualizerGeometricBackground → disableGeometricBackground
        expect(a.background.common?.disableVignette).toBe(true); // disableVisualizerVignette → disableVignette
    });

    // An older link carries none of the above. Leaving each undefined is what lets the renderer apply
    // its own default, so a pre-existing OBS source keeps rendering exactly as it did.
    // 用户 2026-11-08 定：配置码只加 OBS 页面看得到的；歌词画布的分辨率与抗锯齿在 OBS 页面看得到，进了配置码（短码 lrq）
    it('carries the lyric render quality, read into valid values', () => {
        const withQuality = compressConfig({ visualizerMode: 'monet', lyricRenderQuality: { scale: 1.5, antialias: 'on' } });
        expect(buildObsAppearanceFromShortcode(withQuality, { isDaylight: false, transparent: false }).lyricRenderQuality)
            .toEqual({ scale: 1.5, antialias: 'on' });
        const mangled = compressConfig({ visualizerMode: 'monet', lyricRenderQuality: { scale: 9, antialias: 'sharp' } });
        expect(buildObsAppearanceFromShortcode(mangled, { isDaylight: false, transparent: false }).lyricRenderQuality)
            .toEqual({ scale: 1, antialias: 'auto' });
    });

    it('leaves the newer fields undefined for a link that predates them', () => {
        const legacy = compressConfig({ visualizerMode: 'monet' });
        const a = buildObsAppearanceFromShortcode(legacy, { isDaylight: false, transparent: false });
        expect(a.lyricRenderQuality).toBeUndefined();
        expect(a.subtitleOverlayOpacity).toBeUndefined();
        expect(a.showHarmonySubtitle).toBeUndefined();
        expect(a.harmonySubtitleBackground).toBeUndefined();
        expect(a.staticMode).toBeUndefined();
        expect(a.background.common?.useCoverColorBg).toBeUndefined();
        expect(a.background.common?.disableGeometricBackground).toBeUndefined();
        expect(a.background.common?.disableVignette).toBeUndefined();
    });

    it('selects the theme side by daylight', () => {
        expect(buildObsAppearanceFromShortcode(shortcode, { isDaylight: false, transparent: true }).theme?.name).toBe('Dark X');
        expect(buildObsAppearanceFromShortcode(shortcode, { isDaylight: true, transparent: true }).theme?.name).toBe('Light X');
    });

    // obsTheme is authoritative: the dynamic modes resolve per song in the shell, so they must drop
    // a baked theme rather than freeze on it. A missing marker means a link that predates it, and
    // has to keep inferring the mode from the payload.
    it('drops a baked theme under the dynamic modes', () => {
        for (const themeMode of ['builtin', 'ai'] as const) {
            expect(buildObsAppearanceFromShortcode(shortcode, { isDaylight: false, transparent: true, themeMode }).theme).toBeNull();
        }
    });

    it('keeps a baked theme under static, and infers the mode when unstated', () => {
        expect(buildObsAppearanceFromShortcode(shortcode, { isDaylight: false, transparent: true, themeMode: 'static' }).theme?.name).toBe('Dark X');
        expect(buildObsAppearanceFromShortcode(shortcode, { isDaylight: false, transparent: true, themeMode: null }).theme?.name).toBe('Dark X');
        expect(buildObsAppearanceFromShortcode(shortcode, { isDaylight: false, transparent: true }).theme?.name).toBe('Dark X');
    });

    it('resolves dynamically when static states itself but carries no theme', () => {
        const cfg = JSON.stringify({ visualizerMode: 'monet' });
        expect(buildObsAppearanceFromShortcode(cfg, { isDaylight: false, transparent: false, themeMode: 'static' }).theme).toBeNull();
    });

    it('lets an explicit visualizer override win, ignoring an invalid one', () => {
        expect(buildObsAppearanceFromShortcode(shortcode, { isDaylight: false, transparent: true, visualizerOverride: 'classic' }).mode).toBe('classic');
        // 非法覆盖回退到 cfg 的 mode
        expect(buildObsAppearanceFromShortcode(shortcode, { isDaylight: false, transparent: true, visualizerOverride: 'not-a-mode' }).mode).toBe('monet');
    });

    it('falls back to defaults with no cfg, and stays render-safe on garbage cfg', () => {
        const none = buildObsAppearanceFromShortcode(null, { isDaylight: false, transparent: false });
        expect(none.theme).toBeNull();
        expect(typeof none.mode).toBe('string');
        expect(none.mode.length).toBeGreaterThan(0);
        expect(none.background.transparent).toBe(false);
        expect(none.background.mode).toBeUndefined();

        // Invalid cfg (hand-edited URL, etc.): no throw, falls back to defaults.
        const garbage = buildObsAppearanceFromShortcode('not-a-valid-shortcode', { isDaylight: false, transparent: true });
        expect(garbage.theme).toBeNull();
        expect(typeof garbage.mode).toBe('string');
    });

    // #1013: the card reaches the web overlay only when the cfg says to draw it in the source.
    it('draws the now playing card only when the cfg enables it for the browser source', () => {
        const on = compressConfig({ stageTrackPillMode: 'auto', stageTrackPillTimeoutSec: 99, stageTrackPillInObs: true, stageTrackPillPosition: { x: 1, y: 0 } });
        expect(buildObsAppearanceFromShortcode(on, { isDaylight: false, transparent: true }).nowPlayingCard)
            .toEqual({ mode: 'auto', timeoutSec: 60, position: { x: 1, y: 0 } });

        const off = compressConfig({ stageTrackPillMode: 'always', stageTrackPillInObs: false });
        expect(buildObsAppearanceFromShortcode(off, { isDaylight: false, transparent: true }).nowPlayingCard).toBeNull();
        const never = compressConfig({ stageTrackPillMode: 'never', stageTrackPillInObs: true });
        expect(buildObsAppearanceFromShortcode(never, { isDaylight: false, transparent: true }).nowPlayingCard).toBeNull();
        // A link copied before the switch existed keeps drawing no card.
        // A malformed timeout falls back to the default rather than to the 3 s floor.
        const nullTimeout = compressConfig({ stageTrackPillMode: 'auto', stageTrackPillTimeoutSec: null, stageTrackPillInObs: true });
        expect(buildObsAppearanceFromShortcode(nullTimeout, { isDaylight: false, transparent: true }).nowPlayingCard?.timeoutSec).toBe(10);
        const legacy = compressConfig({ stageTrackPillMode: 'always' });
        expect(buildObsAppearanceFromShortcode(legacy, { isDaylight: false, transparent: true }).nowPlayingCard).toBeNull();
    });

    it('carries the keyword-color and lyric-icon switches independently for static and dynamic OBS themes', () => {
        const decorated = {
            ...sampleConfig,
            theme: {
                ...sampleConfig.theme,
                light: { ...sampleConfig.theme.light, wordColors: [{ word: 'day', color: '#123456' }], lyricsIcons: ['sun'] },
                dark: { ...sampleConfig.theme.dark, wordColors: [{ word: 'night', color: '#654321' }], lyricsIcons: ['star'] },
            },
        };
        const on = buildObsAppearanceFromShortcode(compressConfig(decorated), { isDaylight: false, transparent: true });
        expect(on.aiThemeWordColorsEnabled).toBe(true);
        expect(on.aiThemeLyricsIconsEnabled).toBe(true);
        expect(on.theme?.wordColors).toEqual(decorated.theme.dark.wordColors);
        expect(on.theme?.lyricsIcons).toEqual(['star']);

        const colorsOff = buildObsAppearanceFromShortcode(compressConfig({ ...decorated, aiThemeWordColorsEnabled: false }), { isDaylight: false, transparent: true });
        expect(colorsOff.aiThemeWordColorsEnabled).toBe(false);
        expect(colorsOff.aiThemeLyricsIconsEnabled).toBe(true);
        expect(colorsOff.theme?.wordColors).toEqual([]);
        expect(colorsOff.theme?.lyricsIcons).toEqual(['star']);

        const iconsOff = buildObsAppearanceFromShortcode(compressConfig({ ...decorated, aiThemeLyricsIconsEnabled: false }), { isDaylight: false, transparent: true });
        expect(iconsOff.aiThemeWordColorsEnabled).toBe(true);
        expect(iconsOff.aiThemeLyricsIconsEnabled).toBe(false);
        expect(iconsOff.theme?.wordColors).toEqual(decorated.theme.dark.wordColors);
        expect(iconsOff.theme?.lyricsIcons).toEqual([]);

        const legacyOff = buildObsAppearanceFromShortcode(compressConfig({ ...decorated, aiThemeDecorationsEnabled: false }), { isDaylight: false, transparent: true });
        expect(legacyOff.aiThemeWordColorsEnabled).toBe(false);
        expect(legacyOff.aiThemeLyricsIconsEnabled).toBe(false);
        expect(legacyOff.theme?.wordColors).toEqual([]);
        expect(legacyOff.theme?.lyricsIcons).toEqual([]);
        expect(legacyOff.theme?.name).toBe('Dark X');
        // A link copied before either switch existed keeps its decorations.
        const legacyOn = buildObsAppearanceFromShortcode(compressConfig({ visualizerMode: 'monet' }), { isDaylight: false, transparent: true });
        expect(legacyOn.aiThemeWordColorsEnabled).toBe(true);
        expect(legacyOn.aiThemeLyricsIconsEnabled).toBe(true);
    });

    it('drops a non-array urlBackgroundList instead of passing it through (render crash guard)', () => {
        const cfg = JSON.stringify({ visualizerMode: 'monet', visualizerBackgroundMode: 'url', urlBackgroundList: 'x' });
        const a = buildObsAppearanceFromShortcode(cfg, { isDaylight: false, transparent: false });
        expect(a.background.url).toBeUndefined();
    });
});

describe('parseObsWebParams', () => {
    // Links copied before cfg moved to the fragment carry it in the query string.
    it('reads host/cfg/daylight/transparent/visualizer with OBS defaults', () => {
        const p = parseObsWebParams('?host=localhost%3A9863&cfg=folia-theme%3A%2F%2Fabc&daylight=1&visualizer=cadenza');
        expect(p.host).toBe('localhost:9863');
        expect(p.cfg).toBe('folia-theme://abc');
        expect(p.isDaylight).toBe(true);
        expect(p.transparent).toBe(false); // 缺省=显示背景
        expect(p.visualizer).toBe('cadenza');
    });

    it('reads the UI language the link carries, null when absent', () => {
        expect(parseObsWebParams('?lang=zh-CN').language).toBe('zh-CN');
        expect(parseObsWebParams('').language).toBeNull();
    });

    it('defaults to dark + background (opaque), and transparent only when transparent=1', () => {
        expect(parseObsWebParams('').isDaylight).toBe(false);
        expect(parseObsWebParams('').transparent).toBe(false); // 缺省当 transparent=0
        expect(parseObsWebParams('?transparent=0').transparent).toBe(false);
        expect(parseObsWebParams('?transparent=1').transparent).toBe(true);
    });

    it('sanitizes host, stripping characters that would break the ws URL', () => {
        expect(parseObsWebParams('?host=localhost%3A9863%23').host).toBe('localhost:9863'); // trailing '#'
        expect(parseObsWebParams('?host=local%20host%3A9863').host).toBe('localhost:9863'); // internal space
    });

    it('reads the obsTheme mode, treating absent and unknown values alike', () => {
        expect(parseObsWebParams('?obsTheme=static').themeMode).toBe('static');
        expect(parseObsWebParams('?obsTheme=builtin').themeMode).toBe('builtin');
        expect(parseObsWebParams('?obsTheme=ai').themeMode).toBe('ai');
        expect(parseObsWebParams('').themeMode).toBeNull();
        expect(parseObsWebParams('?obsTheme=nonsense').themeMode).toBeNull();
    });

    it('reads cfg from the fragment, the rest from the query string', () => {
        const p = parseObsWebParams('?obs=1&host=localhost%3A9863&daylight=1', '#cfg=folia-theme%3A%2F%2Fabc');
        expect(p.cfg).toBe('folia-theme://abc');
        expect(p.host).toBe('localhost:9863');
        expect(p.isDaylight).toBe(true);
    });

    it('prefers the fragment cfg over a query cfg', () => {
        expect(parseObsWebParams('?cfg=old', '#cfg=new').cfg).toBe('new');
    });

    it('ignores a fragment without cfg', () => {
        expect(parseObsWebParams('?cfg=folia-theme%3A%2F%2Fabc', '#home').cfg).toBe('folia-theme://abc');
        expect(parseObsWebParams('?obs=1', '#home').cfg).toBeNull();
        expect(parseObsWebParams('?obs=1', '').cfg).toBeNull();
    });

    it('reads no field other than cfg from the fragment', () => {
        const p = parseObsWebParams('?obs=1', '#host=evil%3A1&daylight=1&transparent=1&obsTheme=ai&lang=en');
        expect(p.host).toBe('');
        expect(p.isDaylight).toBe(false);
        expect(p.transparent).toBe(false);
        expect(p.themeMode).toBeNull();
        expect(p.language).toBeNull();
    });
});

describe('parseObsAiParams', () => {
    it('returns the connection only under obsTheme=ai', () => {
        expect(parseObsAiParams('?obsTheme=ai')).toEqual({ provider: 'gemini' });
        expect(parseObsAiParams('?obsTheme=builtin')).toBeNull();
        expect(parseObsAiParams('?obsTheme=static')).toBeNull();
        expect(parseObsAiParams('')).toBeNull();
    });

    // The overlay is keyless: the provider is fixed at build time (VITE_AI_PROVIDER) and no AI secret
    // is read from the URL, so stray ai* params (including the old aiFollow gate) are ignored.
    it('ignores ai* params carried in the URL', () => {
        expect(parseObsAiParams('?obsTheme=ai&aiKey=k&aiProvider=openai&aiUrl=https%3A%2F%2Fx.test&aiModel=m'))
            .toEqual({ provider: 'gemini' });
        expect(parseObsAiParams('?aiFollow=1&aiKey=k')).toBeNull();
    });
});

describe('extractCfgFromInput', () => {
    it('pulls cfg out of the fragment of a full OBS URL', () => {
        const url = 'https://example.test/?obs=1&obsSource=now-playing&host=localhost%3A9863#cfg=folia-theme%3A%2F%2Fabc123';
        expect(extractCfgFromInput(url)).toBe('folia-theme://abc123');
    });

    it('pulls cfg out of the query string of an older OBS URL', () => {
        const url = 'https://example.test/?obs=1&obsSource=now-playing&host=localhost%3A9863&cfg=folia-theme%3A%2F%2Fabc123';
        expect(extractCfgFromInput(url)).toBe('folia-theme://abc123');
    });

    it('passes through a bare shortcode or raw JSON', () => {
        expect(extractCfgFromInput('folia-theme://abc')).toBe('folia-theme://abc');
        expect(extractCfgFromInput('  {"visualizerMode":"monet"}  ')).toBe('{"visualizerMode":"monet"}');
    });
});

describe('buildObsSourceUrl', () => {
    // Unit tests run without a window, so the builder emits a path-relative URL; resolve it on a base.
    const parse = (url: string) => new URL(url, 'https://x.test');

    // cfg rides in the fragment: the browser never sends it, so a host that caps the request URL
    // (e.g. Azure Front Door at an 8192-byte query string) still serves an ~11 KB default cfg link.
    it('puts cfg in the fragment and the technical params in the query string', () => {
        const url = parse(buildObsSourceUrl('now-playing', 'folia-theme://abc', 'localhost:9863'));
        expect(url.searchParams.get('obs')).toBe('1');
        expect(url.searchParams.get('obsSource')).toBe('now-playing');
        expect(url.searchParams.get('host')).toBe('localhost:9863');
        expect(url.searchParams.has('cfg')).toBe(false);
        expect(url.hash).toBe('#cfg=folia-theme%3A%2F%2Fabc');
        // round-trip：从组装的 URL 再剥回 cfg。
        expect(extractCfgFromInput(url.href)).toBe('folia-theme://abc');
    });

    it('carries extra params (daylight/transparent) in the query string', () => {
        const url = parse(buildObsSourceUrl('now-playing', 'folia-theme://abc', '', { daylight: '1', transparent: '0' }));
        expect(url.searchParams.get('daylight')).toBe('1');
        expect(url.searchParams.get('transparent')).toBe('0');
        expect(url.hash).toBe('#cfg=folia-theme%3A%2F%2Fabc');
    });

    it('keeps source-specific extra params in the query string, out of the cfg fragment', () => {
        const url = parse(buildObsSourceUrl('playercap', 'folia-theme://abc', 'lan:8765', { nxpcPlayer: 'cloudmusicv3', nxpcBasis: 'timestamp' }));
        expect(url.searchParams.get('nxpcPlayer')).toBe('cloudmusicv3');
        expect(url.searchParams.get('nxpcBasis')).toBe('timestamp');
        expect(url.searchParams.get('host')).toBe('lan:8765');
        expect(url.searchParams.has('cfg')).toBe(false);
        // the fragment holds cfg alone.
        expect([...new URLSearchParams(url.hash.slice(1)).keys()]).toEqual(['cfg']);
    });

    it('adds no fragment without a cfg', () => {
        const url = buildObsSourceUrl('now-playing', '', '');
        expect(url).not.toContain('#');
        expect(parse(url).searchParams.has('cfg')).toBe(false);
    });

    // A base64 payload carries '+', '/' and '='; each must survive the fragment encoding unchanged.
    it('round-trips a base64 cfg through the fragment', () => {
        const cfg = 'folia-theme://eyJ2+bW9k/ZSI6=Im1vbmV0In0==';
        const url = parse(buildObsSourceUrl('playercap', cfg, 'localhost:8765', { obsTheme: 'static' }));
        expect(parseObsWebParams(url.search, url.hash).cfg).toBe(cfg);
        expect(extractCfgFromInput(url.href)).toBe(cfg);
    });
});
