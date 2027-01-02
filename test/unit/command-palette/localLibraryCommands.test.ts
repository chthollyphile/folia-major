import { describe, expect, it, vi } from 'vitest';
import { localLibraryCommands } from '../../../src/components/command-palette/commands/localLibraryCommands';
import type { CommandPaletteContext } from '../../../src/components/command-palette/types';

// test/unit/command-palette/localLibraryCommands.test.ts
// The 本地曲库 commands: they land on the new page, each online fill switch flips its own key, "match all missing" is
// offered on the predicate the page's button is enabled on and says what it queued, and "restore all" only asks
// (opens the page's confirm dialog) and has no execute key.

const command = (id: string) => {
    const found = localLibraryCommands.find(item => item.id === id);
    if (!found) throw new Error(`No command ${id}`);
    return found;
};

const contextWith = (patch: Partial<CommandPaletteContext['settings']> = {}) => {
    const settings = {
        openSettings: vi.fn(),
        canAutoScanLocalLibrary: () => true,
        toggleLocalLibraryAutoScan: vi.fn(),
        toggleLocalLibraryAutoMatch: vi.fn(),
        canFillMissingLocalMetadata: () => true,
        fillMissingLocalMetadata: vi.fn(async () => 3),
        requestRestoreLocalMetadata: vi.fn(),
        ...patch,
    };
    const shared = { t: (key: string) => (key === 'options.localLibraryFillQueued' ? 'Queued {{count}}' : key), setStatusMsg: vi.fn() };
    return { context: { settings, shared } as unknown as CommandPaletteContext, settings, shared };
};

describe('local library commands', () => {
    it('open the 本地曲库 page, the folder watch group included', () => {
        expect(command('settings-local-library').settingsTarget).toEqual({ subview: 'localLibrary' });
        expect(command('settings-local-library-watch').settingsTarget).toEqual({ subview: 'localLibrary', anchorId: 'localLibraryWatch' });
        expect(command('settings-local-library-ignore').settingsTarget).toEqual({ subview: 'localLibrary', anchorId: 'localLibraryIgnoreRules' });
    });

    it('flip each online fill switch by its own key', async () => {
        const { context, settings } = contextWith();
        const ids = {
            autoMatchLyrics: 'local-library-auto-match-lyrics-toggle',
            autoMatchTitle: 'local-library-auto-match-title-toggle',
            autoMatchArtists: 'local-library-auto-match-artists-toggle',
            autoMatchAlbum: 'local-library-auto-match-album-toggle',
            autoMatchCover: 'local-library-auto-match-cover-toggle',
        };
        for (const [key, id] of Object.entries(ids)) {
            await command(id).execute('', context);
            expect(settings.toggleLocalLibraryAutoMatch).toHaveBeenLastCalledWith(key);
        }
    });

    it('offer "match all missing" only when the page would enable its button, and say how many were queued', async () => {
        const fill = command('local-library-fill-missing');
        expect(fill.isAvailable?.(contextWith({ canFillMissingLocalMetadata: () => false }).context)).toBe(false);

        const { context, settings, shared } = contextWith();
        expect(fill.isAvailable?.(context)).toBe(true);
        await fill.execute('', context);
        expect(settings.fillMissingLocalMetadata).toHaveBeenCalledOnce();
        expect(shared.setStatusMsg).toHaveBeenCalledWith({ type: 'success', text: 'Queued 3' });
    });

    it('only ask for "restore all", with no execute key', async () => {
        const restore = command('local-library-restore-all');
        const { context, settings } = contextWith();

        await restore.execute('', context);

        expect(restore.executeShortcut).toBeUndefined();
        expect(settings.requestRestoreLocalMetadata).toHaveBeenCalledOnce();
        expect(settings.fillMissingLocalMetadata).not.toHaveBeenCalled();
    });
});
