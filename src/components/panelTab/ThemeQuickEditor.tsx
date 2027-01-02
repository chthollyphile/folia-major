import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowUpRight, AudioLines, FileInput, RotateCcw } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useShallow } from 'zustand/react/shallow';
import type { DualTheme, SongResult, Theme } from '../../types';
import type { ThemeCacheSongKey } from '../../services/themeCache';
import { FALLBACK_AI_DUAL_THEME, sanitizeDualTheme } from '../../services/themeSanitizer';
import { BASE_DUAL_THEME } from '../../services/baseThemes';
import { useMelaninReplay } from '../../hooks/useMelaninReplay';
import { getPlaybackSongKey } from '../../utils/appPlaybackGuards';
import { openThemeParkWithDraft } from '../../stores/useSettingsModalStore';
import { usePlaybackStore } from '../../stores/usePlaybackStore';
import { useThemeSettingsStore } from '../../stores/useThemeSettingsStore';
import { applyAiThemeDecorationPreference, canFillAiLyrics, MELANIN_PROVIDER } from '../../utils/aiThemeDecorations';
import { useThemeQuickEditorStore, type ThemeQuickEditorKind } from '../../stores/useThemeQuickEditorStore';
import { QuickMelaninSettings, QuickLyricSample } from './QuickMelaninSettings';
import { Button, ColorPicker, CopyButton, Row } from '../modal/settings/kit';
import { ThemeColorWells, ThemeModeSwitch } from '../modal/theme-park/ThemeColorParts';
import ThemeNameField from '../modal/theme-park/ThemeNameField';
import { SAMPLE_COLOR_MOTION_CLASS, themeSampleVars } from '../modal/theme-park/ThemeSample';
import { AiThemeJsonBox, buildAiThemePrompt, useAiThemeImport, type AiThemePromptSource } from '../modal/theme-park/aiThemeTransfer';
import { COLOR_FIELDS, isThemeNameValid, type EditableColorKey, type EditableMode } from '../modal/theme-park/themeParkDraft';
import { useThemeRecommendedColors } from '../modal/theme-park/useThemeRecommendedColors';
import { Sheet, SheetButton } from '../shared/Sheet';
import { useColorPreviewThrottle } from '../shared/useColorPreviewThrottle';
import { VIS_PLAYGROUND_PREVIEW_LINES } from '../visualizer/PreviewPlaceholder';

// src/components/panelTab/ThemeQuickEditor.tsx
// The quick theme editor, opened from the control panel's theme row: a dialog with a sample strip,
// the light and dark sides, the four colours and one picker, and the name of the side being edited.
// It is the colour tab of Theme Park made small, built from the same parts. For an AI theme it can
// also take a theme as JSON: that step comes in inside the same dialog.

/** The line the sample strip shows: the lyric sample's line in Latin letters, with its translation. */
const SAMPLE_LINE = VIS_PLAYGROUND_PREVIEW_LINES[1];
const SAMPLE_ACCENT_INDEX = 2;

