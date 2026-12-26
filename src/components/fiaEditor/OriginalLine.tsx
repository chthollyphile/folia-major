import React, { useLayoutEffect, useState } from 'react';
import type { MotionValue } from 'framer-motion';
import type { Line } from '../../types';
import { TranslationField } from './TranslationField';
import { useTranslation } from 'react-i18next';
import { editWordText, wordRanges } from './wordText';

// Preserve the source's exact spacing and punctuation even when timing tokens omit them.
export function OriginalLine({ line, word, select, clock, commit }: {
    line: Line;
    word: number;
    select: (index: number) => void;
    clock: MotionValue<number>;
    commit: (line: Line, index?: number) => void;
}) {
    const { t } = useTranslation();
    const [highlight, setHighlight] = useState(-1);
    useLayoutEffect(() => {
        let previous: number | undefined;
        const sync = (time: number) => {
            const index = line.words.findIndex(item => item.startTime <= time && time < item.endTime);
            if (previous === index) return;
            previous = index;
            setHighlight(index);
        };
        sync(clock.get());
        return clock.on('change', sync);
    }, [clock, line]);
    let offset = 0;
    const ranges = wordRanges(line);
    const selected = ranges[word];
    const parts = ranges.map((range, index) => {
        if (!range) return null;
        const { text, start } = range;
        const gap = line.fullText.slice(offset, start);
        offset = start + text.length;
        return (
            <React.Fragment key={index}>
                {gap}
                <button onClick={() => select(index)} aria-pressed={word === index} aria-current={highlight === index ? 'time' : undefined}
                    className="rounded-md transition-colors hover:bg-[var(--st-fill)] aria-[current=time]:bg-[var(--st-fill2)] aria-pressed:bg-[var(--st-accent)] aria-pressed:text-[color:var(--st-on-accent)]">
                    {text}
                </button>
            </React.Fragment>
        );
    });
    return (
        <div className="w-full px-1 py-1 text-center">
            <div className="st-scroll max-h-32 overflow-y-auto whitespace-pre-wrap break-words text-2xl font-semibold leading-relaxed lg:text-3xl">
                {parts}{line.fullText.slice(offset)}
            </div>
            <TranslationField line={line} commit={commit} inline />
            {selected && (
                <label className="mt-3 inline-flex max-w-full items-center gap-3 rounded-full bg-[var(--st-fill)] px-4 py-2 text-xs text-[color:var(--st-t2)] focus-within:ring-1 focus-within:ring-[var(--st-accent)]">
                    {t('fia.wordText')}
                    <input key={`${word}:${selected.text}`} defaultValue={selected.text}
                        className="min-w-0 max-w-44 bg-transparent text-center text-base font-medium text-[color:var(--st-t1)] outline-none"
                        onFocus={event => event.currentTarget.select()}
                        onKeyDown={event => {
                            if (event.nativeEvent.isComposing) return;
                            if (event.key === 'Escape') {
                                event.stopPropagation();
                                event.currentTarget.value = selected.text;
                            }
                            if (event.key === 'Enter' || event.key === 'Escape') event.currentTarget.blur();
                        }}
                        onBlur={event => {
                            const next = editWordText(line, word, event.currentTarget.value);
                            event.currentTarget.value = next.words[word].text.trim();
                            commit(next, word);
                        }} />
                </label>
            )}
        </div>
    );
}
