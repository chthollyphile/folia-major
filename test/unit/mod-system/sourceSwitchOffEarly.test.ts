// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';

// test/unit/mod-system/sourceSwitchOffEarly.test.ts
// Switching a source off (sourceSwitches.switchSourceState) writes it as switched off into the window's table before
// the main process is asked: the main process unloads the source before it answers, and in between the source must
// not read as "not there" (which the anonymous lyric fallback would stand in for) but as switched off. A refusal or a
// failure puts the table back.

const ipc = vi.hoisted(() => ({
    answer: null as null | ((sourceId: string, state: string) => Promise<{ ok: boolean; error?: string; states?: Record<string, string> }>),
}));
vi.mock('@/mods/ipc', async (importOriginal) => ({
    ...await importOriginal<Record<string, unknown>>(),
    invokeSetSourceState: (sourceId: string, state: string) => ipc.answer!(sourceId, state),
}));

const { switchSourceState } = await import('@/mods/runtime/sourceSwitches');
const { getSourceStates, setSourceStates } = await import('@/services/onlineMusic/sourceStates');
const { sourceSwitchedOff } = await import('@/services/onlineMusic/sourceReadiness');

afterEach(() => {
    setSourceStates({});
    ipc.answer = null;
    vi.restoreAllMocks();
});

describe('switching a source off', () => {
    it('reads as switched off while the main process unloads it, then holds the main process\'s table', async () => {
        vi.spyOn(console, 'info').mockImplementation(() => {});
        setSourceStates({ other: 'matching' });
        let seenDuring: boolean | null = null;
        ipc.answer = async (sourceId, state) => {
            seenDuring = sourceSwitchedOff(sourceId);
            return { ok: true, states: { other: 'matching', [sourceId]: state, more: 'enabled' } };
        };
        await expect(switchSourceState('alpha', 'disabled')).resolves.toMatchObject({ ok: true });
        expect(seenDuring).toBe(true);
        expect(getSourceStates()).toEqual({ other: 'matching', alpha: 'disabled', more: 'enabled' });
    });

    it('puts the table back when the main process refuses, or the call fails', async () => {
        vi.spyOn(console, 'info').mockImplementation(() => {});
        setSourceStates({ alpha: 'matching', other: 'enabled' });
        ipc.answer = async () => ({ ok: false, error: 'source-not-found' });
        await expect(switchSourceState('alpha', 'disabled')).resolves.toMatchObject({ ok: false });
        expect(getSourceStates()).toEqual({ alpha: 'matching', other: 'enabled' });

        setSourceStates({ other: 'enabled' });
        ipc.answer = async () => { throw new Error('bridge gone'); };
        await expect(switchSourceState('alpha', 'disabled')).rejects.toThrow('bridge gone');
        expect(getSourceStates()).toEqual({ other: 'enabled' });
        expect(sourceSwitchedOff('alpha')).toBe(false);
    });

    it('keeps a table the main process sent meanwhile, even when the call then fails', async () => {
        vi.spyOn(console, 'info').mockImplementation(() => {});
        setSourceStates({ alpha: 'enabled' });
        ipc.answer = async (sourceId) => {
            // The main process wrote it switched off and pushed its table, then failed reloading.
            setSourceStates({ [sourceId]: 'disabled' });
            return { ok: false, error: 'reload-failed' };
        };
        await switchSourceState('alpha', 'disabled');
        expect(sourceSwitchedOff('alpha')).toBe(true);
    });

    it('writes nothing ahead for any other switch', async () => {
        vi.spyOn(console, 'info').mockImplementation(() => {});
        setSourceStates({ alpha: 'disabled' });
        let seenDuring: string | undefined;
        ipc.answer = async (sourceId) => {
            seenDuring = getSourceStates()[sourceId];
            return { ok: false, error: 'refused' };
        };
        await switchSourceState('alpha', 'enabled');
        expect(seenDuring).toBe('disabled');
        expect(getSourceStates()).toEqual({ alpha: 'disabled' });
    });
});
