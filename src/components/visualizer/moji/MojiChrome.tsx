import React from 'react';
import { Bug, ChevronDown, ChevronRight, Files, FolderOpen, GitBranch, Search, Settings } from 'lucide-react';
import { MOJI_SURFACE, MOJI_SYNTAX } from './mojiPalette';
import {
    buildMojiTreeRows,
    mojiTreeColumnCenter,
    mojiTreeRowInset,
    type MojiTreeRow,
} from './mojiTree';

// src/components/visualizer/moji/MojiChrome.tsx
// The window around the code, drawn as an editor draws it: the titlebar with its traffic lights and
// the file's pill, the activity bar with the change count, the explorer tree, the tab strip, the
// breadcrumbs, the integrated terminal, the status bar and the hardware chin of the panel. No name,
// handle or mark sits anywhere in it - only the song's own file.

export type MojiTranslate = (key: string, options?: Record<string, unknown>) => string;

const ACTIVITY_ICONS = [Files, Search, GitBranch, Bug];
/** The file-type tag an editor puts on a TypeScript file. */
const FILE_TYPE = 'TS';
/** The mark a changed file carries in the explorer. */
const CHANGED_MARK = 'M';

const TAB_BADGE = { background: '#3178C6', color: '#FFFFFF' };
const SECOND_TAB_BADGE = { background: '#9D174D', color: '#FCE7F3' };
const FOLDER_TINT = '#7C8CA0';

/** The whole titlebar: the traffic lights and the file the window has open. */
export const MojiTitleBar: React.FC<{ fileName: string }> = ({ fileName }) => (
    <div className="moji-titlebar">
        <span className="moji-dots">
            <span className="moji-dot" style={{ background: MOJI_SURFACE.danger }} />
            <span className="moji-dot" style={{ background: MOJI_SURFACE.warn }} />
            <span className="moji-dot" style={{ background: MOJI_SURFACE.ok }} />
        </span>
        <span className="moji-titlebar-pill">{fileName}</span>
    </div>
);

/** The left rail: the views, the active one marked, the change count, the settings at its foot. */
export const MojiActivityBar: React.FC<{ gitCount: number }> = ({ gitCount }) => (
    <div className="moji-activity">
        <span className="moji-activity-mark" />
        {ACTIVITY_ICONS.map((Icon, index) => (
            <span key={index} className={index === 0 ? 'moji-activity-icon moji-activity-icon-active' : 'moji-activity-icon'}>
                <Icon />
                {index === 2 && (
                    <span className="moji-git-badge" style={{ background: gitCount > 1 ? '#D29922' : '#3178C6' }}>
                        {gitCount}
                    </span>
                )}
            </span>
        ))}
        <span className="moji-activity-icon moji-activity-icon-foot">
            <Settings />
        </span>
    </div>
);

/** One row of the tree: its rails, its elbow, the twisty, the file's badge and its name. */
const MojiTreeRowView: React.FC<{ row: MojiTreeRow }> = ({ row }) => (
    <div
        className={row.active ? 'moji-file moji-file-active' : 'moji-file'}
        style={{ paddingLeft: mojiTreeRowInset(row.depth) }}
    >
        {row.rails.map((continues, level) => (
            continues
                ? <span key={level} className="moji-rail" style={{ left: mojiTreeColumnCenter(level) }} />
                : null
        ))}
        {row.depth > 0 && (
            <span
                className={row.continues ? 'moji-branch moji-branch-more' : 'moji-branch'}
                style={{ left: mojiTreeColumnCenter(row.depth - 1) }}
            />
        )}
        <span className="moji-twisty">
            {row.kind === 'folder' && (row.expanded ? <ChevronDown /> : <ChevronRight />)}
        </span>
        {row.kind === 'folder'
            ? <span className="moji-folder" style={{ color: FOLDER_TINT }}><FolderOpen /></span>
            : row.badge && <span className="moji-badge" style={row.badge}>{row.badge.text}</span>}
        <span className="moji-file-name">{row.name}</span>
        {row.changed && <span className="moji-git">{CHANGED_MARK}</span>}
    </div>
);

