import type { Line } from '../../types';
import { retimeLine } from './retimeLine';
import type { LyricStaffDecision } from './types';
import type { StaffCreditBlock } from './staffCredits';
import { TAIL_MARGIN_SECONDS } from './staffCreditsDecision';

// src/utils/lyrics/staffCreditsRewrite.ts
// 判定落地成新的行数组：把署名摊开到整段前奏，或整块拿掉。

export const rebuildStaffLines = (
    lines: Line[],
    block: StaffCreditBlock,
    decision: LyricStaffDecision,
    minDwell: number
): Line[] => {
    const memberIndexes = new Set(block.memberIndexes);
    // 摊开的是署名行加吸收行：吸收行进块之后就按块的一部分对待，和署名行平分整段前奏。
    const spreadIndexes = [...block.staffIndexes, ...block.absorbedIndexes].sort((a, b) => a - b);
    const spreadLines = spreadIndexes.map(index => lines[index]);
    const windowStart = lines[block.memberIndexes[0]].startTime;
    const firstLyric = block.firstLyricIndex === null ? null : lines[block.firstLyricIndex];
    const windowEnd = firstLyric ? firstLyric.startTime - TAIL_MARGIN_SECONDS : spreadLines[spreadLines.length - 1].endTime;

    // 重排时分隔符行不再保留：它们的作用是隔开原时间轴上的署名，摊开之后只会占位置。
    const replacement = decision.verdict === 'retime'
        ? spreadLines.map((line, index) => {
            const slot = Math.max((windowEnd - windowStart) / spreadLines.length, minDwell);
            const start = windowStart + index * slot;
            const end = windowStart + (index + 1) * slot;
            const scale = (end - start) / Math.max(line.endTime - line.startTime, 0.001);
            return retimeLine(line, start, end, time => start + (time - line.startTime) * scale);
        })
        : [];

    const next: Line[] = [];
    lines.forEach((line, index) => {
        if (!memberIndexes.has(index)) {
            next.push(line);
            return;
        }

        if (index === block.memberIndexes[0]) {
            next.push(...replacement);
        }
    });

    return next;
};
