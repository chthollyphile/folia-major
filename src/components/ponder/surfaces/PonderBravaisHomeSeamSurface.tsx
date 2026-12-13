import React from 'react';
import {
    Blinds,
    BrickWall,
    CircleHelp,
    Compass,
    Crosshair,
    DiscAlbum,
    Disc3,
    EyeOff,
    Folder,
    FolderPlus,
    FolderTree,
    FoldHorizontal,
    Heart,
    ListFilter,
    ListMusic,
    MicVocal,
    MonitorPlay,
    MoreHorizontal,
    PanelsTopLeft,
    Plug,
    Radio,
    RadioTower,
    RefreshCw,
    Search,
    Settings,
    Settings2,
    Shuffle,
    Sparkles,
    Volume2,
    X,
    type LucideIcon,
} from 'lucide-react';
import type { PonderRelativeRect } from '../../../types/ponder';
import PonderSurfaceStateLayer, { PonderSurfaceBase, type PonderSurfaceStateRegistrar } from './PonderSurfaceStateLayer';
import { relativeRectStyle } from './relativeRectStyle';
import {
    BRAVAIS_HOME_DOCK,
    BRAVAIS_HOME_DOCK_GUEST,
    BRAVAIS_HOME_DOCK_STAGE,
    BRAVAIS_HOME_GROUP_ROWS,
    BRAVAIS_HOME_SEAM_GEOMETRY as H,
    BRAVAIS_SEAM_WIDTHS,
    BRAVAIS_SEARCH_SEAM_GEOMETRY as S,
    BRAVAIS_TOOLS_GEOMETRY as T,
    bravaisSeamRect,
} from './ponderBravaisSeamGeometry';
import {
    BRAVAIS_SEAM_INK,
    BRAVAIS_SEAM_POPUP,
    BravaisWall,
    HorizontalGlyphs,
    SeamIcon,
    SeamPaper,
    TextBar,
    VerticalGlyphs,
    WallToolsButton,
    type BravaisSeamColors,
} from './ponderBravaisSeamParts';

// src/components/ponder/surfaces/PonderBravaisHomeSeamSurface.tsx
// bravais 首页：墙从中间裂开一道 272px 的宽信息条（视口 ≥ 1100px 时的样子），分两栏。左栏是书背：「书库」、折叠、
// 竖排的一级页签（全名），底部是账户头像与 app 工具一列（搜索、设置、队列、⋯）；右栏是目录页：章名（当前页签）、
// 目录式的二级切换、「直达」、贴着底的「本页工具」。没登录时账户入口是横跨两栏的腰封。更窄的窗口退回 120px 的窄缝，
// 这里不画。位置一律来自 ponderBravaisSeamGeometry，和 bravaisSeam.target.ts 的锚点是同一组数。
//
// 结果层都是「整面重画、替换上一屏」：缝换档时墙的两半要跟着让位，只叠一层新缝的话旧墙还露在两边。
// 「⋯」菜单也画进它那一屏里，而不是叠加层 —— 叠加层在一章里打开就收不回去了。
// 右下角的墙面工具按钮在最上面单独一层，不随换屏淡出；工具面板是叠在它上面的结果层。

type PonderBravaisHomeSeamSurfaceProps = {
    accent: string;
    line: string;
    outline: string;
    registerStateNode?: PonderSurfaceStateRegistrar;
};

// 一级页签是首页两级页签的组：Folia、当前在线音源、本地、Navidrome（西文的两个字小一号）。
const TAB_GLYPHS = [3, 2, 2, 4] as const;
const SMALL_TABS: readonly number[] = [0, 3];
const ONLINE_TAB = 1;
const LOCAL_TAB = 2;

/** 一行：图标 + 几个字的名字。 */
type Labelled = readonly [icon: LucideIcon, glyphs: number];

