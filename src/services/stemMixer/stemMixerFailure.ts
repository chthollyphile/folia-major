import type { StemMixerFailure } from '../../stores/useStemMixerStore';
import type { TrackBytesMissing } from '../beatFx/beatFxSource';

// src/services/stemMixer/stemMixerFailure.ts
// 分轨调音台的一个任务没分到歌尾时，归成哪种原因（音效窗口按它说明，不只说「无法分离」），以及还要不要
// 自动重试。useStemMixer.ts 收集下面这几样，归类在这里，好单独测。

export interface StemMixerTaskEnd {
    /** 任务答出的采样数；null：任务没打开就结束了（没读到、没解码出来，或排着的时候运行先停了）。 */
    reached: number | null;
    /** 读字节的那一方记下的没读到的原因（beatFxSource.ts `whyNoTrackBytes`；运行可能是智能动感起的）。 */
    missing: TrackBytesMissing | undefined;
    /** 这首最后一次运行读到了字节却解码不了（trackStemRun.ts `stemRunUndecodable`）。 */
    undecodable: boolean;
    /** 播放端最后一次没收下分好的块（之后又收下过就是 false）。 */
    refused: boolean;
}

/** 这次没分完的原因。 */
export const stemMixerFailureOf = ({ reached, missing, undecodable, refused }: StemMixerTaskEnd): StemMixerFailure => {
    if (reached === null) {
        if (missing) return missing;
        // 读到了：解码不了，或者任务还排着、运行先因某段在 GPU 上分不出来停了（trackStemRun.ts 给排着的任务答 null）。
        return undecodable ? 'decode' : 'gpu';
    }
    return refused ? 'player' : 'gpu';
};

/** 再读一遍结果也一样的原因：不自动重试（跳转时仍会再试一次）。 */
export const stemMixerFailureFinal = (failure: StemMixerFailure): boolean => failure === 'preview' || failure === 'decode';
