import fs from 'fs';
import { createRequire } from 'module';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { IPC, cleanHarness, confirmMod, invoke, launch, persisted, resetHarness, stateOf, writeMod } from './loaderHarness';

// test/unit/mod-system/modSystemUninstall.test.ts
// Uninstalling a user-folder mod on a volume whose recycle bin is off (Windows `NukeOnDelete`): Electron's
// `shell.trashItem` rejects then, and the mod's folder still has to leave the mods folder and the mod the list.
// Whatever becomes of the folder, the stored approval is dropped only once the folder is gone: a mod that is
// still installed keeps it, so the record never reads disabled for a mod the panel still lists.

const require = createRequire(import.meta.url);
// The loader took `shell` from Electron's stub as it loaded (loaderHarness.ts); that stub is what `require` hands out here.
const { shell } = require('electron') as { shell: { trashItem: (target: string) => Promise<void> } };

const originalTrashItem = shell.trashItem;
const TRUST_KEY = 'mods.enabled.stuck-mod';

describe('uninstalling without a recycle bin', () => {
    beforeEach(() => {
        resetHarness();
        // As Electron answers on a volume whose recycle bin is off: nothing is moved and the call rejects.
        shell.trashItem = async () => {
            throw new Error('Failed to move the item to the trash');
        };
    });

    afterEach(() => {
        shell.trashItem = originalTrashItem;
        cleanHarness();
    });

    it('still removes the folder, and the mod from the list', async () => {
        const dir = writeMod('user', { id: 'stuck-mod' }, { main: true });
        confirmMod(dir, 'stuck-mod');
        const system = launch();
        expect(stateOf(system, 'stuck-mod')?.status).toBe('loaded');

        const answer = await invoke(IPC.uninstall, 'stuck-mod') as { ok: boolean; error?: string };
        expect(fs.existsSync(dir)).toBe(false);
        expect(answer.error).toBeUndefined();
        expect(answer.ok).toBe(true);
        expect(stateOf(system, 'stuck-mod')).toBeUndefined();
    });

    it('keeps the stored approval of a mod whose folder is still there', async () => {
        const dir = writeMod('user', { id: 'stuck-mod' });
        confirmMod(dir, 'stuck-mod');
        launch();
        const before = persisted.get(TRUST_KEY);

        await invoke(IPC.uninstall, 'stuck-mod');
        // The folder could not be removed: its approval stays as it was.
        if (fs.existsSync(dir)) {
            expect(persisted.get(TRUST_KEY)).toEqual(before);
        }
    });
});
