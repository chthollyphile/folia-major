import { execFileSync } from 'node:child_process';
import type { Server } from 'node:http';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

// test/unit/deploy/cloudbaseApi.test.ts
// The CloudBase HTTP adapter is plain Node, so exercise the assembled package over a loopback socket.

const testDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(testDir, '..', '..', '..');
const tscPath = path.join(repoRoot, 'node_modules', 'typescript', 'bin', 'tsc');
const buildScript = path.join(repoRoot, 'deploy', 'cloudbase', 'build-function.mjs');
const entryPath = path.join(repoRoot, 'deploy', 'cloudbase', '.build', 'folia-api', 'index.js');
const nativeFetch = globalThis.fetch;

let server: Server | undefined;
let baseUrl = '';

beforeAll(async () => {
    execFileSync(process.execPath, [tscPath, '-p', path.join(repoRoot, 'api-ts', 'tsconfig.json')], {
        cwd: repoRoot,
        stdio: 'pipe',
    });
    execFileSync(process.execPath, [buildScript], { cwd: repoRoot, stdio: 'pipe' });
    const adapter = await import(pathToFileURL(entryPath).href);
    const httpServer: Server = adapter.createFoliaApiServer();
    server = httpServer;
    await new Promise<void>((resolve, reject) => {
        httpServer.once('error', reject);
        httpServer.listen(0, '127.0.0.1', resolve);
    });
    const address = httpServer.address();
    if (!address || typeof address === 'string') throw new Error('CloudBase adapter did not bind a TCP port');
    baseUrl = `http://127.0.0.1:${address.port}`;
}, 60_000);

afterEach(() => {
    vi.unstubAllGlobals();
});

afterAll(async () => {
    if (!server) return;
    await new Promise<void>((resolve, reject) => {
        server!.close(error => (error ? reject(error) : resolve()));
    });
});

describe('CloudBase HTTP function adapter', () => {
    it('serves the health route', async () => {
        const response = await fetch(`${baseUrl}/api/health`);

        expect(response.status).toBe(200);
        await expect(response.json()).resolves.toEqual({ ok: true, service: 'folia-api' });
    });

    it('answers a cross-origin request with CORS headers', async () => {
        const response = await fetch(`${baseUrl}/api/health`, {
            headers: { Origin: 'https://static.example.com' },
        });

        expect(response.status).toBe(200);
        expect(response.headers.get('access-control-allow-origin')).toBe('https://static.example.com');
        expect(response.headers.get('access-control-allow-credentials')).toBe('true');
    });

    it('answers a cross-origin preflight with 204 and the requested headers', async () => {
        const response = await fetch(`${baseUrl}/api/qq/login/status`, {
            method: 'OPTIONS',
            headers: {
                Origin: 'https://static.example.com',
                'Access-Control-Request-Method': 'GET',
                'Access-Control-Request-Headers': 'x-qq-session',
            },
        });

        expect(response.status).toBe(204);
        expect(response.headers.get('access-control-allow-origin')).toBe('https://static.example.com');
        expect(response.headers.get('access-control-allow-headers')).toContain('X-QQ-Session');
    });

    it('returns a JSON 404 for unknown routes', async () => {
        const response = await fetch(`${baseUrl}/api/nope`);

        expect(response.status).toBe(404);
        await expect(response.json()).resolves.toEqual({ error: 'Not Found' });
    });

    it('parses a JSON POST body before routing', async () => {
        const response = await fetch(`${baseUrl}/api/generate-theme`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({}),
        });

        expect(response.status).toBe(400);
        await expect(response.json()).resolves.toEqual({ error: 'Missing lyricsText' });
    });

    it('keeps the lyric proxy CORS preflight', async () => {
        const response = await fetch(`${baseUrl}/api/lyric-proxy`, {
            method: 'OPTIONS',
            headers: {
                Origin: 'https://example.com',
                'Access-Control-Request-Method': 'GET',
            },
        });

        expect(response.status).toBe(200);
        expect(response.headers.get('access-control-allow-origin')).toBe('*');
    });

    it('keeps CORS headers on a rejected proxy host', async () => {
        const response = await fetch(`${baseUrl}/api/lyric-proxy?url=${encodeURIComponent('https://example.com/x')}`);

        expect(response.status).toBe(403);
        expect(response.headers.get('access-control-allow-origin')).toBe('*');
        await expect(response.json()).resolves.toEqual({ error: 'Forbidden: Domain not allowed' });
    });

    it('forwards an allowed proxy response', async () => {
        const seen: string[] = [];
        vi.stubGlobal('fetch', (input: any, init?: any) => {
            const url = new URL(typeof input === 'string' ? input : input.url);
            if (url.hostname === '127.0.0.1') return nativeFetch(input, init);
            seen.push(url.toString());
            return Promise.resolve(new Response(JSON.stringify({ ok: true }), {
                status: 200,
                headers: { 'content-type': 'application/json' },
            }));
        });

        const target = encodeURIComponent('https://u.y.qq.com/cgi-bin/musicu.fcg');
        const response = await fetch(`${baseUrl}/api/lyric-proxy?url=${target}`);

        expect(response.status).toBe(200);
        expect(response.headers.get('access-control-allow-origin')).toBe('*');
        await expect(response.json()).resolves.toEqual({ ok: true });
        expect(seen).toEqual(['https://u.y.qq.com/cgi-bin/musicu.fcg']);
    });

    it('rejects a redirect outside the proxy allowlist', async () => {
        vi.stubGlobal('fetch', (input: any, init?: any) => {
            const url = new URL(typeof input === 'string' ? input : input.url);
            if (url.hostname === '127.0.0.1') return nativeFetch(input, init);
            return Promise.resolve(new Response(null, {
                status: 302,
                headers: { location: 'http://169.254.169.254/latest/meta-data/' },
            }));
        });

        const target = encodeURIComponent('https://u.y.qq.com/cgi-bin/musicu.fcg');
        const response = await fetch(`${baseUrl}/api/lyric-proxy?url=${target}`);

        expect(response.status).toBe(403);
        expect(response.headers.get('access-control-allow-origin')).toBe('*');
        await expect(response.json()).resolves.toEqual({ error: 'Forbidden: Redirect domain not allowed' });
    });
});