/** The workspace tree: the song's file open and marked as changed, the rest of the project around it. */
export const MojiExplorer: React.FC<{ fileName: string; t: MojiTranslate }> = ({ fileName, t }) => {
    const rows = React.useMemo(() => buildMojiTreeRows(fileName), [fileName]);
    return (
        <div className="moji-explorer">
            <div className="moji-explorer-title">{t('ui.mojiExplorer')}</div>
            <div className="moji-tree">
                {rows.map(row => <MojiTreeRowView key={row.key} row={row} />)}
            </div>
        </div>
    );
};

/** The open editors: the song's file, its unsaved dot, and one quieter tab beside it. */
export const MojiTabStrip: React.FC<{ fileName: string }> = ({ fileName }) => (
    <div className="moji-tabs">
        <div className="moji-tab moji-tab-active">
            <span className="moji-badge moji-badge-small" style={TAB_BADGE}>{FILE_TYPE}</span>
            <span>{fileName}</span>
            <span className="moji-tab-dot" style={{ background: MOJI_SURFACE.warn }} />
        </div>
        <div className="moji-tab">
            <span className="moji-badge moji-badge-small" style={SECOND_TAB_BADGE}>{FILE_TYPE}</span>
            <span>{'untitled.ts'}</span>
        </div>
    </div>
);

/** Where in the file the caret is, in the editor's own breadcrumb form. */
export const MojiBreadcrumbs: React.FC<{ fileName: string; fnName: string }> = ({ fileName, fnName }) => (
    <div className="moji-crumbs">
        <span style={{ color: MOJI_SYNTAX.property }}>{'src'}</span>
        <span className="moji-crumb-sep">{'›'}</span>
        <span>{fileName}</span>
        <span className="moji-crumb-sep">{'›'}</span>
        <span style={{ color: MOJI_SURFACE.danger }}>{'ƒ'}</span>
        <span style={{ color: MOJI_SURFACE.warn }}>{fnName}</span>
    </div>
);

export interface MojiTerminalLog {
    prefix: string;
    prefixColor: string;
    text: string;
    color: string;
}

/** The integrated terminal: its tabs and the log lines the run has written. */
export const MojiTerminalPanel: React.FC<{ logs: MojiTerminalLog[]; t: MojiTranslate }> = ({ logs, t }) => (
    <div className="moji-terminal">
        <div className="moji-terminal-tabs">
            <span>{t('ui.mojiProblems')}</span>
            <span>{t('ui.mojiOutput')}</span>
            <span className="moji-terminal-tab-active">{t('ui.mojiTerminal')}</span>
            <span>{t('ui.mojiDebugConsole')}</span>
        </div>
        <div className="moji-terminal-body">
            {logs.map((log, index) => (
                <div className="moji-terminal-log" key={index}>
                    <span style={{ color: log.prefixColor }}>{log.prefix}</span>
                    <span style={{ color: log.color }}>{log.text}</span>
                </div>
            ))}
        </div>
    </div>
);

/** The status bar: the branch, the counts, where the caret is, and the file's language. */
export const MojiStatusBar: React.FC<{ line: number; column: number; t: MojiTranslate }> = ({ line, column, t }) => (
    <div className="moji-status">
        <span className="moji-status-branch">{t('ui.mojiBranch')}</span>
        <span className="moji-status-item" style={{ color: MOJI_SURFACE.ok }}>{'⊗ 0'}</span>
        <span className="moji-status-item" style={{ color: MOJI_SURFACE.warn }}>{'⚠ 0'}</span>
        <span className="moji-status-right">
            <span>{t('ui.mojiStatusLine', { line, column })}</span>
            <span>{t('ui.mojiSpaces')}</span>
            <span>{t('ui.mojiEncoding')}</span>
            <span>{t('ui.mojiLanguage')}</span>
        </span>
    </div>
);

/** The panel's hardware chin: the power light and the engraving of the glass it is. */
export const MojiChin: React.FC = () => (
    <div className="moji-chin">
        <span className="moji-chin-text">{'240HZ · OLED'}</span>
        <span className="moji-chin-led" style={{ background: MOJI_SURFACE.led }} />
    </div>
);
