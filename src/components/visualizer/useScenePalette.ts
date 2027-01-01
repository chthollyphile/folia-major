import { useEffect, useState } from 'react';
import type { Theme } from '../../types';
import { canFillAiLyrics, MELANIN_PROVIDER } from '../../utils/aiThemeDecorations';

// Pixi bakes these tints into its text surfaces. Coalesce a drag before rebuilding them, never across songs.
export function useScenePalette(theme: Theme, program: object) {
    const [settled, setSettled] = useState({ theme, program });
    const batch = settled.program === program && (theme.provider === MELANIN_PROVIDER || canFillAiLyrics(theme))
        && settled.theme.provider === theme.provider && settled.theme.backgroundColor === theme.backgroundColor
        && settled.theme.primaryColor === theme.primaryColor && settled.theme.name === theme.name
        && settled.theme.fontFamily === theme.fontFamily && settled.theme.fontWeight === theme.fontWeight
        && Boolean(settled.theme.wordColors?.length) === Boolean(theme.wordColors?.length);
    useEffect(() => {
        if (theme === settled.theme && program === settled.program) return;
        if (!batch) {
            setSettled({ theme, program });
            return;
        }
        const timer = setTimeout(() => setSettled({ theme, program }), 120);
        return () => clearTimeout(timer);
    }, [theme, program, batch, settled]);
    return batch ? settled.theme : theme;
}
