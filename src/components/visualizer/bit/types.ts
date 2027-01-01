// src/components/visualizer/bit/types.ts
// 比特的 tuning：屏内版式、字的动效、换句动画（多选）、字体、磷光色、滑冰小人，和推进、电路、屏底遮罩、辉光四条滑杆。
// 默认值就是原型调好的样子（终端日志流、乱码解码、点阵像素、薄荷绿）。

/** 接近零速时队伍原地站定，也不再请求拍表。 */
export const BIT_SKATE_THRESHOLD = 0.04;

export const BIT_LAYOUTS = ['terminal', 'hud', 'karaoke', 'dual'] as const;
export type BitLayout = typeof BIT_LAYOUTS[number];

export const BIT_EFFECTS = ['scramble', 'inverse', 'beam', 'type'] as const;
export type BitEffect = typeof BIT_EFFECTS[number];

/** 换句时歌词区怎么进场：往上滚一行、横向撕裂、CRT 闪着亮起、直接切。可以勾几种，每换一句随机挑一种。 */
export const BIT_TRANSITIONS = ['scroll', 'glitch', 'flicker', 'cut'] as const;
export type BitTransition = typeof BIT_TRANSITIONS[number];

export const BIT_FONTS = ['pixel', 'mono', 'retro', 'theme'] as const;
export type BitFont = typeof BIT_FONTS[number];

export const BIT_PHOSPHORS = ['green', 'amber', 'red', 'cyan'] as const;
export type BitPhosphor = typeof BIT_PHOSPHORS[number];

export interface BitTuning {
    layout: BitLayout;
    effect: BitEffect;
    /** 勾选的换句动画，至少一种，按 BIT_TRANSITIONS 的顺序存。 */
    transitions: BitTransition[];
    font: BitFont;
    phosphor: BitPhosphor;
    skaters: boolean;
    /** 推进速度，原型的 5.5 是 1。 */
    speed: number;
    /** 地面电路的亮度。 */
    circuit: number;
    /** 终端屏底的遮罩浓度（0 全透，越大越挡住后面的城）。 */
    mask: number;
    /** 辉光强度。 */
    bloom: number;
}

export type BitNumberKey = 'speed' | 'circuit' | 'mask' | 'bloom';

export const BIT_LIMITS: Record<BitNumberKey, { min: number; max: number }> = {
    speed: { min: 0, max: 2.5 },
    circuit: { min: 0, max: 2 },
    mask: { min: 0, max: 0.96 },
    bloom: { min: 0, max: 2.2 },
};

export const DEFAULT_BIT_TUNING: BitTuning = {
    layout: 'terminal',
    effect: 'scramble',
    transitions: ['scroll', 'glitch', 'flicker'],
    font: 'pixel',
    phosphor: 'green',
    skaters: true,
    speed: 1,
    circuit: 1,
    mask: 0.25,
    bloom: 1.15,
};

/** CRT 逐字扫描只配扫描类动效：乱码解码和打字机在这个版式里按反白块扫描画（存着的选择不改）。 */
export const resolveBitEffect = (layout: BitLayout, effect: BitEffect): BitEffect => (
    layout === 'karaoke' && (effect === 'scramble' || effect === 'type') ? 'inverse' : effect
);

/** 这一句用哪种换句动画：从勾选的里随机挑，勾了不止一种时不和上一句重复。 */
export const pickBitTransition = (options: readonly BitTransition[], last: BitTransition | null, random = Math.random): BitTransition => {
    const pool = options.length > 1 ? options.filter(option => option !== last) : options;
    if (pool.length === 0) return 'cut';
    return pool[Math.min(pool.length - 1, Math.floor(random() * pool.length))];
};
