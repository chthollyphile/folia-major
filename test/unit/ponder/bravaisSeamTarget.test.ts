import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { findPonderTarget } from '@/components/ponder/ponderRegistry';
import PonderSurfaceContents from '@/components/ponder/PonderSurfaceContents';
import {
    BRAVAIS_HOME_DOCK,
    BRAVAIS_HOME_DOCK_GUEST,
    BRAVAIS_HOME_DOCK_STAGE,
    BRAVAIS_HOME_SEAM_GEOMETRY as H,
    BRAVAIS_SEAM_WIDTHS,
    BRAVAIS_WALL_LEFT,
    BRAVAIS_WALL_RIGHT,
    bravaisSeamRect,
    bravaisWallTileRect,
    type BravaisSeamWidthKey,
} from '@/components/ponder/surfaces/ponderBravaisSeamGeometry';
import type { PonderRelativeRect, PonderSurfaceKind } from '@/types/ponder';

// test/unit/ponder/bravaisSeamTarget.test.ts
// bravais 信息条那一篇（bravais-seam）的形状：章节顺序、指针命中的属性真的挂在缝上、
// 合成界面画出了字幕在讲的那些东西，以及几何上「墙不压进缝、首页宽信息条的书背与目录页各守一栏、栏里各段不互相叠」。


const renderSurface = (kind: PonderSurfaceKind) => renderToStaticMarkup(
    React.createElement(PonderSurfaceContents, {
        kind,
        accent: '#ff3366',
        line: 'rgba(255,255,255,0.1)',
        outline: 'rgba(255,255,255,0.2)',
    }),
);

/**
 * 首页信息条的宽高比（缝宽 / 缝高，按 1066 × 704 的页面）：square 的矩形高度按像素宽度推，
 * 换成缝的 0..1 要乘上它。
 */
const HOME_SEAM_ASPECT = (BRAVAIS_SEAM_WIDTHS.home * 1066) / 704;

/** 竖直方向的 [top, bottom]（top + height、top + bottom 或 square 写的矩形）。 */
const span = (rect: PonderRelativeRect): [number, number] => {
    const top = rect.top ?? 0;
    if (rect.square) return [top, top + rect.width! * HOME_SEAM_ASPECT];
    return [top, rect.height !== undefined ? top + rect.height : 1 - (rect.bottom ?? 0)];
};

/** 水平方向的 [left, right]（left + width 或 left + right 写的矩形）。 */
const hspan = (rect: PonderRelativeRect): [number, number] => {
    const left = rect.left ?? 0;
    return [left, rect.width !== undefined ? left + rect.width : 1 - (rect.right ?? 0)];
};

/** 从上到下排的几段：后一段的顶不高于前一段的底。 */
const expectStacked = (rects: readonly PonderRelativeRect[], name: string) => {
    for (let index = 1; index < rects.length; index += 1) {
        expect(span(rects[index])[0], `${name} 第 ${index} 段`).toBeGreaterThanOrEqual(span(rects[index - 1])[1]);
    }
};

