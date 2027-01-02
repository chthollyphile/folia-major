import type { AudioBands, Line } from '../../../types';
import { buildLineGraphemeTimeline, type GraphemeTiming } from '../../../utils/lyrics/graphemeTiming';
import { createAudioSpectrumSampler } from '../audioSpectrumProfile';
import {
    BIT_SPECTRUM_BARS,
    bitBarStep,
    bitLineAt,
    bitSpectrumTarget,
    bitSweepHead,
    bitSweepState,
    resolveBitFocus,
} from './bitLyricFocus';
import {
    BIT_OS_SCREEN_TEXT,
    buildBitPlaceholder,
    bitScrambleChar,
    formatBitAddress,
    formatBitClock,
    formatBitProgress,
} from './bitTerminalText';
import { pickBitTransition, resolveBitEffect, type BitEffect, type BitLayout, type BitTransition } from './types';

// src/components/visualizer/bit/bitTerminal.ts
// 比特铺满全屏的半透明终端，四种屏内版式：
// - terminal 终端日志流：上面两行已唱过的日志、当前行、下面两行「加密」的预告，行首是内存地址；
// - hud 像素分舱：左边一大格放当前行（上一句、译文、下一句），右边一格真实频谱（和莫奈底部频谱同一份取样）、一格滚动日志；
// - karaoke CRT 逐字扫描：上一句、当前行（大）、译文、下面两句，只用扫描类动效；
// - dual 双轨黑客注释：上一句、当前、下一句三块，每块原文下面一条带标签的译文。
// 当前行的字有四种动效：乱码解码、反白块扫描、电子束灼烧、打字机，按每个字的时间（graphemeTiming）走。
// 由运行时的循环调用 update，直接改 DOM，不走 React state：换行、换版式时才重建，重建出来的歌词区（.bit-switch，
// HUD 只是左边那格）从 tuning 勾选的换句动画里随机挑一种进场，右边的频谱和日志框不动；
// 平时只改当前行每个字的状态、预告的乱码、频谱条的高度，而且值没变就不写——选择器拍小图时靠「DOM 不再变」判断样式停稳了。
// 乱码解码时没解码的字：真字留在原处但透明，乱码用伪元素盖在上面，整句宽度从一开始就定了，解码时不抖、不重新折行。

export interface BitTerminalElements {
    body: HTMLElement;
    clock: HTMLElement;
    progress: HTMLElement;
}

export interface BitTerminalInput {
    lines: Line[];
    currentLineIndex: number;
    time: number;
    duration: number;
    /** 帧计数：乱码字符按它跳动。 */
    tick: number;
    showText: boolean;
    showTranslation: boolean;
    layout: BitLayout;
    effect: BitEffect;
    /** 勾选的换句动画，每次重建随机挑一种；静态模式下一律直切。 */
    transitions: readonly BitTransition[];
    /** 场景在走（播放中、不是静态）：频谱条才跳。 */
    moving: boolean;
    /** 播放器的频段和原始频谱：HUD 频谱条读它。 */
    audioBands: AudioBands;
    /** 静态模式：频谱条定住，不往下落。 */
    staticMode: boolean;
}

interface ActiveText {
    timeline: GraphemeTiming[];
    cells: HTMLSpanElement[];
    /** 每个字现在写着的 class，没变就不写。 */
    classes: string[];
    effect: BitEffect;
}

/** STREAM_LOG 里当前行前后各列几行：要比最高的框能放下的多。 */
const BIT_LOG_REACH = 14;

const el = (tag: string, className: string, text?: string) => {
    const node = document.createElement(tag);
    node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
};

/** 空行也占一行高：不让版式在有没有上一句时跳。 */
const NBSP = ' ';

export class BitTerminal {
    private rowsKey = '';
    /** 上一次重建用的换句动画：随机挑时避开它。 */
    private lastTransition: BitTransition | null = null;
    private rowsLines: Line[] | null = null;
    private active: ActiveText | null = null;
    private placeholders: Array<{ node: HTMLElement; mask: (tick: number) => string; offset: number }> = [];
    private bars: HTMLElement[] = [];
    private barHeights: number[] = Array.from({ length: BIT_SPECTRUM_BARS }, () => 20);
    private barShown: number[] = [];
    private lastClock = '';
    private lastProgress = '';

