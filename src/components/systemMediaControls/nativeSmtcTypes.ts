// src/components/systemMediaControls/nativeSmtcTypes.ts
// Windows「由 Folia 自己登记系统媒体控制」（#1506）在渲染端、preload 和主进程（electron/systemMediaControls/）之间传的东西。

/** 一次推送的状态，和 Linux MPRIS 的 HifiMprisState 同形（主进程沿用它的校验），多一个播放速度。 */
export type NativeSmtcState =
    | { active: false }
    | {
        active: true;
        trackKey: string;
        title: string;
        artists: string[];
        album: string;
        durationSec: number | null;
        status: 'Playing' | 'Paused' | 'Stopped';
        /** atMs（Date.now()）那一刻的位置；在放时主进程从这里往后外推。 */
        positionSec: number;
        atMs: number;
        /** 播放速度（自动混音变速时不是 1）；主进程按它外推位置，也交给 SMTC 的 PlaybackRate。 */
        rate: number;
    };

/** 封面：页面读好（按挡位缩好）的图片字节，或读不到时交原址让主进程下载、按 maxSize 缩（null 是原图）。 */
export type NativeSmtcArtwork =
    | { bytes: Uint8Array; mimeType: string }
    | { url: string; maxSize: number | null };

/** SMTC 转来的按键。 */
export type NativeSmtcCommand = 'play' | 'pause' | 'stop' | 'next' | 'previous';

/** 这次运行用的是哪一份系统媒体控制。 */
export type NativeSmtcStatus = {
    /** 这个平台有没有这个选项（只有 Windows）。 */
    supported: boolean;
    /** 这次启动时存着的开关值。 */
    requested: boolean;
    /** 这次启动时开着、WinRT 也探得到：Chromium 的 SMTC 已关，系统媒体控制由主进程登记。改开关要重启才变。 */
    active: boolean;
    /** 主进程登记成没成；还没登记过（没放过歌）时为 null。 */
    registered: boolean | null;
};
