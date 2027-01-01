import { describe, expect, it } from 'vitest';
import { heldByRow, listedUnheldExternalSources, replacementInstalled, unheldExternalSources } from '@/components/external-sources/externalSourceHolders';
import type { ModRuntimeInfo } from '@/mods/types';

// test/unit/components/externalSourceHolders.test.ts
// Whether anything holds a source Folia no longer ships (externalSourceHolders.ts), the one judgment of the external
// sources notice and "Settings → Sources": a source row with its id, or an installed mod that claims the id or is the
// recommended Awesome-Folia entry. Only rows that name an entry are offered, and "Settings → Sources" lists none before
// it read the mod list or while the mod system's master switch is off (the user's mods are not discovered then).

const mod = (fields: Partial<ModRuntimeInfo> & { id: string }) => fields as ModRuntimeInfo;

describe('who holds an external source', () => {
    it('a source row with its id', () => {
        expect(heldByRow([{ sourceId: 'gone' }], 'gone')).toBe(true);
        expect(heldByRow([{ sourceId: 'kept' }], 'gone')).toBe(false);
    });

    it('an installed mod that claims the id or is the recommended entry, whether it runs or not', () => {
        expect(replacementInstalled([mod({ id: 'fork', sources: [{ id: 'folium.fork.main', claims: 'gone' }] as ModRuntimeInfo['sources'] })], 'gone', 'gone-mod')).toBe(true);
        expect(replacementInstalled([mod({ id: 'gone-mod', sources: [] })], 'gone', 'gone-mod')).toBe(true);
        expect(replacementInstalled([mod({ id: 'other', sources: [{ id: 'folium.other.x', claims: 'else' }] as ModRuntimeInfo['sources'] })], 'gone', 'gone-mod')).toBe(false);
    });

    it('lists the external sources nothing holds that name an entry, in the answer\'s order', () => {
        const external = { gone: { awesome: 'gone-mod' }, nameless: { awesome: null }, taken: { awesome: 'taken-mod' }, replaced: { awesome: 'replaced-mod' } };
        expect(unheldExternalSources(external, [{ sourceId: 'taken' }], [mod({ id: 'replaced-mod' })])).toEqual([{ sourceId: 'gone', awesome: 'gone-mod' }]);
    });

    it('"Settings → Sources" lists none before the mod list was read, or while the master switch is off', () => {
        const external = { gone: { awesome: 'gone-mod' } };
        expect(listedUnheldExternalSources({ modSystemEnabled: true, modsRead: true }, external, [], [])).toEqual([{ sourceId: 'gone', awesome: 'gone-mod' }]);
        expect(listedUnheldExternalSources({ modSystemEnabled: true, modsRead: false }, external, [], [])).toEqual([]);
        // Off, the replacement in the user's folder is not in the list: the row would claim it is not installed.
        expect(listedUnheldExternalSources({ modSystemEnabled: false, modsRead: true }, external, [], [])).toEqual([]);
    });
});