    constructor(private readonly els: BitTerminalElements) {}

    /** 返回 true 表示还在收尾（暂停后频谱条还在往下落），调用方要接着推帧。 */
    update(input: BitTerminalInput): boolean {
        const { lines, time, tick } = input;
        const clock = formatBitClock(time);
        if (clock !== this.lastClock) {
            this.lastClock = clock;
            this.els.clock.textContent = clock;
        }
        const progress = formatBitProgress(input.duration > 0 ? time / input.duration : 0);
        if (progress !== this.lastProgress) {
            this.lastProgress = progress;
            this.els.progress.textContent = progress;
        }

        const focus = resolveBitFocus(lines, input.currentLineIndex, time);
        const effect = resolveBitEffect(input.layout, input.effect);
        const key = [
            input.layout,
            effect,
            focus.line ? 'a' : 'i',
            focus.anchor,
            lines.length,
            input.showText ? 1 : 0,
            input.showTranslation ? 1 : 0,
        ].join(':');
        if (key !== this.rowsKey || lines !== this.rowsLines) {
            this.rebuild(input, focus.line, focus.anchor, effect, key);
        }

        if (this.active) this.updateActive(this.active, time, tick);
        for (const row of this.placeholders) {
            const masked = row.mask(tick + row.offset);
            if (row.node.textContent !== masked) row.node.textContent = masked;
        }
        return this.bars.length > 0 ? this.updateBars(input) : false;
    }

    private updateActive(active: ActiveText, time: number, tick: number) {
        const { timeline, cells, classes, effect } = active;
        const head = effect === 'inverse' || effect === 'beam' ? bitSweepHead(timeline, time) : null;
        const setClass = (i: number, cls: string) => {
            if (classes[i] === cls) return;
            classes[i] = cls;
            cells[i].className = cls;
        };
        for (let i = 0; i < cells.length; i += 1) {
            const ch = timeline[i].char;
            const blank = ch.trim() === '';
            const started = timeline[i].startTime <= time;
            switch (effect) {
                case 'scramble': {
                    if (started || blank) {
                        setClass(i, '');
                        break;
                    }
                    setClass(i, 'bit-scramble');
                    const scrambled = bitScrambleChar(i * 13 + tick);
                    if (cells[i].dataset.s !== scrambled) cells[i].dataset.s = scrambled;
                    break;
                }
                case 'type':
                    setClass(i, started ? '' : 'bit-unsent');
                    break;
                case 'inverse':
                case 'beam':
                    setClass(i, `bit-k is-${bitSweepState(head, i, effect === 'beam')}`);
                    break;
            }
        }
    }

    /** 返回 true：没在走、条还没落到底。 */
    private updateBars(input: BitTerminalInput): boolean {
        if (input.staticMode) {
            this.barHeights.fill(6);
            this.paintBars();
            return false;
        }
        const sample = input.moving ? createAudioSpectrumSampler(input.audioBands) : null;
        for (let i = 0; i < this.barHeights.length; i += 1) {
            const v = this.barHeights[i];
            // 暂停时落到底就停，不跟着空闲时的「呼吸」频段动：DOM 静下来
            this.barHeights[i] = sample ? bitBarStep(v, bitSpectrumTarget(i, sample)) : Math.max(6, v * 0.85);
        }
        this.paintBars();
        return !sample && this.barHeights.some(height => height > 6);
    }

    private paintBars() {
        this.bars.forEach((bar, i) => {
            const h = Math.round(this.barHeights[i]);
            if (this.barShown[i] === h) return;
            this.barShown[i] = h;
            bar.style.height = `${h}%`;
        });
    }

    /** 当前行的正文：一字一格，动效按格改 class；乱码解码和打字机后面跟一个闪烁方块光标。 */
    private buildActiveText(container: HTMLElement, line: Line | null, effect: BitEffect) {
        if (line) {
            const timeline = buildLineGraphemeTimeline(line);
            const cells = timeline.map(item => {
                const cell = document.createElement('span');
                cell.textContent = item.char;
                return cell;
            });
            const wrap = effect === 'inverse' || effect === 'beam' ? el('span', `bit-fx-${effect}`) : container;
            wrap.append(...cells);
            if (wrap !== container) container.append(wrap);
            this.active = { timeline, cells, classes: cells.map(() => ''), effect };
        }
        if (!line || effect === 'scramble' || effect === 'type') container.append(el('span', 'bit-cursor'));
    }

