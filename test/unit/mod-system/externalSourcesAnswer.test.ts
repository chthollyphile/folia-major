// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { getSourceStates } from '@/mods/ipc';

// test/unit/mod-system/externalSourcesAnswer.test.ts
// The window's copy of the trusted table's external rows (electron/modSystem/builtinSources.cjs EXTERNAL_SOURCES), as
// the source states answer carries it: only well-formed entries are kept, an older main process gives none.

const bridge = window as unknown as { electron?: { mods: Record<string, unknown> } };
const answering = (extra: Record<string, unknown>) => {
    bridge.electron = { mods: { getSourceStates: async () => ({ ok: true, states: {}, sources: [], ...extra }) } };
};

afterEach(() => {
    delete bridge.electron;
});

describe('externalSources of the source states answer', () => {
    it('keeps each short id with its Awesome-Folia entry id, or null for one that names none', async () => {
        answering({ externalSources: { netease: { modId: 'netease', awesome: 'folium-netease' }, other: { awesome: 3 }, broken: null } });
        expect((await getSourceStates()).externalSources).toEqual({ netease: { awesome: 'folium-netease' }, other: { awesome: null } });
    });

    it('is empty from an older main process, and without the bridge', async () => {
        answering({});
        expect((await getSourceStates()).externalSources).toEqual({});
        delete bridge.electron;
        expect((await getSourceStates()).externalSources).toEqual({});
    });
});
