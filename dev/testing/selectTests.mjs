import { isGuide, isTestFile, testScope } from '../../.github/scripts/triage/lib/testScope.mjs';
import { FORMAL_MODELS } from '../dedicatus/formalModels.mjs';
import { TEST_FILE_READS } from '../dedicatus/testFileReads.mjs';
import { closure, edgeKey } from '../mcp/ts-code-map/graph/modules.mjs';
// 本地和 PR 共用的测试选择器。null 表示交给 Vitest 全量发现，空数组表示无需运行。
const full = reason => ({ filters: null, reason });

// Vitest 插件在构建时生成的导入边，静态图只能看到 virtual: 模块名。
function addVirtualImports(reverse, files) {
    const web = 'src/services/onlineMusic/web/';
    const search = 'src/components/command-palette/search/commandSearchIndex.ts';
    for (const file of files) {
        if (file.startsWith(web) && file !== web + 'index.ts') {
            reverse.set(file, [...(reverse.get(file) ?? []), web + 'index.ts']);
        }
        if (file === 'src/i18n/locales/zh-CN.ts'
            || file.startsWith('src/components/command-palette/commands/')
            || file === 'src/components/command-palette/commandFactories.ts'
            || /^src\/library\/suites\/[^/]+\/(entry|chromeActions)\.ts$/.test(file)
            || /^src\/components\/visualizer\/(backgrounds\/)?[^/]+\/entry\.tsx$/.test(file)) {
            reverse.set(file, [...(reverse.get(file) ?? []), search]);
        }
    }
}

/** 每个改动都要有自己的命中，不能让一个有覆盖的文件掩盖另一个漏掉的文件。 */
export function selectTests(files, loadGraph, usesBuiltinSources) {
    const scope = testScope(files);
    if (scope === 'full') return full('涉及公共输入、删除、改名或未建模的路径');
    const changed = files.map(file => file.filename).filter(file => !isGuide(file));
    if (changed.every(isTestFile)) return limited(changed, scope === 'guides' ? '仅指南' : '仅测试文件');
    const graph = loadGraph();
    // 纯类型边由 tsc 检查，运行时不会加载。沿反向边走时，导入者是边的起点。
    const reverse = new Map();
    for (const [target, importers] of graph.reverse) {
        reverse.set(target, [...importers].filter(file => !graph.typeOnly.has(edgeKey(file, target))));
    }
    addVirtualImports(reverse, graph.files);
    const tests = graph.files.filter(isTestFile);
    const selected = new Set();
    let marked;
    for (const filename of changed) {
        if (!graph.fileSet.has(filename)) return full('改动未进入模块图');
        const affected = closure({ reverse }, [filename], 'reverse', Infinity);
        const hits = tests.filter(test => test === filename || affected.has(test));
        if (filename.startsWith('src/')) {
            // setupFiles 中的动态注册没有从测试文件指向 helper 的静态边。
            if (affected.has('test/unit/helpers/builtinSources.ts')) {
                marked ??= tests.filter(usesBuiltinSources);
                hits.push(...marked);
            }
            // 模型可能通过替身或运行时加载被测模块。
            for (const { module, model } of FORMAL_MODELS) {
                if (module === filename || affected.has(module)) hits.push(model);
            }
        }
        if (!hits.length) return full('有文件无法追溯到测试');
        for (const test of hits) selected.add(test);
    }
    // 这两个测试通过扫描器间接读取源码，没有登记在直接读文件的清单中。
    selected.add('test/unit/dedicatus/contracts/storageKeys.test.ts');
    selected.add('test/unit/settingsTransfer/settingsCatalogCoverage.test.ts');
    // 资料库的分层和入口约束检查目录形状，也覆盖旧目录下新建的转发文件。
    if (changed.some(file => /^src\/(library\/|(?:utils|services|hooks)\/libraryUi\/|types\/library(?:Ui|Collection)\.ts$)/.test(file))) {
        selected.add('test/unit/library/layerBoundaries.test.ts');
        selected.add('test/unit/library/suiteEntries.test.ts');
    }
    if (changed.some(file => file.startsWith('src/mods/folium/'))) {
        selected.add('test/unit/mod-system/foliumApiDocs.test.ts');
        selected.add('test/unit/mod-system/foliumAuthorTools.test.ts');
    }
    // 契约核对不一定产生 import 边。
    for (const { file, kind } of TEST_FILE_READS) {
        if (kind === 'contract' && isTestFile(file)) selected.add(file);
    }
    return limited([...selected], '按反向依赖和登记表选择');
}

function limited(filters, reason) {
    // 避免 Windows 命令行截断，也避免把大清单塞进 Actions 输出。
    if (Buffer.byteLength(JSON.stringify(filters)) > (process.platform === 'win32' ? 20000 : 80000)) return full('影响范围过大');
    return { filters: filters.sort(), reason };
}
