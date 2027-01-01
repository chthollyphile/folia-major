import type { Page } from '@playwright/test';
import { expect, test } from './fixtures';

// test/component/playerGestures.spec.ts
// Real-browser coverage for the player gesture hook: mouse (pointer event) swipes, double click,
// pointer capture after a drag, and taps on controls, lyric lines and mod layer hosts.

const surface = (page: Page) => page.getByTestId('gesture-surface');
const events = (page: Page) => surface(page).getAttribute('data-probe-events');
const ownedEvents = (page: Page) => surface(page).getAttribute('data-owned-events');

const center = async (page: Page) => {
    const box = await surface(page).boundingBox();
    if (!box) throw new Error('gesture surface is not laid out');
    return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
};

const drag = async (page: Page, from: { x: number; y: number }, dx: number) => {
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(from.x + dx, from.y, { steps: 6 });
    await page.mouse.up();
};

const centerOf = async (page: Page, testId: string) => {
    const box = await page.getByTestId(testId).boundingBox();
    if (!box) throw new Error(`${testId} is not laid out`);
    return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
};

test.beforeEach(async ({ mount, page }) => {
    await mount('playerGestures');
    await expect(surface(page)).toBeVisible();
});

test('a left swipe goes next and a right swipe goes previous', async ({ page }) => {
    const point = await center(page);
    await drag(page, point, -90);
    await expect(surface(page)).toHaveAttribute('data-probe-events', 'next');

    await drag(page, point, 90);
    await expect(surface(page)).toHaveAttribute('data-probe-events', 'next,previous');
});

test('a double click toggles playback', async ({ page }) => {
    const point = await center(page);
    await page.mouse.dblclick(point.x, point.y);
    await expect(surface(page)).toHaveAttribute('data-probe-events', 'toggle');
});

test('a click still sends the compatible mousedown other player interactions listen for', async ({ page }) => {
    await page.evaluate(() => {
        const w = window as unknown as { __gestureMouseDownSeen: boolean };
        w.__gestureMouseDownSeen = false;
        window.addEventListener('mousedown', () => { w.__gestureMouseDownSeen = true; }, { once: true, capture: true });
    });
    const point = await center(page);
    await page.mouse.click(point.x, point.y);
    expect(await page.evaluate(() => (window as unknown as { __gestureMouseDownSeen: boolean }).__gestureMouseDownSeen)).toBe(true);
});

test('an ordinary click on a lyric line still reaches its own click handler', async ({ page }) => {
    await page.getByTestId('gesture-lyric').click();
    await expect(surface(page)).toHaveAttribute('data-probe-events', 'lyric');
});

test('a drag from a lyric line is a swipe and does not also click the lyric', async ({ page }) => {
    const point = await centerOf(page, 'gesture-lyric');
    await drag(page, point, -90);
    await expect(surface(page)).toHaveAttribute('data-probe-events', 'next');
});

test('controls and declared mod visualizers keep their pointer events', async ({ page }) => {
    await drag(page, await centerOf(page, 'gesture-control'), 90);
    await drag(page, await centerOf(page, 'gesture-mod'), -90);
    await page.waitForTimeout(100);
    expect(await events(page)).toBe('');
    expect(await ownedEvents(page)).toBe('mod-down,mod-up');

    // Dragging text in the mod host can leave a selection behind; the next swipe on the surface must
    // still be a pointer gesture, not a native drag of that selection (the pointerdown default is cancelled).
    await drag(page, await center(page), -90);
    await expect(surface(page)).toHaveAttribute('data-probe-events', 'next');
});

test('an undeclared mod visualizer leaves swipes to the built-in player gestures', async ({ page }) => {
    await drag(page, await centerOf(page, 'gesture-mod-open'), -90);
    await expect(surface(page)).toHaveAttribute('data-probe-events', 'next');
});

test('a control inside an undeclared mod ShadowRoot keeps the pointer', async ({ page }) => {
    const button = page.getByTestId('gesture-mod-shadow').locator('button');
    const box = await button.boundingBox();
    if (!box) throw new Error('the shadow control is not laid out');
    await drag(page, { x: box.x + box.width / 2, y: box.y + box.height / 2 }, -90);
    await page.waitForTimeout(100);
    expect(await events(page)).toBe('');
    expect(await ownedEvents(page)).toBe('shadow-down');
});

test('a mod background that declares touch receives the pointer and suppresses built-in gestures', async ({ page }) => {
    await drag(page, await centerOf(page, 'gesture-background-owned'), 90);
    await page.waitForTimeout(100);
    expect(await events(page)).toBe('');
    expect(await ownedEvents(page)).toBe('background-down,background-up');
});
