import type { Line } from '../../../types';
import type { GraphemeTiming } from '../../../utils/lyrics/graphemeTiming';
import { getUpcomingLine } from '../runtime';

// src/components/visualizer/bit/bitLyricFocus.ts
// 比特四种版式共用的纯逻辑：屏上「当前行」是哪一句、扫描类动效里每个字唱到了哪、HUD 频谱条按真实频谱的高度。
// 不碰 DOM，单测直接测。

/** 两句之间的空隙短于这个（秒）时，空隙里继续显示上一句。 */
export const BIT_GAP_HOLD_SECONDS = 4;

export interface BitFocus {
    /** 当前行；长间奏里没有。 */
    line: Line | null;
    /** 当前行的下标；没有当前行时是下一句的下标（没有下一句就是 lines.length）。 */
    anchor: number;
}

/** 按下标取行；越界（含 -1）是 null。 */
export const bitLineAt = (lines: Line[], index: number): Line | null => (index >= 0 && index < lines.length ? lines[index] : null);

/**
 * 屏上的当前行。两句之间的短空隙（currentLineIndex 为 -1）里留着上一句，不闪成空提示符再闪回来；
 * 长间奏才没有当前行，以下一句为锚。
 */
export const resolveBitFocus = (lines: Line[], currentLineIndex: number, time: number): BitFocus => {
    const current = bitLineAt(lines, currentLineIndex);
    if (current) return { line: current, anchor: currentLineIndex };
    const upcoming = getUpcomingLine(lines, currentLineIndex, time);
    const anchor = upcoming ? lines.indexOf(upcoming) : lines.length;
    const previous = bitLineAt(lines, anchor - 1);
    if (previous && time >= previous.startTime && (!upcoming || upcoming.startTime - previous.endTime < BIT_GAP_HOLD_SECONDS)) {
        return { line: previous, anchor: anchor - 1 };
    }
    return { line: null, anchor };
}

export type BitSweepState = 'unsung' | 'sung' | 'trail' | 'head';

/**
 * 扫描类动效（反白块扫描、电子束灼烧）里第 i 个字的状态：正在唱的字是 head，紧挨着它前面的是 trail
 * （只有电子束有拖尾，反白块里它就是 sung），更前面的 sung，后面的 unsung。整句唱完就全是 sung。
 */
export const bitSweepHead = (timeline: GraphemeTiming[], time: number) => {
    const last = timeline.at(-1);
    if (!last || time >= last.endTime) return null;
    let head = -1;
    for (let i = 0; i < timeline.length; i += 1) {
        if (timeline[i].startTime <= time) head = i;
    }
    return head;
};

export const bitSweepState = (head: number | null, index: number, withTrail: boolean): BitSweepState => {
    if (head === null) return 'sung';
    if (index > head) return 'unsung';
    if (index === head) return 'head';
    if (index === head - 1 && withTrail) return 'trail';
    return 'sung';
};

/** HUD 频谱条的个数。 */
export const BIT_SPECTRUM_BARS = 16;

/**
 * 第 i 根频谱条想到的高度（百分比）。sample 是播放器频谱的取样器（audioSpectrumProfile.ts，和莫奈底部频谱同一份），
 * 0 是最低频、1 是最高频。原始曲线低频压得比较狠、整体偏矮，这里抬 1.35 倍；底下留 6%，安静时条也看得见。
 */
export const bitSpectrumTarget = (index: number, sample: (normalizedIndex: number) => number) => {
    const level = sample(index / (BIT_SPECTRUM_BARS - 1)) * 1.35;
    return 6 + Math.max(0, Math.min(1, level)) * 94;
};

/** 条往上快、往下慢，像电平表：一下子顶上去，再一格格落。 */
export const bitBarStep = (shown: number, target: number) => shown + (target - shown) * (target > shown ? 0.7 : 0.28);
