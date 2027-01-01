import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// test/unit/stores/wallpaperEntryConfirm.test.ts
// Entering wallpaper mode is confirmed once, in useDesktopSettingsStore, and every user-initiated
// entry funnels into that gate. After the first successful entry the warning is spent; cancelling
// does not spend it. Programmatic entries (startup restore, main-process recovery) never touch
// the gate, otherwise they would block startup behind a dialog nobody can see. That nothing outside
// the store enters unconfirmed is Dedicatus D514; the tray's side is in test/unit/electron/wallpaperEntryRequest.test.ts.

describe('wallpaper mode entry confirmation (store behaviour)', () => {
    let values: Map<string, string>;
    let saveSettings: ReturnType<typeof vi.fn>;

    beforeEach(() => {
        values = new Map();
        saveSettings = vi.fn().mockResolvedValue(undefined);
        const storage = {
            getItem: (key: string) => values.get(key) ?? null,
            setItem: (key: string, value: string) => values.set(key, value),
            removeItem: (key: string) => values.delete(key),
        };
        vi.stubGlobal('localStorage', storage);
        vi.stubGlobal('window', { localStorage: storage, electron: { saveSettings } });
        vi.resetModules();
    });

    afterEach(() => {
        vi.unstubAllGlobals();
        vi.resetModules();
    });

    const loadStore = async () => (await import('@/stores/useDesktopSettingsStore')).useDesktopSettingsStore;

    it('asks on the first entry and does not enter yet', async () => {
        const store = await loadStore();

        store.getState().handleToggleWallpaperMode(true);

        expect(store.getState().wallpaperEntryConfirmOpen).toBe(true);
        expect(store.getState().wallpaperMode).toBe(false);
        expect(store.getState().wallpaperEntryConfirmed).toBe(false);
        expect(saveSettings).not.toHaveBeenCalled();
        expect(values.get('wallpaper_mode')).toBeUndefined();
        expect(values.get('wallpaper_entry_confirmed')).toBeUndefined();
    });

    it('cancelling leaves the first-entry warning for the next attempt', async () => {
        const store = await loadStore();

        store.getState().handleToggleWallpaperMode(true);
        store.getState().cancelWallpaperEntry();

        expect(store.getState().wallpaperEntryConfirmOpen).toBe(false);
        expect(store.getState().wallpaperMode).toBe(false);
        expect(store.getState().wallpaperEntryConfirmed).toBe(false);
        expect(saveSettings).not.toHaveBeenCalled();
        expect(values.get('wallpaper_mode')).toBeUndefined();
        expect(values.get('wallpaper_entry_confirmed')).toBeUndefined();

        // Cancelling is not "using" the mode, so the next attempt asks again.
        store.getState().handleToggleWallpaperMode(true);
        expect(store.getState().wallpaperEntryConfirmOpen).toBe(true);
    });

    it('records the warning as seen when the confirmation enters wallpaper mode', async () => {
        const store = await loadStore();

        store.getState().handleToggleWallpaperMode(true);
        store.getState().confirmWallpaperEntry();

        expect(store.getState().wallpaperEntryConfirmOpen).toBe(false);
        expect(store.getState().wallpaperMode).toBe(true);
        expect(store.getState().wallpaperEntryConfirmed).toBe(true);
        expect(values.get('wallpaper_mode')).toBe('true');
        expect(values.get('wallpaper_entry_confirmed')).toBe('true');
        // The confirmation flag reaches the main process first, so the tray cannot race the
        // relaunch and ask again for a dialog that was just accepted.
        expect(saveSettings).toHaveBeenNthCalledWith(1, 'wallpaper_entry_confirmed', true);
        expect(saveSettings).toHaveBeenNthCalledWith(2, 'wallpaper_mode', true);
        expect(saveSettings).toHaveBeenCalledTimes(2);
    });

    it('enters directly on later entries once the first entry succeeded', async () => {
        const store = await loadStore();

        store.getState().handleToggleWallpaperMode(true);
        store.getState().confirmWallpaperEntry();
        store.getState().handleToggleWallpaperMode(false);
        saveSettings.mockClear();

        store.getState().handleToggleWallpaperMode(true);

        expect(store.getState().wallpaperEntryConfirmOpen).toBe(false);
        expect(store.getState().wallpaperMode).toBe(true);
        expect(store.getState().wallpaperEntryConfirmed).toBe(true);
        expect(saveSettings).toHaveBeenCalledWith('wallpaper_entry_confirmed', true);
        expect(saveSettings).toHaveBeenCalledWith('wallpaper_mode', true);
    });

    it('ignores a confirm that arrives after the dialog was already answered', async () => {
        const store = await loadStore();

        // Confirm without an open dialog (e.g. a click during the exit animation after Cancel).
        store.getState().confirmWallpaperEntry();
        expect(store.getState().wallpaperMode).toBe(false);
        expect(store.getState().wallpaperEntryConfirmed).toBe(false);
        expect(saveSettings).not.toHaveBeenCalled();

        store.getState().handleToggleWallpaperMode(true);
        store.getState().cancelWallpaperEntry();
        store.getState().confirmWallpaperEntry();
        expect(store.getState().wallpaperMode).toBe(false);
        expect(store.getState().wallpaperEntryConfirmed).toBe(false);
        expect(saveSettings).not.toHaveBeenCalled();

        // A double click on Confirm applies once.
        store.getState().handleToggleWallpaperMode(true);
        store.getState().confirmWallpaperEntry();
        store.getState().confirmWallpaperEntry();
        expect(store.getState().wallpaperMode).toBe(true);
        expect(saveSettings).toHaveBeenCalledTimes(2);
    });

    it('leaves wallpaper mode without any confirmation', async () => {
        values.set('wallpaper_mode', 'true');
        const store = await loadStore();
        expect(store.getState().wallpaperMode).toBe(true);

        store.getState().handleToggleWallpaperMode(false);

        expect(store.getState().wallpaperEntryConfirmOpen).toBe(false);
        expect(store.getState().wallpaperMode).toBe(false);
        expect(store.getState().wallpaperEntryConfirmed).toBe(false);
        expect(saveSettings).toHaveBeenCalledTimes(1);
        expect(saveSettings).toHaveBeenCalledWith('wallpaper_mode', false);
    });

    it('does not ask again when wallpaper mode is already on', async () => {
        values.set('wallpaper_mode', 'true');
        const store = await loadStore();

        store.getState().handleToggleWallpaperMode(true);

        expect(store.getState().wallpaperEntryConfirmOpen).toBe(false);
    });

    it('restores the stored mode and confirmation flag at startup without asking', async () => {
        values.set('wallpaper_mode', 'true');
        values.set('wallpaper_entry_confirmed', 'true');
        const store = await loadStore();

        // Startup restore: the persisted values are read straight into state.
        expect(store.getState().wallpaperMode).toBe(true);
        expect(store.getState().wallpaperEntryConfirmed).toBe(true);
        expect(store.getState().wallpaperEntryConfirmOpen).toBe(false);
        expect(saveSettings).not.toHaveBeenCalled();

        // A later user-initiated entry does not reopen the warning.
        store.getState().handleToggleWallpaperMode(false);
        store.getState().handleToggleWallpaperMode(true);
        expect(store.getState().wallpaperEntryConfirmOpen).toBe(false);
        expect(store.getState().wallpaperMode).toBe(true);
    });

    it('accepts the confirmation flag from the main-process snapshot', async () => {
        const store = await loadStore();

        store.getState().setDesktopPreferenceSnapshot({ wallpaper_entry_confirmed: true });

        expect(store.getState().wallpaperEntryConfirmed).toBe(true);
        expect(values.get('wallpaper_entry_confirmed')).toBe('true');
        store.getState().handleToggleWallpaperMode(true);
        expect(store.getState().wallpaperEntryConfirmOpen).toBe(false);
        expect(store.getState().wallpaperMode).toBe(true);
    });

    it('keeps a locally recorded confirmation when a stale snapshot says false', async () => {
        values.set('wallpaper_entry_confirmed', 'true');
        const store = await loadStore();

        store.getState().setDesktopPreferenceSnapshot({ wallpaper_entry_confirmed: false });

        expect(store.getState().wallpaperEntryConfirmed).toBe(true);
        expect(values.get('wallpaper_entry_confirmed')).toBe('true');
    });
});
