import { expect, it } from 'vitest';
import type { Line } from '../../src/types';
import { editTiming, ms } from '../../src/components/fiaEditor/timing';
import { explore } from './explorer';

// Three contiguous syllables in six milliseconds. Each internal boundary can reach either extreme.
it('preserves shared boundaries through arbitrary trims and moves of the middle word', async () => {
    const initial: Line = {
        fullText: 'abc', startTime: 1, endTime: 1.006,
        words: ['a', 'b', 'c'].map((text, index) => ({
            text, startTime: (1000 + index * 2) / 1000, endTime: (1002 + index * 2) / 1000,
        })),
    };
    const result = await explore<{ line: Line }, Line>({
        name: 'FIA joined words',
        setup: () => ({ line: initial }),
        maxDepth: 12,
        actions: () => (['startTime', 'endTime', 'move'] as const).flatMap(grip =>
            [1, 1.002, 1.003, 1.004, 1.006].map(time => ({
                label: `${grip} ${time}`,
                run: state => { state.line = editTiming(state.line, 1, grip, time); },
            }))),
        observe: state => state.line,
        invariants: {
            joined: ({ words: [a, b, c] }) => a.endTime === b.startTime && b.endTime === c.startTime
                ? null : 'shared edge separated',
            readable: ({ words }) => words.every(word => ms(word.endTime) > ms(word.startTime))
                ? null : 'a word disappeared',
        },
        transitions: {
            fixed: (before, action, after) => before.words[0].startTime === after.words[0].startTime
                && before.words[2].endTime === after.words[2].endTime ? null : action,
            duration: (before, action, after) => !action.startsWith('move')
                || ms(before.words[1].endTime - before.words[1].startTime) === ms(after.words[1].endTime - after.words[1].startTime)
                ? null : 'move stretched a word',
        },
    });
    expect(result.exhausted).toBe(true);
    expect(result.states).toBeGreaterThanOrEqual(10);
});
