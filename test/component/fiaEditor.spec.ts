import { expect, test } from './fixtures';

// Exercise timeline edits with pointer capture in a real browser.
test('seeking follows the new start times after a line crosses another', async ({ page }) => {
    await page.goto('/?fiaEditor');
    const lines = [
        { fullText: 'First', startTime: 1, endTime: 2, words: [] },
        { fullText: 'Second', startTime: 3, endTime: 4, words: [] },
    ];
    await page.locator('input[type=file]').setInputFiles({
        name: 'cross.fia', mimeType: 'application/json',
        buffer: Buffer.from(JSON.stringify({ format: 'folia-lyricdata', version: 1, lyrics: { lines } })),
    });
    const line = page.getByTitle('First · 00:01.000 – 00:02.000').first();
    await line.click({ trial: true });
    const box = (await line.boundingBox())!;
    await page.mouse.move(box.x + 40, box.y + 15);
    await page.mouse.down();
    await page.mouse.move(box.x + 680, box.y + 15, { steps: 8 });
    await page.mouse.up();
    const moved = page.getByRole('button', { name: /00:05.000 First/ });
    await expect(moved).toBeVisible();
    const ruler = page.getByText('00:05.000', { exact: true }).last();
    await ruler.click({ position: { x: 32, y: 4 } });
    await expect(moved).toHaveAttribute('aria-pressed', 'true');
});

test('corrects one token without moving it and supports cancel and undo', async ({ page, mount }) => {
    await mount('fiaEditor');
    const block = page.getByTitle('吹 · 00:01.250 – 00:01.500');
    await block.click();
    const input = page.getByRole('textbox', { name: 'Word text' });
    await input.fill('飞');
    await input.press('Escape');
    await expect(input).toHaveValue('吹');
    await input.fill('飞');
    await input.press('Enter');
    await expect(page.getByTitle('飞 · 00:01.250 – 00:01.500')).toBeVisible();
    await page.getByRole('button', { name: 'Undo' }).click();
    await expect(block).toBeVisible();
    await page.getByRole('button', { name: 'Redo' }).click();
    await page.getByRole('button', { name: 'Apply to song' }).click();
    const result = JSON.parse(await page.locator('textarea').inputValue());
    expect(result.lyrics.lines[0].fullText).toBe('风飞过');
    expect(result.lyrics.lines[0].words[1]).toMatchObject({ text: '飞', startTime: 1.25, endTime: 1.5 });
});

// A pointer drag should be one undo step, even if the pointer leaves the original handle.
test('retimes a shared edge, undoes it, then applies an exact millisecond input', async ({ page, mount }) => {
    await mount('fiaEditor');
    const block = page.getByTitle('吹 · 00:01.250 – 00:01.500');
    await expect(block).toBeVisible();
    const box = (await block.boundingBox())!;
    await page.mouse.move(box.x + 3, box.y + 15);
    await page.mouse.down();
    await page.mouse.move(box.x + 19, box.y + 15, { steps: 5 });
    await page.mouse.up();
    const start = page.getByRole('spinbutton').first();
    await expect(start).toHaveValue('1350');
    await page.getByRole('button', { name: 'Undo' }).click();
    await block.click();
    await expect(start).toHaveValue('1250');
    await start.fill('1273');
    await page.getByRole('button', { name: 'Apply to song' }).click();
    const result = JSON.parse(await page.locator('textarea').inputValue());
    expect(result.lyrics.lines[0].words[0].endTime).toBe(1.273);
    expect(result.lyrics.lines[0].words[1].startTime).toBe(1.273);
});