    private translationOf(line: Line | null, input: BitTerminalInput) {
        return line?.translation && input.showTranslation ? line.translation : null;
    }

    private rebuild(input: BitTerminalInput, line: Line | null, anchor: number, effect: BitEffect, key: string) {
        const body = this.els.body;
        this.rowsKey = key;
        this.rowsLines = input.lines;
        this.active = null;
        this.placeholders = [];
        this.bars = [];
        this.barShown = [];
        body.replaceChildren();
        body.dataset.layout = input.layout;
        if (!input.showText) return;

        switch (input.layout) {
            case 'terminal':
                body.append(this.buildTerminal(input, line, anchor, effect));
                break;
            case 'hud':
                body.append(this.buildHud(input, line, anchor, effect));
                this.paintBars();
                break;
            case 'karaoke':
                body.append(this.buildKaraoke(input, line, anchor, effect));
                break;
            case 'dual':
                body.append(this.buildDual(input, line, anchor, effect));
                break;
        }

        // 歌词区每次都是新建的节点，挂上 class 动画就从头播，不用重启
        const transition = input.staticMode ? 'cut' : pickBitTransition(input.transitions, this.lastTransition);
        this.lastTransition = transition;
        if (transition !== 'cut') body.querySelector('.bit-switch')?.classList.add(`is-${transition}`);
    }

    private buildTerminal(input: BitTerminalInput, line: Line | null, anchor: number, effect: BitEffect) {
        const { lines } = input;
        const list = el('div', 'bit-rows bit-switch');
        const pushPast = (index: number, cls: string) => {
            const past = bitLineAt(lines, index);
            if (!past) return;
            const row = el('div', `bit-row ${cls}`);
            row.append(el('span', 'bit-prefix', `${formatBitAddress(index)} |`), el('div', 'bit-text', past.fullText));
            list.append(row);
        };
        pushPast(anchor - 2, 'is-past');
        pushPast(anchor - 1, 'is-past-near');

        const activeRow = el('div', 'bit-row is-active');
        const textWrap = el('div', 'bit-text');
        const main = el('div', 'bit-active-main');
        this.buildActiveText(main, line, effect);
        textWrap.append(main);
        const translation = this.translationOf(line, input);
        if (translation) textWrap.append(el('div', 'bit-sub', `// ${translation}`));
        activeRow.append(el('span', 'bit-prefix', line ? `${formatBitAddress(anchor)} >` : BIT_OS_SCREEN_TEXT.wait), textWrap);
        list.append(activeRow);

        // 下一句：乱码解码时也加密，别的动效直接写出来；再下一句总是加密
        const firstNext = line ? anchor + 1 : anchor;
        [0, 1].forEach(offset => {
            const index = firstNext + offset;
            const next = bitLineAt(lines, index);
            if (!next) return;
            const row = el('div', `bit-row is-upcoming${offset === 1 ? ' is-far' : ''}`);
            const text = el('div', 'bit-text');
            row.append(el('span', 'bit-prefix', `${formatBitAddress(index)} ?`), text);
            list.append(row);
            if (offset === 0 && effect !== 'scramble') {
                text.textContent = next.fullText;
            } else {
                this.placeholders.push({ node: text, mask: buildBitPlaceholder(next.fullText), offset: offset * 5 });
            }
        });
        return list;
    }

