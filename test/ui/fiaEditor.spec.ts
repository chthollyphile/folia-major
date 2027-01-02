import { expect, test } from '@playwright/test';
import { installBaseState, localImportFixture, mockKugouApi, openApp } from './helpers/appFixtures';

// Exercise the actual song source, sheet hand-off and file download with an offline song.
test.use({ serviceWorkers: 'block' });

test('seeking stays paused, zoom follows playback and loop repeats only the selected line', async ({ page }) => {
    await page.goto('/?fiaEditor');
    const lyrics = { lines: [
        { fullText: 'Wind and rain', alternateTexts: [{ role: 'translation', text: '风雨' }], startTime: 1, endTime: 1.6, words: [] },
        { fullText: 'Next', startTime: 2, endTime: 5, words: [] },
    ] };
    await page.locator('input[type=file]').setInputFiles({
        name: 'loop.fia', mimeType: 'application/json',
        buffer: Buffer.from(JSON.stringify({ format: 'folia-lyricdata', version: 1, lyrics })),
    });
    await expect(page.getByText('风雨', { exact: true })).toBeVisible();
    const silence = await page.evaluate(async () => {
        const path = '/src/components/hifi/useHifiMediaSessionKeepAlive.ts';
        const { buildSilentWav } = await import(/* @vite-ignore */ path);
        return Array.from(new Uint8Array(buildSilentWav(6, 8000)));
    });
    await page.locator('input[accept="audio/*"]').setInputFiles({
        name: 'silent.wav', mimeType: 'audio/wav', buffer: Buffer.from(silence),
    });
    const audio = page.locator('audio');
    await expect.poll(() => audio.evaluate((node: HTMLAudioElement) => node.readyState)).toBeGreaterThan(0);
    await page.getByText('00:01.000', { exact: true }).last().click({ position: { x: 8, y: 6 } });
    await expect.poll(() => audio.evaluate((node: HTMLAudioElement) => node.currentTime)).toBeGreaterThan(1);
    await expect(audio).toHaveJSProperty('paused', true);
    const loop = page.getByRole('button', { name: 'Loop current line' });
    await loop.click();
    await expect(audio).toHaveJSProperty('paused', true);
    const slider = page.getByRole('slider', { name: 'Timeline zoom' });
    await slider.press('End');
    await expect(slider).toHaveAttribute('aria-valuetext', '8×');
    await audio.evaluate((node: HTMLAudioElement) => {
        node.addEventListener('seeked', () => {
            if (node.currentTime === 1) node.dataset.repeated = 'true';
        });
    });
    await page.getByRole('button', { name: 'Play', exact: true }).click();
    await expect(audio).toHaveAttribute('data-repeated', 'true', { timeout: 5000 });
    await loop.click();
    await expect.poll(() => audio.evaluate((node: HTMLAudioElement) => node.currentTime)).toBeGreaterThan(2.1);
    await expect(page.getByRole('button', { name: /00:02.000 Next/ })).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByTitle('Playhead')).toBeInViewport();
    await page.getByRole('button', { name: 'Pause', exact: true }).click();
    await page.getByRole('button', { name: /00:02.000 Next/ }).click();
    await expect(audio).toHaveJSProperty('paused', true);
});

