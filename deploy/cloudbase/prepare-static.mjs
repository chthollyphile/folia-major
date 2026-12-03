import { copyFile, mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

// Adds the standalone /obs entry without duplicating the SPA bundle in git.

const cloudbaseDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(cloudbaseDir, '..', '..');
const distDir = path.join(repoRoot, 'dist');
const obsDir = path.join(distDir, 'obs');

await mkdir(obsDir, { recursive: true });
await copyFile(path.join(distDir, 'index.html'), path.join(obsDir, 'index.html'));

console.log(path.join(obsDir, 'index.html'));
