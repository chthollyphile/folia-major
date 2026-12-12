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
// The file system the loader moves and deletes mod folders with (`original-fs` in Electron, `fs` here).
const { rawFs } = require('../../../electron/modSystem/rawFs.cjs') as { rawFs: typeof fs };

const originalTrashItem = shell.trashItem;
const originalRename = rawFs.promises.rename;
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
        rawFs.promises.rename = originalRename;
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
        expect((persisted.get(TRUST_KEY) as { enabled?: boolean } | undefined)?.enabled ?? false).toBe(false);
    });

    it('keeps the stored approval of a mod whose folder is still there', async () => {
        // The folder cannot be moved either (Windows answers EBUSY while a file in it is held open).
        rawFs.promises.rename = async () => {
            throw Object.assign(new Error('resource busy or locked'), { code: 'EBUSY' });
        };
        const dir = writeMod('user', { id: 'stuck-mod' }, { main: true });
        confirmMod(dir, 'stuck-mod');
        const system = launch();
        const before = persisted.get(TRUST_KEY);

        const answer = await invoke(IPC.uninstall, 'stuck-mod');
        expect(answer).toMatchObject({ ok: false, error: 'uninstall-trash-failed' });
        expect(fs.existsSync(dir)).toBe(true);
        expect(persisted.get(TRUST_KEY)).toEqual(before);
        // Nothing was written, so the mod comes back as it was.
        expect(stateOf(system, 'stuck-mod')?.status).toBe('loaded');
    });
});
