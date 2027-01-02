# 署名与致谢 · Attribution and acknowledgments

**Melanin-Fusion-5 · Malvi-Nano-6**  
作者、模型发布及授权联系 [chthollyphile](https://github.com/chthollyphile)  
模型 [CC BY-NC-ND 4.0](https://creativecommons.org/licenses/by-nc-nd/4.0/) · 推理与演示 [MIT](licenses/MIT.txt) · [官方额外许可](OFFICIAL-GRANT.md)

感谢 [furry-maimai-fork](https://github.com/furry-maimai-fork) 提供 **Folia 主题缓存数据集**，感谢所有为数据集贡献数据的 **Folia Cloud Cache 用户**。你们的贡献支持了模型训练和评估。

We thank [furry-maimai-fork](https://github.com/furry-maimai-fork) for providing the **Folia theme cache dataset** and **all Folia Cloud Cache users who contributed data** to the dataset.

这份致谢不代表贡献者为模型背书，也不声明数据提供方对全部底层作品拥有权利。发行包没有附带原始缓存、逐歌记录、用户标识、训练歌词、封面或 Gold 集，不授予原始数据的再分发权。模型包含学习得到的词表与名称候选，仍可能输出与训练材料相同的短语。演示文本与图案为本次发布制作的示例。

Original data and third-party works remain outside the grant. Acknowledgment does not imply endorsement or permission to redistribute the dataset. The release contains learned vocabulary and candidate names. It excludes raw cache records, individual training examples and the reserved Gold set.

## 代码来源与改动

- [Folia 主仓库](https://github.com/chthollyphile/folia-major) 版本 dee99ca42 贡献色彩数学、色板提取、可读性与输入处理工具。对应源文件保留在源码包内。[清单内的共用组件](licenses/FOLIA-COMPONENTS.md)可选 MIT 或 AGPL-3.0-only。发行版 SDK 和演示采用 MIT，Folia 主应用整体许可不变。
- Melanin-Fusion-5 基于本地 folia-theme-system 249c7e1 的第五版实验。沿用 Carmi、Xanth 和 Malvi 的部分训练技术和参数，使用联合精调、名称复用校准、单独的二进制载荷。Malvi-Nano-6 采用 croc-nano 3906d65 的 versewide-431。训练期间使用预先计算的 MiniLM 语义特征，运行不下载或启动 MiniLM。
- 两个模型的定版参数保持不变。Fusion-5 推理代码自 v1.1.0 起可按种子生成主题变体。论文和原实验记录对应默认输出。详见 [许可证范围](LICENSE.md)。演示中用户选择的文件在本地处理。访问外部署名链接会离开本地页面。
- Chromium、Node、esbuild、Playwright 与系统字体是外部运行或构建工具，未随模型以工具安装包形式再分发。
