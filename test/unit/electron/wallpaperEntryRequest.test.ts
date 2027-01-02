import { createRequire } from 'module';
import { describe, expect, it, vi } from 'vitest';

// test/unit/electron/wallpaperEntryRequest.test.ts
// The tray cannot draw the in-app confirmation, so it asks the renderer. When no renderer can
// answer, the caller must be told so it can enter directly instead of dropping the click.

const require = createRequire(import.meta.url);
const {
  WALLPAPER_ENTRY_REQUEST_CHANNEL,
  requestWallpaperEntryConfirmation,
  toggleWallpaperModeFromTray,
} = require('../../../electron/wallpaper/wallpaperEntryRequest.cjs') as {
  WALLPAPER_ENTRY_REQUEST_CHANNEL: string;
  requestWallpaperEntryConfirmation: (deps: {
    mainWindow: unknown;
    focusMainWindow: () => void;
    isClickThroughActive?: () => boolean;
  }) => boolean;
  toggleWallpaperModeFromTray: (deps: {
    nextEnabled: boolean;
    isEntryConfirmed: () => boolean;
    requestConfirmation: () => boolean;
    writeWallpaperMode: (enabled: boolean) => void;
    recordEntryConfirmed: () => void;
  }) => 'asked' | 'switched';
};

function makeWindow({ windowDestroyed = false, contentsDestroyed = false, loading = false, crashed = false } = {}) {
  const send = vi.fn();
  return {
    send,
    window: {
      isDestroyed: () => windowDestroyed,
      webContents: {
        isDestroyed: () => contentsDestroyed,
        isLoading: () => loading,
        isCrashed: () => crashed,
        send,
      },
    },
  };
}

describe('requestWallpaperEntryConfirmation', () => {
  it('brings the window forward and asks the renderer to confirm', () => {
    const { window, send } = makeWindow();
    const focusMainWindow = vi.fn();

    expect(requestWallpaperEntryConfirmation({ mainWindow: window, focusMainWindow })).toBe(true);

    expect(focusMainWindow).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith(WALLPAPER_ENTRY_REQUEST_CHANNEL);
  });

  it.each([
    ['no window', null],
    ['destroyed window', makeWindow({ windowDestroyed: true }).window],
    ['destroyed webContents', makeWindow({ contentsDestroyed: true }).window],
    ['renderer still loading', makeWindow({ loading: true }).window],
    ['crashed renderer', makeWindow({ crashed: true }).window],
  ])('reports false so the tray can enter directly: %s', (_label, mainWindow) => {
    const focusMainWindow = vi.fn();

    expect(requestWallpaperEntryConfirmation({ mainWindow, focusMainWindow })).toBe(false);
    expect(focusMainWindow).not.toHaveBeenCalled();
  });

  it('reports false while the window is click-through, since the dialog could not be clicked', () => {
    const { window, send } = makeWindow();
    const focusMainWindow = vi.fn();

    expect(requestWallpaperEntryConfirmation({
      mainWindow: window,
      focusMainWindow,
      isClickThroughActive: () => true,
    })).toBe(false);
    expect(focusMainWindow).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();

    expect(requestWallpaperEntryConfirmation({
      mainWindow: window,
      focusMainWindow,
      isClickThroughActive: () => false,
    })).toBe(true);
  });

  it('uses the channel name the preload bridge listens on', () => {
    expect(WALLPAPER_ENTRY_REQUEST_CHANNEL).toBe('wallpaper-entry-requested');
  });
});

describe('toggleWallpaperModeFromTray', () => {
  const click = ({ nextEnabled, confirmed, rendererAnswers }: { nextEnabled: boolean; confirmed: boolean; rendererAnswers: boolean }) => {
    const requestConfirmation = vi.fn(() => rendererAnswers);
    const writeWallpaperMode = vi.fn();
    const recordEntryConfirmed = vi.fn();
    const outcome = toggleWallpaperModeFromTray({
      nextEnabled, isEntryConfirmed: () => confirmed, requestConfirmation, writeWallpaperMode, recordEntryConfirmed,
    });
    return { outcome, requestConfirmation, writeWallpaperMode, recordEntryConfirmed };
  };

  it('asks the renderer on the first entry and writes nothing until the user confirms', () => {
    const tray = click({ nextEnabled: true, confirmed: false, rendererAnswers: true });

    expect(tray.outcome).toBe('asked');
    expect(tray.requestConfirmation).toHaveBeenCalledTimes(1);
    expect(tray.writeWallpaperMode).not.toHaveBeenCalled();
    expect(tray.recordEntryConfirmed).not.toHaveBeenCalled();
  });

  it('enters directly once the first entry was recorded, without asking', () => {
    const tray = click({ nextEnabled: true, confirmed: true, rendererAnswers: true });

    expect(tray.outcome).toBe('switched');
    expect(tray.requestConfirmation).not.toHaveBeenCalled();
    expect(tray.writeWallpaperMode).toHaveBeenCalledWith(true);
  });

  it('enters directly when no renderer can answer, and counts that as the first use', () => {
    const tray = click({ nextEnabled: true, confirmed: false, rendererAnswers: false });

    expect(tray.outcome).toBe('switched');
    expect(tray.writeWallpaperMode).toHaveBeenCalledWith(true);
    // The next click must not ask again.
    expect(tray.recordEntryConfirmed).toHaveBeenCalledTimes(1);
  });

  it('leaves without asking and without recording a first use', () => {
    const tray = click({ nextEnabled: false, confirmed: false, rendererAnswers: true });

    expect(tray.outcome).toBe('switched');
    expect(tray.requestConfirmation).not.toHaveBeenCalled();
    expect(tray.writeWallpaperMode).toHaveBeenCalledWith(false);
    expect(tray.recordEntryConfirmed).not.toHaveBeenCalled();
  });
});
