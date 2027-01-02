import { useEffect, useMemo, useState } from 'react';
import { usePlaybackStore } from '../stores/usePlaybackStore';
import { generateLocalTheme } from '../services/localTheme/modelClient';
import { coreSwatches, savedSwatches, showMelaninPalette } from '../utils/melaninChroma';
import type { DualTheme, Line } from '../types';

// Cache only the most recent slider request for a live lyric array shared by the player and editors.
type Request = Parameters<typeof generateLocalTheme>[0];
type Reply = Awaited<ReturnType<typeof generateLocalTheme>>;
const pending = new WeakMap<Line[], { input: Request; answer: Promise<Reply> }>();
function read(lines: Line[] | undefined, input: Request) {
    if (!lines) return generateLocalTheme(input);
    const hit = pending.get(lines);
    if (hit && hit.input.song.lyrics === input.song.lyrics && hit.input.song.title === input.song.title
        && hit.input.chroma === input.chroma && hit.input.seed === input.seed && hit.input.primary === input.primary
        && JSON.stringify(hit.input.verify) === JSON.stringify(input.verify)) return hit.answer;
    const answer = generateLocalTheme(input);
    pending.set(lines, { input, answer });
    void answer.catch(() => {
        if (pending.get(lines)?.answer === answer) pending.delete(lines);
    });
    return answer;
}

/** Intermediate stops use the same prepared model. A different song must reproduce both original palettes first. */
export function useMelaninReplay(pair: DualTheme, chroma: number, enabled = true): DualTheme {
    const model = pair.extensions?.melanin;
    const left = model?.palettes?.light;
    const right = model?.palettes?.dark;
    const { seed, primary, titleOnly } = model ?? {};
    const active = !!(enabled && left && right && seed !== undefined && chroma !== model.level && !savedSwatches(left, chroma));
    const lines = usePlaybackStore(state => active && !titleOnly ? state.lyrics?.lines : undefined);
    const title = usePlaybackStore(state => active ? (state.currentSong?.name ?? '').trim() || state.lyrics?.title?.trim() || '' : '');
    const lyrics = useMemo(() => lines?.map(line => line.fullText).join('\n') ?? '', [lines]);
    const signature = active ? JSON.stringify([...left.raw, ...right.raw]) : '';
    const request = useMemo(() => signature && (titleOnly ? title : lyrics) ? {
        song: { lyrics, title, instrumental: !!titleOnly },
        seed, primary, chroma, verify: JSON.parse(signature) as string[],
    } : null, [signature, titleOnly, title, lyrics, seed, primary, chroma]);
    // The playing lyrics may disappear while their theme stays pinned. Retain only verified colours.
    const key = active ? JSON.stringify([signature, seed, primary, titleOnly, chroma]) : '';
    const [answer, setAnswer] = useState<{ key: string; light: string[]; dark: string[] }>();
    useEffect(() => {
        if (!request) {
            if (!key) setAnswer(undefined);
            return;
        }
        let disposed = false;
        void read(lines, request).then(result => {
            if (!disposed && !result.mismatch) {
                setAnswer({ key, light: coreSwatches(result.theme.light), dark: coreSwatches(result.theme.dark) });
            }
        }, () => { /* Keep the saved theme when the local worker is unavailable. */ });
        return () => { disposed = true; };
    }, [key, lines, request]);
    return useMemo(() => answer && answer.key === key ? {
        ...pair,
        light: showMelaninPalette(pair.light, model, 'light', chroma, answer.light),
        dark: showMelaninPalette(pair.dark, model, 'dark', chroma, answer.dark),
    } : pair, [answer, key, pair, chroma, model]);
}
