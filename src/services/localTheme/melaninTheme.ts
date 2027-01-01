import type { DualTheme, Theme } from '../../types';
import { MELANIN_PROVIDER } from '../../utils/aiThemeDecorations';

// Malvi replaces a whole core list. Its provenance belongs to the pair, not to individual words.
export const asMelaninTheme = (
    theme: DualTheme,
    wordColors?: Record<'light' | 'dark', Theme['wordColors']>,
): DualTheme => {
    const previous = theme.extensions?.melanin;
    const apply = (side: 'light' | 'dark'): Theme => ({
        ...theme[side],
        provider: MELANIN_PROVIDER,
        ...(wordColors ? { wordColors: wordColors[side] } : {}),
    });
    const scope = (side: 'light' | 'dark') => theme[side].provider === MELANIN_PROVIDER
        && previous?.selection?.[side] !== 'words' ? 'overlay' as const : 'words' as const;
    return {
        extensions: { melanin: wordColors
            ? { ...previous, selection: { light: scope('light'), dark: scope('dark') } }
            : { ...previous, generated: true } },
        light: apply('light'),
        dark: apply('dark'),
    };
};

export const canVaryMelaninTheme = (theme: DualTheme | null) => (
    theme?.extensions?.melanin?.generated === true && theme.light.provider === MELANIN_PROVIDER && theme.dark.provider === MELANIN_PROVIDER
);
