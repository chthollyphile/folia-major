import { describe, expect, it } from 'vitest';
import type { Line } from '@/types';
import { bitBarStep, bitSpectrumTarget, bitSweepHead, bitSweepState, resolveBitFocus } from '@/components/visualizer/bit/bitLyricFocus';
import { normalizeBitTuning } from '@/components/visualizer/bit/tuning';
import { DEFAULT_BIT_TUNING, pickBitTransition, resolveBitEffect } from '@/components/visualizer/bit/types';
import { createBitCity, stepBitCity } from '@/components/visualizer/bit/bitCity';
import {
    buildBitPlaceholder,
    formatBitAddress,
    formatBitClock,
    formatBitProgress,
} from '@/components/visualizer/bit/bitTerminalText';

// test/unit/visualizer/bit/bitTerminal.test.ts
// 比特终端的文本格式和码城的确定性。原型里时间偶尔是负数，进度条 repeat 负数直接把循环抛停了，这里钉住夹取。

describe('比特终端文本', () => {
    it('进度条在越界和非数时也画得出来', () => {
        expect(formatBitProgress(0.5)).toBe('[████████░░░░░░░░] 50%');
        expect(formatBitProgress(-0.3)).toBe('[░░░░░░░░░░░░░░░░] 00%');
        expect(formatBitProgress(1.7)).toBe('[████████████████] 100%');
        expect(formatBitProgress(Number.NaN)).toBe('[░░░░░░░░░░░░░░░░] 00%');
    });

    it('时钟把负数当 0', () => {
        expect(formatBitClock(65.1)).toBe('01:05.1');
        expect(formatBitClock(-3)).toBe('00:00.0');
        expect(formatBitClock(75.46)).toBe('01:15.4');
    });

    it('地址从 0x0A0 起每行加 16', () => {
        expect(formatBitAddress(0)).toBe('0xA0');
        expect(formatBitAddress(2)).toBe('0xC0');
    });

    it('加密占位按字素计、保留空格、最多 24 个', () => {
        const masked = buildBitPlaceholder('穿过 黑墙')(0);
        expect(Array.from(masked)).toHaveLength(5);
        expect(masked[2]).toBe(' ');
        expect(Array.from(buildBitPlaceholder('x'.repeat(40))(0))).toHaveLength(24);
    });
});

describe('码城', () => {
    it('同一个种子建出同一座城，推进也一样', () => {
        const a = createBitCity('song-1');
        const b = createBitCity('song-1');
        for (let i = 0; i < 120; i += 1) {
            stepBitCity(a, 1 / 30, i / 30, true);
            stepBitCity(b, 1 / 30, i / 30, true);
        }
        expect(a.buildings).toEqual(b.buildings);
        expect(createBitCity('song-2').buildings[0]).not.toEqual(createBitCity('song-1').buildings[0]);
    });

    it('不走的时候楼不动', () => {
        const city = createBitCity('still');
        const before = city.buildings.map(b => b.u);
        stepBitCity(city, 0.1, 1, false);
        expect(city.buildings.map(b => b.u)).toEqual(before);
    });
});