    private buildHud(input: BitTerminalInput, line: Line | null, anchor: number, effect: BitEffect) {
        const { lines } = input;
        const root = el('div', 'bit-hud');
        const main = el('div', 'bit-hud-main bit-switch');
        main.append(el('span', 'bit-hud-tag', BIT_OS_SCREEN_TEXT.hudTag));
        main.append(el('div', 'bit-hud-prev', bitLineAt(lines, anchor - 1)?.fullText ?? NBSP));
        const current = el('div', 'bit-hud-current bit-active-main');
        this.buildActiveText(current, line, effect);
        main.append(current);
        const translation = this.translationOf(line, input);
        if (translation) main.append(el('div', 'bit-hud-trans', translation));
        const next = bitLineAt(lines, line ? anchor + 1 : anchor);
        // 「NEXT >」是终端字样用等宽，后面的歌词和上一句、当前句同一种歌词字体
        const nextRow = el('div', 'bit-hud-next');
        nextRow.append(el('span', 'bit-hud-next-tag', next ? BIT_OS_SCREEN_TEXT.hudNext : BIT_OS_SCREEN_TEXT.hudEnd));
        if (next) nextRow.append(next.fullText);
        main.append(nextRow);

        const side = el('div', 'bit-hud-side');
        const spectrum = el('div', 'bit-hud-box');
        const spectrumTitle = el('div', 'bit-hud-box-title');
        spectrumTitle.append(el('span', '', BIT_OS_SCREEN_TEXT.hudSpectrum), el('span', '', BIT_OS_SCREEN_TEXT.depth));
        const viz = el('div', 'bit-hud-viz');
        this.bars = Array.from({ length: BIT_SPECTRUM_BARS }, () => el('div', 'bit-hud-bar'));
        viz.append(...this.bars);
        spectrum.append(spectrumTitle, viz);

        const log = el('div', 'bit-hud-box is-log');
        const logTitle = el('div', 'bit-hud-box-title');
        const total = String(lines.length).padStart(2, '0');
        const shown = String(Math.min(lines.length, anchor + 1)).padStart(2, '0');
        logTitle.append(el('span', '', BIT_OS_SCREEN_TEXT.hudLog), el('span', '', `${shown}/${total}`));
        // 前后各取 BIT_LOG_REACH 行，多出框的由 CSS 居中裁掉，框多高都铺满；
        // 开头结尾没有的行补空行占位，当前行总在框的正中
        const miniLog = el('div', 'bit-hud-minilog');
        for (let offset = -BIT_LOG_REACH; offset <= BIT_LOG_REACH; offset += 1) {
            const item = bitLineAt(lines, anchor + offset);
            const isActive = offset === 0 && line !== null;
            const text = item ? `${isActive ? '> ' : '  '}${item.fullText}` : NBSP;
            miniLog.append(el('div', `bit-hud-minilog-line${isActive ? ' is-active' : ''}`, text));
        }
        log.append(logTitle, miniLog);
        side.append(spectrum, log);
        root.append(main, side);
        return root;
    }

    private buildKaraoke(input: BitTerminalInput, line: Line | null, anchor: number, effect: BitEffect) {
        const { lines } = input;
        const root = el('div', 'bit-karaoke bit-switch');
        const firstNext = line ? anchor + 1 : anchor;
        root.append(el('div', 'bit-k-line is-dim', bitLineAt(lines, anchor - 1)?.fullText ?? NBSP));
        const active = el('div', 'bit-k-line is-active bit-active-main');
        this.buildActiveText(active, line, effect);
        root.append(active);
        const translation = this.translationOf(line, input);
        if (translation) root.append(el('div', 'bit-k-sub', `> ${translation}`));
        root.append(el('div', 'bit-k-line is-dim', bitLineAt(lines, firstNext)?.fullText ?? NBSP));
        root.append(el('div', 'bit-k-line is-dim is-far', bitLineAt(lines, firstNext + 1)?.fullText ?? NBSP));
        return root;
    }

    private buildDual(input: BitTerminalInput, line: Line | null, anchor: number, effect: BitEffect) {
        const { lines } = input;
        const root = el('div', 'bit-dual bit-switch');
        const block = (item: Line | null, isActive: boolean) => {
            if (!item && !isActive) return;
            const node = el('div', `bit-dual-block ${isActive ? 'is-active' : 'is-dim'}`);
            const primary = el('div', `bit-dual-primary${isActive ? ' bit-active-main' : ''}`);
            if (isActive) {
                this.buildActiveText(primary, item, effect);
            } else if (item) {
                primary.textContent = item.fullText;
            }
            node.append(primary);
            const translation = this.translationOf(item, input);
            if (translation) {
                const secondary = el('div', 'bit-dual-secondary');
                secondary.append(
                    el('span', 'bit-dual-badge', isActive ? BIT_OS_SCREEN_TEXT.dualTranslationBadge : BIT_OS_SCREEN_TEXT.dualNoteBadge),
                    el('span', '', translation),
                );
                node.append(secondary);
            }
            root.append(node);
        };
        block(bitLineAt(lines, anchor - 1), false);
        block(line, true);
        block(bitLineAt(lines, line ? anchor + 1 : anchor), false);
        return root;
    }
}
