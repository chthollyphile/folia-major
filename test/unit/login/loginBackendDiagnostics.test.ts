import { describe, expect, it } from 'vitest';
import type { FoliumSourceDiagnosticLine } from '@/mods/folium/sources/contract';
import { formatQqLoginDiagnostics, type QqBackendSnapshot } from '../../../sources/qq/core/qqLoginDiagnostics';

// test/unit/login/loginBackendDiagnostics.test.ts
// What the main process records about the local API (its start-up steps, the connections it opened)
// as the report prints it. The report keeps what triage needs whole: the address each connection
// reached, the network interfaces, the device id; the user is told what it holds before sending it.

const AT = Date.UTC(2026, 8, 26, 12, 0, 0);

const app: ElectronAppEnvironment = {
    version: '1.2.3',
    electron: '43.7.5',
    node: '24.21.0',
    chrome: '150.0.7871.250',
    platform: 'win32',
    arch: 'x64',
    osRelease: '10.0.22631',
    osVersion: 'Windows 11 Pro',
    locale: 'zh-CN',
    timeZone: 'Asia/Shanghai',
    uptimeSec: 120,
    credentialStore: { encryptionAvailable: true, backend: null },
};

const resetConnection: ElectronNetworkConnection = {
    at: AT,
    method: 'POST',
    host: 'interfacepc.music.163.com',
    path: '/eapi/login/qrcode/client/login',
    dns: [{ address: '240e:96c:6100::7', family: 6 }, { address: '59.111.181.35', family: 4 }],
    attempts: [],
    remote: { address: '240e:96c:6100::7', family: 6 },
    reusedSocket: false,
    connectMs: 31,
    tlsMs: null,
    responseMs: null,
    totalMs: 80,
    status: null,
    error: { code: 'ECONNRESET', message: 'read ECONNRESET', phase: 'tls' },
};

// The source mods hand their lines as `{ label, value }` (auth@1.getLoginDiagnostics); the host writes each as `label: value`.
const textOf = (lines: FoliumSourceDiagnosticLine[]): string[] => lines.map(line => `${line.label}: ${String(line.value)}`);

