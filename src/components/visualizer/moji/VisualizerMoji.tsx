import React, { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { VisualizerSharedProps } from '../definition';
import VisualizerShell from '../VisualizerShell';
import MojiCodeRow from './MojiCodeRow';
import MojiMinimap from './MojiMinimap';
import {
    MojiActivityBar,
    MojiBreadcrumbs,
    MojiChin,
    MojiExplorer,
    MojiStatusBar,
    MojiTabStrip,
    MojiTerminalPanel,
    MojiTitleBar,
    type MojiTerminalLog,
} from './MojiChrome';
import { activeRowAt, buildMojiProgram, mojiGuideLevels, mojiRowText, typedCountAt, type MojiProgram } from './mojiCode';
import { MOJI_MONO_STACK, MOJI_SURFACE } from './mojiPalette';
import type { MojiTuning } from './types';
import './Moji.css';

// src/components/visualizer/moji/VisualizerMoji.tsx
// Moji draws the song as a VS Code window: the lyric is a TypeScript file typed one character at a
// time on the song's own timing, the caret on the line being sung, the finished statements
// scrolling up under the tabs. The window is the reference's geometry - titlebar, activity bar,
// explorer, tabs, breadcrumbs, gutter, minimap, terminal and status bar on a black screen - and it
// holds still: only the typing moves. One frame loop reads the lyric clock and re-renders only when
// a character has actually landed.

const TERMINAL_LOGS = 3;

const monitorFontSize = (weight: number) => Math.min(26, Math.max(10, weight * 0.0158));

const VisualizerMoji: React.FC<VisualizerSharedProps & { mojiTuning: MojiTuning }> = ({
    currentTime,
    lines,
    theme,
    audioPower,
    audioBands,
    lyricsFontScale = 1,
    showText = true,
    songTitle,
    staticMode = false,
    paused,
    mojiTuning,
    ...sharedProps
}) => {
    const { t } = useTranslation();
    const program: MojiProgram = useMemo(
        () => buildMojiProgram(lines, { title: songTitle }),
        [lines, songTitle],
    );

    const [viewportHeight, setViewportHeight] = useState(() => (
        typeof window === 'undefined' ? 900 : window.innerHeight
    ));
    useEffect(() => {
        const onResize = () => setViewportHeight(window.innerHeight);
        window.addEventListener('resize', onResize);
        return () => window.removeEventListener('resize', onResize);
    }, []);

    const metrics = useMemo(() => {
        const scale = Math.min(1.7, Math.max(0.6, lyricsFontScale));
        const fontSize = Math.round(monitorFontSize(viewportHeight) * scale * 10) / 10;
        return { fontSize, lineHeight: Math.round(fontSize * 1.95 * 10) / 10 };
    }, [viewportHeight, lyricsFontScale]);

    // Where the typing has got to: the row the caret is on and how much of it has landed.
    const [caret, setCaret] = useState<{ row: number; typed: number }>({ row: 0, typed: 0 });
    const total = program.rows.length;

    useEffect(() => {
        if (staticMode || total === 0) {
            setCaret({ row: 0, typed: program.rows[0]?.chars.length ?? 0 });
            return undefined;
        }
        let frame = 0;
        let shown = '';
        const step = () => {
            frame = requestAnimationFrame(step);
            const time = currentTime.get();
            const row = Math.min(Math.max(activeRowAt(program.rows, time), 0), total - 1);
            const typed = typedCountAt(program.rows[row]?.chars ?? [], time);
            const signature = `${row}:${typed}`;
            if (signature !== shown) {
                shown = signature;
                setCaret({ row, typed });
            }
        };
        frame = requestAnimationFrame(step);
        return () => cancelAnimationFrame(frame);
    }, [program, currentTime, staticMode, total]);

    const activeRow = Math.min(caret.row, Math.max(0, total - 1));
    // The editor brightens the rail of the level the caret is in; it changes when the sung line does.
    const activeGuide = useMemo(() => mojiGuideLevels(program.rows[activeRow]), [program, activeRow]);

    const typedByRow = useMemo(() => program.rows.map((row, index) => {
        if (index < activeRow) {
            return row.chars.length;
        }
        return index === activeRow ? caret.typed : 0;
    }), [program, activeRow, caret.typed]);

    const logs = useMemo<MojiTerminalLog[]>(() => {
        const command: MojiTerminalLog = {
            prefix: '$ ',
            prefixColor: MOJI_SURFACE.ok,
            text: `bun run ${program.fileName}`,
            color: MOJI_SURFACE.textDim,
        };
        const written = program.rows
            .slice(0, activeRow)
            .filter(row => row.lyricIndex >= 0 && row.closesStatement)
            .slice(-TERMINAL_LOGS)
            .map<MojiTerminalLog>(row => {
                const text = mojiRowText(row).trim().replace(/;$/, '');
                return {
                    prefix: '✓ ',
                    prefixColor: MOJI_SURFACE.ok,
                    text: text.length > 24 ? `${text.slice(0, 24)}…` : text,
                    color: MOJI_SURFACE.textDim,
                };
            });
        return [command, ...written];
    }, [program, activeRow]);

    const statusLine = activeRow + 1;
    const statusColumn = (program.rows[activeRow]?.indent ?? 0) + caret.typed + 1;
    const showChrome = mojiTuning.showChrome;

    const monitorStyle = {
        fontFamily: MOJI_MONO_STACK,
        fontSize: `${metrics.fontSize}px`,
        '--moji-line': `${metrics.lineHeight}px`,
    } as React.CSSProperties;

    return (
        <VisualizerShell
            theme={theme}
            audioPower={audioPower}
            audioBands={audioBands}
            sharedProps={{ ...sharedProps, paused, staticMode }}
            className="visualizer-moji"
        >
            <div className="moji-stage" aria-hidden>
                <div className="moji-monitor" style={monitorStyle}>
                    <div className="moji-screen">
                        {showChrome && <MojiTitleBar fileName={program.fileName} />}
                        <div className="moji-body">
                            {showChrome && <MojiActivityBar gitCount={Math.min(9, 1 + Math.floor(activeRow / 6))} />}
                            {showChrome && <MojiExplorer fileName={program.fileName} t={t} />}
                            <div className="moji-editor">
                                {showChrome && <MojiTabStrip fileName={program.fileName} />}
                                {showChrome && (
                                    <MojiBreadcrumbs fileName={program.fileName} fnName={program.fnName} />
                                )}
                                <div className="moji-pane">
                                    <div
                                        className="moji-rows"
                                        style={{ transform: `translateY(${-(activeRow * metrics.lineHeight + metrics.lineHeight / 2)}px)` }}
                                    >
                                        {showText && program.rows.map((row, index) => (
                                            <MojiCodeRow
                                                key={index}
                                                row={row}
                                                typed={typedByRow[index] ?? 0}
                                                active={index === activeRow}
                                                activeGuide={activeGuide}
                                            />
                                        ))}
                                    </div>
                                    {showChrome && mojiTuning.showMinimap && (
                                        <MojiMinimap rows={program.rows} typedByRow={typedByRow} activeRow={activeRow} />
                                    )}
                                </div>
                                {showChrome && mojiTuning.showTerminal && <MojiTerminalPanel logs={logs} t={t} />}
                            </div>
                        </div>
                        {showChrome && (
                            <MojiStatusBar line={statusLine} column={statusColumn} t={t} />
                        )}
                    </div>
                    <MojiChin />
                </div>
            </div>
        </VisualizerShell>
    );
};

export default VisualizerMoji;
