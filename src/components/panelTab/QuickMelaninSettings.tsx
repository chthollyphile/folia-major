import React, { useId, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import type { DualTheme, Line, Theme } from '../../types';
import { useThemeSettingsStore } from '../../stores/useThemeSettingsStore';
import { applyAiThemeDecorationPreference } from '../../utils/aiThemeDecorations';
import { Row, Toggle } from '../modal/settings/kit';
import { MelaninChromaRow, MelaninHighlightRow } from '../modal/settings/pages/ai/MelaninHighlightRow';
import { useLyricColors } from '../visualizer/useLyricColors';

// These are immediate display preferences shared with Settings, separate from the unsaved palette.
export const QuickMelaninSettings: React.FC<{ supplement: boolean; wordsOnly: boolean }> = ({ supplement, wordsOnly }) => {
    const { t } = useTranslation();
    const enabled = useThemeSettingsStore(state => state.aiThemeWordColorsEnabled);
    const toggleLabel = useId();
    const toggle = useThemeSettingsStore(state => state.handleToggleAiThemeWordColors);
    return (
        <div className="border-t border-[var(--st-line)] pt-4 [&_.st-row]:min-h-0 [&_.st-row]:gap-x-2 [&_.st-row>div:first-child]:basis-24 [&_.st-row]:px-0 [&_.st-row]:py-0 [&_.st-row]:before:hidden">
            <Row
                label={<span className="font-semibold">{t('options.settingsHeadingAiThemeDecorations')}</span>}
                note={<>
                    <p>{t('options.melaninQuickAbout')}</p>
                    <p className="mt-1">{t(wordsOnly ? 'options.melaninWordsHighlight' : 'options.melaninHighlightDesc')}</p>
                    {!wordsOnly && <p>{t(supplement ? 'options.melaninWordsChroma' : 'options.melaninChromaDesc')}</p>}
                </>}
            >
                <span id={toggleLabel} className="text-xs text-[color:var(--st-t2)]">{t('options.aiThemeWordColors')}</span>
                <Toggle checked={enabled} onChange={toggle} labelledBy={toggleLabel} />
            </Row>
            <p className="mt-2 text-xs leading-[18px] text-[color:var(--st-t2)]">
                {t(!enabled ? 'options.melaninHighlightDisabled' : supplement ? 'options.melaninFillHint' : wordsOnly ? 'options.melaninWordsHighlight' : 'options.melaninQuickHint')}
            </p>
            <div className="mt-4 grid gap-2">
                <MelaninHighlightRow />
                {!wordsOnly && <MelaninChromaRow />}
            </div>
        </div>
    );
};

type QuickSampleProps = {
    lines: Line[];
    title?: string;
    theme: Theme;
    pair: DualTheme;
    mode: 'light' | 'dark';
    supplement: boolean;
};

// A single real line shares the player's lyric analysis. Use the last committed background during a drag.
export const QuickLyricSample: React.FC<QuickSampleProps> = ({ lines, title, theme, pair, mode, supplement }) => {
    const enabled = useThemeSettingsStore(state => state.aiThemeWordColorsEnabled);
    const density = useThemeSettingsStore(state => state.melaninHighlightPercent);
    const chroma = useThemeSettingsStore(state => state.melaninChromaPercent);
    const visible = useMemo(() => applyAiThemeDecorationPreference(theme, enabled, false, density, chroma, pair, mode, supplement),
        [theme, enabled, density, chroma, pair, mode, supplement]);
    const colors = useLyricColors({ lines, songTitle: title, theme: visible });
    const line = useMemo(() => lines.find(row => row.fullText.trim().length >= 6)
        ?? lines.find(row => row.fullText.trim()) ?? lines[0], [lines]);
    const parts: React.ReactNode[] = [];
    let cursor = 0;
    for (const { startOffset, endOffset, color } of colors?.getRanges(line) ?? []) {
        parts.push(line.fullText.slice(cursor, startOffset));
        parts.push(<span key={startOffset} style={{ color }}>{line.fullText.slice(startOffset, endOffset)}</span>);
        cursor = endOffset;
    }
    return (
        <div className="relative mt-12 min-w-0">
            <p className="line-clamp-2 break-words text-[22px] font-semibold leading-8 text-[color:var(--ts-fg)]">{parts}{line.fullText.slice(cursor)}</p>
            {line.translation && <p className="mt-1 truncate text-xs leading-[18px] text-[color:var(--ts-muted)]">{line.translation}</p>}
        </div>
    );
};
