import { execFileSync, spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { FORMAL_MODELS, FORMAL_MODEL_DIR, FORMAL_MODEL_SUFFIX } from '../dedicatus/formalModels.mjs';
import { resolveBase } from '../dedicatus/git.mjs';
import { buildModuleGraph, edgeKey } from '../mcp/ts-code-map/graph/modules.mjs';
import { selectChangedModels } from './selectChangedModels.mjs';
// dev/formal/changedModels.mjs
// `npm run test:formal:changed [-- <ref>] [--dry-run]`：只跑被改动波及的形式模型。
// 改动 = <ref>（默认 origin/main）和 HEAD 的合并基点到工作区的 diff，加上还没 git add 的新文件。
// 先打印选了哪些模型、各自为什么，再交给 vitest；什么都没选中就说明原因、正常退出。CI 照旧跑全量 `npm run test:formal`。
//
// 没用 vitest 自带的 `--changed`：它看不到 createRequire 载入的 .cjs，不认登记表，
// 选不出来时说不出为什么，一个都没选中时还要另加 --passWithNoTests；模块图用代码地图那份（全仓约 0.3s）。

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

const git = args => execFileSync('git', ['-c', 'core.quotePath=false', ...args], {
    cwd: root,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'pipe'],
}).split('\n').filter(Boolean);

const args = process.argv.slice(2);
const dryRun = args.includes('--dry-run');
const ref = args.find(arg => !arg.startsWith('--')) ?? 'origin/main';

let base;
try {
    base = resolveBase(root, ref);
} catch (error) {
    console.error(error.message);
    process.exit(2);
}

// --no-renames：改名的文件新旧两个名字都算改动。
const changed = [...new Set([
    ...git(['diff', '--name-only', '--no-renames', base]),
    ...git(['ls-files', '--others', '--exclude-standard']),
])];

const graph = buildModuleGraph(root);
const models = graph.files.filter(file => file.startsWith(FORMAL_MODEL_DIR) && file.endsWith(FORMAL_MODEL_SUFFIX)).sort();
const { all, selected } = selectChangedModels({
    changed,
    models,
    registry: FORMAL_MODELS,
    forward: graph.forward,
    isTypeOnly: (from, to) => graph.typeOnly.has(edgeKey(from, to)),
    modelDir: FORMAL_MODEL_DIR,
    modelSuffix: FORMAL_MODEL_SUFFIX,
});

console.log(`比较基点 ${ref}（${base.slice(0, 9)}），改动 ${changed.length} 个文件。`);
let filters;
if (all) {
    console.log(`全跑 ${models.length} 个模型：${all}。`);
    filters = [FORMAL_MODEL_DIR];
} else if (selected.length === 0) {
    console.log(changed.length === 0
        ? '没有改动，不跑模型。'
        : '没有模型被波及：改动的文件不在任何模型的导入闭包里，也不是登记表里的模块。');
    process.exit(0);
} else {
    console.log(`选中 ${selected.length}/${models.length} 个模型：`);
    for (const { model, reasons } of selected) {
        console.log(`  ${model}`);
        for (const reason of reasons) console.log(`    - ${reason}`);
    }
    filters = selected.map(entry => entry.model);
}

if (dryRun) process.exit(0);

const vitest = path.join(root, 'node_modules', 'vitest', 'vitest.mjs');
const result = spawnSync(process.execPath, [vitest, 'run', '-c', 'vitest.config.ts', ...filters], { cwd: root, stdio: 'inherit' });
process.exit(result.status ?? 1);
