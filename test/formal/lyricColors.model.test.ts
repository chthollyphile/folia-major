// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { useLyricColors } from '@/components/visualizer/useLyricColors';
import { applyAiThemeDecorationPreference } from '@/utils/aiThemeDecorations';
import { FALLBACK_AI_DUAL_THEME } from '@/services/themeSanitizer';
import { packLyricPalette, type LyricPalette } from '@/services/localTheme/lyricPalette';
import { explore, type FormalAction } from './explorer';

// Drive the live React hook with two lyric revisions, including late replies, failure, empty intervals and hiding colours.
const send = vi.hoisted(() => vi.fn());
vi.mock('@/services/localTheme/modelClient', () => ({ paintLocalLyrics: send }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const core = '#aaaabb';
const pair = FALLBACK_AI_DUAL_THEME;
const raw = { ...pair.dark, provider: 'Melanin', wordColors: [{ word: '雨', color: core }] };
const theme = applyAiThemeDecorationPreference(raw, true, true, 100, 0, pair, 'dark');
const answers = ['#cc7777', '#7799cc'];

const setup = async () => {
    const root = createRoot(document.createElement('div'));
    const lines = ['雨天', '雨声'].map(fullText => [{ fullText, startTime: 0, endTime: 1, words: [] }]);
    const pending: { resolve: (palette: LyricPalette) => void; reject: (reason: Error) => void }[] = [];
    send.mockReset().mockImplementation(() => new Promise<LyricPalette>((resolve, reject) => {
        pending.push({ resolve, reject });
    }));
    const state = { revision: -1, answers: ['unseen', 'unseen'], color: undefined as string | undefined };
    const View = () => {
        const colors = useLyricColors(state.revision < 0 ? null : { lines: lines[state.revision], theme });
        state.color = colors?.getColor(0, 0);
        return null;
    };
    const select = async (revision: number) => {
        state.revision = revision;
        if (revision >= 0) state.answers[revision] = 'pending';
        await act(async () => { root.render(createElement(View)); });
    };
    const reply = async (id: number, fail: boolean) => {
        state.answers[id] = fail ? 'failed' : 'resolved';
        await act(async () => {
            if (fail) pending[id].reject(new Error('offline'));
            else pending[id].resolve(packLyricPalette(lines[id][0].fullText, {
                schemaVersion: 1, palette: { light: [answers[id]], dark: [answers[id]] },
                spans: [{ start: 0, end: 1, paletteIndex: 0, importance: 1, kind: 'word' }],
            }));
        });
    };
    await select(0);
    return { state, select, reply, close: () => act(async () => { root.unmount(); }) };
};

it('reuses one request through JSON-cloned OBS updates and maps the new line objects', async () => {
    const root = createRoot(document.createElement('div'));
    const row = { fullText: '雨天', startTime: 0, endTime: 1, words: [] };
    let color: string | undefined;
    send.mockReset().mockResolvedValue(packLyricPalette(row.fullText, {
        schemaVersion: 1, palette: { light: [answers[0]], dark: [answers[1]] },
        spans: [{ start: 0, end: 1, paletteIndex: 0, importance: 1, kind: 'word' }],
    }));
    const View = ({ lines }: { lines: (typeof row)[] }) => {
        const colors = useLyricColors({ theme, lines });
        color = colors?.getColor(lines[0], 0);
        return null;
    };
    try {
        for (let i = 0; i < 3; i++) {
            await act(async () => { root.render(createElement(View, { lines: [{ ...row }] })); });
            expect(color).toBe(answers[1]);
        }
        expect(send).toHaveBeenCalledTimes(1);
    } finally {
        await act(async () => { root.unmount(); });
    }
});

type System = Awaited<ReturnType<typeof setup>>;

it('only the visible lyric revision can override the saved keyword colour', async () => {
    const result = await explore({
        name: 'visible lyric paint',
        setup,
        teardown: async s => { await s.close(); },
        observe: s => ({ ...s.state, answers: [...s.state.answers] }),
        actions: s => {
            const steps: FormalAction<System>[] = [];
            if (s.state.answers[1] === 'unseen') steps.push({ label: 'replace', run: () => s.select(1) });
            if (s.state.revision >= 0) steps.push({ label: 'hide', run: () => s.select(-1) });
            s.state.answers.forEach((status, i) => {
                if (status !== 'pending') return;
                steps.push({ label: 'reply ' + String(i), run: () => s.reply(i, false) });
                steps.push({ label: 'fail ' + String(i), run: () => s.reply(i, true) });
            });
            return steps;
        },
        maxDepth: 6,
        invariants: {
            'saved colour until current palette arrives': state => {
                const expected = state.revision < 0 ? undefined :
                    state.answers[state.revision] === 'resolved' ? answers[state.revision] : core;
                return state.color === expected ? null : 'stale palette';
            },
        },
        eventually: {
            settled: {
                drive: async s => {
                    for (const [i, status] of s.state.answers.entries()) if (status === 'pending') await s.reply(i, false);
                },
                holds: state => state.answers.includes('pending') ? 'still waiting' : null,
            },
        },
    });
    expect(result.exhausted).toBe(true);
});
