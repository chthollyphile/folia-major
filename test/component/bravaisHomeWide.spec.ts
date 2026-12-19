import type { Page } from '@playwright/test';
import { expect, test } from './fixtures';
import { PROBE_PROVIDER_A } from '../../dev/probes/libraryBehavior/fixtureRules';
import { buildServiceStubModule, LOCAL_MUSIC_SERVICE_ROUTE } from '../../dev/probes/homeBehavior/serviceStubModule';
import '../../dev/probes/homeBehavior/probeApi';
import { BRAVAIS_NARROW_SEAM_VIEWPORT, homeGroupTab } from './bravaisHomeNav';

// test/component/bravaisHomeWide.spec.ts
// 首页宽信息条（home-wide，视口 ≥ 1100px，272px；设计稿 §10.5「首页宽信息条」）的组件用例。组件测试默认 1440×1100，
// 首页画的就是宽版；按窄缝写的用例钉在 BRAVAIS_NARROW_SEAM_VIEWPORT。homeBehavior 探针里在线平台是登录着的
// （PROBE_PROVIDER_A），没登录时的腰封见 accountBehavior.spec.ts。
// 覆盖：宽度与退回窄缝、设置「首页宽信息条」关掉时宽屏也是窄缝、本页工具里「过滤当前页」「有限墙模式」排最前、有限墙开关、登录后的头像按钮（在线与 Folia 页签都有）、
// 「⋯」菜单盖在本页工具上面。

const stage = (page: Page) => page.locator('[data-library-stage="bravais"]');
const seam = (page: Page) => page.locator('[data-bravais-seam]');
const wide = (page: Page) => seam(page).locator('[data-bravais-home-wide]');
const settled = (page: Page) => expect(stage(page)).not.toHaveAttribute('data-bravais-settling', /.*/, { timeout: 10_000 });

const mountBravais = async (mount: (id: string) => Promise<unknown>, page: Page) => {
    await page.route(LOCAL_MUSIC_SERVICE_ROUTE, route => route.fulfill({ contentType: 'text/javascript', body: buildServiceStubModule() }));
    await mount('homeBehavior');
    await expect.poll(() => page.evaluate(() => window.__homeProbe?.ready() ?? false), { timeout: 30_000 }).toBe(true);
    await page.evaluate(() => window.__homeProbe!.setSuite('bravais'));
    await expect(stage(page)).toHaveAttribute('data-bravais-layer', 'home:playlist', { timeout: 15_000 });
    await expect(page.locator('[data-library-card]').first()).toBeAttached();
    await settled(page);
};

/** 缝开到目标宽度、里面的翻转放完。 */
const expectWidth = async (page: Page, width: number) => {
    await expect.poll(async () => Math.round((await seam(page).boundingBox())?.width ?? 0)).toBe(width);
    await expect(seam(page).locator('[data-bravais-seam-flip]')).toHaveCount(0);
};

const pageToolIds = (page: Page) => wide(page).locator('[data-bravais-page-tools] [data-bravais-seam-action]').evaluateAll(
    nodes => nodes.map(node => (node as HTMLElement).dataset.bravaisSeamAction),
);

const homeFinite = (page: Page) => page.evaluate(async () => {
    const modulePath = '/src/stores/useLibraryWallLookStore.ts';
    const { useLibraryWallLookStore } = await import(/* @vite-ignore */ modulePath);
    return useLibraryWallLookStore.getState().homeFinite as boolean;
});

const setHomeWideSeam = (page: Page, enabled: boolean) => page.evaluate(async (value) => {
    const modulePath = '/src/stores/useLibraryWallLookStore.ts';
    const { useLibraryWallLookStore } = await import(/* @vite-ignore */ modulePath);
    useLibraryWallLookStore.getState().setHomeWideSeam(value);
}, enabled);

const loginWindow = (page: Page) => page.evaluate(async () => {
    const modulePath = '/src/components/login/loginWindowStore.ts';
    const { useLoginWindowStore } = await import(/* @vite-ignore */ modulePath);
    const { isOpen, providerId } = useLoginWindowStore.getState();
    return { isOpen, providerId };
});

