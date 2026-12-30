// dev/formal/selectChangedModels.mjs
// `npm run test:formal:changed` 的选择逻辑（纯函数，单测见 test/unit/formal/selectChangedModels.test.ts）：
// 给定改动的文件、模型文件、登记表（dev/dedicatus/formalModels.mjs）和模块图，挑出要跑的形式模型并写明为什么。
// 模块图看不到的依赖（vi.mock 掉的模块、createRequire 载入的 .cjs）靠登记表的 `module` 字段补；共用部分改了就全跑。

/** 这些文件改了就全跑：vitest 配置和 setupFiles、依赖版本。test/formal/ 下不是模型的文件（explorer.ts 等）另算。 */
export const FULL_RUN_FILES = [
    'vitest.config.ts',
    'dev/testing/testOrder.ts',
    'package.json',
    'package-lock.json',
    'test/unit/compileCache.ts',
    'test/unit/jsdomLocalStorage.ts',
    'test/unit/helpers/builtinSources.ts',
];

/**
 * 从一个模型沿值导入往下走（`import type` 运行时不存在，不算），记下每个文件是从哪个文件引进来的。
 * @param {string} model
 * @param {Map<string, Set<string>>} forward 文件 -> 它导入的文件
 * @param {(from: string, to: string) => boolean} isTypeOnly
 * @returns {Map<string, string | null>} 走到的文件 -> 引进它的文件（模型自己是 null）
 */
function reachableFrom(model, forward, isTypeOnly) {
    const parent = new Map([[model, null]]);
    const queue = [model];
    while (queue.length > 0) {
        const file = queue.shift();
        for (const next of forward.get(file) ?? []) {
            if (parent.has(next) || isTypeOnly(file, next)) continue;
            parent.set(next, file);
            queue.push(next);
        }
    }
    return parent;
}

/** 从模型到某个文件的导入链，`a → b → c`。 */
function chainTo(file, parent) {
    const chain = [];
    for (let at = file; at !== null; at = parent.get(at)) chain.unshift(at);
    return chain.join(' → ');
}

/**
 * @param {{
 *   changed: string[],
 *   models: string[],
 *   registry: { module: string, model: string }[],
 *   forward: Map<string, Set<string>>,
 *   isTypeOnly?: (from: string, to: string) => boolean,
 *   modelDir?: string,
 *   modelSuffix?: string,
 * }} input 路径都是仓库根下的相对路径、用 `/` 分隔
 * @returns {{ all: string | null, selected: { model: string, reasons: string[] }[] }}
 *   `all` 不为 null 时要全跑，值是原因；否则 `selected` 是要跑的模型（按 models 的顺序），可能为空。
 */
export function selectChangedModels({
    changed,
    models,
    registry,
    forward,
    isTypeOnly = () => false,
    modelDir = 'test/formal/',
    modelSuffix = '.model.test.ts',
}) {
    const changedSet = new Set(changed);
    for (const file of changed) {
        if (FULL_RUN_FILES.includes(file)) return { all: `${file} 改了`, selected: [] };
        if (file.startsWith(modelDir) && !file.endsWith(modelSuffix)) {
            return { all: `${file} 是 ${modelDir} 下的共用文件`, selected: [] };
        }
    }

    const selected = [];
    for (const model of models) {
        const reasons = [];
        if (changedSet.has(model)) reasons.push('模型本身改了');
        for (const entry of registry) {
            if (entry.model === model && changedSet.has(entry.module)) reasons.push(`登记的模块 ${entry.module} 改了`);
        }
        const parent = reachableFrom(model, forward, isTypeOnly);
        for (const file of changed) {
            if (file === model || !parent.has(file)) continue;
            if (registry.some(entry => entry.model === model && entry.module === file)) continue;
            reasons.push(`导入了改动的文件：${chainTo(file, parent)}`);
        }
        if (reasons.length > 0) selected.push({ model, reasons });
    }
    return { all: null, selected };
}
