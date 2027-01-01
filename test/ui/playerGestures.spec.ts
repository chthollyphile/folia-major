import { expect, test, type Page } from '@playwright/test';
import { waitForAppMounted } from '../helpers/appState';

// test/ui/playerGestures.spec.ts
// The Player settings page offers the gesture switch, and turning it off releases the surface's
// touch-action so the browser gets the player page back.

const surface = (page: Page) => page.getByTestId('player-visual-surface');
const touchAction = (page: Page) => surface(page).evaluate(element => (element as HTMLElement).style.touchAction);

test('player gesture switch is in Player settings and controls the surface', async ({ page }) => {
    test.setTimeout(120_000);
    await page.addInitScript(() => {
        localStorage.clear();
        localStorage.setItem('library_suite_prompt_seen', 'true');
        localStorage.setItem('folia_app_language', 'en');
        localStorage.setItem('static_mode', 'true');
        localStorage.setItem('open_player_on_launch', 'true');
    });
    await page.goto('/?skipStartup');
    await waitForAppMounted(page);
    await expect(surface(page)).toBeAttached();
    expect(await touchAction(page)).toBe('none');

    await page.evaluate(async () => {
        const storeModulePath = '/src/stores/useSettingsModalStore.ts';
        const { useSettingsModalStore } = await import(storeModulePath) as {
            useSettingsModalStore: { getState: () => { openSettings: (tab: string, subview: string) => void } };
        };
        useSettingsModalStore.getState().openSettings('options', 'player');
    });
    const row = page.locator('[data-settings-row="playerGestures"]');
    await expect(row).toBeVisible();
    const toggle = row.getByRole('switch');
    await expect(toggle).toHaveAttribute('aria-checked', 'true');
    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-checked', 'false');
    expect(await page.evaluate(() => localStorage.getItem('player_gestures_enabled'))).toBe('false');
    await page.evaluate(async () => {
        const storeModulePath = '/src/stores/useSettingsModalStore.ts';
        const { useSettingsModalStore } = await import(storeModulePath) as {
            useSettingsModalStore: { getState: () => { closeSettings: () => void } };
        };
        useSettingsModalStore.getState().closeSettings();
    });
    await expect.poll(() => touchAction(page)).not.toBe('none');
});
