// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { useMelaninReplay } from '@/hooks/useMelaninReplay';
import { FALLBACK_AI_DUAL_THEME } from '@/services/themeSanitizer';
import type { DualTheme } from '@/types';
import { explore, type FormalAction } from './explorer';

// Race two slider requests and a return to a saved stop, including loss of the local worker.
const playback = vi.hoisted(() => ({ currentSong: { name: 'Daybreak' }, lyrics: undefined as { lines: { fullText: string }[] } | undefined }));
const send = vi.hoisted(() => vi.fn());
vi.mock('@/services/localTheme/modelClient', () => ({ generateLocalTheme: send }));
vi.mock('@/stores/usePlaybackStore', () => ({
    usePlaybackStore: (select: (state: unknown) => unknown) => select(playback),
}));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const saved = '#aa7755';
const side = { ...FALLBACK_AI_DUAL_THEME.dark, provider: 'Melanin', accentColor: saved };
const palette = { saved: [saved], keys: [], raw: [saved], normal: [saved], vivid: [saved] };
const pair: DualTheme = {
    light: side, dark: side,
    extensions: { melanin: { generated: true, seed: 1, titleOnly: true, level: 50, palettes: { light: palette, dark: palette } } },
};
const colors = ['#cc9944', '#cc6633'];
const setup = async () => {
    const root = createRoot(document.createElement('div'));
    const pending: { ok: (value: unknown) => void; fail: () => void }[] = [];
    send.mockReset().mockImplementation(() => new Promise((ok, fail) => { pending.push({ ok, fail }); }));
    const state = { step: 0, answers: ['waiting', 'unseen'], color: saved };
    const View = () => {
        state.color = useMelaninReplay(pair, [16, 75, 50][state.step]).dark.accentColor;
        return null;
    };
    const select = async (step: number) => {
        state.step = step;
        if (step === 1) state.answers[step] = 'waiting';
        await act(async () => { root.render(createElement(View)); });
    };
    const finish = async (index: number, failed: boolean) => {
        state.answers[index] = failed ? 'failed' : 'done';
        const theme = { ...side, accentColor: colors[index] };
        await act(async () => {
            if (failed) pending[index].fail();
            else pending[index].ok({ theme: { light: theme, dark: theme } });
        });
    };
    await select(0);
    return { state, select, finish, close: () => act(async () => { root.unmount(); }) };
};

it('keeps a verified intermediate palette when a pinned theme outlives the original lyrics', async () => {
    const root = createRoot(document.createElement('div'));
    const model = { ...pair.extensions!.melanin!, titleOnly: false };
    const pinned = { ...pair, extensions: { melanin: model } };
    const painted = { ...side, accentColor: '#cc5533' };
    send.mockReset().mockResolvedValueOnce({ theme: { light: painted, dark: painted } }).mockResolvedValue({ mismatch: true });
    let shown = '';
    const View = () => {
        shown = useMelaninReplay(pinned, 73).dark.accentColor;
        return null;
    };
    try {
        for (const text of ['song A', '', 'song B']) {
            playback.lyrics = text ? { lines: [{ fullText: text }] } : undefined;
            await act(async () => { root.render(createElement(View)); });
            expect(shown).toBe(painted.accentColor);
        }
    } finally {
        playback.lyrics = undefined;
        await act(async () => { root.unmount(); });
    }
});

it('only the requested preview can replace the saved palette', async () => {
    const result = await explore({
        name: 'chroma preview',
        setup,
        teardown: async s => { await s.close(); },
        observe: s => ({ ...s.state, answers: [...s.state.answers] }),
        actions: s => {
            const steps: FormalAction<Awaited<ReturnType<typeof setup>>>[] = [];
            if (s.state.step === 0) steps.push({ label: 'drag', run: () => s.select(1) });
            if (s.state.step !== 2) steps.push({ label: 'restore', run: () => s.select(2) });
            s.state.answers.forEach((status, i) => {
                if (status !== 'waiting') return;
                steps.push({ label: 'reply ' + String(i), run: () => s.finish(i, false) });
                steps.push({ label: 'fail ' + String(i), run: () => s.finish(i, true) });
            });
            return steps;
        },
        maxDepth: 5,
        invariants: {
            'current level only': state => state.color === (state.answers[state.step] === 'done' ? colors[state.step] : saved)
                ? null : 'wrong level',
        },
        eventually: {
            settled: {
                drive: async s => {
                    for (const [i, status] of s.state.answers.entries()) if (status === 'waiting') await s.finish(i, false);
                },
                holds: state => state.answers.includes('waiting') ? 'pending' : null,
            },
        },
    });
    expect(result.exhausted).toBe(true);
});
