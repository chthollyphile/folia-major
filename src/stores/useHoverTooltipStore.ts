import { create } from 'zustand';

// src/stores/useHoverTooltipStore.ts
// How many hover tooltips (the settings kit's Tooltip, also used in the player panel) are on screen. The ponder hint
// capsule follows the pointer: while a tooltip is up it steps aside, as both are labels at the pointer and the capsule
// would sit on the tooltip or on what the tooltip explains.

type HoverTooltipState = {
    shown: number;
};

export const useHoverTooltipStore = create<HoverTooltipState>(() => ({ shown: 0 }));

/** Counts one tooltip as shown; the returned function takes it off again. */
export const markHoverTooltipShown = (): (() => void) => {
    useHoverTooltipStore.setState(state => ({ shown: state.shown + 1 }));
    return () => useHoverTooltipStore.setState(state => ({ shown: Math.max(0, state.shown - 1) }));
};
