import React from 'react';
import { MOJI_INDENT_SIZE, mojiGuideLevels, type MojiRow } from './mojiCode';
import { MOJI_SYNTAX } from './mojiPalette';

// src/components/visualizer/moji/MojiCodeRow.tsx
// One row of the editor: the line number in the gutter, the indent guides, the characters that have
// landed in their syntax colours, the squiggle where the editor marks one, and the caret on the row
// being sung. The guides are the editor's own: one 1px rail at the left edge of every two-space
// level this row is indented by, and nothing at all on the unindented header and closing brace, so
// the rails step in and out with the code instead of banding every row the same. A row is memoised,
// so a keystroke on the active row never re-renders the finished ones above it.

interface MojiCodeRowProps {
    row: MojiRow;
    /** How many of the row's characters have landed. */
    typed: number;
    /** The row the caret is on. */
    active: boolean;
    /** The indent level the caret sits in, 1-based; that level's rail is drawn brighter, as the editor does. */
    activeGuide: number;
}

const MojiCodeRow = React.memo(function MojiCodeRow({ row, typed, active, activeGuide }: MojiCodeRowProps) {
    // VS Code counts a guide per indent level, not per column: an eight-space line has four of them.
    const guideLevels = mojiGuideLevels(row);
    const shown = row.chars.slice(0, Math.max(0, Math.min(typed, row.chars.length)));

    return (
        <div className={active ? 'moji-row moji-row-active' : 'moji-row'}>
            <span className={active ? 'moji-gutter moji-gutter-active' : 'moji-gutter'}>
                {active ? <span className="moji-fold">{'⌄'}</span> : null}
                {String(row.number).padStart(2, '0')}
            </span>
            <span className="moji-indent" style={{ width: `${row.indent}ch` }}>
                {Array.from({ length: guideLevels }, (_unused, level) => (
                    <span
                        key={level}
                        className={level + 1 === activeGuide ? 'moji-guide moji-guide-active' : 'moji-guide'}
                        style={{ left: `${level * MOJI_INDENT_SIZE}ch` }}
                    />
                ))}
            </span>
            <span className="moji-code">
                {shown.map((char, index) => (
                    <span
                        key={index}
                        className={[
                            'moji-char',
                            active ? 'moji-char-landing' : '',
                            char.flagged ? 'moji-char-flagged' : '',
                        ].filter(Boolean).join(' ')}
                        style={{ color: MOJI_SYNTAX[char.kind] }}
                    >
                        {char.char === ' ' ? '\u00A0' : char.char}
                    </span>
                ))}
                {active && <span className="moji-caret" />}
            </span>
        </div>
    );
});

export default MojiCodeRow;
