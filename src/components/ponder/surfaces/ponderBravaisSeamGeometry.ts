import type { PonderRelativeRect, PonderViewportRect } from '../../../types/ponder';

// src/components/ponder/surfaces/ponderBravaisSeamGeometry.ts
// bravais 信息条（缝）教程的几何表：PonderBravaisSeamSurface 和 bravaisSeam.target.ts 共用同一组数，
// 理由同 ponderSurfaceGeometry —— 两边各写一份百分比，高亮就会落在真实元素旁边。
//
// 单独成文件而不并进 ponderSurfaceGeometry：缝这一篇和「墙」那一篇（bravais-wall）是分头写的，
// 各管各的几何表，合并时不在同一个文件里抢行。
//
// 坐标系与 ponderSurfaceGeometry 相同：「所属容器的 0..1」。page 是整块合成界面；缝里的东西相对各自那一档的缝。
// 宽度按真实比例取：页面约 1066px 宽（1440 视口的 74%）时，首页宽信息条 272px ≈ 0.255、完整信息条 300px ≈ 0.28、
// 书脊 64px ≈ 0.06、列表面板 420px ≈ 0.40。首页画的是视口 ≥ 1100px 时的宽信息条（书背 + 目录页），
// 更窄的窗口退回 120px 的窄缝，教程不画那一档。

/** 合成界面在视口里的位置。与 Lattice / 网格页教程同一块，切教程时画面不跳。 */
export const BRAVAIS_SEAM_PAGE_RECT: PonderViewportRect = { left: 0.5, top: 0.11, width: 0.74, height: 0.64, anchorX: 'center' };

/** 各档缝在 page 里的宽度。 */
export const BRAVAIS_SEAM_WIDTHS = {
    home: 0.255,
    full: 0.28,
    spine: 0.06,
    panel: 0.40,
    hidden: 0,
} as const;

export type BravaisSeamWidthKey = keyof typeof BRAVAIS_SEAM_WIDTHS;

/** 缝与相邻磁贴之间、磁贴与磁贴之间的空隙（page 宽度的比例）。真实实现里两者相等（GAP × scale）。 */
export const BRAVAIS_WALL_GAP_X = 0.007;
export const BRAVAIS_WALL_GAP_Y = 0.011;
/** 墙上一格的宽高（page 比例）。高度按 1066 × 704 的页面算成像素意义上的正方形。 */
export const BRAVAIS_WALL_UNIT_X = 0.1;
export const BRAVAIS_WALL_UNIT_Y = 0.152;

/** 一档缝在 page 里的矩形：竖着贯穿整页，以中线为轴。 */
export const bravaisSeamRect = (key: BravaisSeamWidthKey): PonderRelativeRect => {
    const width = BRAVAIS_SEAM_WIDTHS[key];
    return { left: 0.5 - width / 2, width, top: 0, bottom: 0 };
};

/**
 * 半面墙上的磁贴，单位是格：c 是从缝边往外数第几列，r 是第几行，w/h 是占几格。
 * 两半各用一份图案，左右不对称，读起来才像一面墙而不是镜像。kind 决定画成内容磁贴还是墙面留白。
 */
export type BravaisWallTile = { c: number; r: number; w: number; h: number; accent?: boolean };

export const BRAVAIS_WALL_RIGHT: readonly BravaisWallTile[] = [
    { c: 0, r: 0, w: 2, h: 2, accent: true },
    { c: 2, r: 0, w: 1, h: 1 },
    { c: 3, r: 0, w: 1, h: 1 },
    { c: 4, r: 0, w: 1, h: 2 },
    { c: 2, r: 1, w: 2, h: 1 },
    { c: 0, r: 2, w: 1, h: 1 },
    { c: 1, r: 2, w: 1, h: 2 },
    { c: 2, r: 2, w: 2, h: 2, accent: true },
    { c: 4, r: 2, w: 1, h: 1 },
    { c: 0, r: 3, w: 1, h: 1 },
    { c: 4, r: 3, w: 1, h: 2 },
    { c: 0, r: 4, w: 2, h: 2 },
    { c: 2, r: 4, w: 1, h: 1 },
    { c: 3, r: 4, w: 1, h: 1 },
    { c: 2, r: 5, w: 2, h: 2 },
    { c: 4, r: 5, w: 1, h: 2 },
    { c: 0, r: 6, w: 1, h: 1 },
    { c: 1, r: 6, w: 1, h: 1 },
];

