import { splitLyricGraphemes } from '../../../utils/lyrics/graphemeTiming';

// src/components/visualizer/bit/bitTerminalText.ts
// 比特终端的纯文本逻辑：乱码字符、下一句的加密占位、地址、时间和进度条的格式。
// 不碰 DOM，单测直接测。

/**
 * 终端屏上的「系统字样」：和乱码、地址一样是画面里的假终端内容（8bit 机器的屏显），不是要翻译的界面文字，
 * 所以写在这里当画面素材，不走 i18n。
 */
export const BIT_OS_SCREEN_TEXT = {
    title: 'FOLIA // BIT_OS v0.1',
    scene: 'SCENE: CODE_CITY',
    depth: '8-BIT',
    marqueeTail: ['NOW PLAYING IN FOLIA', '8-BIT // BIT_OS'],
    wait: 'WAIT >',
    hudTag: 'LYRIC_VIEWPORT // CH.01',
    hudSpectrum: 'SPECTRUM.FFT',
    hudLog: 'STREAM_LOG',
    hudNext: 'NEXT > ',
    hudEnd: 'END_OF_TRACK // LOOP',
    dualTranslationBadge: 'TR',
    dualNoteBadge: '//',
} as const;

/** 还没解码的位置显示的乱码字符。 */
export const BIT_SCRAMBLE_CHARS = '01#@%&*+=<>░▒▓█/\\$0x';

export const bitScrambleChar = (seed: number) => BIT_SCRAMBLE_CHARS[Math.abs(seed) % BIT_SCRAMBLE_CHARS.length];

/** 下一句的「加密」占位：同样长度（最多 24 个）的乱码，空格保留。 */
export const buildBitPlaceholder = (text: string) => {
    const chars = splitLyricGraphemes(text).slice(0, 24);
    return (tick: number) => chars
        .map((ch, i) => (ch.trim() === '' ? ' ' : bitScrambleChar(i * 7 + Math.floor(tick / 4))))
        .join('');
};

/** 行号当作内存地址：0x0A0 起每行 +16。 */
export const formatBitAddress = (index: number) => `0x${(0x0a0 + index * 16).toString(16).toUpperCase()}`;

/** mm:ss.d */
export const formatBitClock = (seconds: number) => {
    const safe = Math.max(0, seconds);
    const m = Math.floor(safe / 60);
    const s = Math.floor(safe % 60);
    const d = Math.floor(safe * 10) % 10;
    return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${d}`;
};

/** [████░░░░] 42% —— 16 格。 */
export const formatBitProgress = (ratio: number) => {
    const clamped = Math.max(0, Math.min(1, Number.isFinite(ratio) ? ratio : 0));
    const filled = Math.round(clamped * 16);
    return `[${'█'.repeat(filled)}${'░'.repeat(16 - filled)}] ${String(Math.round(clamped * 100)).padStart(2, '0')}%`;
};
