// mods/visualizer-kinetic/editorBridge.mjs
// 编辑台 ↔ Folia 播放器的双向桥：进度、播放/暂停、音量。
//
// 原版编辑台自带一套播放控制（进度条、播放键、音量），Folia 播放页也有一套。
// 两边各走各的会造成「拖进度只动预览」，这里把两边缝在一起 ——
// 同一首歌的时间轴与播放状态只有一份真值（Folia 的播放器）。

const asEditor = (target) => target || null;

/** 读编辑台当前的播放头（秒）；拿不到就返回 null。 */
export const readEditorTime = (target) => {
  const time = asEditor(target)?.J?.ui?.t;
  return typeof time === 'number' && Number.isFinite(time) ? time : null;
};

/** 读编辑台当前是否在播放；拿不到就返回 null。 */
export const readEditorPlaying = (target) => {
  const playing = asEditor(target)?.J?.ui?.playing;
  return typeof playing === 'boolean' ? playing : null;
};

/**
 * 让编辑台停下自己的预览，改由 Folia 的播放器驱动。
 * 原版一进来就自己播，两边会各走各的时间轴 —— 必须先关掉它的自动播放。
 */
export const handOverPlayback = (target) => {
  const api = asEditor(target)?.J?.uiApi;
  if (!api) return false;
  try {
    api.pause?.();
    return true;
  } catch (error) {
    console.warn('[kinetic] 接管编辑台播放失败', error);
    return false;
  }
};

/**
 * 让编辑台的播放键显示与 Folia 的播放状态一致。
 * 只改 S.playing 不同步图标会「点在动、图标显示暂停」，所以这里把按钮文字一起改。
 */
export const syncEditorTransport = (target, playing) => {
  const editor = asEditor(target);
  if (!editor?.J?.ui) return;
  try {
    // playing 是原版 tick() 的时钟开关，不是按钮状态。保持暂停，只同步按钮。
    editor?.J?.uiApi?.pause?.();
    const button = target?.document?.getElementById('btnPlay');
    if (button) {
      button.textContent = playing ? '❚❚' : '▶';
      button.setAttribute('aria-label', playing ? '一時停止' : '再生');
    }
  } catch (error) {
    console.warn('[kinetic] 同步编辑台播放状态失败', error);
  }
};

/**
 * 把 Folia 的播放头推给编辑台。
 * 原版 seek() 先读 S.plan.duration，plan 没算出来时会抛错，所以先确认 plan 就绪。
 */
export const pushTimeToEditor = (target, time) => {
  const editor = asEditor(target);
  const api = editor?.J?.uiApi;
  if (!api || !Number.isFinite(time)) return;
  if (!editor?.J?.ui?.plan) return;
  try {
    api.seek?.(Math.max(0, time));
  } catch (error) {
    console.warn('[kinetic] 同步播放头到编辑台失败', error);
  }
};

/** 用户在编辑台里拖了进度条 → 读出它跳到哪儿了。 */
export const pullTimeFromEditor = (target) => readEditorTime(target);

/** 音量：原版是 0..1，Folia 也是 0..1，钳一下直接透传。 */
export const readEditorVolume = (target) => {
  const volume = asEditor(target)?.J?.ui?.volume;
  if (typeof volume !== 'number' || !Number.isFinite(volume)) return null;
  return Math.min(1, Math.max(0, volume));
};
