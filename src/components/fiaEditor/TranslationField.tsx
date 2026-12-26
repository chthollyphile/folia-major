import React, { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { Line } from '../../types';
import { resolveLyricAlternateText } from '../../utils/lyrics/alternateText';
import { editTranslation } from './wordText';

// The preview and the whole-line form edit the same translation, including FIA alternate tracks.
export function TranslationField({ line, commit, inline = false }: {
    line: Line;
    commit: (line: Line) => void;
    inline?: boolean;
}) {
    const { t } = useTranslation();
    const [editing, setEditing] = useState(false);
    const text = resolveLyricAlternateText(line, 'translation') ?? '';
    if (inline && !editing) {
        return (
            <button className="mx-auto mt-2 block max-w-full whitespace-pre-wrap break-words rounded-xl px-3 py-1 text-base leading-relaxed text-[color:var(--st-t2)] opacity-80 hover:bg-[var(--st-fill)] hover:opacity-100 lg:text-lg"
                onClick={() => setEditing(true)} title={t('fia.translation')}>
                {text || t('fia.addTranslation')}
            </button>
        );
    }
    return (
        <input key={text} defaultValue={text} autoFocus={inline} aria-label={t('fia.translation')}
            className={`block w-full rounded-xl bg-[var(--st-fill)] px-3 py-2 text-base text-[color:var(--st-t1)] ${inline ? 'mt-2 text-center' : ''}`}
            onKeyDown={event => {
                if (event.nativeEvent.isComposing) return;
                if (event.key === 'Escape') {
                    event.stopPropagation();
                    event.currentTarget.value = text;
                }
                if (event.key === 'Enter' || event.key === 'Escape') event.currentTarget.blur();
            }}
            onBlur={event => {
                setEditing(false);
                const value = event.currentTarget.value.trim();
                if (value === text) return;
                commit(editTranslation(line, value));
            }} />
    );
}
