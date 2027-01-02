# 授权范围 · License map

**[chthollyphile](https://github.com/chthollyphile) 对本次发布的 Melanin-Fusion-5 和 Malvi-Nano-6 模型材料采用 [CC BY-NC-ND 4.0 国际版](https://creativecommons.org/licenses/by-nc-nd/4.0/)（署名、非商业性使用、禁止演绎）。** 具体条件以[完整法律文本](licenses/CC-BY-NC-ND-4.0.txt)为准。

| 材料 | 适用许可 |
|---|---|
| 两个模型的参数、权重、学习得到的查找表、量化语义表、候选及其权重、模型偏置和配置 | [CC BY-NC-ND 4.0](licenses/CC-BY-NC-ND-4.0.txt)，另有 [Folia 官方额外许可](OFFICIAL-GRANT.md) |
| 两个 SDK 的推理代码、CLI、类型声明、JS 与 WebAssembly 内核及内核源代码，Folia Color Lab、Malvi Type、交互图解、配套构建和测试脚本 | [MIT](licenses/MIT.txt) |
| 发行包中列明的 Folia 共用代码 | [MIT 或 AGPL-3.0-only](licenses/FOLIA-COMPONENTS.md)，SDK 和演示采用 MIT 选项 |
| 研究方法代码节选（research/methods） | [GNU AGPL v3.0 only](licenses/AGPL-3.0.txt) |
| 原创论文、图表、模型卡正文和文档 | [CC BY-NC-SA 4.0](licenses/CC-BY-NC-SA-4.0.txt)，SDK 和演示用法代码示例采用 MIT |
| 原始数据、既有引用材料、第三方组件、许可正文 | 各自权利与条款保持不变 |

## 如何使用和分享

- 按模型公共许可，可出于非商业目的复制、分享原模型。分享时请保留作者署名、许可和来源链接、适用的版权与免责说明，并按要求注明变更。建议署名为「Malvi-Nano-6 / Melanin-Fusion-5，chthollyphile，CC BY-NC-ND 4.0」，仅列实际使用的模型。
- 可以为非商业目的制作和复制改编材料。该许可不授予向公众分享模型改编材料的权利。行使许可权利所必需的技术性修改适用许可第 2(a)(4) 条。法定例外与限制不受影响。
- 如需超出公共许可且依法需要授权的商业使用、商业分发或公开分享改编模型，请联系 [chthollyphile](https://github.com/chthollyphile)。[官方额外许可](OFFICIAL-GRANT.md)仅覆盖约定范围内的官方项目及受托方，其他 fork 不自动享有。

Melanin 的 weights.bin 主要是模型数据，模块和 JSON 中也含有参数。Malvi 的 malvi6.mjs 同时含有程序、计算内核和模型载荷。内嵌到网页、脚本或其他容器中的模型材料仍适用模型许可。MIT 覆盖程序本身，复制或分发程序时请附上版权和 MIT 许可声明。使用或分发所含模型需另行遵守模型许可。Folia 主应用整体仍按 AGPLv3 发布。这里没有对用户输入和全部生成结果统一主张模型许可。来源与致谢见 [NOTICE.md](NOTICE.md)。

## English

[chthollyphile](https://github.com/chthollyphile) offers the model materials in this release of **Melanin-Fusion-5** and **Malvi-Nano-6** under [Creative Commons Attribution-NonCommercial-NoDerivatives 4.0 International](licenses/CC-BY-NC-ND-4.0.txt). This covers model parameters, quantized embeddings, learned and statistical tables, weighted candidates, biases and model configurations, including those embedded in JavaScript, HTML and binary files.

You may reproduce and share the original model materials for noncommercial purposes with the required attribution, notices, source and license links, and any required indication of changes. You may make and reproduce adapted material for noncommercial purposes. The public license does not permit sharing adapted material. Section 2(a)(4) covers necessary technical modifications. Statutory exceptions and limitations remain unaffected.

Contact [chthollyphile](https://github.com/chthollyphile) for separate authorization where required, including commercial model distribution or sharing adaptations. The [official Folia grant](OFFICIAL-GRANT.md) does not automatically extend to forks.

The two SDKs, CLI tools, inference kernels and their source, type declarations, Folia Color Lab, Malvi Type, the interactive guide, usage examples, build and test scripts are [MIT licensed](licenses/MIT.txt). Include the copyright and permission notice with copies or substantial portions of the software. [Listed Folia components](licenses/FOLIA-COMPONENTS.md) are available under MIT OR AGPL-3.0-only. The SDKs and demos use MIT. Folia as a whole and the separate research code excerpts under research/methods remain under [GNU AGPL version 3 only](licenses/AGPL-3.0.txt).

Embedded weights, including those in malvi6.mjs, retain the model terms. MIT does not grant commercial model rights. The original paper, figures, model card prose and documentation use [CC BY-NC-SA 4.0](licenses/CC-BY-NC-SA-4.0.txt). Third-party materials retain their own terms. No blanket license is asserted over user inputs or generated outputs. See [credits and provenance](NOTICE.md).
