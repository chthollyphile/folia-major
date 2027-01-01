# Folia shared components

Copyright (c) 2026-2027 chthollyphile

SPDX-License-Identifier: MIT OR AGPL-3.0-only

For the shared software components listed below, chthollyphile grants recipients the choice of the [MIT License](MIT.txt) or [GNU AGPL version 3 only](AGPL-3.0.txt). This additional MIT grant applies to the copies in this distribution, including the corresponding compiled or bundled code. The SDKs and demos use the MIT option. The Folia application as a whole remains under AGPLv3. The choice does not cover any model data.

下列共用程序组件由 chthollyphile 另授 MIT，接收者可选择 MIT 或 AGPL-3.0-only。范围限于本发行版的对应源文件及其编译或打包代码。SDK 与演示采用 MIT 选项。Folia 主应用仍为 AGPLv3。学习所得的模型材料单独授权。

## Source scope

Paths are relative to source/folia/src in the full project. Each package contains the subset needed for its build. The upstream source is [Folia at dee99ca42](https://github.com/chthollyphile/folia-major/tree/dee99ca420944f16d0f54c6a318ccfe04f7654ce).

| Source | Used by |
|---|---|
| utils/oklab.ts | Both SDKs |
| utils/themeColorMath.ts | Both SDKs |
| utils/colorMix.ts | Both SDKs |
| utils/textMeasureCache.ts | Both SDKs |
| utils/builtinTheme/themeColorRanges.ts | Fusion-5 |
| utils/builtinTheme/coverPaletteAnalysis.ts | Fusion-5 |
| utils/builtinTheme/themeDescriptionTable.ts | Fusion-5 |
| utils/builtinTheme/themeNameTable.ts | Fusion-5 |
| utils/builtinTheme/generateBuiltinDualTheme.ts | Fusion-5 |
| utils/lyrics/pureMusic.ts | Fusion-5 |
| utils/lyrics/staffCredits.ts | Fusion-5, SDK edition described below |
| services/themeSanitizer.ts | Fusion-5 |
| utils/colorExtractor.ts | Fusion-5 |
| utils/colorPalette.ts | Fusion-5 build input, eliminated from the final bundle |

The SDK edition of staffCredits.ts uses the author's original block interface, filler check and return structure from [47aa9b90d](https://github.com/chthollyphile/folia-major/blob/47aa9b90df1813447b8590db977d1c85df78123e/src/utils/lyrics/staffCredits.ts) and exports the check separately. The application’s adjacent-line extension is excluded from this edition and from this additional grant.
