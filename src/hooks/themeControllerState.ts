import { DualTheme, Theme } from '../types';
import { applyStoredAnimationIntensityToDualTheme } from '../services/themePreferences';
import { FALLBACK_AI_DUAL_THEME } from '../services/themeSanitizer';
import { generateBuiltinDualTheme } from '../utils/builtinTheme/generateBuiltinDualTheme';

export type ThemeSourceKind = 'default' | 'ai' | 'custom';
export type EditableThemeSourceKind = 'ai' | 'custom';

export type ThemeSourceOption = {
    source: ThemeSourceKind;
    available: boolean;
    editable: boolean;
    theme: Theme | null;
    label: string;
    swatchColor: string;
};

export type ThemeSourceModel = {
    activeSource: ThemeSourceKind;
    current: ThemeSourceOption;
    options: Record<ThemeSourceKind, ThemeSourceOption>;
    editableSource: EditableThemeSourceKind | null;
    canOpenQuickEditor: boolean;
    hasLocalAiTheme: boolean;
    canVary?: boolean;
};

export const getBaseThemeForMode = ({
    defaultTheme,
    daylightTheme,
    isDaylight,
}: {
    defaultTheme: Theme;
    daylightTheme: Theme;
    isDaylight: boolean;
}): Theme => {
    return isDaylight ? daylightTheme : defaultTheme;
};

const getSelectedDualTheme = (dualTheme: DualTheme, isDaylight: boolean) => (
    isDaylight ? dualTheme.light : dualTheme.dark
);

/**
 * The theme surface only edits its animation intensity. Keep the rest of the stored theme (notably
 * the decorations hidden from the visible copy) rather than writing the filtered theme back.
 */
export const applyAnimationIntensityChange = (currentTheme: Theme, changedTheme: Theme): Theme => ({
    ...currentTheme,
    animationIntensity: changedTheme.animationIntensity,
});


const buildThemeSourceOption = (
    source: ThemeSourceKind,
    theme: Theme | null,
    available: boolean,
    editable: boolean,
): ThemeSourceOption => ({
    source,
    available,
    editable,
    theme,
    label: theme?.name ?? '',
    swatchColor: theme?.backgroundColor ?? 'transparent',
});

export const buildThemeSourceModel = ({
    bgMode,
    aiTheme,
    legacyTheme,
    customTheme,
    isDaylight,
    defaultTheme,
    daylightTheme,
    currentSongHasLocalAiTheme,
    canVary,
}: {
    bgMode: ThemeSourceKind;
    aiTheme: DualTheme | null;
    legacyTheme: Theme | null;
    customTheme: DualTheme | null;
    isDaylight: boolean;
    defaultTheme: Theme;
    daylightTheme: Theme;
    currentSongHasLocalAiTheme: boolean;
    canVary?: boolean;
}): ThemeSourceModel => {
    const defaultSourceTheme = getBaseThemeForMode({ defaultTheme, daylightTheme, isDaylight });
    const aiSourceTheme = aiTheme
        ? getSelectedDualTheme(aiTheme, isDaylight)
        : legacyTheme ?? getSelectedDualTheme(FALLBACK_AI_DUAL_THEME, isDaylight);
    const customSourceTheme = customTheme
        ? getSelectedDualTheme(customTheme, isDaylight)
        : null;

    const options: Record<ThemeSourceKind, ThemeSourceOption> = {
        default: buildThemeSourceOption('default', defaultSourceTheme, true, false),
        ai: buildThemeSourceOption('ai', aiSourceTheme, true, Boolean(aiTheme || !legacyTheme)),
        custom: buildThemeSourceOption('custom', customSourceTheme, Boolean(customTheme), Boolean(customTheme)),
    };

    const activeSource = options[bgMode]?.available ? bgMode : 'default';
    const editableSource = options[activeSource].editable && activeSource !== 'default'
        ? activeSource
        : null;

    return {
        activeSource,
        current: options[activeSource],
        options,
        editableSource,
        canOpenQuickEditor: options.ai.editable || options.custom.editable,
        hasLocalAiTheme: currentSongHasLocalAiTheme,
        canVary,
    };
};

export const buildDefaultCustomDualTheme = ({
    defaultTheme,
    daylightTheme,
}: {
    defaultTheme: Theme;
    daylightTheme: Theme;
}): DualTheme => applyStoredAnimationIntensityToDualTheme({
    light: {
        ...daylightTheme,
        wordColors: [],
        lyricsIcons: [],
        provider: 'Custom',
    },
    dark: {
        ...defaultTheme,
        wordColors: [],
        lyricsIcons: [],
        provider: 'Custom',
    },
});

export const resolveBgModeTheme = ({
    mode,
    aiTheme,
    isDaylight,
    defaultTheme,
    daylightTheme,
    previousTheme,
}: {
    mode: 'default' | 'ai';
    aiTheme: DualTheme | null;
    isDaylight: boolean;
    defaultTheme: Theme;
    daylightTheme: Theme;
    previousTheme: Theme;
}): Theme => {
    // "default" once meant only the default background under the AI foreground; it is now a theme
    // source of its own, so it returns the built-in theme whole even while an AI theme is loaded.
    if (mode === 'default') {
        return getBaseThemeForMode({ defaultTheme, daylightTheme, isDaylight });
    }

    const selectedAiTheme = aiTheme
        ? getSelectedDualTheme(aiTheme, isDaylight)
        : getSelectedDualTheme(FALLBACK_AI_DUAL_THEME, isDaylight);
    return {
        ...selectedAiTheme,
        wordColors: previousTheme.wordColors,
        lyricsIcons: previousTheme.lyricsIcons
    };
};

// Cover-derived fallback theme used when no AI API key is configured; the color/name work lives
// in utils/builtinTheme, this only keeps the stored animation intensity applied.
export const buildBuiltinDualTheme = ({
    coverColors = [],
    random,
}: {
    coverColors?: string[];
    random?: () => number;
} = {}): DualTheme => applyStoredAnimationIntensityToDualTheme(
    generateBuiltinDualTheme({ coverColors, random }),
);
