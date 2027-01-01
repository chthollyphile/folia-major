import { createRequire } from 'node:module';
import { describe, expect, it, vi } from 'vitest';

// test/unit/electron/qishuiRetiredNotice.test.ts
// The main-process half of the one-time notice that the built-in Qishui source was removed: owed only with a saved
// Qishui sign-in and only until answered. Answered "kept" (the archived Qishui mod was installed), the sign-in and the
// device id stay; any other answer clears both. Either way the notice is not owed again.

const require = createRequire(import.meta.url);
const {
    isQishuiRetiredNoticeOwed,
    answerQishuiRetiredNotice,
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

const signedIn = () => memoryStore({ QISHUI_SESSION_V1: 'sealed', QISHUI_DEVICE_ID: 'd', BODIAN_SESSION_V2: 'other' });

describe('the Qishui removal notice (main process)', () => {
    it('is owed only while a Qishui sign-in is saved', () => {
        expect(isQishuiRetiredNoticeOwed(memoryStore())).toBe(false);
        // The device id alone is written by every run of the old source, signed in or not.
        expect(isQishuiRetiredNoticeOwed(memoryStore({ QISHUI_DEVICE_ID: 'd' }))).toBe(false);
        expect(isQishuiRetiredNoticeOwed(memoryStore({ QISHUI_SESSION_V1: 'sealed', QISHUI_DEVICE_ID: 'd' }))).toBe(true);
    });

    it('is not owed while a mod holds the Qishui takeover: that sign-in is in use by the archived copy', () => {
        // Installed from the market without the notice (or the answer was not recorded), then signed in.
        const held = memoryStore({ QISHUI_SESSION_V1: 'sealed', 'mods.sourceClaims': { qishui: 'qishui' } });
        expect(isQishuiRetiredNoticeOwed(held)).toBe(false);
        // A record for another source, or a broken record, does not count.
        expect(isQishuiRetiredNoticeOwed(memoryStore({ QISHUI_SESSION_V1: 'sealed', 'mods.sourceClaims': { qq: 'qq-copy' } }))).toBe(true);
        expect(isQishuiRetiredNoticeOwed(memoryStore({ QISHUI_SESSION_V1: 'sealed', 'mods.sourceClaims': ['qishui'] }))).toBe(true);
    });

    it('answered without the archived mod, clears the sign-in and the device id and is never owed again', () => {
        const store = signedIn();
        expect(answerQishuiRetiredNotice(store, { keepSignIn: false })).toEqual({ hadSession: true });
        expect(store.keys()).toEqual(['BODIAN_SESSION_V2', 'QISHUI_RETIRED_NOTICE_SHOWN']);
        expect(isQishuiRetiredNoticeOwed(store)).toBe(false);
        // An older version signed in again afterwards: still not shown a second time.
        store.set('QISHUI_SESSION_V1', 'sealed-again');
        expect(isQishuiRetiredNoticeOwed(store)).toBe(false);
    });

    it('answered with the archived mod installed, keeps the sign-in and the device id', () => {
        const store = signedIn();
        answerQishuiRetiredNotice(store, { keepSignIn: true });
        expect(store.keys()).toEqual(['BODIAN_SESSION_V2', 'QISHUI_DEVICE_ID', 'QISHUI_RETIRED_NOTICE_SHOWN', 'QISHUI_SESSION_V1']);
        expect(isQishuiRetiredNoticeOwed(store)).toBe(false);
    });

    it('does not record the answer when clearing failed, so it is asked (and cleared) again', () => {
        const store = { ...signedIn(), delete: () => { throw new Error('store gone'); } };
        expect(() => answerQishuiRetiredNotice(store, { keepSignIn: false })).toThrow('store gone');
        expect(isQishuiRetiredNoticeOwed(store)).toBe(true);
    });

    it('answers only trusted windows, keeps only on an explicit true, and an unreadable store as not owed', async () => {
        const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>();
        const ipcMain = { handle: (channel: string, handler: (event: unknown, ...args: unknown[]) => unknown) => { handlers.set(channel, handler); } };
        const trusted = { sender: 'main' };
        const register = (store: ReturnType<typeof memoryStore>) => {
            registerQishuiRetiredNoticeIpc({ ipcMain, store, isTrustedSender: (event: typeof trusted) => event.sender === 'main' });
            return { check: handlers.get('qishui-retired-notice-check')!, answer: handlers.get('qishui-retired-notice-answer')! };
        };
        vi.spyOn(console, 'info').mockImplementation(() => {});

        const store = signedIn();
        const { check, answer } = register(store);
        expect(() => check({ sender: 'other' })).toThrow(/Untrusted/);
        expect(() => answer({ sender: 'other' }, { keepSignIn: false })).toThrow(/Untrusted/);
        expect(store.has('QISHUI_SESSION_V1')).toBe(true);
        expect(check(trusted)).toEqual({ owed: true });
        expect(answer(trusted, { keepSignIn: true })).toEqual({ ok: true });
        expect(store.has('QISHUI_SESSION_V1')).toBe(true);
        expect(check(trusted)).toEqual({ owed: false });

        // Anything but `keepSignIn: true` is an answer that clears.
        for (const payload of [undefined, null, {}, { keepSignIn: 'yes' }, { keepSignIn: 1 }]) {
            const other = signedIn();
            expect(register(other).answer(trusted, payload)).toEqual({ ok: true });
            expect(other.has('QISHUI_SESSION_V1')).toBe(false);
        }

        vi.spyOn(console, 'warn').mockImplementation(() => {});
        const broken = { ...memoryStore(), get: () => { throw new Error('store gone'); } };
        expect(register(broken).check(trusted)).toEqual({ owed: false });
        vi.restoreAllMocks();
    });
});