/** The record label shows the accent even when none of the preview words uses it. */
const ThemeQuickSample: React.FC<React.PropsWithChildren<{ theme: Theme; title: string }>> = ({ theme, title, children }) => (
    <div
        aria-hidden
        className={`${SAMPLE_COLOR_MOTION_CLASS} relative flex min-h-[190px] flex-1 flex-col justify-between overflow-hidden rounded-2xl bg-[var(--ts-bg)] p-5 shadow-[inset_0_0_0_1px_var(--st-line)]`}
        style={themeSampleVars(theme)}
    >
        <div className="pointer-events-none absolute inset-0 bg-[radial-gradient(ellipse_at_90%_5%,var(--ts-accent),transparent_68%)] opacity-35" />
        <div
            className="pointer-events-none absolute -right-10 -top-20 grid size-56 place-items-center rounded-full shadow-[-8px_10px_36px_#0003] [mask-image:linear-gradient(175deg,#000_55%,transparent_99%)]"
            style={{ background: 'repeating-radial-gradient(circle,#fff1 0 0.7px,transparent 1px 3px),conic-gradient(from 25deg,#101017,#41414b 18%,#101017 25%,#22222a 48%,#56565e 64%,#101017 76%,#101017)' }}
        >
            <div className="grid size-[74px] place-items-center rounded-full bg-[var(--ts-accent)] shadow-[0_0_0_5px_#0005]">
                <span className="grid size-14 place-items-center rounded-full border border-[color:var(--ts-on-accent)]/30">
                    <span className="size-2.5 rounded-full bg-[var(--ts-bg)] shadow-inner" />
                </span>
            </div>
        </div>
        <div className="relative flex max-w-[52%] items-center gap-2 text-xs font-medium text-[color:var(--ts-fg)]">
            <AudioLines size={16} className="shrink-0 text-[color:var(--ts-accent)]" />
            <span className="truncate">{title}</span>
        </div>
        {children ?? (
            <div className="relative mt-12">
                <p className="line-clamp-2 text-xl font-semibold leading-7 text-[color:var(--ts-fg)]">
                    {SAMPLE_LINE.words?.map((word, index) => (
                        <span key={index} className={index === SAMPLE_ACCENT_INDEX ? 'text-[color:var(--ts-accent)]' : undefined}>
                            {word.text}{' '}
                        </span>
                    ))}
                </p>
                <p className="mt-1 truncate text-xs leading-[18px] text-[color:var(--ts-muted)]">{SAMPLE_LINE.translation}</p>
            </div>
        )}
    </div>
);

type ThemeQuickEditorProps = {
    isOpen: boolean;
    kind: ThemeQuickEditorKind;
    initialTheme: DualTheme;
    coverUrl: string | null;
    isDaylight: boolean;
    promptSource: AiThemePromptSource;
    playbackKey: string | null;
    onClose: () => void;
    onSave: (theme: DualTheme) => void;
};