/** 目录（二级切换）：在线页签是歌单、推荐、探索、专辑；本地是文件夹、专辑、艺术家。 */
const ONLINE_SECTIONS: readonly LucideIcon[] = [ListMusic, Radio, Compass, DiscAlbum];
const LOCAL_SECTIONS: readonly LucideIcon[] = [Folder, DiscAlbum, MicVocal];
/** 直达：在线是我喜欢的音乐、私人 FM；本地是全部歌曲。 */
const ONLINE_JUMPS: readonly Labelled[] = [[Heart, 6], [RadioTower, 4]];
const LOCAL_JUMPS: readonly Labelled[] = [[ListMusic, 4]];
/**
 * 本页工具：「过滤当前页」「有限墙模式」排在最前，后面是这一页签自己的动作（在线的歌单页没有别的；本地：目录、导入文件夹、刷新）。
 * 行数与几何表的 BRAVAIS_HOME_PAGE_TOOL_ROWS 相同。
 */
const ONLINE_PAGE_TOOLS: readonly Labelled[] = [[ListFilter, 5], [BrickWall, 5]];
const LOCAL_PAGE_TOOLS: readonly Labelled[] = [[ListFilter, 5], [BrickWall, 5], [FolderTree, 2], [FolderPlus, 5], [RefreshCw, 2]];

type HomeSeamOptions = {
    tab: number;
    /** 本地页签：目录换成本地的三行，直达换成全部歌曲，本页工具多出目录、导入文件夹。 */
    local?: boolean;
    stage?: boolean;
    filtering?: boolean;
    popup?: 'menu';
    /** 没登录：头像换成横跨两栏的腰封，工具列和本页工具都让到腰封上面。 */
    guest?: boolean;
};

/** 小节名（直达、本页工具）：几个字 + 一道向右延伸的细线。 */
const GroupCaption: React.FC<{ glyphs: number; outline: string }> = ({ glyphs, outline }) => (
    <span className="flex items-center gap-[6%] px-[6%]">
        <HorizontalGlyphs count={glyphs} height="50%" color={BRAVAIS_SEAM_INK} opacity={0.5} />
        <span className="h-px flex-1" style={{ backgroundColor: outline }} />
    </span>
);

/** 目录页里的一组：小节名一行，下面每项一行（图标 + 名字）。行高与几何表的 BRAVAIS_HOME_GROUP_ROWS 同一组数。 */
const PageGroup: React.FC<{
    rect: PonderRelativeRect;
    marker: string;
    caption: number;
    rows: readonly Labelled[];
    colors: BravaisSeamColors;
}> = ({ rect, marker, caption, rows, colors }) => (
    <div
        {...{ [marker]: true }}
        className="grid"
        style={{
            ...relativeRectStyle(rect),
            gridTemplateRows: `${BRAVAIS_HOME_GROUP_ROWS.caption}fr repeat(${rows.length}, ${BRAVAIS_HOME_GROUP_ROWS.row}fr)`,
        }}
    >
        <GroupCaption glyphs={caption} outline={colors.outline} />
        {rows.map(([Icon, glyphs], index) => (
            <span key={index} className="my-[1px] flex items-center gap-[7%] rounded-[8px] px-[6%]">
                <Icon className="h-3 w-3 shrink-0 opacity-75" />
                <HorizontalGlyphs count={glyphs} height="36%" color={BRAVAIS_SEAM_INK} opacity={0.72} />
            </span>
        ))}
    </div>
);

/** 书背：「书库」、折叠、竖排页签（全名，选中的是一块实底）。 */
const SpineTop: React.FC<{ tab: number; outline: string }> = ({ tab, outline }) => (
    <>
        <span data-ponder-bravais-home-spine style={{ ...relativeRectStyle(H.spine), background: 'linear-gradient(90deg, rgba(255,255,255,0.015), rgba(255,255,255,0.06) 42%, rgba(255,255,255,0.02))', boxShadow: `inset -1px 0 0 ${outline}` }} />
        <span style={{ ...relativeRectStyle(H.spineHead), backgroundColor: outline }} />
        <span className="flex justify-center" style={relativeRectStyle(H.title)}>
            <HorizontalGlyphs count={2} height="70%" color={BRAVAIS_SEAM_INK} opacity={0.95} />
        </span>
        <SeamIcon rect={H.fold} icon={FoldHorizontal} marker="data-ponder-bravais-fold" />

        <div data-ponder-bravais-tabs style={relativeRectStyle(H.tabs)} />
        {H.tab.slice(0, TAB_GLYPHS.length).map((rect, index) => {
            const active = index === tab;
            return (
                <span
                    key={index}
                    data-ponder-bravais-tab={index}
                    data-active={active || undefined}
                    className="flex items-center justify-center rounded-[10px]"
                    style={{ ...relativeRectStyle(rect), backgroundColor: active ? 'rgba(255,255,255,0.13)' : undefined }}
                >
                    <VerticalGlyphs count={TAB_GLYPHS[index]} size={SMALL_TABS.includes(index) ? '8px' : '12px'} gap="2px" color={BRAVAIS_SEAM_INK} opacity={active ? 1 : 0.5} />
                </span>
            );
        })}
    </>
);

