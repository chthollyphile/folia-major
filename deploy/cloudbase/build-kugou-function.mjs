import { chmod, cp, mkdir, rm } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

// Assembles the KuGouMusicApi HTTP function with its production dependencies vendored in,
// so CloudBase does not have to fetch the GitHub tarball at deploy time.

const cloudbaseDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(cloudbaseDir, '..', '..');
const sourceDir = path.join(cloudbaseDir, 'kugou-api');
const outputDir = path.join(cloudbaseDir, '.build', 'folia-kugou');

await rm(outputDir, { recursive: true, force: true });
await mkdir(outputDir, { recursive: true });

await cp(path.join(sourceDir, 'package.json'), path.join(outputDir, 'package.json'));
await cp(path.join(repoRoot, 'deploy', 'docker', 'kugou-api', 'package-lock.json'), path.join(outputDir, 'package-lock.json'));

const npmCommand = process.platform === 'win32' ? 'npm.cmd ci --omit=dev --no-audit --no-fund' : 'npm ci --omit=dev --no-audit --no-fund';
execFileSync(npmCommand, {
    cwd: outputDir,
    stdio: 'inherit',
    shell: true,
});

// Same hardening as the Docker image: do not forward the proxy/container IP to KuGou.
execFileSync(process.execPath, [
    path.join(repoRoot, 'deploy', 'docker', 'scripts', 'patch-music-api-client-ip.mjs'),
    'kugou',
], { cwd: outputDir, stdio: 'inherit' });

await cp(path.join(sourceDir, 'scf_bootstrap'), path.join(outputDir, 'scf_bootstrap'));
await chmod(path.join(outputDir, 'scf_bootstrap'), 0o755);

console.log(outputDir);
