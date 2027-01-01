import { expect, test, type Page } from '@playwright/test';
import { installBaseState, openApp } from './helpers/appFixtures';

// Start the same editor as the panel, then use its real import, local lyric worker and settings window.
const openQuick = async (page: Page) => page.evaluate(async () => {
    const path = '/src/stores/useThemeQuickEditorStore.ts';
    const { useThemeQuickEditorStore } = await import(/* @vite-ignore */ path);
    useThemeQuickEditorStore.getState().openEditor('ai');
});

test('quick editor fills AI lyrics locally and moves the unsaved side, name and colour into Theme Park', async ({ page }) => {
    await installBaseState(page, { preserveNativeMediaQueries: true });
    const external: string[] = [];
    page.on('request', request => {
        if (/generate-theme|malvi6\.mjs/.test(request.url())) external.push(new URL(request.url()).pathname);
    });
    await page.addInitScript(() => {
        Object.assign((window as Window & { electron?: Record<string, unknown> }).electron ?? {}, {
            getSettings: async () => ({}),
            getCacheDirectory: async () => ({ path: '', isDefault: true }),
        });
        localStorage.setItem('ai_theme_word_colors_enabled', 'true');
        Worker.prototype.postMessage = new Proxy(Worker.prototype.postMessage, {
            apply(target, worker, args: unknown[]) {
                const message = args[0] as { kind?: string; input?: { fill?: unknown } };
                if (message?.kind === 'lyrics' && message.input?.fill) {
                    const data = document.documentElement.dataset;
                    data.fills = String(Number(data.fills || 0) + 1);
                }
                return Reflect.apply(target, worker, args);
            },
        });
    });
    await openApp(page);
    await page.evaluate(async () => {
        const path = '/src/stores/usePlaybackStore.ts';
        const { usePlaybackStore } = await import(/* @vite-ignore */ path);
        usePlaybackStore.setState({ lyrics: { lines: [{ fullText: '晚风卷起蓝色的纸船', startTime: 0, endTime: 9, words: [] }] } });
    });
    const dialog = page.getByRole('dialog', { name: 'Quick Edit AI Theme' });
    await openQuick(page);
    await dialog.getByRole('button', { name: 'Manual Import AI Theme' }).click();
    const side = (name: string) => ({ name, provider: 'Gemini', wordColors: [
        { word: '晚风', color: '#bb6633' }, { word: '风', color: '#aa2299', manual: true },
    ] });
    const theme = { light: side('Morning'), dark: side('Night') };
    const importer = page.getByRole('dialog', { name: 'Manual Import AI Theme' });
    await importer.locator('textarea').fill(JSON.stringify(theme));
    await importer.getByRole('button', { name: 'Apply', exact: true }).click();
    await expect(importer).toBeHidden();
    await openQuick(page);
    const density = dialog.getByRole('slider', { name: 'Highlight density' });
    const chroma = dialog.getByRole('slider', { name: 'Color intensity' });
    const toggle = dialog.getByRole('switch', { name: 'Keyword coloring' });
    await page.setViewportSize({ width: 480, height: 680 });
    await expect(density).toBeVisible();
    expect(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    await page.setViewportSize({ width: 1280, height: 850 });
    await density.press('End');
    const preview = dialog.locator('p').filter({ hasText: '晚风卷起蓝色的纸船' });
    await expect(preview.locator('span').first()).toHaveCSS('color', 'rgb(187, 102, 51)');
    await expect(preview.locator('span').nth(1)).toHaveCSS('color', 'rgb(170, 34, 153)');
    await expect.poll(() => preview.locator('span').count()).toBeGreaterThan(2);
    const fills = await page.locator('html').getAttribute('data-fills');
    expect(Number(fills)).toBeGreaterThan(0);
    await chroma.press('Home');
    await expect(page.locator('html')).toHaveAttribute('data-fills', String(Number(fills) + 1));
    await density.press('Home');
    await expect(preview.locator('span')).toHaveCount(2);
    await expect(preview.locator('span').first()).toHaveCSS('color', 'rgb(187, 102, 51)');
    await dialog.getByRole('button', { name: 'Light Theme', exact: true }).click();
    await expect(page.locator('html')).toHaveAttribute('data-fills', String(Number(fills) + 1));
    await toggle.click();
    await expect(density).toBeDisabled();
    await expect(preview.locator('span')).toHaveCount(0);
    await toggle.click();
    await dialog.getByRole('textbox', { name: 'Theme Name' }).fill('Daybreak');
    await dialog.getByRole('button', { name: /^Background #/i }).click();
    await dialog.getByRole('textbox', { name: 'HEX' }).fill('eeccbb');
    const changeSong = (id: number | null) => page.evaluate(async next => {
        const path = '/src/stores/useThemeQuickEditorStore.ts';
        const { useThemeQuickEditorStore } = await import(/* @vite-ignore */ path);
        useThemeQuickEditorStore.setState({ song: next === null ? null : { id: next, name: 'Another song' } });
    }, id);
    await changeSong(52);
    await expect(dialog.getByRole('button', { name: 'Save AI Theme' })).toBeDisabled();
    await dialog.getByRole('button', { name: 'Open Theme Park' }).click();
    await expect(dialog).toBeHidden();
    await expect(page.getByRole('button', { name: 'Save AI Theme', exact: true })).toBeDisabled();
    await changeSong(null);
    await expect(page.getByRole('button', { name: 'Save AI Theme', exact: true })).toBeEnabled();
    await expect(page.getByRole('button', { name: 'Light Theme', exact: true })).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByRole('textbox', { name: 'HEX' })).toHaveValue(/eeccbb/i);
    await page.getByRole('tab', { name: 'Details' }).click();
    await expect(page.getByRole('textbox', { name: 'Theme Name' }).first()).toHaveValue('Daybreak');
    await expect(page.getByRole('textbox', { name: 'Theme Name' }).last()).toHaveValue('Night');
    const stored = await page.evaluate(async () => {
        const path = '/src/stores/useThemeQuickEditorStore.ts';
        const { useThemeQuickEditorStore } = await import(/* @vite-ignore */ path);
        return useThemeQuickEditorStore.getState().aiTheme;
    });
    expect(stored).toMatchObject(theme);
    expect(external).toEqual([]);
});
