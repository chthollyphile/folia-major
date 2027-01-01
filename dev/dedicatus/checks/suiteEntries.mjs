import { scanModuleSpecifiers } from '../../mcp/ts-code-map/graph/specifiers.mjs';
import { DEFAULT_SUITE, DEFAULT_SUITE_EAGER_IMPORTS, SUITES_DIR } from '../suiteEntries.mjs';
import { specifierTarget } from './importPins.mjs';
import { readText } from './sourceText.mjs';
// dev/dedicatus/checks/suiteEntries.mjs
// D309：suite 的 entry.ts 静态引入了渲染代码（登记表和道理见 dev/dedicatus/suiteEntries.mjs）。
// - 非默认 suite：静态值导入只有 react；至少有一处动态 import()（组件是 lazy 的，而不是没有组件）；
//   manifest 的 stage 是 React.lazy：内联的 `stage: React.lazy(() => import('./…'))`，或者 `stage: X` / 简写 `stage`，
//   其中 `const X = … React.lazy(() => import('./…')) …`（可以带门控条件）。
// - 默认 suite：静态值导入的仓库内模块只限登记的清单。

const LAZY_IMPORT = /React\.lazy\(\s*\(\)\s*=>\s*import\(/;

/** manifest 里 stage 属性的值表达式（简写 `stage` 视为标识符 stage）。先去掉注释，免得把注释里的字样当成属性。 */
export const stageValues = (source) => {
    const code = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
    return [...code.matchAll(/(?:^|[{,])\s*stage\s*(?::\s*([^,}\n]+))?\s*(?=[,}\n])/gm)]
        .map(match => (match[1] ?? 'stage').trim());
};

/** stage 的值是 React.lazy：内联的 lazy，或一个声明里带 lazy 动态 import 的 const。 */
export const isLazyStageValue = (source, value) => {
    if (value.startsWith('React.lazy(')) return LAZY_IMPORT.test(value);
    if (!/^[A-Za-z_$][\w$]*$/.test(value)) return false;
    const declaration = source.split('\n').find(line => line.startsWith(`const ${value} `) || line.startsWith(`const ${value}:`));
    return Boolean(declaration && LAZY_IMPORT.test(declaration));
};

/**
 * @param {string} root 代码目录
 * @param {{ files: string[] }} graph 只用它的文件清单
 */
export function checkSuiteEntries(root, graph, {
    defaultSuite = DEFAULT_SUITE, eagerImports = DEFAULT_SUITE_EAGER_IMPORTS, read = file => readText(root, file),
} = {}) {
    const findings = [];
    const entryPattern = new RegExp(`^${SUITES_DIR}/([^/]+)/entry\\.ts$`);
    for (const file of graph.files) {
        const suite = entryPattern.exec(file)?.[1];
        if (!suite) continue;
        const source = read(file);
        if (source === null) continue;
        const specifiers = scanModuleSpecifiers(source, file);
        const eager = [...new Set(specifiers.filter(entry => !entry.typeOnly && !entry.dynamic).map(entry => entry.specifier))];
        if (suite === defaultSuite) {
            for (const specifier of eager.filter(candidate => candidate.startsWith('.') || candidate.startsWith('@/'))) {
                const target = specifierTarget(file, specifier);
                if (eagerImports.includes(target)) continue;
                findings.push({
                    code: 'D309',
                    file,
                    to: target,
                    message: `默认 suite 的 entry 静态引入了 ${specifier}：改成 React.lazy，或者写明原因加进 dev/dedicatus/suiteEntries.mjs 的清单`,
                    key: `D309:${file}->${target}`,
                });
            }
            continue;
        }
        for (const specifier of eager.filter(candidate => candidate !== 'react')) {
            findings.push({
                code: 'D309',
                file,
                to: specifierTarget(file, specifier),
                message: `非默认 suite 的 entry 只能静态 import react，这里静态引入了 ${specifier}：组件、转场、store 一律 React.lazy(() => import('./…'))`,
                key: `D309:${file}->${specifierTarget(file, specifier)}`,
            });
        }
        if (!specifiers.some(entry => entry.dynamic)) {
            findings.push({ code: 'D309', file, message: '这个 entry 没有一处动态 import()：suite 的组件要用 React.lazy 加载', key: `D309:${file}:no-lazy` });
        }
        for (const value of stageValues(source)) {
            if (isLazyStageValue(source, value)) continue;
            findings.push({
                code: 'D309',
                file,
                message: `stage（${value}）不是 React.lazy：宿主只挂生效 suite 的 stage，lazy 才能保证没选它的人不加载它的代码`,
                key: `D309:${file}:stage:${value}`,
            });
        }
    }
    return findings;
}
