import { edgeKey } from '../mcp/ts-code-map/graph/modules.mjs';
import { LIBRARY_CORE, libraryLayerOf } from '../mcp/ts-code-map/libraryLayers.mjs';
// dev/dedicatus/rules.mjs
// 分层边界规则的唯一来源：左边不该在运行时依赖右边，每条带一个 Dedicatus 代码。
// 代码地图（dev/mcp/ts-code-map/codemap.mjs）和 Dedicatus 的边界检查都从这里读。
// 只看值导入——`import type` 在运行时不存在，把它算成违规会产生大量假警报
// （比如 stores 只是 `import type { PanelTab }` 就会被误判成依赖了组件）。带 `types: true` 的规则例外：
// 它管的是编译边界（音源模组只对着公开类型编译），或者两层之间连类型也不该互相认识（wall 引擎、library 的分层、
// 界面与平台内部），`import type` 也算。
// 一条边只按第一条命中的规则报，所以管得窄的规则（点名文件的）排在管得宽的前面。

export const BOUNDARY_RULES = [
    { code: 'D101', from: /^src\/stores\//, to: /^src\/(components|library\/(suites|app))\//, why: 'store 不应依赖组件' },
    {
        code: 'D102',
        from: /^src\/utils\//,
        to: /^src\/(components|hooks|stores|library\/(suites|app|core\/(state|bindings)))\//,
        why: '纯变换不应依赖 UI 或状态',
    },
    {
        code: 'D103',
        from: /^src\/types/,
        to: /^src\/(components|hooks|stores|services|library\/(suites|app|core\/(services|state|bindings)))\//,
        why: '契约层不应依赖实现',
    },
    { code: 'D104', from: /^src\/services\//, to: /^src\/(components|library\/(suites|app))\//, why: 'service 不应依赖组件' },
    // 共享 wall 引擎与内容无关：Lattice 与资料库 suite 都用它。类型依赖同样会把两边绑死，所以连 `import type` 一起查。
    {
        code: 'D105',
        from: /^src\/components\/wall\//,
        to: /^src\/(components\/app|library)\//,
        types: true,
        why: 'wall 引擎不应依赖 Lattice（components/app）或资料库',
    },
    // 歌词两条，一个代码：解析只经 parserCore，lrcParser / yrcParser 是留给旧调用方式的两个包装，src 里的代码不再 import 它们；
    // 多个歌词来源的编排（autoMatchBestLyric、lyricMatchSources）不问“当前平台”，来源由调用方传进来，自己不碰 omni。
    {
        code: 'D113',
        from: /^src\//,
        to: /^src\/(utils\/(lrcParser|yrcParser)|services\/onlineMusic\/omni)\.ts$/,
        types: true,
        when: (from, to) => (LEGACY_LYRIC_PARSERS.test(to) ? !LEGACY_LYRIC_PARSERS.test(from) : LYRIC_ORCHESTRATION.test(from)),
        why: '歌词解析经 parserCore（不 import 旧的 lrcParser / yrcParser 包装）；歌词多来源编排不依赖当前平台的 omni',
    },
    // 失败分类（failure/）是各平台共用的：它只认 src/types、utils 和 onlineMusic 根上的共用文件（omni 等），
    // 不认别的 service，也不认任何一个平台（平台的目录、sources/）。平台名字由 D123 管（这个目录没有登记额度）。
    {
        code: 'D115',
        from: /^src\/services\/onlineMusic\/failure\//,
        to: /^(sources\/|src\/services\/(?!onlineMusic\/(failure\/|[^/]+$)))/,
        types: true,
        why: '失败分类不依赖别的 service，也不依赖任何平台',
    },
    {
        code: 'D110',
        from: /^src\/(components|hooks|stores|library\/(core|suites|app))\//,
        // Folium 2.0：平台的代码从 src/services/onlineMusic/<id>/ 逐家搬进 sources/<id>/（S5），搬的过程中两边都查。
        // providerRegistry 是平台的登记表：界面要平台列表时问 omni。连 `import type` 也算：平台内部的类型进了界面，
        // 界面就跟着那个平台的数据形状走了。
        to: /^(src\/services\/onlineMusic\/(.*(Provider|Transport)|providerRegistry)\.ts|sources\/.*)$/,
        types: true,
        when: from => !from.startsWith(LIBRARY_CORE) || ['state', 'binding'].includes(libraryLayerOf(from)),
        why: '普通调用应经过 omni，不应直连 provider adapter/transport',
    },
    // Folium 2.0 方案 §6.1：仓库里的音源模组（sources/<id>/）只用公开接口。`types: true`：连 `import type` 也算，
    // 它们只对着 mods/folium.d.ts 和 kit 编译（sources/tsconfig.json 没有 @/ 别名，相对路径的 import type 在这里拦）。
    {
        code: 'D130',
        from: /^sources\//,
        to: /^(src|electron|shared)\//,
        types: true,
        why: '音源模组只用公开接口（mods/folium.d.ts、@folia/folium-source-kit），不 import 宿主',
    },
    {
        code: 'D131',
        from: /^(src|electron|shared)\//,
        to: /^sources\//,
        when: (from, to) => !(from.startsWith('src/services/onlineMusic/web/') && /^sources\/[^/]+\/core\//.test(to)),
        why: '宿主只经 src/services/onlineMusic/web/* 用 sources/*/core（网页版的 adapter），别处经模组运行时和 omni',
    },
    {
        code: 'D132',
        from: /^sources\/[^/]+\//,
        to: /^sources\/[^/]+\//,
        types: true,
        when: (from, to) => sourceOf(from) !== sourceOf(to),
        why: '音源模组之间不互相 import：各自打成自己的 bundle，共用的放 packages/folium-source-kit',
    },
    // 宿主的匿名歌词保底（packages/lyric-fallback）只经它的功能目录接进来：那里决定什么时候能问一个平台（开关、构建、
    // 熔断）、请求怎么发出去（中转），别处直接用包就绕过了这些。包自己的文件和测试不算。连 `import type` 也算：
    // 保底的形状是这个功能的内部细节，别处要的是宿主自己的歌和歌词。
    {
        code: 'D133',
        from: /^(?!(src\/services\/lyricFallback|packages\/lyric-fallback|test)\/)/,
        to: /^packages\/lyric-fallback\//,
        types: true,
        why: '匿名歌词保底包只经 src/services/lyricFallback/ 取用：开关、熔断和中转都在那里',
    },
    // src/library：headless core 与 UI suites 分开。core 按功能分文件夹，层由文件名说（libraryLayers.mjs），
    // 与老目录一一对应——contract≈types、model≈utils、service≈services、state≈stores、binding≈hooks；
    // suites/*、app 与 registry 是 UI，地位等同 components（见 UI_DIRS）。这几条连 `import type` 也算：
    // 换一套 suite 不该牵动 core，类型上认识了也一样会牵动。
    {
        code: 'D201',
        from: /^src\/library\/core\//,
        to: /^src\/(components\/|library\/(suites\/|app\/|registry\.))/,
        types: true,
        why: 'library core 不应依赖 UI（suites、app、registry、components）',
    },
    {
        code: 'D202',
        from: /^src\/library\/core\//,
        to: /^src\/(?!types)/,
        when: (from, to) => libraryLayerOf(from) === 'contract' && libraryLayerOf(to) !== 'contract',
        types: true,
        why: 'core 的契约（*.contract）只引用别的契约与 src/types 的数据类型',
    },
    {
        code: 'D203',
        from: /^src\/library\/core\//,
        to: /^src\/(components|hooks|stores|services|library\/core)\//,
        when: (from, to) => libraryLayerOf(from) === 'model'
            && (!to.startsWith(LIBRARY_CORE) || ['service', 'state', 'binding'].includes(libraryLayerOf(to))),
        types: true,
        why: 'core 的纯变换（model）是叶子：不读状态、不调 service、不碰绑定',
    },
    {
        code: 'D204',
        from: /^src\/library\/core\//,
        to: /^src\/(hooks|library\/core)\//,
        when: (from, to) => ['service', 'state'].includes(libraryLayerOf(from)) && (to.startsWith('src/hooks/') || libraryLayerOf(to) === 'binding'),
        types: true,
        why: 'core 的 service 与 state 不应依赖 React 绑定',
    },
    {
        code: 'D205',
        from: /^src\/library\/suites\//,
        to: /^src\/library\/suites\//,
        when: (from, to) => suiteOf(from) !== suiteOf(to),
        types: true,
        why: 'suite 之间互不依赖',
    },
    {
        code: 'D206',
        from: /^src\/library\/suites\//,
        to: /^src\/library\/core\//,
        when: (_from, to) => libraryLayerOf(to) === 'service',
        types: true,
        why: 'suite 不直接用 core 的 service：资源与控制器由宿主（app）创建后传入',
    },
    {
        code: 'D207',
        from: /^src\/(?!library\/(suites\/|registry\.))/,
        to: /^src\/library\/suites\//,
        types: true,
        why: 'suite 只经 registry 使用：宿主与外壳按 surface 解析，不直接 import 某套 suite',
    },
];

/** 旧的歌词解析包装自己：它们互相和自己不算 D113。 */
const LEGACY_LYRIC_PARSERS = /^src\/utils\/(lrcParser|yrcParser)\.ts$/;
/** 歌词多来源的编排：它们不 import omni（D113）。 */
const LYRIC_ORCHESTRATION = /^src\/utils\/lyrics\/(autoMatchBestLyric|lyricMatchSources)\.ts$/;

/** `sources/<id>/...` 的音源目录名。 */
const sourceOf = file => /^sources\/([^/]+)\//.exec(file)?.[1] ?? null;

/** `src/library/suites/<id>/...` 的 suite id。 */
const suiteOf = file => /^src\/library\/suites\/([^/]+)\//.exec(file)?.[1] ?? null;

/**
 * 按目录算作 UI 的地方。命中规则、目标却不含 UI 的边记为「目录归属存疑」（D190）：依赖方向没问题，
 * 是纯模块住进了 UI 目录（修法是把它挪进 core 对应的功能文件夹或 utils，不是改依赖）。
 */
export const UI_DIRS = /^src\/(components\/|library\/(suites\/|app\/|registry\.))/;

/**
 * D190 的例外：用相对路径的 `import.meta.glob` 收集同目录文件的注册表。它必须和被收集的文件住在一起，
 * 挪出 UI 目录 glob 就找不到它们（被找的文件按 file-modularization 也不能挪），所以 D190 的修法（挪目录）对它不成立。
 * 指向这里登记的文件、目标又不含 UI 的边不报 D190；目标含 UI 时照常按规则报。
 * 2026-11-17 维护者在 Coven Op. 2 的升级 e1 里定下；新加一条要写明 glob 收集的是什么。
 */
export const GLOB_PINNED_REGISTRIES = [
    { file: 'src/components/visualizer/tuningRegistry.ts', why: "eager glob 收集 './*/tuning.ts' 和 './backgrounds/*/{tuning,settings}.ts'" },
];

export const ruleMatches = (rule, from, to) => rule.from.test(from) && rule.to.test(to) && (!rule.when || rule.when(from, to));

/**
 * 哪些模块在运行时真的会把 React 拉进来。
 *
 * 规则只能看路径，而路径会撒谎：`components/visualizer/colorMix.ts` 是零依赖的纯色彩数学，
 * 只是住在 components 目录下。反过来 `components/visualizer/registry.tsx` 看着人畜无害，
 * 实际用 eager glob 拉进 13 个 renderer。所以「是不是 UI」要从依赖图推，不能从目录猜。
 *
 * 种子是值导入 react 的文件，沿值导入边向依赖方传染（`import type` 不传染，运行时不存在）。
 */
export function computeUiModules(graph) {
    const tainted = new Set(graph.uiSeeds);
    const queue = [...graph.uiSeeds];
    while (queue.length > 0) {
        const current = queue.pop();
        for (const dependent of graph.reverse.get(current) ?? []) {
            if (tainted.has(dependent)) continue;
            if (graph.typeOnly.has(edgeKey(dependent, current))) continue;
            tainted.add(dependent);
            queue.push(dependent);
        }
    }
    return tainted;
}
