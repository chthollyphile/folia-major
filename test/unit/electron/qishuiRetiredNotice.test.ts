import { createRequire } from 'node:module';
import { describe, expect, it, vi } from 'vitest';

// test/unit/electron/qishuiRetiredNotice.test.ts
// The main-process half of the one-time notice that the built-in Qishui source was removed: owed only with a saved
// Qishui sign-in and only once; once shown, the sign-in and the device id are gone and the notice is not owed again.

const require = createRequire(import.meta.url);
const {
    isQishuiRetiredNoticeOwed,
    markQishuiRetiredNoticeShown,
    registerQishuiRetiredNoticeIpc,
} = require('../../../electron/qishuiRetiredNotice.cjs');

// The part of electron-store the module uses.
const memoryStore = (seed: Record<string, unknown> = {}) => {
    const values = new Map(Object.entries(seed));
    return {
        get: (key: string) => values.get(key),
        set: (key: string, value: unknown) => { values.set(key, value); },
        has: (key: string) => values.has(key),
        delete: (key: string) => { values.delete(key); },
        keys: () => [...values.keys()].sort(),
    };
};

describe('the Qishui removal notice (main process)', () => {
    it('is owed only while a Qishui sign-in is saved', () => {
        expect(isQishuiRetiredNoticeOwed(memoryStore())).toBe(false);
        // The device id alone is written by every run of the old source, signed in or not.
        expect(isQishuiRetiredNoticeOwed(memoryStore({ QISHUI_DEVICE_ID: 'd' }))).toBe(false);
        expect(isQishuiRetiredNoticeOwed(memoryStore({ QISHUI_SESSION_V1: 'sealed', QISHUI_DEVICE_ID: 'd' }))).toBe(true);
    });

    it('once shown, clears the sign-in and the device id and is never owed again', () => {
        const store = memoryStore({ QISHUI_SESSION_V1: 'sealed', QISHUI_DEVICE_ID: 'd', BODIAN_SESSION_V2: 'other' });
        expect(markQishuiRetiredNoticeShown(store)).toEqual({ hadSession: true });
        expect(store.keys()).toEqual(['BODIAN_SESSION_V2', 'QISHUI_RETIRED_NOTICE_SHOWN']);
        expect(isQishuiRetiredNoticeOwed(store)).toBe(false);
        // An older version signed in again afterwards: still not shown a second time.
        store.set('QISHUI_SESSION_V1', 'sealed-again');
        expect(isQishuiRetiredNoticeOwed(store)).toBe(false);
    });

    it('answers only trusted windows, and an unreadable store as not owed', async () => {
        const handlers = new Map<string, (event: unknown) => unknown>();
        const ipcMain = { handle: (channel: string, handler: (event: unknown) => unknown) => { handlers.set(channel, handler); } };
        const trusted = { sender: 'main' };
        const store = memoryStore({ QISHUI_SESSION_V1: 'sealed' });
        registerQishuiRetiredNoticeIpc({ ipcMain, store, isTrustedSender: (event: typeof trusted) => event.sender === 'main' });
        const check = handlers.get('qishui-retired-notice-check')!;
        const shown = handlers.get('qishui-retired-notice-shown')!;

        expect(() => check({ sender: 'other' })).toThrow(/Untrusted/);
        expect(() => shown({ sender: 'other' })).toThrow(/Untrusted/);
        expect(store.has('QISHUI_SESSION_V1')).toBe(true);

        expect(check(trusted)).toEqual({ owed: true });
        vi.spyOn(console, 'info').mockImplementation(() => {});
        expect(shown(trusted)).toEqual({ ok: true });
        expect(check(trusted)).toEqual({ owed: false });

        vi.spyOn(console, 'warn').mockImplementation(() => {});
        const broken = { ...memoryStore(), get: () => { throw new Error('store gone'); } };
        registerQishuiRetiredNoticeIpc({ ipcMain, store: broken, isTrustedSender: () => true });
        expect(handlers.get('qishui-retired-notice-check')!(trusted)).toEqual({ owed: false });
        vi.restoreAllMocks();
    });
});
