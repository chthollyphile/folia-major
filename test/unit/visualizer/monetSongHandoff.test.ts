import { describe, expect, it } from 'vitest';
import { motionValue } from 'framer-motion';
import type { Line, Theme } from '@/types';
import type { VisualizerSongHandoff } from '@/components/visualizer/definition';
import {
    MONET_HANDOFF_TEXT_SWITCH,
    monetTextShowsIncoming,
    resolveMonetPortraitCover,
    resolveMonetSongText,
    type MonetSongText,
} from '@/components/visualizer/monet/monetSongHandoff';

// test/unit/visualizer/monetSongHandoff.test.ts
// Which song Monet's words show through a blend: the one on screen until the audio crossover, the
// incoming one after, with its own lyrics, clock, line and theme.

const line = (text: string, startTime: number): Line => ({ words: [], startTime, endTime: startTime + 2, fullText: text });
const themeA = { name: 'A', primaryColor: '#aaaaaa' } as Theme;
const themeB = { name: 'B', primaryColor: '#bbbbbb' } as Theme;

const outgoing: MonetSongText = {
    seed: 'song-a',
    songTitle: 'A',
    songArtist: 'Artist A',
    songAlbum: 'Album A',
    lines: [line('a1', 0), line('a2', 180)],
    currentTime: motionValue(190),
    currentLineIndex: 1,
    theme: themeA,
};

const handoff: VisualizerSongHandoff = {
    progress: motionValue(0),
    seed: 'song-b',
    songTitle: 'B',
    songArtist: 'Artist B',
    songAlbum: 'Album B',
    coverUrl: 'cover-b',
    theme: themeB,
    lines: [line('b1', 3), line('b2', 9)],
    currentTime: motionValue(9.5),
    currentLineIndex: 1,
};

describe('which song Monet\'s words show through a blend', () => {
    it('changes at the audio crossover, the hand-off\'s halfway mark', () => {
        expect(MONET_HANDOFF_TEXT_SWITCH).toBe(0.5);
        expect(monetTextShowsIncoming(0)).toBe(false);
        expect(monetTextShowsIncoming(0.499)).toBe(false);
        expect(monetTextShowsIncoming(0.5)).toBe(true);
        expect(monetTextShowsIncoming(1)).toBe(true);
    });

    it('shows the song on screen, on its own clock and line, before the crossover', () => {
        expect(resolveMonetSongText(outgoing, handoff, false)).toBe(outgoing);
    });

    it('shows the incoming song after it, with its own lyrics, clock, line and theme', () => {
        const shown = resolveMonetSongText(outgoing, handoff, true);
        expect(shown).toMatchObject({ seed: 'song-b', songTitle: 'B', songArtist: 'Artist B', songAlbum: 'Album B' });
        expect(shown.lines).toBe(handoff.lines);
        expect(shown.currentTime).toBe(handoff.currentTime);
        expect(shown.currentLineIndex).toBe(1);
        expect(shown.theme).toBe(themeB);
    });

    it('shows the props without a blend, and after a cancel', () => {
        expect(resolveMonetSongText(outgoing, null, true)).toBe(outgoing);
        expect(resolveMonetSongText(outgoing, undefined, false)).toBe(outgoing);
    });
});

describe('Monet portrait through a blend', () => {
    it('uses an available incoming cover from the start', () => {
        expect(resolveMonetPortraitCover('cover-a', handoff)).toEqual({ src: 'cover-b', progress: handoff.progress });
    });

    it('keeps the outgoing cover after the words change until the incoming cover arrives', () => {
        const pending = { ...handoff, progress: motionValue(0.75), coverUrl: null };
        const crossed = monetTextShowsIncoming(pending.progress.get());
        expect(resolveMonetSongText(outgoing, pending, crossed).songTitle).toBe('B');
        expect(resolveMonetPortraitCover('cover-a', pending)).toEqual({ src: 'cover-a' });
        expect(resolveMonetPortraitCover('cover-a', { ...pending, coverUrl: 'cover-b' }))
            .toEqual({ src: 'cover-b', progress: pending.progress });
    });

    it('lets custom and shared artwork appear independently of a paused blend', () => {
        expect(resolveMonetPortraitCover('cover-a', handoff, 'custom', true)).toEqual({ src: 'custom' });
        expect(resolveMonetPortraitCover('cover-b', handoff)).toEqual({ src: 'cover-b' });
        expect(resolveMonetPortraitCover(null, { ...handoff, coverUrl: null }, 'custom')).toEqual({ src: 'custom' });
        expect(resolveMonetPortraitCover('a', handoff, null, true)).toEqual({ src: 'cover-b', progress: handoff.progress });
    });

    it('uses the shown cover on cancellation and allows a coverless song after the blend', () => {
        expect(resolveMonetPortraitCover('cover-a', null)).toEqual({ src: 'cover-a' });
        expect(resolveMonetPortraitCover(null, null)).toEqual({ src: null });
        expect(resolveMonetPortraitCover(undefined, undefined)).toEqual({ src: null });
    });
});
