import { coreSwatches, normalizeMelaninChromaPercent } from '../../utils/melaninChroma';
import type { LyricPaintSettings, MelaninExtension } from '../../types';
import type * as Fusion from '../../../public/folia-models/Melanin-Fusion-5/foliaTheme.mjs';
import type * as Nano from '../../../public/folia-models/Malvi-Nano-6/malvi6.mjs';

import { MAX_LYRIC_UNITS, packLyricPalette, type LyricPalette } from './lyricPalette';

// The two SDKs have independent entry points. Only the worker loads their unbundled release files.
export type ModelInput = {
    fusion: { song: Fusion.Song; primary?: string; seed?: number; chroma?: number; capture?: boolean; verify?: readonly string[] };
    lyrics: { song: Fusion.Song; light: Nano.Hex; dark: Nano.Hex; chroma?: number; fill?: LyricPaintSettings['fill'] };
    nano: { text: string; light: Nano.Hex; dark: Nano.Hex };
};
export type ModelOutput = {
    fusion: Fusion.Result & { mismatch?: true; melanin?: MelaninExtension };
    lyrics: LyricPalette;
    nano: Pick<Nano.Answer, 'wordColors' | 'occurrences'>;
};
export type ModelKind = keyof ModelInput;
export type ModelRequest = {
    [K in ModelKind]: { id: number; root: string; kind: K; input: ModelInput[K] }
}[ModelKind];
export type ModelReply<K extends ModelKind = ModelKind> = { id: number; result: ModelOutput[K] | null; unavailable?: boolean };

// Hold only the most recent encoding. Both backgrounds share it, including after a cover change.
export const createLocalInference = () => {
    let fusion: { key: string; paint: Fusion.PreparedLyrics | Fusion.Prepared } | undefined;
    let nano: { text: string; paint: Nano.Prepared } | undefined;

    const prepare = (sdk: Pick<typeof Fusion, 'prepare'>, song: Fusion.Song) => {
        const key = JSON.stringify(song);
        if (fusion?.key === key && typeof fusion.paint === 'function') return fusion.paint;
        const paint = sdk.prepare(song);
        fusion = { key, paint };
        return paint;
    };

    return {
        fusion(sdk: Pick<typeof Fusion, 'prepare'>, { song, primary, seed = 0, chroma, capture, verify }: ModelInput['fusion']): ModelOutput['fusion'] {
            const paint = prepare(sdk, song);
            const render = (amount: number) => paint({ colors: primary ? [primary] : [], seed, chroma: amount });
            const level = normalizeMelaninChromaPercent(chroma);
            const result = render(level / 100);
            if (verify) {
                const raw = render(0).theme;
                const colors = [...coreSwatches(raw.light), ...coreSwatches(raw.dark)];
                if (colors.length !== verify.length || colors.some((value, i) => value !== verify[i])) {
                    return { ...result, mismatch: true };
                }
            }
            if (!capture || result.source === 'builtin') return result;
            // Retain the three reference palettes without encoding the song again.
            const at = (percent: number) => (level === percent ? result : render(percent / 100)).theme;
            const raw = at(0), normal = at(50), vivid = at(100);
            const side = (key: 'light' | 'dark') => ({
                keys: result.theme[key].wordColors.map(entry => entry.word),
                saved: coreSwatches(result.theme[key]), raw: coreSwatches(raw[key]),
                normal: coreSwatches(normal[key]), vivid: coreSwatches(vivid[key]),
            });
            return { ...result, melanin: {
                generated: true, seed, ...(primary ? { primary } : {}), level, titleOnly: result.source === 'title',
                palettes: { light: side('light'), dark: side('dark') },
            } };
        },
        lyrics(sdk: Pick<typeof Fusion, 'prepare'> & Partial<Pick<typeof Fusion, 'prepareLyrics'>>, { song, light, dark, fill, chroma }: ModelInput['lyrics']): LyricPalette {
            const text = song.lyrics ?? '';
            if (!text || song.instrumental || text.length > MAX_LYRIC_UNITS) throw new Error('No indexable lyrics');
            const key = JSON.stringify(song);
            if (fusion?.key !== key) {
                fusion = { key, paint: fill && sdk.prepareLyrics ? sdk.prepareLyrics(song) : sdk.prepare(song) };
            }
            const { paint } = fusion;
            const options = { contextual: true, minContrast: 3.2, chroma: normalizeMelaninChromaPercent(chroma) / 100 };
            const base = paint.paintLyrics({
                ...options, threshold: 0, limit: 0, lightBackground: light, darkBackground: dark,
            });
            // fillLyrics reuses the cached occurrence pass. Both sliders operate on its full result locally.
            return packLyricPalette(text, base, fill && paint.fillLyrics(fill, { ...options, highlight: 1 }));
        },
        nano(sdk: Pick<typeof Nano, 'prepare'>, { text, light, dark }: ModelInput['nano']): ModelOutput['nano'] {
            if (nano?.text !== text) nano = { text, paint: sdk.prepare(text, { phrases: true }) };
            const { occurrences, wordColors } = nano.paint({
                lightBackground: light,
                darkBackground: dark,
                minContrast: 3.2,
            });
            return { wordColors, occurrences };
        },
    };
};
