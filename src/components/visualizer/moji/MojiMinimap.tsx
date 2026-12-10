import React, { useEffect, useRef } from 'react';
import type { MojiRow } from './mojiCode';
import { MOJI_SURFACE, MOJI_SYNTAX } from './mojiPalette';

// src/components/visualizer/moji/MojiMinimap.tsx
// The editor's minimap: the file as thin coloured blocks, drawn again each time a character lands,
// with the band that shows which rows the editor has on screen. It is a fixed-size canvas stretched
// by CSS, so it never needs measuring and never reflows the editor.

const WIDTH = 168;
const HEIGHT = 520;
const COLUMN = 3.4;
const BLOCK = 2.6;

interface MojiMinimapProps {
    rows: MojiRow[];
    /** How many characters of each row have landed. */
    typedByRow: readonly number[];
    activeRow: number;
}

const MojiMinimap: React.FC<MojiMinimapProps> = ({ rows, typedByRow, activeRow }) => {
    const canvasRef = useRef<HTMLCanvasElement>(null);

    useEffect(() => {
        const context = canvasRef.current?.getContext('2d');
        if (!context) {
            return;
        }
        context.clearRect(0, 0, WIDTH, HEIGHT);
        const step = Math.max(3, Math.min(11, HEIGHT / Math.max(1, rows.length)));
        const blockHeight = Math.max(2, Math.min(7, step - 1));

        rows.forEach((row, rowIndex) => {
            const typed = Math.min(typedByRow[rowIndex] ?? 0, row.chars.length);
            const y = 4 + rowIndex * step;
            for (let index = 0; index < typed; index += 1) {
                const char = row.chars[index];
                if (char.char === ' ') {
                    continue;
                }
                context.fillStyle = MOJI_SYNTAX[char.kind];
                context.globalAlpha = rowIndex === activeRow ? 0.8 : 0.36;
                context.fillRect(3 + (row.indent + index) * COLUMN, y, BLOCK, blockHeight);
            }
        });

        context.globalAlpha = 1;
        context.fillStyle = MOJI_SURFACE.minimapView;
        context.fillRect(0, Math.max(0, 4 + activeRow * step - 3), WIDTH, Math.max(26, step * 4));
    }, [rows, typedByRow, activeRow]);

    return <canvas ref={canvasRef} width={WIDTH} height={HEIGHT} className="moji-minimap" />;
};

export default MojiMinimap;
