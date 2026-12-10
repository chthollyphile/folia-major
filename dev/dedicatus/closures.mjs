// dev/dedicatus/closures.mjs
// D114 的登记表（checks/closures.mjs 读）：从一个入口出发、运行时会加载到的文件（闭包）里不许出现什么。
// 起因：src/mods/folium 的 services.ts 和 api.ts 也被导出窗口加载，它们的闭包里多一个文件，导出窗口的包里就多一个；
// 宿主状态只能经主窗口注册的那一层（src/mods/runtime/ 下的 host*、omni/、equalizer/、visualizer/、queue/）进来。
//
// 每条：
//   entry     入口文件
//   dynamic   false：随入口一起加载的闭包（静态值导入，不走动态 import()）；true：连用到时才加载的代码块一起走
//   globs     写 false 时不走 import.meta.glob 收集来的边（默认走：仓库里的 glob 都是 eager 的）
//   forbidden 闭包里不许出现的文件（路径或正则）
//   contains  闭包里一定要有的文件：没走到它们，说明闭包变小了，上面的“不许出现”会安静地永远通过
//   packages  闭包里只有 only 列的文件可以 import 的 npm 包（only 里的文件也必须真的 import 了它）
//   why       报出来的话

const SERVICES = 'src/mods/folium/services.ts';
const API = 'src/mods/folium/api.ts';
const HOME_TABS = 'src/mods/folium/registries/homeTabs.ts';

/**
 * @type {{
 *   entry: string,
 *   dynamic: boolean,
 *   globs?: boolean,
 *   forbidden: (string | RegExp)[],
 *   contains?: string[],
 *   packages?: { match: RegExp, only: string[] }[],
 *   why: string,
 * }[]}
 */
export const CLOSURE_RULES = [
    {
        entry: SERVICES,
        dynamic: true,
        forbidden: [/^src\/stores\//, /^src\/mods\/runtime\/(?:host|queue\/)/],
        contains: [HOME_TABS],
        // 「不 import 任何 app store」成立，「不 import 任何 store」不成立：闭包里唯一的 zustand store 是模组侧的
        // 首页模组页面选中状态。多出别的 store 时，连同 services.ts 文件头的那段说明一起改。
        packages: [{ match: /^zustand(?:\/|$)/, only: [HOME_TABS] }],
        why: 'folium 的 services.ts 不 import app store，也不带只在主窗口装的宿主层：导出窗口也加载它',
    },
    {
        entry: API,
        dynamic: false,
        forbidden: [/^src\/services\/onlineMusic\//, /^src\/mods\/runtime\/(?:host|omni\/|queue\/)/],
        contains: ['src/mods/folium/omni/service.ts', 'src/mods/folium/omni/requestQuota.ts'],
        why: 'folium.omni：随 api.ts 加载的只有模组那一半；omni 一个就带进全部平台，读数据的宿主层只在主窗口装',
    },
    // globs: false：经 visualizer 的 registry（eager glob 收集各样式的 entry）走下去，machi 用到时才加载的那一块会经
    // services/analysis → wholeSongCheck 走到 omni.ts。这条规则原来的单测按 import 语句走、看不见 glob，所以只对
    // 不走 glob 的闭包成立；要不要把那条路也断掉另议。
    {
        entry: API,
        dynamic: true,
        globs: false,
        forbidden: ['src/services/onlineMusic/omni.ts', /^src\/mods\/runtime\/omni\//],
        why: 'folium.omni：api.ts 连用到时才加载的代码块也到不了 omni 和它的宿主层',
    },
    // 只在“随入口一起加载”的闭包上说音频设置 store：舞台图层用到时才加载的那一块本来就能走到它。
    {
        entry: API,
        dynamic: false,
        forbidden: ['src/stores/useAudioSettingsStore.ts', /^src\/mods\/runtime\/equalizer\//],
        contains: ['src/mods/folium/equalizer/service.ts'],
        why: 'folium.equalizer：随 api.ts 加载的只有模组那一半，读写音频设置 store 的宿主层只在主窗口装',
    },
    {
        entry: API,
        dynamic: true,
        forbidden: [/^src\/mods\/runtime\/equalizer\//],
        why: 'folium.equalizer：api.ts 连用到时才加载的代码块也到不了它的宿主层',
    },
    {
        entry: API,
        dynamic: false,
        forbidden: [/^src\/mods\/runtime\/visualizer\//],
        contains: ['src/mods/folium/visualizer/service.ts'],
        why: 'folium.visualizer：随 api.ts 加载的只有模组那一半，读写 visualizer 设置 store 的宿主层只在主窗口装',
    },
    {
        entry: API,
        dynamic: true,
        forbidden: [/^src\/mods\/runtime\/visualizer\//],
        why: 'folium.visualizer：api.ts 连用到时才加载的代码块也到不了它的宿主层',
    },
    // 只用 contains：Cloudflare Worker 上没有 Buffer，打进去的音乐平台后端和 MQTT codec 都要用，装它的那个文件得随入口加载。
    // 装没装上由 test/unit/onlineMusic/qqServerlessClosure.test.ts 执行这个文件来看。
    {
        entry: 'worker/index.ts',
        dynamic: false,
        forbidden: [],
        contains: ['worker/bufferGlobal.ts'],
        why: 'worker 入口随它一起加载 bufferGlobal.ts：Workers 上的音乐平台后端要用全局的 Buffer',
    },
];
