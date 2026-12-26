import { describe, expect, it } from 'vitest';
import { editTiming, stamp } from '../../../src/components/fiaEditor/timing';
import { editTranslation, editWordText } from '../../../src/components/fiaEditor/wordText';
import { buildFoliaLyricDocument, parseFoliaLyricDocument, serializeFoliaLyricDocument } from '../../../src/utils/lyrics/foliaLyricDocument';
import { parseEnhancedLRC } from '../../../src/utils/lyrics/parserCore';

// Enhanced LRC is the interchange used by embedded word-synced lyrics.
const lyrics = parseEnhancedLRC('[00:01.00]<00:01.000>风<00:01.125>吹<00:01.275>过<00:01.500>', '', { includeInterludes: false });
const line = lyrics.lines[0];

describe('FIA timeline', () => {
    it('can retime external FIA with malformed optional syllables, ruby and backing tracks', () => {
        const part = { text: 'a', startTime: 1, endTime: 1.125 };
        const track = { role: 'translation', text: '译', syllables: {} };
        const word = { ...part, syllables: [{ ...part, ruby: [null] }] };
        const background = { ...part, words: [{ ...part, syllables: [false] }] };
        const source = {
            ...line, words: [word], alternateTexts: [track],
            backgroundVocal: { ...background, alternateTexts: {} },
            backgroundVocals: [{ ...background, alternateTexts: [
                null, track, { role: 'romanization', text: 'a', syllables: word.syllables },
            ] }],
        };
        const parsed = parseFoliaLyricDocument(JSON.stringify({
            format: 'folia-lyricdata', version: 1, lyrics: { lines: [source] },
        }));
        if (!parsed) throw new Error('Valid main line was discarded');
        const moved = editTiming(parsed.lines[0], -1, 'move', 5);
        const expected = { text: 'a', startTime: 5, endTime: 5.125 };
        expect(moved.words[0].syllables).toEqual([expected]);
        expect(moved.alternateTexts).toEqual([{ role: 'translation', text: '译' }]);
        expect(moved.backgroundVocal?.words).toEqual([expected]);
        expect(moved.backgroundVocal?.alternateTexts).toBeUndefined();
        expect(moved.backgroundVocals?.[0].alternateTexts).toEqual([
            { role: 'translation', text: '译' }, { role: 'romanization', text: 'a', syllables: [expected] },
        ]);
    });

    it('edits only the displayed translation even when two languages share the same text', () => {
        const first = { role: 'translation', language: 'en', text: 'OK', syllables: [line.words[0]] };
        const second = { ...first, language: 'fr' };
        const reading = { ...first, role: 'romanization' };
        const original = { ...line, alternateTexts: [reading, first, second] };
        const edited = editTranslation(original, 'fine');
        expect(edited.translation).toBe('fine');
        expect(edited.alternateTexts).toEqual([reading, { ...first, text: 'fine', syllables: undefined }, second]);
        const cleared = editTranslation(edited, '');
        expect(cleared.translation).toBeUndefined();
        expect(cleared.alternateTexts).toEqual([reading, second]);
        expect(editTranslation({ ...original, translation: 'other' }, '').alternateTexts).toEqual(original.alternateTexts);
    });

    it('moves and stretches the backing voices and timed alternate tracks along with the line', () => {
        const span = { startTime: 1.125, endTime: 1.375 };
        const syllable = { ...span, text: 'a', ruby: [{ ...span, text: 'A' }] };
        const alternateTexts = ['translation', 'romanization'].map(role => ({ role, text: 'a', syllables: [syllable] }));
        const vocal = { ...span, text: 'a', words: [{ ...span, text: 'a', syllables: [syllable] }], alternateTexts };
        const moved = editTiming({ ...line, alternateTexts, backgroundVocal: vocal, backgroundVocals: [vocal] }, -1, 'move', 5);
        expect(moved.backgroundVocal).toMatchObject({ startTime: 5.125, endTime: 5.375 });
        const stretched = editTiming(moved, -1, 'endTime', 6);
        const expected = { startTime: 5.25, endTime: 5.75 };
        expect(stretched.alternateTexts).toMatchObject([{ syllables: [expected] }, { syllables: [expected] }]);
        for (const voice of [stretched.backgroundVocal, stretched.backgroundVocals?.[0]]) {
            expect(voice).toMatchObject(expected);
            expect(voice?.words[0].syllables?.[0].ruby?.[0]).toMatchObject(expected);
            expect(voice?.alternateTexts?.[1].syllables?.[0]).toMatchObject(expected);
        }
        expect(vocal).toMatchObject(span);
    });

    it('corrects only the selected occurrence and keeps punctuation, spaces and timing', () => {
        const syllables = [{ text: 'ra', startTime: 1, endTime: 1.25 }, { text: 'ni', startTime: 1.25, endTime: 2 }];
        const original = {
            ...line, fullText: 'rani,  rani!', wordSegments: ['rani', ',  ', 'rani', '!'],
            words: [{ text: 'rani', startTime: 0, endTime: 1 }, { text: ' rani ', startTime: 1, endTime: 2, syllables }],
        };
        expect(editWordText(original, 1, '  ')).toBe(original);
        const edited = editWordText(original, 1, 'rain');
        expect(edited.fullText).toBe('rani,  rain!');
        expect(edited.wordSegments).toEqual(['rani', ',  ', 'rain', '!']);
        expect(edited.words[1]).toMatchObject({ text: ' rain ', syllables: [syllables[0], { ...syllables[1], text: 'in' }] });
        expect(original.words[1].text).toBe(' rani ');
    });
    it('round-trips a shared boundary through FIA without offsetting the payload', () => {
        const edited = editTiming({ ...line, translation: 'wind', wordSegments: ['风', '吹过'] }, 1, 'startTime', 1.147);
        const fia = buildFoliaLyricDocument({ ...lyrics, lines: [edited] }, { offsetMs: 200 });
        const result = parseFoliaLyricDocument(serializeFoliaLyricDocument(fia));
        expect(result?.lines[0]).toMatchObject({
            translation: 'wind', wordSegments: ['风', '吹过'],
            words: [
                { startTime: 1, endTime: 1.147 },
                { startTime: 1.147, endTime: 1.275 },
                { startTime: 1.275, endTime: 1.5 },
            ],
        });
        expect(line.words[1].startTime).toBe(1.125);
    });

    it('keeps at least a millisecond on either side of a shared edge', () => {
        expect(editTiming(line, 1, 'startTime', 0).words[0].endTime).toBe(1.001);
        expect(editTiming(line, 1, 'endTime', 10).words[2].startTime).toBe(1.499);
        expect(editTiming(line, 1, 'startTime', 2).words[1].startTime).toBe(1.274);
        expect(editTiming(line, 1, 'endTime', NaN)).toBe(line);
    });

    it('preserves independent gaps and moves a whole phrase with nested timing', () => {
        const first = { ...line.words[0], endTime: 1.1 };
        const gapped = { ...line, words: [first, ...line.words.slice(1)] };
        expect(editTiming(gapped, 1, 'move', 1.2).words[0]).toEqual(first);
        const syllable = { ...first, ruby: [first] };
        const moved = editTiming({ ...gapped, words: [{ ...first, syllables: [syllable] }] }, -1, 'move', 5);
        expect(moved.words[0].syllables?.[0].ruby?.[0]).toMatchObject({ startTime: 5, endTime: 5.1 });
        expect(moved.endTime).toBe(5.5);
        expect(stamp(59.9999)).toBe('01:00.000');
    });
});
