import type { Page } from '@playwright/test';
import { expect, test } from './fixtures';

// test/component/modTouchGestures.spec.ts
// The real mod registries and player layers: a background with gestures.touch takes the stroke even
// though a style sits over it; an undeclared background leaves the stroke to the built-in gestures.

const surface = (page: Page) => page.getByTestId('mod-touch-surface');

const center = async (page: Page, testId: string) => {
    const box = await page.getByTestId(testId).boundingBox();
    if (!box) throw new Error(`${testId} is not laid out`);
    return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
};

const drag = async (page: Page, from: { x: number; y: number }, dx: number) => {
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(from.x + dx, from.y, { steps: 6 });
    await page.mouse.up();
};

test.beforeEach(async ({ mount, page }) => {
    await mount('modTouchGestures');
    await expect(surface(page)).toBeVisible();
    await expect(page.locator('[data-probe-background="owned"]')).toBeAttached();
});

test('a declared-touch background receives the stroke under a live style and keeps built-in gestures out', async ({ page }) => {
    await drag(page, await center(page, 'mod-touch-surface'), -90);
    await expect(surface(page)).toHaveAttribute('data-mod-events', 'owned-down,owned-up');
    await expect(surface(page)).toHaveAttribute('data-upper-events', '');
    await expect(surface(page)).toHaveAttribute('data-built-in-events', '');

    // Yielding the gesture does not turn the lyrics into a dead layer: explicit interactive children
    // still take ordinary clicks and keyboard activation.
    const lyric = page.getByTestId('mod-touch-lyric-click');
    await lyric.click();
    await lyric.focus();
    await page.keyboard.press('Enter');
    await expect(surface(page)).toHaveAttribute('data-lyric-events', 'click,click');
});

test('an undeclared background under a live style leaves the swipe to the built-in player gestures', async ({ page }) => {
    await page.getByTestId('mod-touch-mode').click();
    await expect(surface(page)).toHaveAttribute('data-probe-mode', 'open');
    await expect(page.locator('[data-probe-background="open"]')).toBeAttached();
    await drag(page, await center(page, 'mod-touch-surface'), -90);
    await expect(surface(page)).toHaveAttribute('data-built-in-events', 'next');
    await expect(surface(page)).toHaveAttribute('data-upper-events', 'down');
    await expect(surface(page)).toHaveAttribute('data-mod-events', '');
});

test('a declared-touch visualizer above a declared-touch background keeps the pointer', async ({ page }) => {
    await page.getByTestId('mod-touch-upper-owner').click();
    await expect(surface(page)).toHaveAttribute('data-upper-owns-touch', 'true');
    await drag(page, await center(page, 'mod-touch-surface'), -90);
    await expect(surface(page)).toHaveAttribute('data-upper-events', 'down');
    await expect(surface(page)).toHaveAttribute('data-mod-events', '');
    await expect(surface(page)).toHaveAttribute('data-built-in-events', '');
});
