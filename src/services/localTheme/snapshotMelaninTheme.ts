import type { DualTheme } from '../../types';
import { usePlaybackStore } from '../../stores/usePlaybackStore';
import { coreSwatches, savedSwatches, showMelaninPalette } from '../../utils/melaninChroma';
import { generateLocalTheme } from './modelClient';

// A static OBS link might be opened without the original lyrics. Bake the exact intermediate SDK palette.
export async function snapshotMelaninTheme(theme: DualTheme, chroma: number): Promise<DualTheme> {
    const model = theme.extensions?.melanin;
    const light = model?.palettes?.light;
    const dark = model?.palettes?.dark;
    if (!light || !dark || model.seed === undefined || model.level === chroma || savedSwatches(light, chroma)) return theme;
    const { currentSong, lyrics } = usePlaybackStore.getState();
    const title = (currentSong?.name ?? '').trim() || lyrics?.title?.trim() || '';
    const text = model.titleOnly ? '' : lyrics?.lines.map(line => line.fullText).join('\n') ?? '';
    if (model.titleOnly ? !title : !text) return theme;
    const result = await generateLocalTheme({
        song: { lyrics: text, title, instrumental: !!model.titleOnly },
        seed: model.seed, primary: model.primary, chroma, verify: [...light.raw, ...dark.raw],
    }).catch(() => null);
    if (!result || result.mismatch) return theme;
    const a = coreSwatches(result.theme.light);
    const b = coreSwatches(result.theme.dark);
    return {
        light: showMelaninPalette(theme.light, model, 'light', chroma, a),
        dark: showMelaninPalette(theme.dark, model, 'dark', chroma, b),
        extensions: { melanin: {
            ...model, level: chroma, palettes: { light: { ...light, saved: a }, dark: { ...dark, saved: b } },
        } },
    };
}
