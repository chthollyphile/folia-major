import { useEffect, useEffectEvent, useMemo, useState } from 'react';
import { paintLocalLyrics } from '../../services/localTheme/modelClient';
import { MAX_LYRIC_UNITS, type LyricPalette } from '../../services/localTheme/lyricPalette';
import { lyricPaintSettings } from '../../utils/aiThemeDecorations';
import { isPureMusicLyricText } from '../../utils/lyrics/pureMusic';
import { buildLyricColors, lyricSwatches, mapLyricOffsets } from './lyricColors';
import type { Line } from '../../types';
import type { VisualizerSharedProps } from './definition';

// The active lines own their shared request. No global history of songs or lyrics is retained.
type Input = Pick<VisualizerSharedProps, 'theme' | 'lines' | 'songTitle' | 'lyricColors'>;
const noLines: Line[] = [];
type Request = Parameters<typeof paintLocalLyrics>[0];
const shared = new WeakMap<Line[], { input: Request; promise: Promise<LyricPalette> }>();

// The expanded radio tile, player and preview can mount at once for the same lyrics.
function readPalette(lines: Line[], input: Request) {
    const hit = shared.get(lines);
    if (hit && hit.input.song.lyrics === input.song.lyrics && hit.input.song.title === input.song.title
        && hit.input.light === input.light && hit.input.dark === input.dark && hit.input.chroma === input.chroma
        && JSON.stringify(hit.input.fill) === JSON.stringify(input.fill)) return hit.promise;
    const promise = paintLocalLyrics(input);
    shared.set(lines, { input, promise });
    void promise.catch(() => {
        if (shared.get(lines)?.promise === promise) shared.delete(lines);
    });
    return promise;
}

function paletteText(lines: Line[]) {
    if (!lines.length || lines.length > MAX_LYRIC_UNITS) return '';
    let length = lines.length - 1;
    for (const line of lines) if ((length += line.fullText.length) > MAX_LYRIC_UNITS) return '';
    const text = lines.map(line => line.fullText).join('\n');
    return text.trim() && !isPureMusicLyricText(text) ? text : '';
}

const paletteRequest = (lyrics: string, title: string, light?: string, dark?: string, signature?: string): Request | null => lyrics && light && dark ? {
    song: { lyrics, title, instrumental: false },
    light: light as `#${string}`, dark: dark as `#${string}`,
    ...(signature ? { fill: JSON.parse(signature) as Request['fill'] } : {}),
} : null;

// Offline capture cannot replace keyword-only frames after the full palette arrives.
export async function prepareLyricColors({ lines, theme, songTitle }: Input) {
    const prefs = lyricPaintSettings(theme);
    const request = prefs && prefs.selection !== 'words'
        ? paletteRequest(paletteText(lines), songTitle?.trim() ?? '', prefs.light, prefs.dark, JSON.stringify(prefs.fill))
        : null;
    const result = request && await readPalette(lines, { ...request, chroma: prefs?.chroma }).catch(() => undefined);
    const paint = result?.starts.length ? result : undefined;
    if (!paint && !theme.wordColors?.length) return;
    const offsets = mapLyricOffsets(lines, paint);
    const side = prefs?.side;
    const swatches = paint && side ? lyricSwatches(paint, side) : undefined;
    return offsets && buildLyricColors(offsets, theme.wordColors, swatches, prefs?.percent, side);
}

// Own only the current song's analysis. The entire style tree shares the result, including during a transition.
export function useLyricColors(input: Input | null) {
    const lines = input?.lines ?? noLines;
    const { theme, songTitle, lyricColors } = input ?? {};
    const prefs = theme && lyricPaintSettings(theme);
    const chroma = prefs?.chroma;
    const light = prefs?.light;
    const dark = prefs?.dark;
    const enabled = Boolean(light && dark && !lyricColors && prefs.selection !== 'words');
    const lyrics = useMemo(() => enabled ? paletteText(lines) : '', [enabled, lines]);
    const title = songTitle?.trim() ?? '';
    // A fresh settings object (including OBS JSON) can describe the same saved keywords on every drag.
    const signature = useMemo(() => JSON.stringify(prefs?.fill), [prefs?.fill]);
    const request = useMemo(() => paletteRequest(lyrics, title, light, dark, signature), [lyrics, title, light, dark, signature]);
    // OBS recreates the line objects on each config message. Only a changed model input needs new work.
    const load = useEffectEvent((next: Request) => readPalette(lines, next));
    const [answer, setAnswer] = useState<{ request: typeof request; result: LyricPalette }>();
    useEffect(() => {
        if (!request) {
            setAnswer(undefined);
            return;
        }
        let disposed = false;
        // Keep the current map during a colour-only refresh, never across lyrics, backgrounds or edits.
        void load({ ...request, chroma }).then(result => {
            if (!disposed) setAnswer({ request, result });
        }, () => {
            // A failed full palette must not invalidate a saved theme or start another generation.
            if (!disposed) setAnswer(undefined);
        });
        return () => { disposed = true; };
    }, [request, chroma]);
    const paint = answer && answer.request === request && answer.result.starts.length ? answer.result : undefined;
    const active = !lyricColors && Boolean(paint || theme?.wordColors?.length);
    const offsets = useMemo(() => active ? mapLyricOffsets(lines, paint) : undefined, [lines, active, paint]);
    const side = prefs?.side;
    const wordColors = theme?.wordColors;
    const swatches = useMemo(() => paint && side ? lyricSwatches(paint, side) : undefined, [paint, side]);
    return useMemo(() => lyricColors ?? (offsets ? buildLyricColors(offsets, wordColors, swatches, prefs?.percent, side, !!signature || !!prefs?.selection) : undefined),
        [lyricColors, offsets, wordColors, swatches, prefs?.percent, side, signature, prefs?.selection]);
}
