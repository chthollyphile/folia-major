// dev/dedicatus/storeEdges.mjs
// D313 的登记表（checks/storeCoupling.mjs 读）：store 之间的依赖。tsc 挡得住 import 一个不存在的东西，看不见的是两个
// 领域 store 之间多出一条新的依赖，一组互不相干的 store 就是这样变回一团的。下面每条边都有原因，新加一条要写同样的原因。
// store 指 src/stores/ 下的 .ts 文件，和 library core 里文件名是 use*Store 的（libraryLayers.mjs 的 state 层）；
// 名字是文件名去掉扩展名，在这些目录里不重复。

/** 谁都可以依赖的基础设施；它们自己依赖谁也不查。 */
export const STORE_INFRASTRUCTURE = ['storagePrimitives', 'useStatusMessageStore', 'visualizerSettingsPersistence', 'motionSignals'];

/** 经各样式、各背景的 tuning.ts / settings.ts 才够得着 store 的那个 store（它的字段由这些文件拼出来），和这些文件所在的目录。 */
export const TUNING_STORE = 'useVisualizerSettingsStore';
export const TUNING_DIR = 'src/components/visualizer/';
export const TUNING_FILE = /(^|\/)(tuning|settings)\.ts$/;

/** @type {{ from: string, to: string, why: string }[]} */
export const ALLOWED_STORE_EDGES = [
    {
        from: 'useVisualizerSettingsStore',
        to: 'useVisualizerAssetStore',
        why: '清掉 monet / cappella 的素材时要把它的 tuning 退回默认，所以设置 store 驱动素材 store。反过来的边故意没有：会成环。'
            + '这条边经样式的目录（cappella、monet、monet 背景）走，不是直接 import',
    },
    {
        from: 'useHomeLayoutSettingsStore',
        to: 'useHomeCardPositionStore',
        why: '关掉“记住首页卡片位置”要丢掉已经记下的位置，所以设置 store 驱动位置 store。反过来的边同样没有：位置 store 不 import 任何 store',
    },
    {
        from: 'useExploreFeedStore',
        to: 'exploreFeedMemory',
        why: '探索页跨会话的记忆（分区顺序、拿掉的合集）：是这个 store 自己的模块，不是另一个 store，放在它旁边。别处不 import 它',
    },
    {
        from: 'useSettingsModalStore',
        to: 'pinnedCommandPreferences',
        why: '命令面板三个固定位的规整和持久化：设置弹窗 store 自己的持久化模块，不是另一个 store，放在它旁边',
    },
];
