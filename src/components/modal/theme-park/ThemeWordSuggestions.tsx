import React, { useState, useTransition } from 'react';
import { useTranslation } from 'react-i18next';
import { ScanText } from 'lucide-react';
import type { DualTheme } from '../../../types';
import type { ModelOutput } from '../../../services/localTheme/inference';
import { selectLocalWordColors } from '../../../services/localTheme/modelClient';
import { MELANIN_PROVIDER } from '../../../utils/aiThemeDecorations';
import { isPureMusicLyricText } from '../../../utils/lyrics/pureMusic';
import { Button, Group, Row, type SettingsGroupDef } from '../settings/kit';
import type { EditableMode } from './themeParkDraft';

// Nano previews stay separate from the draft until the listener chooses to replace its word colours.
type Suggestions = ModelOutput['nano'];
type Props = {
    text: string;
    theme: DualTheme;
    mode: EditableMode;
    onApply: (colors: Suggestions['wordColors']) => void;
};

const WORDS: SettingsGroupDef = { id: 'theme-park-malvi', titleKey: 'theme.nanoTitle' };

/** SDK ranges are half-open UTF-16 offsets in the exact input, including repeated words and whitespace. */
const highlightedText = (text: string, matches: Suggestions['occurrences'], mode: EditableMode) => {
    const parts: React.ReactNode[] = [];
    let cursor = 0;
    for (const match of [...matches].sort((a, b) => a.start - b.start)) {
        if (match.start < cursor) continue;
        const raw = match[mode];
        parts.push(text.slice(cursor, match.start));
        parts.push(
            <span key={match.start} className="font-semibold" style={{ color: raw }}>
                {text.slice(match.start, match.end)}
            </span>,
        );
        cursor = match.end;
    }
    parts.push(text.slice(cursor));
    return parts;
};

export const ThemeWordSuggestions: React.FC<Props> = ({ text, theme, mode, onApply }) => {
    const { t } = useTranslation();
    const [busy, start] = useTransition();
    const [preview, setPreview] = useState<{ text: string; result: Suggestions | null }>();
    const available = Boolean(text.trim()) && !isPureMusicLyricText(text);
    const result = preview?.text === text ? preview.result : undefined;
    const count = result?.wordColors.light.length ?? 0;
    const applied = result && (['light', 'dark'] as const).every(side => {
        if (theme[side].provider !== MELANIN_PROVIDER) return false;
        const current = theme[side].wordColors ?? [];
        return current.length === result.wordColors[side].length && current.every(({ word, color }, index) => {
            const candidate = result.wordColors[side][index];
            return candidate.word === word && candidate.color === color;
        });
    });

    const analyze = () => start(async () => {
        const answer = await selectLocalWordColors({
            text,
            light: theme.light.backgroundColor as `#${string}`,
            dark: theme.dark.backgroundColor as `#${string}`,
        }).catch(() => null);
        setPreview({ text, result: answer });
    });

    return (
        <Group
            def={WORDS}
            action={(
                <Button icon={ScanText} onClick={analyze} disabled={!available || busy}>
                    {t(busy ? 'theme.nanoReading' : 'theme.nanoPreview')}
                </Button>
            )}
        >
            {result && count > 0 ? (
                <>
                    <div
                        className="st-scroll max-h-44 overflow-y-auto whitespace-pre-wrap break-words rounded-lg px-4 py-3 text-sm leading-relaxed"
                        style={{ backgroundColor: theme[mode].backgroundColor, color: theme[mode].primaryColor }}
                    >
                        {highlightedText(text, result.occurrences, mode)}
                    </div>
                    <Row label={t('theme.nanoSummary', { terms: count, hits: result.occurrences.length })}>
                        <Button
                            variant="primary"
                            disabled={busy || Boolean(applied)}
                            onClick={() => onApply(result.wordColors)}
                        >
                            {t(applied ? 'theme.nanoApplied' : 'theme.nanoApply')}
                        </Button>
                    </Row>
                </>
            ) : (
                <Row notice={t(!available ? 'theme.nanoNoLyrics' : result === null ? 'theme.nanoFailed'
                    : result ? 'theme.nanoEmpty' : 'theme.nanoHint')} />
            )}
        </Group>
    );
};
