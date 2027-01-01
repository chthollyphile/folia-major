// dev/dedicatus/suiteEntries.mjs
// D309 的登记表（checks/suiteEntries.mjs 读）：registry 用 eager glob 发现每套 suite 的 entry.ts，谁碰 registry 谁就加载
// 全部 entry。所以非默认 suite 的 entry 只能静态 import react，组件和 stage 一律 React.lazy(() => import('./…'))，
// 否则没选它的人也加载它的整套界面。默认 suite 是唯一的例外（首屏与移形换影，理由写在它的 entry.ts），
// 而且只限下面这份清单：新加的组件要么 lazy，要么写明原因加进来。

export const SUITES_DIR = 'src/library/suites';

/** 默认 suite 的目录名。 */
export const DEFAULT_SUITE = 'grid';

/** 默认 suite 的 entry 可以静态值导入的同目录模块（仓库内路径，不带扩展名）。 */
export const DEFAULT_SUITE_EAGER_IMPORTS = [
    'src/library/suites/grid/home/Grid3D',
    'src/library/suites/grid/collection/GridCollectionSurface',
    'src/library/suites/grid/artist/GridArtistSurface',
    // 账户 surface（A5）：登录弹窗与切换确认框，A4 时首页外壳里的账户宿主本来就即时 import 它们。
    'src/library/suites/grid/account/GridAccountSurface',
    'src/library/suites/grid/transitions/CollectionMorphOverlay',
    'src/library/suites/grid/transitions/gridHostTransitions',
    // 「完成」时忘掉布局记录（P4.5）：只碰 sessionStorage，依赖的两个键函数所在的模块上面几项本来就即时加载。
    'src/library/suites/grid/gridLayout',
];
