import { expect, test } from './fixtures';

// Exercise the real module worker, the two palette previews and the explicit draft-only apply.
test('Nano loads only for word preview and a failed load preserves the draft for retry', async ({ page, mount }) => {
    const requests: string[] = [];
    page.on('request', request => {
        if (request.url().includes('/folia-models/')) requests.push(new URL(request.url()).pathname);
    });
    let unavailable = true;
    await page.route('**/malvi6.mjs', route => unavailable ? route.abort() : route.continue());
    const root = await mount('themePark');
    await root.getByRole('tab', { name: 'Content' }).click();
    const preview = root.getByRole('button', { name: 'Preview colors' });
    const entries = root.getByPlaceholder('Word from the lyrics');
    await expect(entries.first()).toHaveValue('summer');
    expect(requests).toEqual([]);
    await preview.click();
    await expect(root.getByText(/Couldn’t select words/)).toBeVisible();
    await expect(entries.first()).toHaveValue('summer');
    unavailable = false;
    await preview.click();
    await expect(root.getByText('snippet', { exact: true })).toBeVisible();
    await expect(entries.first()).toHaveValue('summer');
    await root.getByRole('button', { name: 'Replace draft colors' }).click();
    await expect(entries.first()).toHaveValue('snippet');
    await expect(root.getByRole('button', { name: 'Added to draft' })).toBeDisabled();
    await entries.first().fill('edited');
    await root.getByRole('button', { name: 'Replace draft colors' }).click();
    await expect(entries.first()).toHaveValue('snippet');
    const row = entries.first().locator('..');
    const dark = await row.innerText();
    await root.getByRole('button', { name: 'Light Theme', exact: true }).click();
    await expect(row).not.toHaveText(dark);
    await root.getByRole('button', { name: 'Custom Theme', exact: true }).click();
    await expect(entries).toHaveCount(0);
    await expect(root.getByText('snippet', { exact: true })).toHaveCount(0);
    await root.getByRole('button', { name: 'AI Theme', exact: true }).click();
    await expect(entries.first()).toHaveValue('snippet');
    const changeSong = (id: number | null) => page.evaluate(async next => {
        const path = '/src/stores/useThemeQuickEditorStore.ts';
        const { useThemeQuickEditorStore } = await import(/* @vite-ignore */ path);
        useThemeQuickEditorStore.setState({ song: next === null ? null : { id: next, name: 'Another song' } });
    }, id);
    await changeSong(23);
    await expect(root.getByRole('button', { name: 'Save AI Theme' })).toBeDisabled();
    await expect(root.getByText(/The song changed/)).toBeVisible();
    await changeSong(null);
    await expect(root.getByRole('button', { name: 'Save AI Theme' })).toBeEnabled();
    await expect(entries.first()).toHaveValue('snippet');
    expect(requests).toEqual(Array(2).fill('/folia-models/Malvi-Nano-6/malvi6.mjs'));
});
