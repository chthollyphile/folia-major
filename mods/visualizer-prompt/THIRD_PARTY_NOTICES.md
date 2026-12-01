# 第三方代码与资源说明

## PixiJS

| 项 | 值 |
| --- | --- |
| 项目 | PixiJS v8（<https://pixijs.com>） |
| 许可 | MIT License |
| 版权 | © PixiJS contributors |

位置：打包在 `stage/stage.js` 内。该文件是用 rolldown 把舞台页入口连同 Pixi 运行时打成的单文件，
`stage/index.html` 以普通 `<script>` 引用它（`folia-mod://` 只放行 `.js` / `.mjs`，且 srcdoc 文档里
`<script type="module">` 会被 CORS 拦下，所以这里必须是 IIFE 而不是 ESM）。

本模组其余文件（`client.mjs`、`promptPage.mjs`）是本仓库自写的宿主侧代码，随本仓库的许可发布。