describe('比特的当前行', () => {
    const line = (startTime: number, endTime: number, fullText: string) => ({ startTime, endTime, fullText, words: [] }) as unknown as Line;
    const lines = [line(0, 3, 'a'), line(4, 7, 'b'), line(20, 23, 'c')];

    it('两句之间的短空隙留着上一句，长间奏才没有当前行', () => {
        expect(resolveBitFocus(lines, 0, 1)).toEqual({ line: lines[0], anchor: 0 });
        // 3–4 秒的空隙：留着 a
        expect(resolveBitFocus(lines, -1, 3.5)).toEqual({ line: lines[0], anchor: 0 });
        // 7–20 秒的间奏：没有当前行，以 c 为锚
        expect(resolveBitFocus(lines, -1, 10)).toEqual({ line: null, anchor: 2 });
    });

    it('扫描动效：正在唱的是 head，电子束前一个是拖尾，唱完全是 sung', () => {
        const timeline = [0, 1, 2, 3].map(i => ({ char: String(i), startTime: i, endTime: i + 1 }));
        const states = (time: number, trail: boolean) => timeline.map((_, i) => bitSweepState(bitSweepHead(timeline, time), i, trail));
        expect(states(2.5, true)).toEqual(['sung', 'trail', 'head', 'unsung']);
        expect(states(2.5, false)).toEqual(['sung', 'sung', 'head', 'unsung']);
        expect(states(-1, true)).toEqual(['unsung', 'unsung', 'unsung', 'unsung']);
        expect(states(9, true)).toEqual(['sung', 'sung', 'sung', 'sung']);
    });

    it('频谱条按取样器的高低走：安静时留 6%，满了到 100%，低频在左高频在右', () => {
        expect(bitSpectrumTarget(0, () => 0)).toBe(6);
        expect(bitSpectrumTarget(15, () => 1)).toBe(100);
        const seen: number[] = [];
        bitSpectrumTarget(0, at => (seen.push(at), 0));
        bitSpectrumTarget(15, at => (seen.push(at), 0));
        expect(seen).toEqual([0, 1]);
        expect(bitSpectrumTarget(4, () => 0.5)).toBeGreaterThan(bitSpectrumTarget(4, () => 0.2));
    });

    it('频谱条往上快、往下慢', () => {
        const rise = bitBarStep(10, 90) - 10;
        const fall = 90 - bitBarStep(90, 10);
        expect(rise).toBeGreaterThan(fall);
        expect(bitBarStep(40, 40)).toBe(40);
    });
});

describe('比特的 tuning', () => {
    it('逐字扫描版式把乱码解码和打字机画成反白扫描，存着的选择不改', () => {
        expect(resolveBitEffect('karaoke', 'scramble')).toBe('inverse');
        expect(resolveBitEffect('karaoke', 'type')).toBe('inverse');
        expect(resolveBitEffect('karaoke', 'beam')).toBe('beam');
        expect(resolveBitEffect('terminal', 'type')).toBe('type');
        expect(normalizeBitTuning({ layout: 'karaoke', effect: 'type' }).effect).toBe('type');
    });

    it('读不认识的选项和越界的数时退回默认、夹进范围', () => {
        const read = normalizeBitTuning({ layout: 'grid', phosphor: 'violet', speed: 9, mask: -1, skaters: 'no' });
        expect(read).toEqual({ ...DEFAULT_BIT_TUNING, speed: 2.5, mask: 0 });
        expect(normalizeBitTuning({ layout: 'hud' })).toEqual({ ...DEFAULT_BIT_TUNING, layout: 'hud' });
        expect(normalizeBitTuning(null)).toEqual(DEFAULT_BIT_TUNING);
    });

    it('换句动画只留认识的、按固定顺序，一种都没有时用默认', () => {
        expect(normalizeBitTuning({ transitions: ['cut', 'wipe', 'scroll', 'cut'] }).transitions).toEqual(['scroll', 'cut']);
        expect(normalizeBitTuning({ transitions: [] }).transitions).toEqual(DEFAULT_BIT_TUNING.transitions);
        expect(normalizeBitTuning({ transitions: 'scroll' }).transitions).toEqual(DEFAULT_BIT_TUNING.transitions);
    });
});

describe('换句动画', () => {
    it('从勾选的里挑，勾了几种时不和上一句重复', () => {
        expect(pickBitTransition(['glitch'], 'glitch')).toBe('glitch');
        for (const r of [0, 0.5, 0.999]) {
            const picked = pickBitTransition(['scroll', 'glitch', 'flicker'], 'glitch', () => r);
            expect(['scroll', 'flicker']).toContain(picked);
        }
        expect(pickBitTransition(['scroll', 'flicker'], null, () => 0.999)).toBe('flicker');
        expect(pickBitTransition([], null)).toBe('cut');
    });
});