export const BRAVAIS_WALL_LEFT: readonly BravaisWallTile[] = [
    { c: 0, r: 0, w: 1, h: 1 },
    { c: 1, r: 0, w: 1, h: 1 },
    { c: 2, r: 0, w: 2, h: 2 },
    { c: 4, r: 0, w: 1, h: 1 },
    { c: 0, r: 1, w: 2, h: 2 },
    { c: 4, r: 1, w: 1, h: 2 },
    { c: 2, r: 2, w: 1, h: 1, accent: true },
    { c: 3, r: 2, w: 1, h: 1 },
    { c: 0, r: 3, w: 1, h: 1 },
    { c: 1, r: 3, w: 2, h: 2 },
    { c: 3, r: 3, w: 2, h: 2 },
    { c: 0, r: 4, w: 1, h: 2, accent: true },
    { c: 1, r: 5, w: 1, h: 1 },
    { c: 2, r: 5, w: 2, h: 2 },
    { c: 4, r: 5, w: 1, h: 1 },
    { c: 1, r: 6, w: 1, h: 1 },
    { c: 4, r: 6, w: 1, h: 1 },
];

/** 第一行往上探出去一点，墙看起来是无限往上下延伸的，而不是从页面顶边开始码。 */
const WALL_TOP_OFFSET = -0.045;

/**
 * 一张磁贴在 page 里的矩形。side 决定从缝的哪一边往外排：缝变宽时两半墙各自往外让，
 * 磁贴本身的尺寸不变 —— 和真实的「墙两半各自滑开」一致，而不是把磁贴挤窄。
 */
export const bravaisWallTileRect = (
    tile: BravaisWallTile,
    side: 'left' | 'right',
    seamWidth: number,
): PonderRelativeRect => {
    const edge = side === 'right' ? 0.5 + seamWidth / 2 + BRAVAIS_WALL_GAP_X : 0.5 - seamWidth / 2 - BRAVAIS_WALL_GAP_X;
    const width = tile.w * BRAVAIS_WALL_UNIT_X - BRAVAIS_WALL_GAP_X;
    const height = tile.h * BRAVAIS_WALL_UNIT_Y - BRAVAIS_WALL_GAP_Y;
    const offset = tile.c * BRAVAIS_WALL_UNIT_X;
    return {
        left: side === 'right' ? edge + offset : edge - offset - width,
        top: WALL_TOP_OFFSET + tile.r * BRAVAIS_WALL_UNIT_Y,
        width,
        height,
    };
};

/*
 * 首页宽信息条（272px）的排版先按 272 × 704 的缝量像素（页面 1066 × 704 时缝的大小），再换成缝的 0..1。
 * 横向就是真实的像素：左栏书背 76px，右栏目录页左右各留 12 / 14px；纵向比真实界面（视口 900 高、底下还让着播放条）
 * 压紧一些，行距和图标都小一号。
 */
const SEAM_PX_W = 272;
const SEAM_PX_H = 704;
const sx = (px: number) => Math.round((px / SEAM_PX_W) * 10000) / 10000;
const sy = (px: number) => Math.round((px / SEAM_PX_H) * 10000) / 10000;

