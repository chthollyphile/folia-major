import { chmod, cp, mkdir, rm } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

// Assembles the deployable function without copying generated sources into git.

const cloudbaseDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(cloudbaseDir, '..', '..');
const sourceDir = path.join(cloudbaseDir, 'folia-api');
const outputDir = path.join(cloudbaseDir, '.build', 'folia-api');

await rm(outputDir, { recursive: true, force: true });
await mkdir(outputDir, { recursive: true });

await cp(path.join(repoRoot, 'api'), path.join(outputDir, 'api'), { recursive: true });
await cp(path.join(repoRoot, 'shared'), path.join(outputDir, 'shared'), { recursive: true });
await cp(path.join(sourceDir, 'index.js'), path.join(outputDir, 'index.js'));
await cp(path.join(sourceDir, 'package.json'), path.join(outputDir, 'package.json'));
await cp(path.join(sourceDir, 'scf_bootstrap'), path.join(outputDir, 'scf_bootstrap'));
await chmod(path.join(outputDir, 'scf_bootstrap'), 0o755);

console.log(outputDir);
