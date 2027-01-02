import type { DualTheme, MelaninExtension, MelaninPalette, Theme } from '../types';

// Persist only the SDK's core swatches and the numeric inputs needed to replay a variation.
export const DEFAULT_MELANIN_CHROMA = 50;
export const MELANIN_PROVIDER = 'Melanin';

export const normalizeMelaninChromaPercent = (value: unknown) => (
    typeof value === 'number' && Number.isFinite(value)
        ? Math.min(100, Math.max(0, Math.round(value))) : DEFAULT_MELANIN_CHROMA
);

const hex = /^#[0-9a-f]{6}$/i;
const validColor = (value: unknown): value is string => typeof value === 'string' && hex.test(value);
type Side = 'light' | 'dark';

// The SDK order stays fixed for replay. Only names still present in this side's saved core may cross sync.
function readPalette(input: unknown, theme: Theme): MelaninPalette | undefined {
    if (!input || typeof input !== 'object') return;
    const { keys, saved, raw, normal, vivid } = input as MelaninPalette;
    if (!Array.isArray(saved) || !saved.length || saved.length > 41 || !Array.isArray(keys)
        || keys.length !== saved.length - 1 || ![raw, normal, vivid, saved].every(row =>
        Array.isArray(row) && row.length === saved.length && row.every(validColor))) return;
    const words = new Set(Array.isArray(theme.wordColors) ? theme.wordColors.filter(Boolean).map(entry => entry.word) : []);
    return { keys: keys.map(word => typeof word === 'string' && words.has(word) ? word : ''), saved, raw, normal, vivid };
}

// JSON and appearance codes cross a trust boundary. Never spread arbitrary extension fields into sync data.
export function themeExtensions(value: unknown, pair: DualTheme): Pick<DualTheme, 'extensions'> {
    const model = (value as DualTheme['extensions'] | null)?.melanin;
    if (!model || typeof model !== 'object') return {};
    const result: MelaninExtension = {};
    const { seed, primary, titleOnly, level } = model;
    const both = pair.light.provider === MELANIN_PROVIDER && pair.dark.provider === MELANIN_PROVIDER;
    if (both && model.generated === true) result.generated = true;
    for (const key of ['light', 'dark'] as const) {
        if (pair[key].provider !== MELANIN_PROVIDER) continue;
        const selection = model.selection?.[key];
        if (selection === 'overlay' || selection === 'words') (result.selection ??= {})[key] = selection;
        const palette = readPalette(model.palettes?.[key], pair[key]);
        if (palette && selection !== 'words') (result.palettes ??= {})[key] = palette;
    }
    if (result.palettes && typeof seed === 'number' && Number.isInteger(seed) && seed >= 0 && seed <= 0xffffffff
        && typeof titleOnly === 'boolean' && normalizeMelaninChromaPercent(level) === level
        && (primary === undefined || validColor(primary))) {
        Object.assign(result, { seed, ...(primary ? { primary } : {}), titleOnly, level });
    }
    return Object.keys(result).length ? { extensions: { melanin: result } } : {};
}

/** A partial config import can mix two songs. Keep each side's reference colours, never borrow the other seed. */
export function combineThemeSides(light: DualTheme, dark: DualTheme): DualTheme {
    const pair = { light: light.light, dark: dark.dark };
    if (light === dark) return { ...pair, ...themeExtensions(light.extensions, pair) };
    const a = light.extensions?.melanin;
    const b = dark.extensions?.melanin;
    return { ...pair, ...themeExtensions({ melanin: {
        palettes: { light: a?.palettes?.light, dark: b?.palettes?.dark },
        selection: { light: a?.selection?.light, dark: b?.selection?.dark },
    } }, pair) };
}

export const coreSwatches = (theme: Theme) => [theme.accentColor, ...(theme.wordColors ?? []).map(entry => entry.color)];

export const savedSwatches = (palette: MelaninPalette, percent: number) =>
    percent === 0 ? palette.raw : percent === 50 ? palette.normal : percent === 100 ? palette.vivid : undefined;

// Match core words by identity, never by the edited list's order. Preserve hand edits and Malvi selections.
export const showMelaninPalette = (theme: Theme, model: MelaninExtension | undefined, side: Side, percent: number, replay?: readonly string[]): Theme => {
    const palette = model?.palettes?.[side];
    if (!palette || model.level === percent) return theme;
    const colors = savedSwatches(palette, percent) ?? replay;
    if (!colors) return theme;
    const pick = (index: number, original: string) => palette.saved[index] === original ? colors[index] ?? original : original;
    return {
        ...theme,
        accentColor: pick(0, theme.accentColor),
        wordColors: model.selection?.[side] || !Array.isArray(theme.wordColors) ? theme.wordColors : theme.wordColors.filter(Boolean).map(entry => {
            const slot = palette.keys.indexOf(entry.word);
            return entry.manual || slot < 0 ? entry : { ...entry, color: pick(slot + 1, entry.color) };
        }),
    };
};