/** 目录页上半：章名、目录式的二级切换、直达。 */
const ContentsTop: React.FC<{ colors: BravaisSeamColors; local: boolean }> = ({ colors, local }) => {
    const { accent, outline } = colors;
    const sections = local ? LOCAL_SECTIONS : ONLINE_SECTIONS;
    return (
        <>
            <span data-ponder-bravais-home-contents style={relativeRectStyle(H.contents)} />
            <span className="flex items-center border-b px-[6%]" style={{ ...relativeRectStyle(H.heading), borderColor: outline }}>
                <HorizontalGlyphs count={2} height="56%" color={BRAVAIS_SEAM_INK} opacity={0.95} />
            </span>
            {/* 一项一行：序号、全名、图标；选中的那行是强调色、淡底。 */}
            <div data-ponder-bravais-sections className="contents">
                {sections.map((Icon, index) => {
                    const active = index === 0;
                    return (
                        <span
                            key={index}
                            data-ponder-bravais-section={index}
                            className="grid items-center rounded-[8px] px-[5%]"
                            style={{
                                ...relativeRectStyle(H.section[index]),
                                gridTemplateColumns: '20% 1fr 12%',
                                color: active ? accent : undefined,
                                backgroundColor: active ? 'rgba(255,255,255,0.07)' : undefined,
                            }}
                        >
                            <span className="text-[7px] font-bold tabular-nums" style={{ opacity: active ? 1 : 0.55 }}>{String(index + 1).padStart(2, '0')}</span>
                            <HorizontalGlyphs count={2} height="42%" color={active ? accent : BRAVAIS_SEAM_INK} opacity={active ? 0.95 : 0.6} />
                            <Icon className="h-3 w-3 justify-self-end" style={{ opacity: active ? 1 : 0.5 }} />
                        </span>
                    );
                })}
            </div>
            <PageGroup
                rect={local ? H.shortcuts : H.shortcutsOnline}
                marker="data-ponder-bravais-shortcuts"
                caption={2}
                rows={local ? LOCAL_JUMPS : ONLINE_JUMPS}
                colors={colors}
            />
        </>
    );
};

