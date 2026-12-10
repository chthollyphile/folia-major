// src/components/visualizer/moji/types.ts
// Moji's tuning: which parts of the editor window are drawn. The window itself is fixed - one
// geometry, one palette - so the switches are all there is to set.

export interface MojiTuning {
    /** The window around the code: titlebar, activity bar, explorer, tabs, breadcrumbs, gutter. */
    showChrome: boolean;
    /** The minimap column at the editor's right edge. */
    showMinimap: boolean;
    /** The integrated terminal panel under the code. */
    showTerminal: boolean;
}

export const DEFAULT_MOJI_TUNING: MojiTuning = {
    showChrome: true,
    showMinimap: true,
    showTerminal: true,
};

const boolWithin = (value: unknown, fallback: boolean): boolean => (
    typeof value === 'boolean' ? value : fallback
);

/** A stored value or a patch, as a whole tuning: unknown values fall back. */
export const normalizeMojiTuning = (value: Partial<MojiTuning> | null | undefined): MojiTuning => ({
    showChrome: boolWithin(value?.showChrome, DEFAULT_MOJI_TUNING.showChrome),
    showMinimap: boolWithin(value?.showMinimap, DEFAULT_MOJI_TUNING.showMinimap),
    showTerminal: boolWithin(value?.showTerminal, DEFAULT_MOJI_TUNING.showTerminal),
});
