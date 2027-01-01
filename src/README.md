# `src/` 的启动和装配

哪个功能在哪个文件，看自动生成的 [`docs/CODEMAP.md`](../docs/CODEMAP.md)；这里只写代码地图给不出的启动顺序和装配关系。

## 启动

```text
src/index.tsx
  -> 安装 Buffer 与 visualizer frame-rate limiter
  -> src/bootstrap.tsx
       -> index.css / i18n
       -> /obs、?remote=1 等特殊入口
       -> App.tsx
```

`src/bootstrap.tsx` 根据 URL 选择：

- 普通应用：`src/App.tsx`
- OBS 歌词：`components/obs/ObsBrowserSourceApp.tsx`
- OBS Now Playing：`components/obs/ObsNowPlayingSourceApp.tsx`
- OBS PlayerCap：`components/obs/ObsPlayerCapSourceApp.tsx`
- Remote：`components/remote/RemoteControlApp.tsx`

## 普通应用的装配

```text
App.tsx
  -> AppShell（窗口 chrome + audio 节点）
  -> Home（GridViewOverlayHost + Grid3D）
  -> VisualizerRenderer（registry mode + background + harmony overlay）
  -> AppOverlays（搜索、浮动控制、debug）
  -> PlayerPanel（UnifiedPanel 的 app-level model）
  -> AppDialogs（设置、歌词匹配、替代歌曲、toast 等）
  -> CommandPalette / ThemeQuickEditorHost / UserGuideModal
```

`App.tsx` 只做组装：新行为放进相邻的 `components/app/*`、hooks、stores、services（规则见根目录 `AGENTS.md`）。