describe('login backend diagnostics', () => {
    // One connection, as the QQ report's `upstream connections` section prints it.
    const connectionText = (connection: NonNullable<QqBackendSnapshot['connections']>[number]): string | undefined => textOf(formatQqLoginDiagnostics(
        { hasSession: false, channels: null, lastAccountCheck: null },
        { version: '3.1.3', connections: [connection] },
    )).find(line => line.startsWith('  upstream connections: '))?.slice('  upstream connections: 12:00:00.000 '.length);

    it('lists each address Happy Eyeballs tried when the first one failed', () => {
        expect(connectionText({
            ...resetConnection,
            remote: { address: '59.111.181.35', family: 4 },
            attempts: [
                { address: '240e:96c:6100::7', family: 6, outcome: 'timeout', error: null },
                { address: '59.111.181.35', family: 4, outcome: 'connected', error: null },
            ],
            tlsMs: 120,
            status: 200,
            error: null,
        })).toBe('POST interfacepc.music.163.com/eapi/login/qrcode/client/login → 59.111.181.35 (v4) tcp=31ms tls=120ms → HTTP 200 (80ms); attempts: 240e:96c:6100::7 v6 timeout, 59.111.181.35 v4 connected');
    });

    it('prints any host with its path, and the error in its own words', () => {
        expect(connectionText({ ...resetConnection, host: 'proxy.lan', error: null, dnsError: { code: 'ENOTFOUND', message: 'getaddrinfo ENOTFOUND proxy.lan' }, remote: null }))
            .toBe('POST proxy.lan/eapi/login/qrcode/client/login → no connection tcp=31ms → DNS ENOTFOUND: getaddrinfo ENOTFOUND proxy.lan (80ms)');
    });

    it('lays out the QQ local API, the package\'s failures with their original error, the auth events and the connections', () => {
        const snapshot: QqBackendSnapshot = {
            app: { ...app, platform: 'linux', credentialStore: { encryptionAvailable: true, backend: 'basic_text' } },
            backend: { status: 'running', port: 41057, error: null, updatedAt: AT },
            version: '3.1.3',
            startup: [],
            hooks: { installed: ['failSession', 'failBootstrap', 'logger'], error: null },
            failures: [{
                at: AT,
                kind: 'session',
                stage: 'session-issue',
                channel: 'qq',
                sessionState: 'exchanging',
                error: {
                    name: 'Error',
                    message: 'Electron safeStorage selected the unencrypted basic_text backend',
                    stack: ['at assertEncryptionAvailable (qqAuthSessionRepository.cjs:19:11)', 'at QrLoginService.poll (@yakult-green-tea/qq-music-api/dist/src/services/auth/qrLogin.node.js:185:23)'],
                },
            }],
            authEvents: [{ at: AT, level: 'warn', event: 'qq-auth.session-failed', details: { failureStage: 'session-issue', name: 'Error' } }],
            connections: [{ ...resetConnection, host: 'u.y.qq.com', path: '/cgi-bin/musicu.fcg', error: null, status: 200, tlsMs: 90 }],
        };

        const lines = textOf(formatQqLoginDiagnostics({ hasSession: false, channels: ['qq', 'wx'], lastAccountCheck: null }, snapshot));

        // Each list is a line with its count and a line for each of its last few entries (the host takes 64 lines from a
        // source), and a failure keeps the top line of its stack.
        expect(lines).toEqual([
            'runtime: electron (local API)',
            'app: 1.2.3 electron 43.7.5 (node 24.21.0, chrome 150.0.7871.250) linux x64',
            'os: 10.0.22631 (Windows 11 Pro), locale zh-CN, time zone Asia/Shanghai, uptime 120s',
            'credential store: encryption=yes backend=basic_text',
            'local api: running 127.0.0.1:41057 (since 12:00:00.000)',
            'qq-music-api: 3.1.3, hooks: failSession, failBootstrap, logger',
            'startup runs: 0, oldest first, UTC',
            'session: backend session stored=no',
            'login channels: qq, wx',
            'last account check: none',
            'backend login failures: 1, oldest first, UTC',
            '  backend login failures: 12:00:00.000 session stage=session-issue channel=qq state=exchanging name=Error message="Electron safeStorage selected the unencrypted basic_text backend" at assertEncryptionAvailable (qqAuthSessionRepository.cjs:19:11)',
            'auth events: 1, oldest first, UTC',
            '  auth events: 12:00:00.000 warn qq-auth.session-failed failureStage=session-issue name=Error',
            'upstream connections: 1, oldest first, UTC',
            '  upstream connections: 12:00:00.000 POST u.y.qq.com/cgi-bin/musicu.fcg → 240e:96c:6100::7 (v6) tcp=31ms tls=90ms → HTTP 200 (80ms)',
        ]);
    });

    it('still produces a QQ report when the snapshot lacks the app, the backend and the start-up runs', () => {
        const snapshot: QqBackendSnapshot = { version: '3.1.3', connections: [] };
        expect(textOf(formatQqLoginDiagnostics({ hasSession: false, channels: null, lastAccountCheck: null }, snapshot))).toEqual([
            'runtime: electron (local API)',
            'app: unknown',
            'local api: unknown',
            'qq-music-api: 3.1.3, hooks: none',
            'startup runs: unknown',
            'session: backend session stored=no',
            'login channels: not declared by the backend',
            'last account check: none',
            'backend login failures: 0, oldest first, UTC',
            'auth events: 0, oldest first, UTC',
            'upstream connections: 0, oldest first, UTC',
        ]);
    });

    // Asking the main entry for the snapshot (rpc `diagnostics`) and its failing are pinned in test/unit/qq/qqMain.test.ts
    // and qqTransport.test.ts; here, what the report says for each.
    it('keeps the QQ session lines alone when there is no main process to ask, and says why when asking failed', () => {
        const state = { hasSession: true, channels: null, lastAccountCheck: null };
        const sessionLines = ['session: backend session stored=yes', 'login channels: not declared by the backend', 'last account check: none'];
        expect(textOf(formatQqLoginDiagnostics(state))).toEqual(sessionLines);
        expect(textOf(formatQqLoginDiagnostics(state, null, 'IPC channel closed')))
            .toEqual(['backend diagnostics: unavailable: IPC channel closed', ...sessionLines]);
    });
});