const ThemeQuickEditor: React.FC<ThemeQuickEditorProps> = ({
    isOpen,
    kind,
    initialTheme,
    coverUrl,
    isDaylight,
    promptSource,
    playbackKey,
    onClose,
    onSave,
}) => {
    const { t } = useTranslation();
    const normalizedInitialTheme = useMemo(() => sanitizeDualTheme(initialTheme), [initialTheme]);
    const [draftTheme, setDraftTheme] = useState<DualTheme>(() => normalizedInitialTheme);
    const [mode, setMode] = useState<EditableMode>(() => (isDaylight ? 'light' : 'dark'));
    const [activeKey, setActiveKey] = useState<EditableColorKey>('accentColor');
    const [themeNames, setThemeNames] = useState(() => ({
        light: normalizedInitialTheme.light.name || '',
        dark: normalizedInitialTheme.dark.name || '',
    }));
    const [touched, setTouched] = useState(false);
    const [draftSongKey, setDraftSongKey] = useState(playbackKey);
    const wrongSong = kind === 'ai' && draftSongKey !== playbackKey;
    const [view, setView] = useState<'main' | 'import'>('main');
    // Whether the view has changed since the dialog opened: the first view is there with the dialog,
    // a later one comes in.
    const viewChangedRef = useRef(false);

    useEffect(() => {
        if (touched || view === 'import') return;
        setDraftSongKey(playbackKey);
        setDraftTheme(normalizedInitialTheme);
        setThemeNames({
            light: normalizedInitialTheme.light.name || '',
            dark: normalizedInitialTheme.dark.name || '',
        });
        setMode(isDaylight ? 'light' : 'dark');
        setActiveKey('accentColor');
    }, [isDaylight, normalizedInitialTheme, playbackKey, touched, view]);

    // 组件内调色板产生的必定是合法 Hex，直接跳过 sanitizeDualTheme 以节约性能
    const [dragColor, setDragColor] = useState<string | null>(null);
    const chroma = useThemeSettingsStore(state => state.melaninChromaPercent);
    const displayPair = useMelaninReplay(draftTheme, chroma, isOpen && !wrongSong && view === 'main');
    const activeTheme = useMemo(() => dragColor ? { ...displayPair[mode], [activeKey]: dragColor } : displayPair[mode],
        [displayPair, mode, activeKey, dragColor]);
    const melanin = activeTheme.provider === MELANIN_PROVIDER;
    const supplement = kind === 'ai' && canFillAiLyrics(activeTheme);
    const showMelanin = melanin || supplement;
    const lines = usePlaybackStore(state => isOpen && showMelanin && !wrongSong && view === 'main' ? state.lyrics?.lines : undefined);
    const sample = useMemo(() => applyAiThemeDecorationPreference(activeTheme, false, false, 0, chroma, draftTheme, mode), [activeTheme, chroma, draftTheme, mode]);
    const recommendedColors = useThemeRecommendedColors(normalizedInitialTheme, coverUrl);

    const writeColor = (color: string) => {
        setTouched(true);
        setDraftTheme(previous => ({
            ...previous,
            [mode]: {
                ...previous[mode],
                [activeKey]: color,
            },
        }));
    };
    // Preview pointer motion locally. Only a committed background colour requests a new contrast pass.
    const { previewColor, flushColor } = useColorPreviewThrottle(setDragColor);
    const chooseColor = (color: string) => {
        flushColor();
        setDragColor(null);
        writeColor(color);
    };

    // Returns a safe, named dual theme for saving or copying.
    const buildFinalTheme = () => sanitizeDualTheme({
        ...draftTheme,
        light: { ...draftTheme.light, name: themeNames.light.trim() },
        dark: { ...draftTheme.dark, name: themeNames.dark.trim() },
    }, normalizedInitialTheme);

    const isNameValid = isThemeNameValid(themeNames.light) && isThemeNameValid(themeNames.dark);

    const continueInPark = () => {
        onClose();
        openThemeParkWithDraft({
            target: kind, mode, activeKey, songKey: draftSongKey,
            theme: {
                ...draftTheme,
                light: { ...draftTheme.light, name: themeNames.light },
                dark: { ...draftTheme.dark, name: themeNames.dark },
            },
        });
    };

    const handleSave = () => {
        if (!isNameValid) return;
        onSave(buildFinalTheme());
    };

    // An imported theme is saved as it is read, as before.
    const importer = useAiThemeImport(normalizedInitialTheme, onSave);

    const showView = (next: 'main' | 'import') => {
        viewChangedRef.current = true;
        setView(next);
    };

    const handleReset = () => {
        setTouched(kind === 'custom');
        if (kind === 'custom') {
            setDraftTheme(previous => ({
                ...previous,
                light: {
                    ...previous.light,
                    backgroundColor: BASE_DUAL_THEME.light.backgroundColor,
                    primaryColor: BASE_DUAL_THEME.light.primaryColor,
                    accentColor: BASE_DUAL_THEME.light.accentColor,
                    secondaryColor: BASE_DUAL_THEME.light.secondaryColor,
                },
                dark: {
                    ...previous.dark,
                    backgroundColor: BASE_DUAL_THEME.dark.backgroundColor,
                    primaryColor: BASE_DUAL_THEME.dark.primaryColor,
                    accentColor: BASE_DUAL_THEME.dark.accentColor,
                    secondaryColor: BASE_DUAL_THEME.dark.secondaryColor,
                },
            }));
            return;
        }
        setDraftTheme(normalizedInitialTheme);
        setThemeNames({
            light: normalizedInitialTheme.light.name || '',
            dark: normalizedInitialTheme.dark.name || '',
        });
    };

    // Both views lie in one place, so the dialog keeps its size; the one that is not shown is out of
    // sight and out of reach.
    const viewClass = (shown: boolean) => `col-start-1 row-start-1 min-w-0 ${shown ? (viewChangedRef.current ? 'st-page-in' : '') : 'invisible'}`;

    return (
        <Sheet
            isOpen={isOpen}
            onClose={onClose}
            size="side"
            title={view === 'import'
                ? t('options.manualImportAiTheme')
                : t(kind === 'custom' ? 'options.customThemeQuickEditTitle' : 'options.aiThemeQuickEditTitle')}
            headerActions={view === 'main' ? (
                <Button variant="quiet" icon={ArrowUpRight} onClick={continueInPark}>{t('options.openThemePark')}</Button>
            ) : undefined}
            footer={view === 'main' ? (
                <>
                    <div className="mr-auto flex flex-wrap gap-2">
                        {kind === 'ai' && (
                            <Button icon={FileInput} onClick={() => showView('import')}>{t('options.manualImportAiTheme')}</Button>
                        )}
                        <CopyButton text={() => JSON.stringify(buildFinalTheme(), null, 2)} disabled={!isNameValid}>
                            {t('options.copyThemeJson')}
                        </CopyButton>
                    </div>
                    <Button variant="quiet" icon={RotateCcw} tip={t('ui.resetToDefaultTheme')} onClick={handleReset} />
                    <SheetButton variant="primary" disabled={!isNameValid || wrongSong} onClick={handleSave}>
                        {t(kind === 'custom' ? 'options.customThemeQuickEditSave' : 'options.aiThemeQuickEditSave')}
                    </SheetButton>
                </>
            ) : (
                <>
                    <SheetButton
                        onClick={() => {
                            importer.clear();
                            showView('main');
                        }}
                    >
                        {t('ui.cancel')}
                    </SheetButton>
                    <SheetButton variant="primary" disabled={!importer.canApply || wrongSong} onClick={importer.apply}>
                        {t('ui.apply')}
                    </SheetButton>
                </>
            )}
        >
            {wrongSong && <Row notice={t('theme.draftSongChanged')} />}
            <div className="grid">
                <div inert={view !== 'main'} className={viewClass(view === 'main')}>
                    <div className="grid min-w-0 gap-4 pt-1 sm:grid-cols-[minmax(0,1fr)_minmax(0,1.05fr)] min-[760px]:gap-6">
                        <div className="flex min-w-0 flex-col gap-4">
                            <ThemeQuickSample theme={sample} title={(!wrongSong && promptSource.songTitle) || themeNames[mode]}>
                                {lines?.length ? (
                                    <QuickLyricSample lines={lines} title={promptSource.songTitle} theme={activeTheme} pair={draftTheme} mode={mode} supplement={supplement} />
                                ) : null}
                            </ThemeQuickSample>
                            <label className="flex items-center gap-4">
                                <span className="shrink-0 text-[13px] text-[color:var(--st-t2)]">{t('options.themeName')}</span>
                                <ThemeNameField
                                    value={themeNames[mode]}
                                    onChange={name => {
                                        setTouched(true);
                                        setThemeNames(previous => ({ ...previous, [mode]: name }));
                                    }}
                                />
                            </label>
                            {showMelanin && <QuickMelaninSettings supplement={supplement} wordsOnly={draftTheme.extensions?.melanin?.selection?.[mode] === 'words'} />}
                        </div>
                        <div className="flex min-w-0 flex-col gap-4 sm:border-l sm:border-[var(--st-line)] sm:pl-4 min-[760px]:pl-6">
                            <ThemeModeSwitch mode={mode} onChange={setMode} />
                            <ThemeColorWells theme={sample} activeKey={activeKey} onChange={setActiveKey} />
                            <ColorPicker
                                label={t((COLOR_FIELDS.find(field => field.key === activeKey) ?? COLOR_FIELDS[0]).labelKey)}
                                value={sample[activeKey]}
                                swatches={recommendedColors}
                                swatchesLabel={t('options.aiThemeQuickEditRecommendedColors')}
                                onDrag={previewColor}
                                onChange={chooseColor}
                                areaHeight={154}
                            />
                        </div>
                    </div>
                </div>

                {kind === 'ai' && (
                    <div inert={view !== 'import'} className={`${viewClass(view === 'import')} flex flex-col`}>
                        <div className="flex items-center justify-between gap-3">
                            <h3 className="text-sm leading-5">{t('aiHelp.copyPromptTitle')}</h3>
                            <CopyButton text={() => buildAiThemePrompt(promptSource)}>{t('aiHelp.copyPrompt')}</CopyButton>
                        </div>
                        <h3 className="mb-3 mt-5 text-sm leading-5">{t('aiHelp.importJsonTitle')}</h3>
                        <AiThemeJsonBox importer={importer} className="min-h-[132px] flex-1" />
                    </div>
                )}
            </div>
        </Sheet>
    );
};

