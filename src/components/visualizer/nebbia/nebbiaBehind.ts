import type { VisualizerBackgroundConfig } from '../backgrounds/definition';
import type { VisualizerSharedProps } from '../definition';
import type { VisualizerTuningBundle } from '../tuningRegistry';
import { BEAT_EFFECT_IDS } from '../../../services/beatFx/beatEffects';
import nebbiaTuning from './tuning';
import type { NebbiaBehind, NebbiaTuning, NebbiaWindowScene } from './types';

// src/components/visualizer/nebbia/nebbiaBehind.ts
// 雾笺窗外是什么：自己画的细雨都市，或者共用背景。设置里选了共用背景，或者播放页透明（共用背景卸掉、透出桌面）时，
// 雾笺不画窗外，画布带透明通道（nebbiaGl.ts 的 seeThrough）。

/**
 * 雾笺这一帧要不要透出后面：tuning 选了共用背景，或者播放页透明。样式小图（preview/LyricStylePicture.tsx）也把背景标成透明
 * 来表示「不画背景」，预览里不算播放页透明，小图照样是街景。
 */
export const nebbiaSeesThrough = (tuning: NebbiaTuning, background: VisualizerBackgroundConfig | undefined, isPreview = false) => (
    tuning.behind === 'backdrop' || (!isPreview && Boolean(background?.transparent))
);

/**
 * 窗外选的那套要按哪套着色器画：雪夜街道和细雨都市一样走街景（楼群、霓虹、车灯都是同一套，只是雨换成雪），
 * 共用背景时水珠里也折射街景；透明时水族箱照旧折射水族箱。外壳和着色器预热都用它，别在两处各写一遍。
 */
export const nebbiaWindowScene = (behind: NebbiaBehind): NebbiaWindowScene => (
    behind === 'aquarium' ? 'aquarium' : behind === 'snowNight' ? 'snowNight' : 'night'
);

/** entry.tsx 的 background：透出后面时照常画共用背景，画街景时不要（标成透明，背景层就什么都不画）。 */
export const nebbiaBackgroundConfig = (props: VisualizerSharedProps): VisualizerBackgroundConfig | undefined => (
    nebbiaSeesThrough(nebbiaTuning.read(props.visualizerTunings), props.background, props.isPreviewMode)
        ? props.background
        : { ...props.background, transparent: true }
);

/** entry.tsx 的 showsBackground：不算播放页透明（beatClockTargets.ts 自己算），只看窗外选没选共用背景。 */
export const nebbiaShowsBackground = (tunings: VisualizerTuningBundle) => (
    nebbiaSeesThrough(nebbiaTuning.read(tunings), undefined)
);

/**
 * entry.tsx 的 beatEffectOnScreen：「舞潮踏拍」只在窗外选水族箱时算（选了共用背景时窗外不画）；「风雪行车」只在雪夜街道算；
 * 「疏雨轻车」的雨打在雨窗玻璃上、车只在不画水族箱时颠：雪夜街道归风雪行车，画水族箱又不是雨窗时两样都没有，都不算（不为它分离音轨）；
 * 播放页透明时透出后面，水珠里折射的还是选的窗外（水族箱照样算），所以不看页面透不透明。
 */
export const nebbiaBeatEffectOnScreen = (effectId: string, tunings: VisualizerTuningBundle, pageTransparent = false) => {
    const { behind, glass, directWrite } = nebbiaTuning.read(tunings);
    // 透明时直接书写没有折射或玻璃颠簸，只有雪夜的独立雪花层还在。
    if (directWrite && (behind === 'backdrop' || pageTransparent)) {
        return behind === 'snowNight' && effectId === BEAT_EFFECT_IDS.nebbiaSnowRide;
    }
    if (effectId === BEAT_EFFECT_IDS.nebbiaAquaBeat) return behind === 'aquarium';
    if (effectId === BEAT_EFFECT_IDS.nebbiaSnowRide) return behind === 'snowNight';
    if (effectId === BEAT_EFFECT_IDS.nebbiaDrizzleRide) return behind !== 'snowNight' && (behind !== 'aquarium' || (!directWrite && glass === 'rain'));
    return true;
};
