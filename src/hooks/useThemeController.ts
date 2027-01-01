import { useEffect, useMemo, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import { generateThemeFromLyrics, isMissingAiApiKeyError } from '../services/aiText';
import { createCoverReader, generateFusionSongTheme } from '../services/localTheme/songTheme';
import { themeExtensions } from '../utils/melaninChroma';
import { useMelaninReplay } from './useMelaninReplay';
import { asMelaninTheme, canVaryMelaninTheme } from '../services/localTheme/melaninTheme';
import { saveToCache } from '../services/db';
import { DualTheme, LyricData, SongResult, StatusMessage, Theme, ThemeMode } from '../types';
import { getCachedThemeState, getCachedThemeStateForSong, getLastDualTheme, getLastLegacyTheme, type ThemeCacheSongKey } from '../services/themeCache';
import { saveSyncedThemeForSong } from '../services/sync/syncRepository';
import {
    applyStoredAnimationIntensityToDualTheme,
    applyStoredAnimationIntensityToTheme,
    isThemeAnimationIntensity,
    readStoredLastAppliedThemePointer,
    readStoredThemeAutoGenerateEnabled,
    readStoredThemeAutoSwitchEnabled,
    readThemeGenerationStartup,
    resolveCustomThemePreferenceChange,
    resolveSongThemeAutoGenerateChange,
    resolveSongThemeAutoSwitchChange,
    saveStoredAnimationIntensity,
    saveStoredLastAppliedThemePointer,
    saveStoredThemeAutoGenerateEnabled,
    saveStoredThemeAutoSwitchEnabled,
    saveStoredThemeGenerationSource,
    type ThemeGenerationSource,
    type ThemePreferenceSwitchState,
} from '../services/themePreferences';
import { FALLBACK_AI_DUAL_THEME, sanitizeDualTheme, sanitizeTheme } from '../services/themeSanitizer';
import { extractColors } from '../utils/colorExtractor';
import { isPureMusicLyricText } from '../utils/lyrics/pureMusic';
import {
    applyAnimationIntensityChange,
    buildThemeSourceModel,
    buildBuiltinDualTheme,
    buildDefaultCustomDualTheme,
    getBaseThemeForMode,
    resolveBgModeTheme,
} from './themeControllerState';
import { getPlaybackSongKey, isSamePlaybackSong } from '../utils/appPlaybackGuards';
import { applyAiThemeDecorationPreference } from '../utils/aiThemeDecorations';
import { usePlaybackStore } from '../stores/usePlaybackStore';
import { useThemeSettingsStore } from '../stores/useThemeSettingsStore';
import { setStatusMessage as setStatusMsg } from '../stores/useStatusMessageStore';
import { endThemeOverrideForUserChoice, useThemeOverrideStore } from '../stores/useThemeOverrideStore';
import { useStableCallbacks } from './useStableCallbacks';
import { createThemeGenerationRequests } from './themeGenerationRequests';

type StatusSetter = Dispatch<SetStateAction<StatusMessage | null>>;
export type GenerateAIThemeOptions = {
    source?: 'manual' | 'auto';
    shouldApply?: () => boolean;
};

export type GenerateAIThemeResult =
    | { status: 'generated'; applied: boolean }
    | { status: 'skipped'; reason: 'in-flight' | 'empty-prompt' }
    | { status: 'failed' };

const CUSTOM_DUAL_THEME_KEY = 'custom_dual_theme';

// Keeps local theme operations successful when the optional sync server is unavailable.
const saveSyncedThemeWithoutBlocking = (...args: Parameters<typeof saveSyncedThemeForSong>) => {
    void saveSyncedThemeForSong(...args).catch((error) => {
        console.warn('[sync] Failed to upload theme:', error);
    });
};
const CUSTOM_THEME_PREFERRED_KEY = 'custom_theme_preferred';

const sanitizeCustomTheme = (
    theme: Theme,
    fallbackName: string,
    fallbackTheme: Theme,
): Theme => {
    const sanitized = sanitizeTheme(theme, {
        ...fallbackTheme,
        name: fallbackName,
        description: '',
        wordColors: [],
        lyricsIcons: [],
        provider: 'Custom',
    });

    return {
        ...sanitized,
        name: sanitized.name?.trim() || fallbackName,
        description: sanitized.description || '',
        provider: sanitized.provider || 'Custom',
    };
};

const sanitizeCustomDualTheme = (dualTheme: DualTheme): DualTheme => ({
    ...themeExtensions(dualTheme.extensions, dualTheme),
    light: sanitizeCustomTheme(dualTheme.light, 'Theme Park Light', FALLBACK_AI_DUAL_THEME.light),
    dark: sanitizeCustomTheme(dualTheme.dark, 'Theme Park Dark', FALLBACK_AI_DUAL_THEME.dark),
});

const isValidTheme = (value: unknown): value is Theme => {
    if (!value || typeof value !== 'object') {
        return false;
    }

    const candidate = value as Partial<Theme>;
    return typeof candidate.name === 'string'
        && typeof candidate.backgroundColor === 'string'
        && typeof candidate.primaryColor === 'string'
        && typeof candidate.accentColor === 'string'
        && typeof candidate.secondaryColor === 'string'
        && (candidate.fontStyle === 'sans' || candidate.fontStyle === 'serif' || candidate.fontStyle === 'mono')
        && (candidate.animationIntensity === 'calm' || candidate.animationIntensity === 'normal' || candidate.animationIntensity === 'chaotic');
};

const readStoredCustomTheme = (): DualTheme | null => {
    const saved = localStorage.getItem(CUSTOM_DUAL_THEME_KEY);
    if (!saved) {
        return null;
    }

    try {
        const parsed = JSON.parse(saved) as Partial<DualTheme>;
        if (!isValidTheme(parsed.light) || !isValidTheme(parsed.dark)) {
            return null;
        }

        return applyStoredAnimationIntensityToDualTheme(sanitizeCustomDualTheme({
            extensions: parsed.extensions,
            light: parsed.light,
            dark: parsed.dark,
        }));
    } catch {
        return null;
    }
};

const readStoredCustomPreferred = () => localStorage.getItem(CUSTOM_THEME_PREFERRED_KEY) === 'true';

const getSelectedDualTheme = (dualTheme: DualTheme, isDaylight: boolean) => (
    isDaylight ? dualTheme.light : dualTheme.dark
);

/**
 * The theme the app shows in a mode (`isDaylight`), from the song's theme sources. A mod's theme
 * (`overrideTheme`, useThemeOverrideStore) is laid over all of them, except while the user prefers
 * their custom theme.
 */
export const resolveControllerTheme = ({
    bgMode,
    aiTheme,
    legacyTheme,
    customTheme,
    isDaylight,
    defaultTheme,
    daylightTheme,
    previousTheme,
    overrideTheme = null,
    customPreferred = false,
    melaninHighlightPercent = 100,
    aiThemeWordColorsEnabled = true,
    aiThemeLyricsIconsEnabled = true,
}: {
    bgMode: ThemeMode;
    aiTheme: DualTheme | null;
    legacyTheme: Theme | null;
    customTheme: DualTheme | null;
    isDaylight: boolean;
    defaultTheme: Theme;
    daylightTheme: Theme;
    previousTheme: Theme;
    overrideTheme?: DualTheme | null;
    customPreferred?: boolean;
    melaninHighlightPercent?: number;
    aiThemeWordColorsEnabled?: boolean;
    aiThemeLyricsIconsEnabled?: boolean;
}): Theme => {
    const normalizeTheme = (nextTheme: Theme) => applyStoredAnimationIntensityToTheme(nextTheme);
    const decorate = (nextTheme: Theme) => applyAiThemeDecorationPreference(nextTheme, aiThemeWordColorsEnabled, aiThemeLyricsIconsEnabled, melaninHighlightPercent);

    if (overrideTheme && !(customPreferred && customTheme)) {
        return normalizeTheme(decorate(getSelectedDualTheme(overrideTheme, isDaylight)));
    }

    // The AI fallback below keeps the previous theme's keyword colors and icons; a mod's theme that was just
    // taken off (its provider is `mod:<id>`, hostTheme.ts) lends it none.
    const carriedTheme = previousTheme.provider?.startsWith('mod:')
        ? { ...previousTheme, wordColors: [], lyricsIcons: [] }
        : previousTheme;

    if (bgMode === 'custom' && customTheme) {
        return normalizeTheme(decorate(getSelectedDualTheme(customTheme, isDaylight)));
    }

    if (bgMode === 'ai') {
        if (aiTheme) {
            return normalizeTheme(decorate(getSelectedDualTheme(aiTheme, isDaylight)));
        }

        if (legacyTheme) {
            return normalizeTheme(decorate(legacyTheme));
        }
    }

    // The default source is the built-in theme itself: an AI or legacy theme stays loaded so the
    // user can switch back to it, but lends none of its colors here (#947).
    const fallbackTheme = resolveBgModeTheme({
        mode: bgMode === 'custom' ? 'default' : bgMode,
        aiTheme,
        isDaylight,
        defaultTheme,
        daylightTheme,
        previousTheme: carriedTheme,
    });
    return normalizeTheme(decorate(fallbackTheme));
};

export function useThemeController({
    defaultTheme,
    daylightTheme,
    isDaylight,
    setDaylightPreference,
    coverUrl,
    t,
}: {
    defaultTheme: Theme;
    daylightTheme: Theme;
    isDaylight: boolean;
    setDaylightPreference: (enabled: boolean) => void;
    coverUrl?: string | null;
    t: (key: string, options?: Record<string, unknown>) => string;
}) {
    const getBaseTheme = () => getBaseThemeForMode({ defaultTheme, daylightTheme, isDaylight });
    const storedCustomTheme = useMemo(readStoredCustomTheme, []);
    const initialCustomTheme = useMemo(() => (
        storedCustomTheme ?? buildDefaultCustomDualTheme({ defaultTheme, daylightTheme })
    ), [daylightTheme, defaultTheme, storedCustomTheme]);
    const initialThemePreferenceState = useMemo<ThemePreferenceSwitchState>(() => {
        const customPreferred = Boolean(initialCustomTheme && readStoredCustomPreferred());
        if (customPreferred) {
            return {
                isCustomThemePreferred: true,
                songThemeAutoSwitchEnabled: false,
                songThemeAutoGenerateEnabled: false,
            };
        }

        const autoSwitchEnabled = readStoredThemeAutoSwitchEnabled();
        return {
            isCustomThemePreferred: false,
            songThemeAutoSwitchEnabled: autoSwitchEnabled,
            songThemeAutoGenerateEnabled: autoSwitchEnabled && readStoredThemeAutoGenerateEnabled(),
        };
    }, [initialCustomTheme]);

    const readCover = useMemo(() => createCoverReader(coverUrl), [coverUrl]);
    const [animation, setAnimation] = useState<Theme>(() => applyStoredAnimationIntensityToTheme(getBaseTheme()));
    const lastTheme = useRef(animation);
    const [aiTheme, setAiTheme] = useState<DualTheme | null>(null);
    const [legacyTheme, setLegacyTheme] = useState<Theme | null>(null);
    const [customTheme, setCustomTheme] = useState<DualTheme | null>(initialCustomTheme);
    const [isCustomThemePreferred, setIsCustomThemePreferred] = useState(initialThemePreferenceState.isCustomThemePreferred);
    const [songThemeAutoSwitchEnabled, setSongThemeAutoSwitchEnabled] = useState(initialThemePreferenceState.songThemeAutoSwitchEnabled);
    const [songThemeAutoGenerateEnabled, setSongThemeAutoGenerateEnabled] = useState(initialThemePreferenceState.songThemeAutoGenerateEnabled);
    const [generation, setGeneration] = useState(readThemeGenerationStartup);
    const themeGenerationSource = generation.source;
    const [bgMode, setBgMode] = useState<ThemeMode>(() => (
        initialCustomTheme && initialThemePreferenceState.isCustomThemePreferred ? 'custom' : 'default'
    ));
    const [currentSongHasLocalAiTheme, setCurrentSongHasLocalAiTheme] = useState(false);
    const playingKey = usePlaybackStore(state => state.currentSong ? getPlaybackSongKey(state.currentSong) : null);
    // Stage restores the previous playback snapshot without reloading its theme from disk.
    const [melaninSongs, setMelaninSongs] = useState(() => new Set<string>());
    const canVary = themeGenerationSource === 'fusion' && playingKey !== null && melaninSongs.has(playingKey);
    const rememberPalette = (key: string, pair: DualTheme | null) => {
        const generated = canVaryMelaninTheme(pair);
        setMelaninSongs(previous => {
            if (previous.has(key) === generated) return previous;
            const next = new Set(previous);
            if (generated) next.add(key);
            else next.delete(key);
            return next;
        });
    };
    const [isGeneratingTheme, setIsGeneratingTheme] = useState(false);
    const themeOverride = useThemeOverrideStore(state => state.override);
    const overrideTheme = themeOverride?.theme ?? null;
    const melaninChromaPercent = useThemeSettingsStore(state => state.melaninChromaPercent);
    const melaninHighlightPercent = useThemeSettingsStore(state => state.melaninHighlightPercent);
    const aiThemeWordColorsEnabled = useThemeSettingsStore(state => state.aiThemeWordColorsEnabled);
    const aiThemeLyricsIconsEnabled = useThemeSettingsStore(state => state.aiThemeLyricsIconsEnabled);
    const customPreferredNow = isCustomThemePreferred && Boolean(customTheme);
    const [requests] = useState(createThemeGenerationRequests);

    const themeSourceModel = useMemo(() => buildThemeSourceModel({
        canVary,
        bgMode,
        aiTheme,
        legacyTheme,
        customTheme,
        isDaylight,
        defaultTheme,
        daylightTheme,
        currentSongHasLocalAiTheme,
    }), [aiTheme, bgMode, canVary, customTheme, daylightTheme, defaultTheme, isDaylight, legacyTheme, currentSongHasLocalAiTheme]);

    // The three switches are mutually constrained by the resolvers, so they are only ever written
    // together through applyPreferenceSwitchState -- which lets a ref mirror them exactly. Reading the
    // render-scoped state instead would make two resolver calls in one handler (config import applies
    // both song-theme flags back to back) both start from the pre-import snapshot, so the second
    // write would silently discard the first.
    const preferenceSwitchRef = useRef<ThemePreferenceSwitchState>(initialThemePreferenceState);

    const getPreferenceSwitchState = (): ThemePreferenceSwitchState => preferenceSwitchRef.current;

    const applyPreferenceSwitchState = (state: ThemePreferenceSwitchState) => {
        preferenceSwitchRef.current = state;
        setIsCustomThemePreferred(state.isCustomThemePreferred);
        setSongThemeAutoSwitchEnabled(state.songThemeAutoSwitchEnabled);
        setSongThemeAutoGenerateEnabled(state.songThemeAutoGenerateEnabled);
    };

    useEffect(() => {
        if (customTheme) {
            localStorage.setItem(CUSTOM_DUAL_THEME_KEY, JSON.stringify(customTheme));
        } else {
            localStorage.removeItem(CUSTOM_DUAL_THEME_KEY);
        }
    }, [customTheme]);

    useEffect(() => {
        localStorage.setItem(CUSTOM_THEME_PREFERRED_KEY, String(isCustomThemePreferred && !!customTheme));
    }, [customTheme, isCustomThemePreferred]);

    useEffect(() => {
        saveStoredAnimationIntensity(animation.animationIntensity);
    }, [animation.animationIntensity]);

    useEffect(() => {
        saveStoredThemeAutoSwitchEnabled(songThemeAutoSwitchEnabled);
    }, [songThemeAutoSwitchEnabled]);

    useEffect(() => {
        saveStoredThemeAutoGenerateEnabled(songThemeAutoGenerateEnabled);
    }, [songThemeAutoGenerateEnabled]);

    useEffect(() => {
        saveStoredThemeGenerationSource(themeGenerationSource, generation.ask);
    }, [themeGenerationSource, generation.ask]);

    useEffect(() => {
        const pointer = bgMode === 'custom' && customTheme
            ? 'custom'
            : bgMode === 'ai' && (aiTheme || legacyTheme)
                ? 'ai'
                : 'default';
        saveStoredLastAppliedThemePointer(pointer);
    }, [aiTheme, bgMode, customTheme, legacyTheme]);

    // The override layer refuses mods while the user prefers their custom theme, and a mod's theme
    // already in place ends when that preference comes on (at start too: mods may apply before this runs).
    useEffect(() => {
        const overrideStore = useThemeOverrideStore.getState();
        overrideStore.setCustomPreferred(customPreferredNow);
        if (customPreferredNow) overrideStore.clearOverride({ kind: 'host' });
    }, [customPreferredNow]);

    // Resolve both sides once. Only the empty AI fallback needs the previous unfiltered decorations.
    const rawPair = useMemo((): DualTheme => {
        const sources = {
            bgMode, aiTheme, legacyTheme, customTheme, defaultTheme, daylightTheme, previousTheme: lastTheme.current,
            overrideTheme, customPreferred: customPreferredNow,
        };
        return {
            extensions: overrideTheme ? undefined : (bgMode === 'ai' ? aiTheme : bgMode === 'custom' ? customTheme : null)?.extensions,
            light: applyAnimationIntensityChange(resolveControllerTheme({ ...sources, isDaylight: true }), animation),
            dark: applyAnimationIntensityChange(resolveControllerTheme({ ...sources, isDaylight: false }), animation),
        };
    }, [aiTheme, animation, bgMode, customTheme, daylightTheme, defaultTheme, legacyTheme, overrideTheme, customPreferredNow]);
    const theme = getSelectedDualTheme(rawPair, isDaylight);
    useEffect(() => { lastTheme.current = theme; }, [theme]);
    const aiSlot = bgMode === 'ai' && !!aiTheme && !overrideTheme;
    const displayPair = useMelaninReplay(rawPair, melaninChromaPercent, !overrideTheme);
    const songThemePair = useMemo((): DualTheme => ({
        light: applyAiThemeDecorationPreference(displayPair.light, aiThemeWordColorsEnabled, aiThemeLyricsIconsEnabled, melaninHighlightPercent, melaninChromaPercent, rawPair, 'light', aiSlot),
        dark: applyAiThemeDecorationPreference(displayPair.dark, aiThemeWordColorsEnabled, aiThemeLyricsIconsEnabled, melaninHighlightPercent, melaninChromaPercent, rawPair, 'dark', aiSlot),
    }), [displayPair, rawPair, aiSlot, aiThemeLyricsIconsEnabled, aiThemeWordColorsEnabled, melaninHighlightPercent, melaninChromaPercent]);
    const visibleTheme = getSelectedDualTheme(songThemePair, isDaylight);

    const handleToggleDaylight = (isLight: boolean) => {
        setDaylightPreference(isLight);
    };

    const handleBgModeChange = (mode: ThemeMode) => {
        if (mode === 'custom' && !customTheme) {
            return;
        }

        endThemeOverrideForUserChoice();
        setBgMode(mode);
    };

    const handleResetTheme = () => {
        endThemeOverrideForUserChoice();
        setAiTheme(null);
        setLegacyTheme(null);
        setBgMode('default');
    };

    const applyDefaultTheme = () => {
        endThemeOverrideForUserChoice();
        setAiTheme(null);
        setLegacyTheme(null);
        setBgMode('default');
        setStatusMsg({
            type: 'success',
            text: t('notifications.themeTitle'),
            subtitle: t('notifications.appliedDefaultTheme', { themeName: isDaylight ? 'Daylight Default' : 'Midnight Default' }),
        });
    };

    const applyDualTheme = (
        dualTheme: DualTheme,
        options?: { respectCustomPreference?: boolean; temporary?: boolean }
    ) => {
        const normalizedDualTheme = applyStoredAnimationIntensityToDualTheme(sanitizeDualTheme(dualTheme));
        setLegacyTheme(null);
        setAiTheme(normalizedDualTheme);
        if (!options?.temporary) void saveToCache('last_dual_theme', normalizedDualTheme);
        const respectCustomPreference = options?.respectCustomPreference ?? true;
        if (!respectCustomPreference || !getPreferenceSwitchState().isCustomThemePreferred) {
            setBgMode('ai');
        }
    };

    const applyLegacyTheme = (
        nextLegacyTheme: Theme,
        options?: { respectCustomPreference?: boolean }
    ) => {
        const normalizedLegacyTheme = applyStoredAnimationIntensityToTheme(
            sanitizeTheme(nextLegacyTheme, FALLBACK_AI_DUAL_THEME.dark),
        );
        setAiTheme(null);
        setLegacyTheme(normalizedLegacyTheme);
        void saveToCache('last_theme', normalizedLegacyTheme);
        const respectCustomPreference = options?.respectCustomPreference ?? true;
        if (!respectCustomPreference || !isCustomThemePreferred) {
            setBgMode('ai');
        }
    };

    const applyThemeFallback = () => {
        setAiTheme(null);
        setLegacyTheme(null);
        if (bgMode !== 'custom') {
            setBgMode('default');
        }
    };

    const getThemeParkSeedTheme = (): DualTheme => {
        if (bgMode === 'custom' && customTheme) {
            return customTheme;
        }

        if (aiTheme) {
            return aiTheme;
        }

        const baseDualTheme = applyStoredAnimationIntensityToDualTheme({
            light: {
                ...daylightTheme,
                wordColors: [],
                lyricsIcons: [],
            },
            dark: {
                ...defaultTheme,
                wordColors: [],
                lyricsIcons: [],
            },
        });

        if (legacyTheme) {
            if (isDaylight) {
                baseDualTheme.light = sanitizeCustomTheme({ ...legacyTheme }, legacyTheme.name || 'Theme Park Light', FALLBACK_AI_DUAL_THEME.light);
            } else {
                baseDualTheme.dark = sanitizeCustomTheme({ ...legacyTheme }, legacyTheme.name || 'Theme Park Dark', FALLBACK_AI_DUAL_THEME.dark);
            }
            return baseDualTheme;
        }

        if (isDaylight) {
            baseDualTheme.light = sanitizeCustomTheme({ ...theme }, theme.name || 'Theme Park Light', FALLBACK_AI_DUAL_THEME.light);
        } else {
            baseDualTheme.dark = sanitizeCustomTheme({ ...theme }, theme.name || 'Theme Park Dark', FALLBACK_AI_DUAL_THEME.dark);
        }

        return baseDualTheme;
    };

    const saveCustomDualTheme = (dualTheme: DualTheme) => {
        const sanitized = applyStoredAnimationIntensityToDualTheme(sanitizeCustomDualTheme(dualTheme));
        endThemeOverrideForUserChoice();
        setCustomTheme(sanitized);
        setBgMode('custom');
        setStatusMsg({
            type: 'success',
            text: t('notifications.themeTitle'),
            subtitle: t('notifications.savedCustomTheme', { themeName: getSelectedDualTheme(sanitized, isDaylight).name }),
        });
        return sanitized;
    };

    const saveEditedAiDualTheme = (
        dualTheme: DualTheme,
        songOrKey?: SongResult | ThemeCacheSongKey | null,
    ) => {
        const sanitized = applyStoredAnimationIntensityToDualTheme(sanitizeDualTheme(dualTheme));
        const syncSong = songOrKey && typeof songOrKey === 'object' ? songOrKey : null;
        const songKey = typeof songOrKey === 'object' && songOrKey ? getPlaybackSongKey(songOrKey) : songOrKey;
        // A draft can inherit another song's pinned colors. Only the target owns its generation history.
        const model = sanitized.extensions?.melanin;
        const previous = aiTheme?.extensions?.melanin;
        const inherited = previous?.generated && previous.seed === model?.seed && previous.primary === model?.primary
            && JSON.stringify(previous.palettes?.light?.raw) === JSON.stringify(model?.palettes?.light?.raw)
            && JSON.stringify(previous.palettes?.dark?.raw) === JSON.stringify(model?.palettes?.dark?.raw);
        if (model && (songKey == null || !melaninSongs.has(String(songKey))) && (!model.palettes || inherited)) {
            delete model.generated;
            if (!model.selection && !model.palettes) delete sanitized.extensions;
        }
        endThemeOverrideForUserChoice();
        setLegacyTheme(null);
        setAiTheme(sanitized);
        setBgMode('ai');
        void saveToCache('last_dual_theme', sanitized);
        requests.edited(String(songKey ?? '__no_song__'));
        if (songKey != null) {
            void saveToCache(`dual_theme_${songKey}`, sanitized, { requireSuccess: true }).then(() => {
                rememberPalette(String(songKey), sanitized);
                if (syncSong) saveSyncedThemeWithoutBlocking(syncSong, sanitized, 'edited');
            }).catch((error: unknown) => {
                console.error('[Theme] Could not save edited theme', error);
                setStatusMsg({ type: 'error', text: t('status.themeSaveFailed') });
            });
        }
        setStatusMsg({
            type: 'success',
            text: t('status.aiThemeUpdated', { themeName: getSelectedDualTheme(sanitized, isDaylight).name }),
        });
        return sanitized;
    };

    const applyCustomTheme = () => {
        if (!customTheme) {
            return;
        }

        endThemeOverrideForUserChoice();
        setBgMode('custom');
        setStatusMsg({
            type: 'success',
            text: t('notifications.themeTitle'),
            subtitle: t('notifications.appliedCustomTheme', { themeName: getSelectedDualTheme(customTheme, isDaylight).name }),
        });
    };

    const handleCustomThemePreferenceChange = (enabled: boolean) => {
        if (!customTheme && enabled) {
            return;
        }

        applyPreferenceSwitchState(resolveCustomThemePreferenceChange(getPreferenceSwitchState(), enabled));
        // Mirrored at once rather than a render later, so no mod's apply slips in between; a mod's theme ends
        // as the host's doing (the contract reports the preference coming on as `host`).
        const overrideStore = useThemeOverrideStore.getState();
        overrideStore.setCustomPreferred(enabled && Boolean(customTheme));
        if (enabled && customTheme) {
            overrideStore.clearOverride({ kind: 'host' });
            setBgMode('custom');
        }

        setStatusMsg({
            type: 'info',
            text: t('notifications.themeTitle'),
            subtitle: t('notifications.' + (enabled ? 'customThemePreferredOn' : 'customThemePreferredOff')),
            channel: `setting:${CUSTOM_THEME_PREFERRED_KEY}`,
        });
    };

    const handleSongThemeAutoSwitchChange = (enabled: boolean) => {
        applyPreferenceSwitchState(resolveSongThemeAutoSwitchChange(getPreferenceSwitchState(), enabled));
        setStatusMsg({
            type: 'info',
            text: t('notifications.themeTitle'),
            subtitle: t('notifications.' + (enabled ? 'autoSwitchThemeOn' : 'autoSwitchThemeOff')),
            channel: 'setting:theme_auto_switch_enabled',
        });
    };

    const handleSongThemeAutoGenerateChange = (enabled: boolean) => {
        applyPreferenceSwitchState(resolveSongThemeAutoGenerateChange(getPreferenceSwitchState(), enabled));
        setStatusMsg({
            type: 'info',
            text: t('notifications.themeTitle'),
            subtitle: t('notifications.' + (enabled ? 'autoGenerateThemeOn' : 'autoGenerateThemeOff')),
            channel: 'setting:theme_auto_generate_enabled',
        });
    };

    const chooseThemeSource = (source: ThemeGenerationSource) => setGeneration({ source, ask: false });

    const handleThemeGenerationSourceChange = (source: ThemeGenerationSource) => {
        chooseThemeSource(source);
        setStatusMsg({
            type: 'info',
            text: t('notifications.themeTitle'),
            subtitle: t({
                ai: 'notifications.themeSourceAi',
                cover: 'notifications.themeSourceCover',
                fusion: 'notifications.themeSourceFusion',
            }[source]),
            channel: 'setting:theme_generation_source',
        });
    };

    const restoreThemeFromLastAppliedPointer = async (stillCurrent: () => boolean) => {
        const pointer = readStoredLastAppliedThemePointer();

        if (pointer === 'custom' && customTheme) {
            setBgMode('custom');
            return 'restored' as const;
        }

        if (pointer === 'ai') {
            const lastDualTheme = await getLastDualTheme();
            if (!stillCurrent()) return 'none' as const;
            if (lastDualTheme) {
                applyDualTheme(lastDualTheme, { respectCustomPreference: false });
                return 'fallback-dual' as const;
            }

            const lastLegacyTheme = await getLastLegacyTheme();
            if (!stillCurrent()) return 'none' as const;
            if (lastLegacyTheme) {
                applyLegacyTheme(lastLegacyTheme, { respectCustomPreference: false });
                return 'legacy' as const;
            }
        }

        setAiTheme(null);
        setLegacyTheme(null);
        setBgMode('default');
        return 'restored' as const;
    };

    const restoreCachedThemeForSong = async (
        songOrId: ThemeCacheSongKey | SongResult,
        options?: { allowLastUsedFallback?: boolean; preserveCurrentOnMiss?: boolean }
    ) => {
        const stillCurrent = () => typeof songOrId !== 'object'
            || isSamePlaybackSong(songOrId, usePlaybackStore.getState().currentSong);
        if (!stillCurrent()) return 'none' as const;
        // A pinned theme can stay visible while the next song has a different generation history.
        const cachedTheme = typeof songOrId === 'object'
            ? await getCachedThemeStateForSong(songOrId)
            : await getCachedThemeState(songOrId);
        if (!stillCurrent()) return 'none' as const;
        const key = typeof songOrId === 'object' ? getPlaybackSongKey(songOrId) : String(songOrId);
        rememberPalette(key, cachedTheme.kind === 'dual' ? cachedTheme.theme : null);
        if (!songThemeAutoSwitchEnabled) {
            if (options?.allowLastUsedFallback) {
                return restoreThemeFromLastAppliedPointer(stillCurrent);
            }
            return 'restored' as const;
        }

        if (cachedTheme.kind === 'dual') {
            setCurrentSongHasLocalAiTheme(true);
            applyDualTheme(cachedTheme.theme, { respectCustomPreference: false });
            return 'dual' as const;
        }

        if (cachedTheme.kind === 'legacy') {
            setCurrentSongHasLocalAiTheme(true);
            applyLegacyTheme(cachedTheme.theme, { respectCustomPreference: false });
            return 'legacy' as const;
        }

        setCurrentSongHasLocalAiTheme(false);

        if (options?.allowLastUsedFallback) {
            const lastDualTheme = await getLastDualTheme();
            if (!stillCurrent()) return 'none' as const;
            if (lastDualTheme) {
                applyDualTheme(lastDualTheme, { respectCustomPreference: false });
                return 'fallback-dual' as const;
            }

            const lastLegacyTheme = await getLastLegacyTheme();
            if (!stillCurrent()) return 'none' as const;
            if (lastLegacyTheme) {
                applyLegacyTheme(lastLegacyTheme, { respectCustomPreference: false });
                return 'legacy' as const;
            }
        }

        if (options?.preserveCurrentOnMiss ?? true) {
            return 'none' as const;
        }

        applyThemeFallback();
        return 'none' as const;
    };

    // Cover-derived theme: the no-AI path. Shared by the "cover" generation source the user can
    // pick and by the fallback taken when the AI call fails for a missing API key.
    const applyCoverDerivedTheme = async (
        currentSong: SongResult | null,
        shouldApply: () => boolean,
        canWrite: () => boolean,
        origin: 'chosen' | 'fallback',
        manual: boolean,
    ): Promise<GenerateAIThemeResult> => {
        const coverColors = coverUrl ? await extractColors(coverUrl, 5) : [];
        if (!canWrite()) return { status: 'generated', applied: false };
        const coverTheme = applyStoredAnimationIntensityToDualTheme(buildBuiltinDualTheme({ coverColors }));

        if (currentSong) {
            try {
                await saveToCache(`dual_theme_${getPlaybackSongKey(currentSong)}`, coverTheme, { requireSuccess: true });
            } catch (error) {
                console.error('[Theme] Could not save cover theme', error);
                if (shouldApply()) setStatusMsg({ type: 'error', text: t('status.themeSaveFailed'), channel: 'song-theme' });
                return { status: 'failed' };
            }
            if (!canWrite()) return { status: 'generated', applied: false };
            rememberPalette(getPlaybackSongKey(currentSong), coverTheme);
            saveSyncedThemeWithoutBlocking(currentSong, coverTheme, 'fallback');
        }

        if (!shouldApply()) {
            return { status: 'generated', applied: false };
        }

        if (currentSong) {
            setCurrentSongHasLocalAiTheme(true);
        }
        // A theme the user asked for themselves ends a mod's theme; an automatic one stays under it.
        if (manual) endThemeOverrideForUserChoice();
        applyDualTheme(coverTheme);
        const customPreferred = bgMode === 'custom' && customTheme;
        setStatusMsg(origin === 'fallback'
            ? {
                channel: 'song-theme',
                type: 'info',
                text: customPreferred ? t('notifications.themeTitle') : t('status.aiFallbackThemeUsed'),
                ...(customPreferred ? { subtitle: t('notifications.aiThemeGeneratedCustomPreferred') } : {}),
            }
            : {
                channel: 'song-theme',
                type: 'success',
                text: customPreferred
                    ? t('notifications.themeTitle')
                    : t('status.coverThemeApplied', {
                        themeName: getSelectedDualTheme(coverTheme, isDaylight).name,
                    }),
                ...(customPreferred ? { subtitle: t('notifications.aiThemeUpdatedCustomPreferred') } : {}),
            });

        return { status: 'generated', applied: true };
    };

    const generateAITheme = async (
        lyrics: LyricData | null,
        currentSong: SongResult | null,
        options: GenerateAIThemeOptions = {},
    ): Promise<GenerateAIThemeResult> => {
        const source = options.source ?? 'manual';
        const songKey = currentSong ? getPlaybackSongKey(currentSong) : '__no_song__';
        const request = requests.begin(songKey);
        if (!request) return { status: 'skipped', reason: 'in-flight' };
        // Read playback at completion time, even before React has rendered the next song.
        // A late result may populate its own cache, but must not update another song's UI.
        const shouldApply = () => {
            const latestSong = usePlaybackStore.getState().currentSong;
            const latestSongKey = latestSong ? getPlaybackSongKey(latestSong) : '__no_song__';
            return request.canWrite() && latestSongKey === songKey && (options.shouldApply?.() ?? true);
        };
        setIsGeneratingTheme(true);
        setStatusMsg({ type: 'info', text: t('status.generatingTheme'), channel: 'song-theme' });
        try {
            // The cover source never touches the model, so it also never needs a lyric prompt:
            // an instrumental with no title still gets a theme from its artwork.
            if (themeGenerationSource === 'cover') {
                return await applyCoverDerivedTheme(
                    currentSong,
                    shouldApply,
                    request.canWrite,
                    'chosen',
                    source === 'manual',
                );
            }

            const sourceText = lyrics?.lines.map(line => line.fullText).join('\n') ?? '';
            const allText = sourceText.trim();
            const songTitle = currentSong?.name?.trim() || lyrics?.title?.trim() || '';
            const isPureMusic = Boolean(currentSong?.isPureMusic) || isPureMusicLyricText(allText);
            const promptText = (isPureMusic ? songTitle : allText) || allText;

            if (themeGenerationSource === 'ai' && !promptText) {
                if (source === 'manual') {
                    setStatusMsg({ type: 'error', text: t('status.themeGenerationFailed'), channel: 'song-theme' });
                }
                return { status: 'skipped', reason: 'empty-prompt' };
            }

            // A theme kept on screen after a skip can belong to another song. Use this song's own cache.
            const [previous, palette] = themeGenerationSource === 'fusion' ? await Promise.all([
                currentSong && source === 'manual' ? getCachedThemeStateForSong(currentSong) : null,
                readCover(),
            ]) : [null, []];
            const vary = previous?.kind === 'dual' && canVaryMelaninTheme(previous.theme);
            const local = themeGenerationSource === 'fusion'
                ? await generateFusionSongTheme({ lyrics: sourceText, title: songTitle, instrumental: isPureMusic }, palette, vary, melaninChromaPercent)
                : null;
            if (local?.fallback) {
                // A failed first download must neither replace a saved edit nor count as a cache hit next time.
                const cached = currentSong ? await getCachedThemeStateForSong(currentSong) : null;
                if (shouldApply()) {
                    const keep = (cached && cached.kind !== 'none') || getPreferenceSwitchState().isCustomThemePreferred;
                    if (!keep) applyDualTheme(local.theme, { temporary: true });
                    setStatusMsg({
                        channel: 'song-theme', type: 'info',
                        text: t(keep ? 'status.fusionKept' : 'status.fusionFallback'),
                    });
                }
                return { status: 'failed' };
            }
            const dualTheme = local ? asMelaninTheme(local.theme) : await generateThemeFromLyrics(promptText, {
                isPureMusic,
                songTitle: songTitle || undefined,
            });
            const normalizedDualTheme = applyStoredAnimationIntensityToDualTheme(sanitizeDualTheme(dualTheme));
            if (!request.canWrite()) return { status: 'generated', applied: false };
            if (currentSong) {
                await saveToCache(`dual_theme_${getPlaybackSongKey(currentSong)}`, normalizedDualTheme, { requireSuccess: true });
                if (request.canWrite()) {
                    rememberPalette(songKey, normalizedDualTheme);
                    saveSyncedThemeWithoutBlocking(currentSong, normalizedDualTheme, source);
                }
            }

            if (!shouldApply()) {
                return { status: 'generated', applied: false };
            }

            if (currentSong) {
                setCurrentSongHasLocalAiTheme(true);
            }
            if (source === 'manual') endThemeOverrideForUserChoice();
            applyDualTheme(normalizedDualTheme);

            const selectedTheme = getSelectedDualTheme(normalizedDualTheme, isDaylight);
            const customPreferred = bgMode === 'custom' && customTheme;
            setStatusMsg({
                channel: 'song-theme',
                type: 'success',
                text: customPreferred ? t('notifications.themeTitle') : t('status.themeApplied', { themeName: selectedTheme.name }),
                ...(customPreferred ? { subtitle: t('notifications.aiThemeUpdatedCustomPreferred') } : {}),
            });

            return { status: 'generated', applied: true };
        } catch (error: unknown) {
            console.error('[Theme] Generation failed', error);
            if (themeGenerationSource === 'ai' && isMissingAiApiKeyError(error)) {
                return await applyCoverDerivedTheme(
                    currentSong,
                    shouldApply,
                    request.canWrite,
                    'fallback',
                    source === 'manual',
                );
            }

            if (shouldApply()) {
                setStatusMsg({ type: 'error', text: t('status.themeGenerationFailed'), channel: 'song-theme' });
            }
            return { status: 'failed' };
        } finally {
            request.finish();
            setIsGeneratingTheme(requests.busy());
        }
    };

    const setThemeWithStoredIntensity = (nextTheme: Theme) => {
        if (isThemeAnimationIntensity(nextTheme.animationIntensity)) {
            saveStoredAnimationIntensity(nextTheme.animationIntensity);
        }
        // Theme surfaces pass the visible, decorations-filtered copy back. Only its animation
        // intensity is edited; replace that field on the stored theme so hidden tokens survive.
        setAnimation(currentTheme => applyStoredAnimationIntensityToTheme(applyAnimationIntensityChange(currentTheme, nextTheme)));
    };

    // Every one of these is invoked from an event, an effect or async work - never read during
    // render for its identity - so a permanent identity is safe here and is what lets the five
    // build*Model memos in App.tsx hold. Before this they changed on every render of this hook,
    // which cascaded into playSong and from there into all four view models.
    const actions = useStableCallbacks({
        setTheme: setThemeWithStoredIntensity,
        setAiTheme,
        setBgMode,
        handleToggleDaylight,
        handleBgModeChange,
        handleResetTheme,
        applyDefaultTheme,
        applyDualTheme,
        applyLegacyTheme,
        applyThemeFallback,
        restoreCachedThemeForSong,
        generateAITheme,
        getThemeParkSeedTheme,
        saveCustomDualTheme,
        saveEditedAiDualTheme,
        applyCustomTheme,
        handleCustomThemePreferenceChange,
        handleSongThemeAutoSwitchChange,
        handleSongThemeAutoGenerateChange,
        handleThemeGenerationSourceChange,
        chooseThemeSource,
    });

    return {
        theme: visibleTheme,
        songThemePair,
        aiTheme,
        customTheme,
        hasCustomTheme: Boolean(customTheme),
        themeSourceModel,
        isCustomThemePreferred,
        songThemeAutoSwitchEnabled,
        songThemeAutoGenerateEnabled,
        themeGenerationSource,
        needsThemeSourcePrompt: generation.ask,
        canAutoGenerateSongTheme: songThemeAutoSwitchEnabled && songThemeAutoGenerateEnabled && !generation.ask,
        bgMode,
        isGeneratingTheme,
        /** A mod's theme shown over the song's theme (Folium 1.10 `folium.theme.apply`), or null. */
        themeOverride: customPreferredNow ? null : themeOverride,
        ...actions,
    };
}
