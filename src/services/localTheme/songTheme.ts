import { extractColors } from '../../utils/colorExtractor';
import { generateBuiltinDualTheme } from '../../utils/builtinTheme/generateBuiltinDualTheme';
import type { ModelInput } from './inference';
import { generateLocalTheme } from './modelClient';

// An unreachable cover must not block the text-only path. The worker receives one colour, never the image.
const readCover = async (url: string): Promise<string[]> => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
        return await Promise.race([
            extractColors(url, 5),
            new Promise<string[]>(resolve => { timer = setTimeout(() => resolve([]), 2500); }),
        ]);
    } catch {
        return [];
    } finally {
        clearTimeout(timer);
    }
};

// The controller owns one reader for its current cover. Failed and timed-out reads remain retryable.
export const createCoverReader = (url?: string | null) => {
    let palette: string[] | undefined;
    return async () => {
        if (!url) return [];
        if (palette) return palette;
        const colors = await readCover(url);
        if (colors.length) palette = colors;
        return colors;
    };
};

export const generateFusionSongTheme = async (song: ModelInput['fusion']['song'], coverColors: string[], vary = false, chroma?: number) => {
    try {
        // Zero is reserved by SDK 1.1 for the original prediction.
        const variant = vary ? { seed: 1 + Math.floor(Math.random() * 0xffffffff) } : {};
        const result = await generateLocalTheme({ song, primary: coverColors[0], ...variant, chroma, capture: true });
        const theme = result.melanin ? { ...result.theme, extensions: { melanin: result.melanin } } : result.theme;
        return { theme, fallback: result.source === 'builtin' };
    } catch {
        // A missing SDK, a failed decode or an unsupported worker all stay on the device.
        return { theme: generateBuiltinDualTheme({ coverColors }), fallback: true };
    }
};