/** 书背的宽度；目录页从这里起。 */
const SPINE_PX = 76;
/** 书背上的一颗图标（工具、折叠）：以书背中线为轴的正方形。 */
const spineIcon = (top: number, size = 34): PonderRelativeRect => (
    { left: sx(SPINE_PX / 2 - size / 2), top: sy(top), width: sx(size), square: true }
);
/** 书背上一段竖着的区域（页签、工具列、头像）：比图标两侧各宽 5px。 */
const spineBand = (top: number, height: number): PonderRelativeRect => (
    { left: sx(16), width: sx(SPINE_PX - 32), top: sy(top), height: sy(height) }
);
/** 目录页里的一行（章名、目录行、小节）：左右贴着目录页的留白。 */
const pageRow = (top: number, height: number): PonderRelativeRect => (
    { left: sx(SPINE_PX + 12), right: sx(14), top: sy(top), height: sy(height) }
);

/** 竖排页签：一格 58px 高、间距 6px，从 90px 起。第五格留给模组的首页页面。 */
const homeTab = (index: number): PonderRelativeRect => ({ left: sx(20), width: sx(36), top: sy(90 + index * 64), height: sy(58) });

/** 目录行：28px 高、间距 2px，从章名下面 62px 起。 */
const TOC_TOP = 62;
const TOC_PITCH = 30;
const tocRow = (index: number): PonderRelativeRect => pageRow(TOC_TOP + index * TOC_PITCH, 28);
/** 一组小节（直达、本页工具）：一行小节名（16px，含下面的空）加每项一行 28px。合成界面按这个比例分行。 */
export const BRAVAIS_HOME_GROUP_ROWS = { caption: 16, row: 28 } as const;
const groupHeight = (rows: number) => BRAVAIS_HOME_GROUP_ROWS.caption + rows * BRAVAIS_HOME_GROUP_ROWS.row;
/** 直达接在目录（sections 行）下面，隔 10px。 */
const jumpsRect = (sections: number, rows: number) => pageRow(TOC_TOP + sections * TOC_PITCH + 10, groupHeight(rows));
/** 本页工具贴着目录页底（bottom）往上排。 */
const pageToolsRect = (rows: number, bottom: number) => pageRow(bottom - groupHeight(rows), groupHeight(rows));

/** 本页工具的行数：在线页签（歌单页）是过滤当前页、有限墙模式；本地多出目录、导入文件夹、刷新。 */
export const BRAVAIS_HOME_PAGE_TOOL_ROWS = { online: 2, local: 5 } as const;

/** 目录页底（也是工具列最下面一颗的底边）：登录了在 680px，没登录时让到腰封上面。 */
const PAGE_BOTTOM_PX = 680;
const PAGE_BOTTOM_GUEST_PX = 606;

/**
 * 书背底部的账户入口与 app 工具一列（搜索、设置、队列、⋯；舞台开着时最上面多一颗舞台），以及目录页底
 * （本页工具贴着它往上排）。三种：登录了（头像在工具列上面）、舞台开着、没登录（头像换成横跨两栏的腰封，
 * 工具列和本页工具都让到腰封上面）。account 在没登录时就是腰封。
 */
const homeDock = (mode: 'signed-in' | 'stage' | 'guest') => {
    const guest = mode === 'guest';
    const size = 34;
    const pitch = 38;
    const bottom = guest ? PAGE_BOTTOM_GUEST_PX : PAGE_BOTTOM_PX;
    const at = (fromBottom: number) => bottom - size - fromBottom * pitch;
    const toolsTop = at(mode === 'stage' ? 4 : 3);
    /** 头像在工具列上面，隔一道短线。 */
    const avatarTop = toolsTop - 14 - size;
    return {
        stage: spineIcon(at(4), size),
        tools: spineBand(toolsTop - 4, bottom - toolsTop + 8),
        search: spineIcon(at(3), size),
        settings: spineIcon(at(2), size),
        queue: spineIcon(at(1), size),
        more: spineIcon(at(0), size),
        account: guest
            ? { left: 0, right: 0, top: sy(620), height: sy(52) }
            : spineBand(avatarTop, size + 6),
        /** 书背地脚那道细线（工具列下面；没登录时在腰封上面）。 */
        footRule: { left: sx(14), width: sx(SPINE_PX - 28), top: sy(guest ? 612 : 692), height: sy(1) },
    } satisfies Record<string, PonderRelativeRect>;
};