const HomeSeam: React.FC<{ colors: BravaisSeamColors; options: HomeSeamOptions }> = ({ colors, options }) => {
    const { accent, line, outline } = colors;
    const dock = options.guest ? BRAVAIS_HOME_DOCK_GUEST : options.stage ? BRAVAIS_HOME_DOCK_STAGE : BRAVAIS_HOME_DOCK;
    const local = Boolean(options.local);
    const pageToolsRect = local ? H.pageTools : options.guest ? H.pageToolsGuest : H.pageToolsOnline;
    return (
        <SeamPaper rect={bravaisSeamRect('home')} outline={outline} marker="data-ponder-bravais-home-seam">
            <SpineTop tab={options.tab} outline={outline} />
            <ContentsTop colors={colors} local={local} />

            {options.filtering && (
                <div data-ponder-bravais-filter className="flex items-center gap-[6%] border-b-2 px-[4%]" style={{ ...relativeRectStyle(H.filter), borderColor: accent }}>
                    <ListFilter className="h-3.5 w-3.5 shrink-0" style={{ color: accent }} />
                    <HorizontalGlyphs count={4} height="30%" color={BRAVAIS_SEAM_INK} opacity={0.95} />
                    <span className="ml-auto text-[8px] opacity-60">3</span>
                </div>
            )}
            <PageGroup
                rect={pageToolsRect}
                marker="data-ponder-bravais-page-tools"
                caption={4}
                rows={local ? LOCAL_PAGE_TOOLS : ONLINE_PAGE_TOOLS}
                colors={colors}
            />

            {/* 账户入口：登录了是工具列上面一颗头像（下面一道短线）；没登录是横跨两栏的腰封。 */}
            {options.guest ? (
                <div
                    data-ponder-bravais-obi
                    className="flex items-center gap-[5%] px-[6%]"
                    style={{
                        ...relativeRectStyle(dock.account),
                        background: `repeating-linear-gradient(-45deg, transparent 0 7px, rgba(255,255,255,0.07) 7px 8px), ${accent}`,
                        boxShadow: 'inset 0 1px 0 rgba(0,0,0,0.22), inset 0 -1px 0 rgba(0,0,0,0.22)',
                        color: 'rgba(9,9,11,0.85)',
                    }}
                >
                    <span className="flex aspect-square h-[60%] shrink-0 items-center justify-center rounded-full" style={{ backgroundColor: 'rgba(9,9,11,0.16)' }}>
                        <Plug className="h-[55%] w-[55%]" />
                    </span>
                    <span className="flex min-w-0 flex-1 flex-col gap-[5px]">
                        <TextBar width="62%" color="rgba(9,9,11,0.78)" className="h-1.5" />
                        <TextBar width="44%" color="rgba(9,9,11,0.5)" className="h-1" />
                    </span>
                </div>
            ) : (
                <div data-ponder-bravais-account className="flex flex-col items-center justify-between" style={relativeRectStyle(dock.account)}>
                    <span className="flex aspect-square h-[85%] items-center justify-center rounded-full text-[8px] font-bold" style={{ backgroundColor: line, boxShadow: `0 0 0 1px ${outline}` }}>p</span>
                    <span className="h-px w-[40%]" style={{ backgroundColor: outline }} />
                </div>
            )}

            <div data-ponder-bravais-tools style={relativeRectStyle(dock.tools)} />
            {/* 舞台开着时工具列最上面多一颗「舞台」，下面四颗不动。 */}
            {options.stage && <SeamIcon rect={dock.stage} icon={MonitorPlay} marker="data-ponder-bravais-stage-row" />}
            <SeamIcon rect={dock.search} icon={Search} marker="data-ponder-bravais-tool-search" />
            <SeamIcon rect={dock.settings} icon={Settings} marker="data-ponder-bravais-tool-settings" />
            <SeamIcon rect={dock.queue} icon={PanelsTopLeft} marker="data-ponder-bravais-tool-queue" />
            <SeamIcon rect={dock.more} icon={MoreHorizontal} marker="data-ponder-bravais-tool-more" pressed={options.popup === 'menu'} accent={accent} outline={outline} />
            <span style={{ ...relativeRectStyle(dock.footRule), backgroundColor: outline }} />

            {options.popup === 'menu' && (
                <div
                    data-ponder-bravais-menu
                    className="flex flex-col justify-evenly rounded-[10px] px-[5%]"
                    style={{ ...relativeRectStyle(H.menuPopup), backgroundColor: BRAVAIS_SEAM_POPUP, boxShadow: `0 0 0 1px ${outline}, 0 10px 30px rgba(0,0,0,0.5)` }}
                >
                    {/* 没排进本页工具的项在前（管理隐藏……），一道分隔线，app 级的去处在后（回到播放页）。 */}
                    <span className="flex items-center gap-[6%]">
                        <EyeOff className="h-3 w-3 shrink-0 opacity-75" />
                        <TextBar width="46%" color={line} className="h-1" />
                    </span>
                    <span className="h-px w-full" style={{ backgroundColor: outline }} />
                    <span className="flex items-center gap-[6%]">
                        <Disc3 className="h-3 w-3 shrink-0 opacity-75" />
                        <TextBar width="56%" color={line} className="h-1" />
                    </span>
                </div>
            )}
        </SeamPaper>
    );
};

