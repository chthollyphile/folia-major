import { copyFile, mkdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

// Adds the standalone /obs entry without duplicating the SPA bundle in git, and writes the
// runtime config the static domain needs: CloudBase's static domain cannot host function routes,
// so the page stays on the static domain and sends /api and /kugou to the gateway's absolute URL.

const cloudbaseDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(cloudbaseDir, '..', '..');
const distDir = path.join(repoRoot, 'dist');
const obsDir = path.join(distDir, 'obs');
const apiBase = (process.env.FOLIA_API_BASE || '').trim().replace(/\/+$/, '');

await mkdir(obsDir, { recursive: true });
await copyFile(path.join(distDir, 'index.html'), path.join(obsDir, 'index.html'));

await writeFile(
    path.join(distDir, 'runtime-config.js'),
    `// 当前文件：CloudBase 静态托管的运行时配置，由 prepare-static.mjs 生成。\n`
    + `window.__FOLIA_RUNTIME_CONFIG__ = { ...(window.__FOLIA_RUNTIME_CONFIG__ || {}), apiBase: ${JSON.stringify(apiBase)} };\n`,
);

console.log(path.join(obsDir, 'index.html'));
console.log(`apiBase=${apiBase || '(same origin)'}`);