export const BRAVAIS_HOME_DOCK = homeDock('signed-in');
export const BRAVAIS_HOME_DOCK_STAGE = homeDock('stage');
export const BRAVAIS_HOME_DOCK_GUEST = homeDock('guest');

const { online: ONLINE_TOOL_ROWS, local: LOCAL_TOOL_ROWS } = BRAVAIS_HOME_PAGE_TOOL_ROWS;

export const BRAVAIS_HOME_SEAM_GEOMETRY = {
    /** 左栏书背（略深的一整条）与右栏目录页。 */
    spine: { left: 0, top: 0, bottom: 0, width: sx(SPINE_PX) },
    contents: { left: sx(SPINE_PX), right: 0, top: 0, bottom: 0 },
    /** 书背天头那道细线。 */
    spineHead: { left: sx(14), width: sx(SPINE_PX - 28), top: sy(10), height: sy(1) },
    title: { left: sx(18), width: sx(40), top: sy(22), height: sy(14) },
    fold: spineIcon(44, 28),
    tabs: spineBand(86, 4 * 64 + 58 + 8),
    /** 一级页签的位置（首页两级页签的组：Folia、当前在线音源、本地、Navidrome，示意图画前四个；第五个位置留给模组的首页页面）。 */
    tab: [homeTab(0), homeTab(1), homeTab(2), homeTab(3), homeTab(4)],
    /** 章名：当前页签的全名，下面一道细线。 */
    heading: pageRow(18, 34),
    /** 目录式的二级切换，一项一行（序号、全名、图标）：在线页签四行，本地三行。 */
    section: [tocRow(0), tocRow(1), tocRow(2), tocRow(3)],
    /** 本地那一页的目录（三行），教程高亮的是它。 */
    sections: pageRow(TOC_TOP - 2, 3 * TOC_PITCH + 2),
    /** 「直达」：本地一项（全部歌曲），接在三行目录下面；在线页签两项，接在四行目录下面。 */
    shortcuts: jumpsRect(3, 1),
    shortcutsOnline: jumpsRect(4, 2),
    /** 「本页工具」：本地五行、在线两行，贴着目录页底；没登录时让到腰封上面。 */
    pageTools: pageToolsRect(LOCAL_TOOL_ROWS, PAGE_BOTTOM_PX),
    pageToolsOnline: pageToolsRect(ONLINE_TOOL_ROWS, PAGE_BOTTOM_PX),
    pageToolsGuest: pageToolsRect(ONLINE_TOOL_ROWS, PAGE_BOTTOM_GUEST_PX),
    /** 过滤输入位：只在正在输入或有过滤词时出现，在本页工具上面。 */
    filter: pageRow(PAGE_BOTTOM_PX - groupHeight(ONLINE_TOOL_ROWS) - 8 - 28, 28),
    /** 「⋯」菜单：从「⋯」上方弹出，从书背往目录页伸，盖在本页工具上。 */
    menuPopup: { left: sx(8), width: sx(200), top: sy(558), height: sy(80) },
} satisfies Record<string, PonderRelativeRect | PonderRelativeRect[]>;

/** 首页的搜索态：缝展开成完整宽度（300px），相对那一档的缝。 */
export const BRAVAIS_SEARCH_SEAM_GEOMETRY = {
    crumbs: { left: 0.07, right: 0.07, top: 0.028, height: 0.03 },
    box: { left: 0.07, right: 0.07, top: 0.085, height: 0.058 },
    hint: { left: 0.07, right: 0.07, top: 0.162, height: 0.05 },
    submit: { left: 0.07, top: 0.232, width: 0.38, height: 0.052 },
} satisfies Record<string, PonderRelativeRect>;