type ThemeQuickEditorHostProps = {
    onSaveAiTheme: (theme: DualTheme, song: SongResult | null, songKey: ThemeCacheSongKey | null) => void;
    onSaveCustomTheme: (theme: DualTheme) => void;
};

const ThemeQuickEditorHost: React.FC<ThemeQuickEditorHostProps> = ({ onSaveAiTheme, onSaveCustomTheme }) => {
    const { isOpen, editorKind, aiTheme, customTheme, coverUrl, isDaylight, song, songKey, closeEditor, promptSourceText, isPureMusic, songTitle } = useThemeQuickEditorStore(useShallow(state => ({
        isOpen: state.isOpen,
        editorKind: state.editorKind,
        aiTheme: state.aiTheme,
        customTheme: state.customTheme,
        coverUrl: state.coverUrl,
        isDaylight: state.isDaylight,
        song: state.song,
        songKey: state.songKey,
        promptSourceText: state.promptSourceText,
        isPureMusic: state.isPureMusic,
        songTitle: state.songTitle,
        closeEditor: state.closeEditor,
    })));
    const initialTheme = editorKind === 'custom' ? customTheme : (aiTheme ?? FALLBACK_AI_DUAL_THEME);
    const open = isOpen && editorKind && initialTheme ? { kind: editorKind, initialTheme } : null;

    // The dialog keeps what it shows while it leaves, and every opening starts a new editor: the
    // last opened editor is held here, under a key that counts the openings. It stays mounted while
    // closed, with the cover it had: a closed editor does not read the next songs' covers.
    const heldRef = useRef<{ kind: ThemeQuickEditorKind; initialTheme: DualTheme; coverUrl: typeof coverUrl } | null>(null);
    const openingsRef = useRef(0);
    const wasOpenRef = useRef(false);
    if (open) {
        if (!wasOpenRef.current) openingsRef.current += 1;
        heldRef.current = { ...open, coverUrl };
    }
    wasOpenRef.current = Boolean(open);
    const held = heldRef.current;
    if (!held) {
        return null;
    }

    return (
        <ThemeQuickEditor
            key={openingsRef.current}
            isOpen={Boolean(open)}
            kind={held.kind}
            initialTheme={held.initialTheme}
            coverUrl={held.coverUrl}
            isDaylight={isDaylight}
            playbackKey={song ? getPlaybackSongKey(song) : null}
            promptSource={{ promptSourceText, isPureMusic, songTitle }}
            onClose={closeEditor}
            onSave={(theme) => {
                if (held.kind === 'custom') {
                    onSaveCustomTheme(theme);
                } else {
                    const playing = usePlaybackStore.getState().currentSong;
                    if ((playing ? getPlaybackSongKey(playing) : null) !== (song ? getPlaybackSongKey(song) : null)) return;
                    onSaveAiTheme(theme, song, songKey);
                }
                closeEditor();
            }}
        />
    );
};

export default ThemeQuickEditorHost;