test.describe('[bravais-only] the wide home seam', () => {
    test.beforeEach(async ({ mount, page }) => {
        await mountBravais(mount, page);
    });

    test('at 1100px and wider the home seam is the 272px book; narrower it falls back to the 120px narrow seam', async ({ page }) => {
        await expect(seam(page)).toHaveAttribute('data-bravais-seam', 'home-wide');
        await expectWidth(page, 272);
        await expect(wide(page)).toBeVisible();
        // 书背的页签写全名（不走窄缝的缩短阶梯）：字就是悬停提示里的全名。
        const local = homeGroupTab(page, 'local');
        await expect(local).toHaveText((await local.getAttribute('title'))!);

        await page.setViewportSize(BRAVAIS_NARROW_SEAM_VIEWPORT);
        await expect(seam(page)).toHaveAttribute('data-bravais-seam', 'home');
        await expectWidth(page, 120);
        await expect(wide(page)).toHaveCount(0);

        await page.setViewportSize({ width: 1440, height: 1100 });
        await expect(seam(page)).toHaveAttribute('data-bravais-seam', 'home-wide');
        await expectWidth(page, 272);
    });

    test('with the wide home strip setting off, a wide viewport keeps the 120px narrow seam; on again it widens', async ({ page }) => {
        await expectWidth(page, 272);
        await setHomeWideSeam(page, false);
        await expect(seam(page)).toHaveAttribute('data-bravais-seam', 'home');
        await expectWidth(page, 120);
        await expect(wide(page)).toHaveCount(0);

        await setHomeWideSeam(page, true);
        await expect(seam(page)).toHaveAttribute('data-bravais-seam', 'home-wide');
        await expectWidth(page, 272);
    });

    test('page tools lead with the filter and the finite wall switch, which toggles the home wall setting', async ({ page }) => {
        await homeGroupTab(page, 'local').click();
        await expect(stage(page)).toHaveAttribute('data-bravais-layer', 'home:local');
        await settled(page);
        await expectWidth(page, 272);
        expect((await pageToolIds(page)).slice(0, 2)).toEqual(['filter', 'finite-wall']);

        const finite = wide(page).locator('[data-bravais-page-tools] [data-bravais-seam-action="finite-wall"]');
        const before = await homeFinite(page);
        await expect(finite).toHaveAttribute('aria-pressed', String(before));
        await finite.click();
        await expect.poll(() => homeFinite(page)).toBe(!before);
        await expect(finite).toHaveAttribute('aria-pressed', String(!before));
        await finite.click();
        await expect.poll(() => homeFinite(page)).toBe(before);
    });

    test('signed in, the account is an avatar on the spine above the tools, on the online and the Folia tab alike', async ({ page }) => {
        await expectWidth(page, 272);
        const avatar = wide(page).locator('.bravais-wide-rail-foot [data-bravais-account-toggle="strip"]');
        await expect(avatar).toBeVisible();
        await expect(wide(page).locator('[data-bravais-account-toggle="connect"]')).toHaveCount(0);
        const dock = (await wide(page).locator('.bravais-seam-tools').boundingBox())!;
        expect((await avatar.boundingBox())!.y + 1).toBeLessThan(dock.y);

        await avatar.click();
        await expect.poll(() => loginWindow(page)).toEqual({ isOpen: true, providerId: PROBE_PROVIDER_A });
        await page.evaluate(async () => {
            const modulePath = '/src/components/login/loginWindowStore.ts';
            const { closeLoginWindow } = await import(/* @vite-ignore */ modulePath);
            closeLoginWindow();
        });
        await expect.poll(async () => (await loginWindow(page)).isOpen).toBe(false);

        await homeGroupTab(page, 'folia').click();
        await expect(stage(page)).toHaveAttribute('data-bravais-layer', 'home:folia');
        await settled(page);
        await expect(wide(page).locator('.bravais-wide-rail-foot [data-bravais-account-toggle="strip"]')).toBeVisible();
    });

    // 「⋯」菜单从书背往目录页伸：它在本页工具上面，伸过去的那一截点得到菜单项，不会点穿到本页工具。
    test('the more menu reaches over the page tools and stays on top of them', async ({ page }) => {
        await homeGroupTab(page, 'local').click();
        await expect(stage(page)).toHaveAttribute('data-bravais-layer', 'home:local');
        await settled(page);
        await expectWidth(page, 272);
        // 有当前歌曲时「⋯」里有「回到播放页」（本地页签的本页工具都排进了目录页，没歌时「⋯」整个不画）。
        await page.evaluate(() => window.__homeProbe!.setNowPlaying('online:probe:loaded', false));
        const more = wide(page).locator('.bravais-seam-tools [data-bravais-seam-action="more"]');
        await expect(more).toBeVisible();
        await more.click();
        const menu = seam(page).locator('[data-bravais-seam-menu]');
        await expect(menu).toBeVisible();
        await expect.poll(() => menu.evaluate(node => Number(getComputedStyle(node).opacity))).toBe(1);
        const menuBox = (await menu.boundingBox())!;
        const pageFoot = (await wide(page).locator('.bravais-wide-page-foot').boundingBox())!;
        const top = Math.max(menuBox.y, pageFoot.y);
        const bottom = Math.min(menuBox.y + menuBox.height, pageFoot.y + pageFoot.height);
        // 菜单确实伸进了右栏页脚（横竖都有重叠），重叠处最上面的是菜单。
        expect(bottom).toBeGreaterThan(top + 4);
        expect(menuBox.x + menuBox.width).toBeGreaterThan(pageFoot.x + 8);
        const probe = { x: Math.min(menuBox.x + menuBox.width, pageFoot.x + pageFoot.width) - 8, y: (top + bottom) / 2 };
        expect(await page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.closest('[data-bravais-seam-menu]') !== null, probe)).toBe(true);
    });
});