test('ruler previews lines and words before release while the tick strip only pans', async ({ page }) => {
    await page.goto('/?fiaEditor');
    const lyrics = { lines: [
        { fullText: 'Start', translation: '开始', startTime: 4, endTime: 5, words: [] },
        { fullText: 'Wind rises', translation: '风起', startTime: 5, endTime: 12, words: [
            { text: 'Wind', startTime: 5, endTime: 5.5 },
            { text: 'rises', startTime: 5.5, endTime: 12 },
        ] },
    ] };
    await page.locator('input[type=file]').setInputFiles({
        name: 'follow.fia', mimeType: 'application/json',
        buffer: Buffer.from(JSON.stringify({ format: 'folia-lyricdata', version: 1, lyrics })),
    });
    const ruler = page.getByText('00:04.000', { exact: true }).last();
    await ruler.click({ trial: true, position: { x: 10, y: 5 } });
    const tick = (await ruler.boundingBox())!;
    await page.mouse.move(tick.x + 10, tick.y + 5);
    await page.mouse.down();
    await page.mouse.move(tick.x + 180, tick.y + 5, { steps: 5 });
    await expect(page.getByText('风起', { exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Wind', exact: true }).first()).toHaveAttribute('aria-current', 'time');
    await page.mouse.move(tick.x + 270, tick.y + 5);
    await expect(page.getByRole('button', { name: 'rises', exact: true }).first()).toHaveAttribute('aria-current', 'time');
    await page.mouse.up();
    const before = await page.locator('output').textContent();
    await page.mouse.click(tick.x + 20, tick.y + 30);
    await page.mouse.move(tick.x + 205, tick.y + 30);
    await page.mouse.down();
    await page.mouse.move(tick.x + 55, tick.y + 30, { steps: 5 });
    await page.mouse.up();
    await expect.poll(async () => (await ruler.boundingBox())?.x).toBeLessThan(tick.x - 120);
    await expect(page.locator('output')).toHaveText(before!);
    await expect(page.getByText('风起', { exact: true })).toBeVisible();
});

test('every line shows word blocks and dragging an adjacent word edits its own line', async ({ page }) => {
    await page.goto('/?fiaEditor');
    const lyrics = { lines: [
        { fullText: '风起', startTime: 1, endTime: 2, words: [] },
        { fullText: '雨落', startTime: 2, endTime: 3, words: [
            { text: '雨', startTime: 2, endTime: 2.5 },
            { text: '落', startTime: 2.5, endTime: 3 },
        ] },
    ] };
    await page.locator('input[type=file]').setInputFiles({
        name: 'lines.fia', mimeType: 'application/json',
        buffer: Buffer.from(JSON.stringify({ format: 'folia-lyricdata', version: 1, lyrics })),
    });
    await expect(page.getByTitle(/^风 · /)).toBeVisible();
    const word = page.getByTitle('落 · 00:02.500 – 00:03.000');
    await word.click({ trial: true });
    const box = (await word.boundingBox())!;
    await page.mouse.move(box.x + 3, box.y + 15);
    await page.mouse.down();
    await page.mouse.move(box.x + 19, box.y + 15, { steps: 5 });
    await page.mouse.up();
    await expect(page.getByRole('spinbutton').first()).toHaveValue('2600');
    await expect(page.getByTitle(/^风 · /)).toBeVisible();
    const downloaded = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Download .fia' }).click();
    const chunks = [];
    for await (const chunk of await (await downloaded).createReadStream()) chunks.push(chunk);
    const copy = JSON.parse(Buffer.concat(chunks).toString());
    expect(copy.lyrics.lines[0].words).toEqual([]);
    expect(copy.lyrics.lines[1].words[1].startTime).toBe(2.6);
});

test('inline translations keep the focused word field visible below long lyrics', async ({ page }) => {
    await page.goto('/?fiaEditor');
    const words = [{ text: 'Wind', startTime: 1, endTime: 2 }];
    const lyrics = { lines: [{ fullText: 'Wind ' + 'over the hills '.repeat(18), startTime: 1, endTime: 2, words }] };
    await page.locator('input[type=file]').setInputFiles({
        name: 'inline.fia', mimeType: 'application/json',
        buffer: Buffer.from(JSON.stringify({ format: 'folia-lyricdata', version: 1, lyrics })),
    });
    await page.getByTitle('Wind · 00:01.000 – 00:02.000').click();
    await page.getByRole('button', { name: 'Add translation' }).click();
    const translation = page.getByRole('textbox', { name: 'Translation' });
    await translation.fill('风');
    await translation.press('Enter');
    await page.getByRole('button', { name: '风', exact: true }).click();
    await translation.fill('山间的风');
    const input = page.getByRole('textbox', { name: 'Word text' });
    await input.click();
    await expect(page.getByRole('button', { name: '山间的风' })).toBeVisible();
    await expect(input).toBeFocused();
    expect(await input.evaluate(node => {
        const label = node.closest('label')!;
        const rect = label.getBoundingClientRect();
        // The fixed sheet is positioned against the viewport, outside body layout.
        for (let parent = label.parentElement; parent && parent !== document.body; parent = parent.parentElement) {
            if (getComputedStyle(parent).overflowY !== 'visible' && parent.getBoundingClientRect().bottom < rect.bottom + 2) return false;
        }
        const edge = document.elementFromPoint(rect.left + rect.width / 2, rect.bottom - 1);
        return rect.bottom + 2 <= window.innerHeight && label.contains(edge);
    })).toBe(true);
    const downloaded = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Download .fia' }).click();
    const chunks = [];
    for await (const chunk of await (await downloaded).createReadStream()) chunks.push(chunk);
    const copy = JSON.parse(Buffer.concat(chunks).toString());
    expect(copy.lyrics.lines[0]).toMatchObject({ translation: '山间的风', words });
});

test('standalone FIA accepts a file, scrubs the ruler and saves a separate copy', async ({ page }) => {
    await page.goto('/?fiaEditor');
    const original = {
        format: 'folia-lyricdata', version: 1, song: { title: 'Fixture' }, offsetMs: 230,
        lyrics: { lines: [{ fullText: 'abc', startTime: 4, endTime: 12, words: [] }] },
    };
    await page.locator('input[type=file]').setInputFiles({
        name: 'example.fia', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(original)),
    });
    const ruler = page.getByText('00:04.000', { exact: true }).last();
    await expect(ruler).toBeVisible();
    const tick = (await ruler.boundingBox())!;
    await page.mouse.move(tick.x + 5, tick.y + 5);
    await page.mouse.down();
    await page.mouse.move(tick.x + 165, tick.y + 5, { steps: 6 });
    await page.mouse.up();
    await expect(page.locator('output')).toHaveText(/00:05\.0/);
    await page.mouse.move(tick.x + 300, tick.y + 140);
    await page.mouse.down();
    await page.mouse.move(tick.x + 100, tick.y + 140, { steps: 6 });
    await page.mouse.up();
    await expect.poll(async () => (await ruler.boundingBox())?.x).toBeLessThan(tick.x - 150);
    await page.getByRole('spinbutton').first().fill('4132');
    const downloaded = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Download .fia' }).click();
    const file = await downloaded;
    expect(file.suggestedFilename()).toBe('example.edited.fia');
    const chunks = [];
    for await (const chunk of await file.createReadStream()) chunks.push(chunk);
    const copy = JSON.parse(Buffer.concat(chunks).toString());
    expect(copy.offsetMs).toBe(230);
    expect(copy.lyrics.lines[0].startTime).toBe(4.132);
});

test('keeps filtered lines and an unsaved draft when applying local lyrics fails, then retries', async ({ page }) => {
    await installBaseState(page, { localImportFixture });
    await mockKugouApi(page);
    await openApp(page);
    await page.evaluate(async () => {
        const settings = '/src/stores/useLyricSettingsStore.ts';
        const { useLyricSettingsStore } = await import(/* @vite-ignore */ settings);
        useLyricSettingsStore.getState().handleSetLyricLineRules([
            { id: 'hide', shape: 'whole', text: 'Midnight Train\nLeaves the station', on: true },
        ]);
    });
    await page.getByRole('button', { name: 'Folder' }).last().click();
    await page.getByRole('button', { name: 'Import Folder' }).last().click();
    await expect(page.getByText('All Songs').first()).toBeVisible();
    const search = page.getByPlaceholder('Search local songs...');
    await search.fill('Midnight');
    await search.press('Enter');
    await page.getByRole('button', { name: 'Play track' }).click();
    await page.getByTestId('panel-toggle').locator('button').last().click({ timeout: 45000 });
    await page.locator('[data-ponder-panel-tab-button="local"]').click({ timeout: 10000 });
    await expect.poll(() => page.evaluate(async () => {
        const stores = '/src/stores/usePlaybackStore.ts';
        const { usePlaybackStore } = await import(/* @vite-ignore */ stores);
        const lines = usePlaybackStore.getState().lyrics?.lines;
        return lines?.length;
    })).toBe(0);
    await page.getByRole('button', { name: 'FIA lyric editor' }).click({ timeout: 12000 });
    const dialog = page.getByRole('dialog', { name: 'FIA lyric editor' });
    await dialog.getByRole('button', { name: 'Edit entire line' }).click();
    const translation = dialog.getByRole('textbox', { name: 'Translation', exact: true });
    await translation.fill('Edited in Folia', { timeout: 15000 });
    const downloaded = page.waitForEvent('download');
    await dialog.getByRole('button', { name: 'Download .fia' }).click();
    const file = await downloaded;
    expect(file.suggestedFilename()).toMatch(/\.fia$/);
    const stream = await file.createReadStream();
    const chunks = [];
    for await (const chunk of stream) chunks.push(chunk);
    const document = JSON.parse(Buffer.concat(chunks).toString());
    expect(document.format).toBe('folia-lyricdata');
    expect(document.lyrics.lines).toContainEqual(expect.objectContaining({ translation: 'Edited in Folia' }));
    expect(document.lyrics.lines).toContainEqual(expect.objectContaining({ fullText: 'Leaves the station' }));
    await page.evaluate(() => {
        const put = IDBObjectStore.prototype.put;
        IDBObjectStore.prototype.put = function (...args) {
            if (this.name === 'local_music') {
                IDBObjectStore.prototype.put = put;
                throw new DOMException('Full', 'QuotaExceededError');
            }
            return put.apply(this, args);
        };
    });
    const apply = dialog.getByRole('button', { name: 'Apply to song' });
    await apply.click();
    await expect(dialog.getByRole('alert')).toBeVisible();
    await expect(translation).toHaveValue('Edited in Folia');
    await expect(dialog.getByRole('button', { name: 'Undo' })).toBeEnabled();
    await apply.click();
    await expect(dialog).toBeHidden();
});
