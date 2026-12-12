import { LIBRARY_CORE, libraryLayerOf } from '../mcp/ts-code-map/libraryLayers.mjs';
// dev/dedicatus/importPins.mjs
// 点名文件的 import 规矩（checks/importPins.mjs 读）：模块图的边界规则（rules.mjs）说的是“这一片不依赖那一片”，
// 这里说的是“这几个文件只许 / 不许 import 什么”，而且要看得见图里没有的目标：npm 包（react、framer-motion）和
// 不是代码的文件（src/assets）。所以按文件里写的说明符查，不走模块图。
//
// 每条：
//   code     报哪个代码
//   files    管哪些文件：路径数组（文件不在了要报，免得规则悄悄不管事），或者一个判断函数
//   present  用判断函数选文件时，点名几个一定要被选中的文件（同样防规则落空）
//   scope    'value' 只看运行时的导入（值导入、re-export、副作用导入、动态 import()）；'all' 连 `import type` 也算
//   forbidden(target, file)  target 是说明符解析出的仓库内路径（不带 .ts / .tsx），裸包名原样
//   requires 这个文件必须 import 的目标（同样的写法）
//   why      报出来的话

const layer = target => libraryLayerOf(target);
const inCore = layers => file => file.startsWith(LIBRARY_CORE) && layers.includes(layer(file));
const isState = target => layer(target) === 'state';

const CORE = 'src/library/core';
const GRID_HOME = 'src/library/suites/grid/home';

/**
 * @type {{
 *   code: string,
 *   files: string[] | ((file: string) => boolean),
 *   present?: string[],
 *   scope: 'value' | 'all',
 *   forbidden: (target: string, file: string) => boolean,
 *   requires?: string[],
 *   why: string,
 * }[]}
 */
export const IMPORT_PINS = [
    // core 里不含 React 的三层。组件目录由 rules.mjs 的 D201 管，这里补上图里看不见的两个包。
    {
        code: 'D201',
        files: inCore(['contract', 'model', 'service']),
        scope: 'value',
        forbidden: target => target === 'react' || target === 'framer-motion',
        why: 'core 的契约、纯变换和 service 不含 React，也不含动画库',
    },
    {
        code: 'D201',
        files: inCore(['binding']),
        present: [`${CORE}/collection/mutations/useCollectionMutations.ts`],
        scope: 'value',
        forbidden: target => target === 'framer-motion',
        why: 'core 的 React 绑定不带动画库：动画是 suite 的事',
    },
    {
        code: 'D208',
        files: ['src/library/registry.ts'],
        scope: 'all',
        forbidden: target => !(target === 'react' || ['contract', 'model'].includes(layer(target) ?? '')),
        why: 'registry 只做发现：除了 React 的类型，只引用 core 的契约和纯规则（suite 的 entry 由 glob 收集）',
    },
    // 登录弹窗、确认框和它们的展示组件属于渲染 account surface 的那套 suite；宿主只经 registry 解析。
    {
        code: 'D209',
        files: ['src/library/app/LibraryAccountHost.tsx'],
        scope: 'all',
        forbidden: target => /^src\/(components|assets)\//.test(target) || target === 'framer-motion',
        requires: ['src/library/registry'],
        why: '账户宿主不认任何一套 suite 的组件：account surface 经 registry 解析',
    },
    // 来源 / 页签、在线首页数据、导入、Navidrome 概览、文件夹树都在 core；网格的首页视图只做展示。
    {
        code: 'D210',
        files: ['Grid3D.tsx', 'LocalGrid3DView.tsx', 'NavidromeGrid3DView.tsx'].map(name => `${GRID_HOME}/${name}`),
        scope: 'all',
        forbidden: target => /^src\/services\/(localMusicService|foliaPlaylist\/\w+|localLibraryDirectoryTree|localLibraryAvailability|navidromeService)$/.test(target)
            || target === 'src/hooks/useLocalLibraryCatalog',
        why: '网格的首页视图不直接调本地曲库 / Navidrome 的 service：数据由 core 的首页编排给',
    },
    // 歌手页的数据是宿主持有的歌手资源（core/artist/artistResource.service），本地歌手由宿主的 catalog 派生。
    {
        code: 'D210',
        files: file => file.startsWith('src/library/suites/grid/artist/'),
        present: ['src/library/suites/grid/artist/ArtistGridView.tsx'],
        scope: 'all',
        forbidden: target => /^src\/services\/(onlineMusic\/omni|navidromeService|localCoverAssetUrl|playbackAdapters)$/.test(target)
            || target === 'src/hooks/useLocalLibraryCatalog',
        why: '网格的歌手页自己不加载数据：歌手资源由宿主传入',
    },
    // 下面三条：service 只用注入的上游，默认装配集中在各自的 *Deps.service.ts，单测不经过它。
    {
        code: 'D211',
        files: [`${CORE}/artist/artistResource.service.ts`],
        scope: 'value',
        forbidden: target => /onlineMusic\/omni$|navidromeService$|\/stores\//.test(target) || isState(target),
        why: '歌手资源只用注入的上游：omni、Navidrome 和 store 在 artistResourceDeps 里装配',
    },
    {
        code: 'D211',
        files: [`${CORE}/account/providerLoginSession.service.ts`, `${CORE}/account/providerAccountController.service.ts`],
        scope: 'all',
        forbidden: target => /onlineMusic\/omni$|\/stores\/|^react$/.test(target) || isState(target),
        why: '扫码会话和账户 controller 只经注入的端口工作：omni 和 store 在 providerAccountDeps 里装配',
    },
    {
        code: 'D211',
        files: [`${CORE}/collection/mutations/collectionMutations.service.ts`],
        scope: 'value',
        forbidden: target => /onlineMusic\/omni$|\/db$|\/stores\//.test(target) || isState(target),
        why: '变更动作层只用注入的 omni 子集和缓存删除函数：默认装配在 collectionMutationDeps',
    },
];
