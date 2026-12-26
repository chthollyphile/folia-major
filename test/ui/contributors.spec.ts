import { expect, test } from '@playwright/test';

// Exercise the real wall transform, pointer hit testing and the independent page's sheet layer.
test.use({ deviceScaleFactor: 2, viewport: { width: 960, height: 680 }, serviceWorkers: 'block' });

test('hints centre the right photo, hover names the person and the roster preserves the game', async ({ page }) => {
    await page.route('https://avatars.githubusercontent.com/**', route => route.fulfill({
        contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512"/>',
    }));
    await page.goto('/?contributors');
    const target = page.getByTestId('contributor-target');
    await expect(target).toBeVisible();
    const index = await target.getAttribute('data-index');
    await expect.poll(() => target.locator('img').evaluate(image => (image as HTMLImageElement).currentSrc)).toContain('size=512');
    await target.hover();
    await expect(page.locator('.contributor-tip')).toHaveCSS('opacity', '1');
    await target.dblclick();
    const tile = page.locator('[data-hint="true"]');
    await expect(tile).toHaveAttribute('data-contributor', index!);
    await expect.poll(() => tile.evaluate(element => {
        const box = element.getBoundingClientRect();
        return Math.hypot(box.x + box.width / 2 - innerWidth / 2, box.y + box.height / 2 - innerHeight / 2);
    })).toBeLessThan(1);
    const name = await tile.getAttribute('aria-label');
    await tile.hover();
    const label = page.getByTestId('contributor-hover-name');
    await expect(label).toBeVisible();
    await expect(label).toHaveText(name!);
    await tile.dblclick();
    await expect(page.getByRole('dialog')).toContainText(name!);
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(target).not.toHaveAttribute('data-index', index!);
    const next = await target.getAttribute('data-index');
    await page.getByRole('button', { name: 'Contributor list', exact: true }).click();
    await expect(page.getByRole('searchbox')).toBeFocused();
    await expect(page.getByRole('listitem').first()).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(target).toHaveAttribute('data-index', next!);
    await target.focus();
    await page.keyboard.press('Enter');
    await expect(tile).toBeFocused();
    await page.keyboard.press('ArrowRight');
    const neighbour = page.locator('button[data-contributor]:focus');
    await expect(neighbour).not.toHaveAttribute('data-hint', 'true');
    await expect.poll(() => neighbour.evaluate(element => {
        const box = element.getBoundingClientRect();
        return Math.hypot(box.x + box.width / 2 - innerWidth / 2, box.y + box.height / 2 - innerHeight / 2);
    })).toBeLessThan(1);
});