/** 搜索态：⌕ 把首页信息条换成完整宽度（300px）的带框搜索框；和过滤的漏斗 + 下划线是两个样子。 */
const SearchSeam: React.FC<{ colors: BravaisSeamColors }> = ({ colors }) => {
    const { accent, line, outline } = colors;
    return (
        <SeamPaper rect={bravaisSeamRect('full')} outline={outline} marker="data-ponder-bravais-search-seam">
            <div className="flex items-center gap-[3%]" style={relativeRectStyle(S.crumbs)}>
                <HorizontalGlyphs count={2} height="46%" color={BRAVAIS_SEAM_INK} />
                <span className="text-[9px] opacity-50">›</span>
                <HorizontalGlyphs count={2} height="46%" color={BRAVAIS_SEAM_INK} />
                <span className="ml-auto"><TextBar width="40px" color={line} className="h-1" opacity={0.6} /></span>
            </div>
            <div data-ponder-bravais-search-box className="flex items-center gap-[4%] rounded-[10px] border px-[4%]" style={{ ...relativeRectStyle(S.box), borderColor: accent }}>
                <Search className="h-3.5 w-3.5 shrink-0 opacity-80" />
                <TextBar width="56%" color={line} className="h-1.5" />
                <X className="ml-auto h-3 w-3 shrink-0 opacity-55" />
            </div>
            <div className="flex flex-col gap-[14%]" style={relativeRectStyle(S.hint)}>
                <TextBar width="94%" color={line} className="h-1" opacity={0.55} />
                <TextBar width="70%" color={line} className="h-1" opacity={0.55} />
            </div>
            <span className="flex items-center justify-center gap-[8%] rounded-full" style={{ ...relativeRectStyle(S.submit), backgroundColor: accent }}>
                <Search className="h-3 w-3" style={{ color: 'rgba(9,9,11,0.85)' }} />
                <TextBar width="30%" color="rgba(9,9,11,0.7)" className="h-1" />
            </span>
        </SeamPaper>
    );
};

/** 一屏首页：两半墙加中间那道缝。 */
const HomeView: React.FC<{ colors: BravaisSeamColors; options: HomeSeamOptions; wall?: 'a' | 'b' }> = ({ colors, options, wall = 'a' }) => (
    <>
        <BravaisWall
            colors={colors}
            seamWidth={BRAVAIS_SEAM_WIDTHS.home}
            variant={wall}
            // 过滤中墙退化为以缝为中心的有限拼贴：离缝最近的几张还在，其余翻成墙面。
            keep={options.filtering ? { left: [0, 4], right: [0, 5] } : undefined}
        />
        <HomeSeam colors={colors} options={options} />
    </>
);

const ToolsPanel: React.FC<{ colors: BravaisSeamColors }> = ({ colors }) => {
    const { accent, line, outline } = colors;
    return (
        <div
            data-ponder-bravais-tools-panel
            className="rounded-[14px] border"
            style={{ ...relativeRectStyle(T.panel), borderColor: outline, backgroundColor: 'rgb(24,24,27)', boxShadow: '0 16px 40px rgba(0,0,0,0.5)' }}
        >
            {/* 一排纯图标的一次性动作：定位正在播放、打乱队列、生成主题、播放队列、前往 Lattice、前往播放页。 */}
            <div data-ponder-bravais-tools-quick className="grid grid-cols-6 gap-[3%]" style={relativeRectStyle(T.quick)}>
                {[Crosshair, Shuffle, Sparkles, ListMusic, PanelsTopLeft, Disc3].map((Icon, index) => (
                    <span key={index} className="flex items-center justify-center rounded-[8px]" style={{ backgroundColor: 'rgba(255,255,255,0.06)' }}>
                        <Icon className="h-3.5 w-3.5 opacity-80" />
                    </span>
                ))}
            </div>
            {/* 音量：和播放条上的是同一份。 */}
            <div data-ponder-bravais-tools-volume className="flex items-center gap-[5%]" style={relativeRectStyle(T.volume)}>
                <Volume2 className="h-3.5 w-3.5 shrink-0 opacity-75" />
                <span className="relative h-1.5 flex-1 rounded-full" style={{ backgroundColor: line }}>
                    <span className="absolute inset-y-0 left-0 w-[64%] rounded-full" style={{ backgroundColor: accent }} />
                </span>
                <span className="text-[8px] opacity-55">64%</span>
            </div>
            {/* 墙面外观：透光（三档轮换）、叠色、开灯 / 关灯。 */}
            <div data-ponder-bravais-tools-appearance className="flex flex-col justify-between" style={relativeRectStyle(T.appearance)}>
                <TextBar width="32%" color={line} className="h-1" opacity={0.55} />
                <span className="flex items-center gap-[5%]">
                    <Blinds className="h-3.5 w-3.5 shrink-0 opacity-75" />
                    <TextBar width="34%" color={line} className="h-1.5" />
                    <span className="ml-auto rounded-full px-[4%] py-[1%] text-[8px]" style={{ backgroundColor: 'rgba(255,255,255,0.1)' }}>· · ·</span>
                </span>
                <span className="flex items-center gap-[5%]">
                    <span className="h-3.5 w-3.5 shrink-0 rounded-[4px] border" style={{ borderColor: outline }} />
                    <TextBar width="40%" color={line} className="h-1.5" />
                    <span className="ml-auto h-3 w-6 rounded-full" style={{ backgroundColor: accent, opacity: 0.6 }} />
                </span>
                <span className="flex items-center justify-between rounded-full border px-[6%] py-[2%]" style={{ borderColor: outline }}>
                    <span className="text-[8px] opacity-70">ON</span>
                    <span className="text-[8px] opacity-35">OFF</span>
                </span>
            </div>
            {/* 快捷键说明在右下角。 */}
            <CircleHelp className="absolute bottom-[3%] right-[5%] h-3.5 w-3.5 opacity-50" />
        </div>
    );
};

