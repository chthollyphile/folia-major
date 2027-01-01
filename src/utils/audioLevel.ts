// Quiet analyser levels can be fractional, so magnitude cannot tell us the input scale.
export const normalizeAudioLevel = (value: number | undefined): number => {
    if (value === undefined || !Number.isFinite(value) || value <= 0) return 0;
    return Math.min(1, value / 255);
};