describe('bravais-seam target', () => {
    const target = findPonderTarget('bravais-seam');

    it('注册了，归在「浏览」，并指向墙那一篇', () => {
        expect(target).not.toBeNull();
        expect(target!.category).toBe('browsing');
        expect(target!.relatedTargetIds).toContain('bravais-wall');
    });

    it('六章：三档、集合页、首页导航、账户与工具格、过滤与搜索、墙面工具', () => {
        expect(target!.scenes.map(scene => scene.id)).toEqual([
            'bravais-seam-levels',
            'bravais-seam-collection',
            'bravais-seam-home-navigation',
            'bravais-seam-home-dock',
            'bravais-seam-filter',
            'bravais-seam-tools',
        ]);
    });

    it('指针停在缝上（含折叠后的侧边标签）就命中：选择器用的是缝自己挂的属性', () => {
        expect(target!.hoverSelector).toBe('[data-bravais-seam], [data-bravais-seam-tab]');
    });

    it('首页宽信息条画出书背（竖排页签、头像、app 工具一列）与目录页（目录、直达、本页工具）', () => {
        const markup = renderSurface('bravais-seam-home');
        expect(markup).toContain('data-ponder-surface-kind="bravais-seam-home"');
        expect(markup.match(/data-ponder-bravais-tab="\d"/g)?.length).toBeGreaterThanOrEqual(5);
        for (const marker of ['home-spine', 'home-contents', 'tool-search', 'tool-settings', 'tool-queue', 'tool-more', 'account', 'sections', 'shortcuts', 'page-tools']) {
            expect(markup, marker).toContain(`data-ponder-bravais-${marker}`);
        }
        // 结果层也预先画好：「⋯」菜单、舞台那一颗、过滤位、没登录时的腰封、搜索态、工具面板。
        for (const marker of ['menu', 'stage-row', 'filter', 'obi', 'search-seam', 'tools-panel']) {
            expect(markup, marker).toContain(`data-ponder-bravais-${marker}`);
        }
    });

    it('集合页画出完整信息条，以及书脊、折叠标签、列表面板几档', () => {
        const markup = renderSurface('bravais-seam-strip');
        expect(markup).toContain('data-ponder-surface-kind="bravais-seam-strip"');
        for (const marker of ['strip', 'crumbs', 'title', 'about', 'actions', 'list', 'more', 'strip-menu', 'spine', 'edge-tab', 'panel']) {
            expect(markup, marker).toContain(`data-ponder-bravais-${marker}`);
        }
    });

    it.each(Object.keys(BRAVAIS_SEAM_WIDTHS) as BravaisSeamWidthKey[])('%s 档：墙的两半不压进缝里', key => {
        const seam = bravaisSeamRect(key);
        const left = seam.left!;
        const right = left + seam.width!;
        BRAVAIS_WALL_RIGHT.forEach(tile => {
            expect(bravaisWallTileRect(tile, 'right', BRAVAIS_SEAM_WIDTHS[key]).left!).toBeGreaterThan(right);
        });
        BRAVAIS_WALL_LEFT.forEach(tile => {
            const rect = bravaisWallTileRect(tile, 'left', BRAVAIS_SEAM_WIDTHS[key]);
            expect(rect.left! + rect.width!).toBeLessThan(left);
        });
    });

    it('首页宽信息条分两栏：书背 76px（272 里约 0.28），目录页接着它到右边', () => {
        expect(H.spine.left).toBe(0);
        expect(H.spine.width! * 272).toBeCloseTo(76, 0);
        expect(H.contents.left).toBe(H.spine.width);
        expect(H.contents.right).toBe(0);
        const spineRight = H.spine.width!;
        const inSpine = [
            H.title, H.fold, H.tabs, ...H.tab,
            ...[BRAVAIS_HOME_DOCK, BRAVAIS_HOME_DOCK_STAGE].flatMap(dock => [dock.account, dock.tools, dock.stage, dock.search, dock.settings, dock.queue, dock.more]),
            ...[BRAVAIS_HOME_DOCK_GUEST].flatMap(dock => [dock.tools, dock.search, dock.settings, dock.queue, dock.more]),
        ];
        inSpine.forEach((rect, index) => {
            const [left, right] = hspan(rect);
            expect(left, `书背第 ${index} 块`).toBeGreaterThanOrEqual(0);
            expect(right, `书背第 ${index} 块`).toBeLessThanOrEqual(spineRight);
        });
        const inContents = [
            H.heading, ...H.section, H.sections, H.shortcuts, H.shortcutsOnline,
            H.pageTools, H.pageToolsOnline, H.pageToolsGuest, H.filter,
        ];
        inContents.forEach((rect, index) => {
            const [left, right] = hspan(rect);
            expect(left, `目录页第 ${index} 块`).toBeGreaterThanOrEqual(spineRight);
            expect(right, `目录页第 ${index} 块`).toBeLessThanOrEqual(1);
        });
        // 腰封横跨两栏；「⋯」菜单从书背往目录页伸。
        expect(hspan(BRAVAIS_HOME_DOCK_GUEST.account)).toEqual([0, 1]);
        const [menuLeft, menuRight] = hspan(H.menuPopup);
        expect(menuLeft).toBeLessThan(spineRight);
        expect(menuRight).toBeGreaterThan(spineRight);
    });

    it('书背从上到下各段不互相叠：书库 → 折叠 → 页签 → 头像 → 工具列；没登录时工具列与地脚在腰封上面', () => {
        expectStacked([H.title, H.fold, H.tabs, BRAVAIS_HOME_DOCK.account, BRAVAIS_HOME_DOCK.tools, BRAVAIS_HOME_DOCK.footRule], '登录了');
        expectStacked([BRAVAIS_HOME_DOCK.search, BRAVAIS_HOME_DOCK.settings, BRAVAIS_HOME_DOCK.queue, BRAVAIS_HOME_DOCK.more], '工具列');
        // 舞台那一颗加在工具列最上面，头像跟着上移，仍在页签下面。
        expectStacked([H.tabs, BRAVAIS_HOME_DOCK_STAGE.account, BRAVAIS_HOME_DOCK_STAGE.stage, BRAVAIS_HOME_DOCK_STAGE.search], '舞台开着');
        expect(BRAVAIS_HOME_DOCK_STAGE.more).toEqual(BRAVAIS_HOME_DOCK.more);
        expectStacked([H.tabs, BRAVAIS_HOME_DOCK_GUEST.tools, BRAVAIS_HOME_DOCK_GUEST.footRule, BRAVAIS_HOME_DOCK_GUEST.account], '没登录');
        // 「⋯」菜单从「⋯」上方弹出。
        expect(span(H.menuPopup)[1]).toBeLessThanOrEqual(span(BRAVAIS_HOME_DOCK.more)[0]);
    });

    it('目录页从上到下各段不互相叠：章名 → 目录 → 直达 →（过滤位）→ 本页工具', () => {
        expectStacked([H.heading, ...H.section], '目录行');
        expectStacked([H.heading, H.sections, H.shortcuts, H.pageTools], '本地');
        expectStacked([H.section[3], H.shortcutsOnline, H.filter, H.pageToolsOnline], '在线');
        // 本页工具贴着目录页底，和书背的工具列同一条底边；没登录时一起让到腰封上面。
        expect(span(H.pageTools)[1]).toBeCloseTo(span(BRAVAIS_HOME_DOCK.more)[1], 3);
        expect(span(H.pageToolsGuest)[1]).toBeCloseTo(span(BRAVAIS_HOME_DOCK_GUEST.more)[1], 3);
        expect(span(H.pageToolsGuest)[1]).toBeLessThanOrEqual(span(BRAVAIS_HOME_DOCK_GUEST.account)[0]);
    });
});