/** 集合层的完整信息条（300px），相对那一档的缝。 */
export const BRAVAIS_STRIP_GEOMETRY = {
    /** ‹ 与面包屑那一行。 */
    crumbs: { left: 0.06, right: 0.06, top: 0.02, height: 0.045 },
    filter: { left: 0.06, right: 0.06, top: 0.08, height: 0.045 },
    title: { left: 0.04, right: 0.04, top: 0.142, height: 0.48 },
    meta: { left: 0.06, top: 0.652, width: 0.14, height: 0.022 },
    about: { left: 0.06, right: 0.06, top: 0.69, height: 0.085 },
    actions: { left: 0.06, right: 0.06, top: 0.79, height: 0.052 },
    star: { right: 0.06, top: 0.79, width: 0.1, height: 0.052 },
    list: { left: 0.06, top: 0.862, width: 0.27, height: 0.046 },
    more: { left: 0.36, top: 0.862, width: 0.27, height: 0.046 },
    /** 「⋯ 更多」：悬浮在按钮行上方，最后一项是「折叠信息条」。 */
    menu: { left: 0.06, width: 0.6, top: 0.575, height: 0.275 },
    menuFold: { left: 0.06, width: 0.6, top: 0.795, height: 0.05 },
} satisfies Record<string, PonderRelativeRect>;

/** 书脊（64px），相对那一档的缝。 */
export const BRAVAIS_SPINE_GEOMETRY = {
    back: { left: 0.2, top: 0.024, width: 0.6, square: true },
    fold: { left: 0.2, top: 0.088, width: 0.6, square: true },
    title: { left: 0.18, right: 0.18, top: 0.16, height: 0.38 },
    count: { left: 0.3, right: 0.3, top: 0.56, height: 0.06 },
    play: { left: 0.2, top: 0.84, width: 0.6, square: true },
    expand: { left: 0.2, top: 0.905, width: 0.6, square: true },
} satisfies Record<string, PonderRelativeRect>;

/** 折叠之后屏幕侧边那枚竖排标签，相对 page。 */
export const BRAVAIS_EDGE_TAB: PonderRelativeRect = { left: 0, top: 0.3, width: 0.034, height: 0.34 };

/** 列表面板（420px），相对那一档的缝。 */
export const BRAVAIS_PANEL_GEOMETRY = {
    crumbs: { left: 0.05, right: 0.05, top: 0.02, height: 0.045 },
    heading: { left: 0.05, top: 0.085, width: 0.5, height: 0.04 },
    toolbar: { left: 0.05, right: 0.05, top: 0.14, height: 0.045 },
    rows: { left: 0.05, right: 0.05, top: 0.2, height: 0.62 },
    hoverRow: { left: 0.05, right: 0.05, top: 0.2 + 0.0775 * 2, height: 0.0775 },
    footer: { left: 0.05, right: 0.05, top: 0.86, height: 0.05 },
} satisfies Record<string, PonderRelativeRect>;

/** 列表里悬停那一行对应的墙上磁贴（右半面墙第一列第三行），相对 page。 */
export const BRAVAIS_PANEL_LINKED_TILE = { side: 'right' as const, index: 5 };

/** 右下角的墙面工具（与 Lattice 同一颗按钮），相对 page。面板里的各块相对面板。 */
export const BRAVAIS_TOOLS_GEOMETRY = {
    button: { right: 0.016, bottom: 0.03, width: 0.046, square: true },
    panel: { right: 0.016, bottom: 0.12, width: 0.3, height: 0.56 },
    quick: { left: 0.06, right: 0.06, top: 0.05, height: 0.19 },
    volume: { left: 0.06, right: 0.06, top: 0.29, height: 0.1 },
    appearance: { left: 0.06, right: 0.06, top: 0.45, height: 0.43 },
} satisfies Record<string, PonderRelativeRect>;
