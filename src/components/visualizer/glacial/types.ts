import type { LyricRenderOverride } from '../../../types';
import { DEFAULT_LYRIC_RENDER_OVERRIDE } from '../../../utils/lyricRenderQuality';

// What a listener may change about the run through the ice: what is in the picture, how the camera
// moves, and how the picture takes colour and sound.

export interface GlacialTuning {
    render: LyricRenderOverride;
    /** What is in the picture besides the words. */
    cloud: boolean;
    debris: boolean;
    sparks: boolean;
    runner: boolean;
    /** The figures of ice needles set up where nothing is sung. */
    sculptures: boolean;
    /** No air of its own: the chosen background shows through, or whatever is behind a see-through window. */
    transparent: boolean;
    /** How far the camera goes along with the runner; beyond 1 long rows would leave the picture. */
    cameraFollow: number;
    /** How hard a blast going off and a dash jolt the camera. */
    cameraShake: number;
    /** How strongly the streak, the needles and the light answer to the music. */
    response: number;
    /** How far glass splits white light. */
    dispersion: number;
    keywordColors: boolean;
}

export type GlacialNumberKey = { [K in keyof GlacialTuning]: GlacialTuning[K] extends number ? K : never }[keyof GlacialTuning];
export type GlacialBooleanKey = { [K in keyof GlacialTuning]: GlacialTuning[K] extends boolean ? K : never }[keyof GlacialTuning];

export const GLACIAL_LIMITS: Record<GlacialNumberKey, { min: number; max: number }> = {
    cameraFollow: { min: 0, max: 1 },
    cameraShake: { min: 0, max: 2 },
    response: { min: 0, max: 2 },
    dispersion: { min: 0, max: 1.5 },
};

export const GLACIAL_SWITCHES: readonly GlacialBooleanKey[] = [
    'cloud', 'debris', 'sparks', 'runner', 'sculptures', 'transparent', 'keywordColors',
];

export const DEFAULT_GLACIAL_TUNING: GlacialTuning = {
    render: DEFAULT_LYRIC_RENDER_OVERRIDE,
    cloud: true,
    debris: true,
    sparks: true,
    runner: true,
    sculptures: true,
    transparent: false,
    cameraFollow: 1,
    cameraShake: 1,
    response: 1,
    dispersion: 1,
    keywordColors: true,
};
