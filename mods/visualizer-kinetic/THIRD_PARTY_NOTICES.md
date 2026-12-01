# 第三方代码与资源说明

本模组目录里带有以下第三方内容，随模组一起分发，许可如下。

## JIZURA — Lyric Motion Engine

| 项 | 值 |
| --- | --- |
| 项目 | JIZURA（歌词动态视频制作工具）v0.10.1 |
| 来源 | <https://852wa.github.io/JIZURA/> |
| 许可 | MIT License |
| 版权 | © 2026 hakoniwa |

在本模组中的位置：

- `jizura/jizura.engine.js` — 该项目的渲染引擎，原样引用。
- `editorPageHtml.mjs` — 该项目编辑台页面的字符串化副本；页面内声明的第三方项见下节。

## 编辑台页面内嵌的第三方项

编辑台页面（`editorPageHtml.mjs` 内的 HTML）自带下列依赖，只在该页面内使用：

| 名称 | 版本 | 许可 | 版权 |
| --- | --- | --- | --- |
| mp4-muxer | 5.2.2 | MIT | © 2023 Vanilagy |
| Google Fonts 字体子集 | — | SIL Open Font License 1.1 | 各字体作者 |

MP4 导出与字体本地导入依赖浏览器的 File System 接口，本模组没有把这套接口桥进 Folia，
所以编辑台里这两个按钮不写文件。

## 本仓库自写的部分

`client.mjs`、`editorPage.mjs`、`renderPage.mjs`、`editorBridge.mjs`、`projectMemory.mjs`
与 `jizura/editor-host.js` 是本模组自写的宿主侧胶水代码，随本仓库的许可发布。