const PonderBravaisHomeSeamSurface: React.FC<PonderBravaisHomeSeamSurfaceProps> = ({ accent, line, outline, registerStateNode }) => {
    const colors = { accent, line, outline };
    return (
        <div className="absolute inset-0 overflow-hidden" data-ponder-bravais-home-structure>
            <PonderSurfaceBase registerStateNode={registerStateNode}>
                <HomeView colors={colors} options={{ tab: ONLINE_TAB }} />
            </PonderSurfaceBase>

            {/* 换页签：整条信息条翻一次，墙整面换成本地那一页（同样的格子，换一批磁贴）。 */}
            <PonderSurfaceStateLayer state="home-local" registerStateNode={registerStateNode} replaces>
                <HomeView colors={colors} options={{ tab: LOCAL_TAB, local: true }} wall="b" />
            </PonderSurfaceStateLayer>

            <PonderSurfaceStateLayer state="menu-open" registerStateNode={registerStateNode} replaces>
                <HomeView colors={colors} options={{ tab: ONLINE_TAB, popup: 'menu' }} />
            </PonderSurfaceStateLayer>

            <PonderSurfaceStateLayer state="stage-on" registerStateNode={registerStateNode} replaces>
                <HomeView colors={colors} options={{ tab: ONLINE_TAB, stage: true }} />
            </PonderSurfaceStateLayer>

            <PonderSurfaceStateLayer state="filtering" registerStateNode={registerStateNode} replaces>
                <HomeView colors={colors} options={{ tab: ONLINE_TAB, filtering: true }} />
            </PonderSurfaceStateLayer>

            {/* 没登录：头像换成横跨书背和目录页的腰封，工具列与本页工具让到它上面。 */}
            <PonderSurfaceStateLayer state="guest" registerStateNode={registerStateNode} replaces>
                <HomeView colors={colors} options={{ tab: ONLINE_TAB, guest: true }} />
            </PonderSurfaceStateLayer>

            {/* 搜索态：缝展开成完整宽度，墙的两半跟着让开。 */}
            <PonderSurfaceStateLayer state="search-open" registerStateNode={registerStateNode} replaces>
                <BravaisWall colors={colors} seamWidth={BRAVAIS_SEAM_WIDTHS.full} />
                <SearchSeam colors={colors} />
            </PonderSurfaceStateLayer>

            {/* 工具按钮不随换屏淡出：它是墙上的浮层控件，和缝是哪一档无关。 */}
            <PonderSurfaceStateLayer state="tools-chrome" registerStateNode={registerStateNode} visible>
                <WallToolsButton rect={T.button} icon={Settings2} outline={outline} />
            </PonderSurfaceStateLayer>

            <PonderSurfaceStateLayer state="tools-open" registerStateNode={registerStateNode}>
                <WallToolsButton rect={T.button} icon={Settings2} outline={outline} pressed />
                <ToolsPanel colors={colors} />
            </PonderSurfaceStateLayer>
        </div>
    );
};

export default PonderBravaisHomeSeamSurface;
