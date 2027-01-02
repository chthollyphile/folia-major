import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { resolveBase } from '../dedicatus/git.mjs';
import { buildModuleGraph } from '../mcp/ts-code-map/graph/modules.mjs';
import { selectTests } from './selectTests.mjs';
// 从 git 计算测试范围。CI 只传固定的分片编号，路径作为数据交给 Vitest，不拼接 shell。
const root = path.resolve(import.meta.dirname, '../..');
const args = process.argv.slice(2);
const git = (...argv) => execFileSync('git', argv, { cwd: root, encoding: 'utf8', maxBuffer: 64 << 20 })
    .split('\0').filter(Boolean);

function plan() {
    if (args.includes('--full')) return { reason: '全量回归', filters: null };
    const ref = args.find(arg => !arg.startsWith('-')) ?? 'origin/main';
    const base = resolveBase(root, ref);
    const changed = new Set([
        ...git('diff', '--name-only', '--no-renames', '-z', base, '--'),
        ...git('ls-files', '--others', '--exclude-standard', '-z'),
    ]);
    if (!changed.size) return { reason: '没有改动', filters: [] };
    const files = [...changed].map(filename => ({
        filename, status: fs.existsSync(path.join(root, filename)) ? 'modified' : 'removed',
    }));
    return selectTests(files, () => buildModuleGraph(root), file =>
        /^\s*\/\/ @builtin-sources\s*$/m.test(fs.readFileSync(path.join(root, file), 'utf8')));
}

function run(filters, shard) {
    if (filters?.length === 0) return;
    const vitest = path.join(root, 'node_modules/vitest/vitest.mjs');
    const result = spawnSync(process.execPath, [vitest, 'run', '-c', 'vitest.config.ts',
        ...(shard ? ['--shard', shard] : []), ...(filters ?? [])], { cwd: root, stdio: 'inherit' });
    if (result.error) throw result.error;
    process.exitCode = result.status ?? 1;
}

if (args.includes('--execute-plan')) {
    const filters = JSON.parse(process.env.TEST_FILTERS);
    if (filters !== null && (!Array.isArray(filters) || !filters.length)) throw new Error('无效的测试清单');
    run(filters, process.env.TEST_SHARD);
} else {
    const { filters, reason } = plan();
    const summary = `${reason}，${filters === null ? '运行全部测试' : '选中 ' + filters.length + ' 个测试文件'}`;
    console.log(summary);
    if (args.includes('--plan')) {
        const shards = filters === null || filters.length >= 180 ? ['1/3', '2/3', '3/3'] : ['1/1'];
        fs.appendFileSync(process.env.GITHUB_OUTPUT, `shards=${JSON.stringify(shards)}\nfilters=${JSON.stringify(filters)}\n`);
        const list = (filters ?? []).map(file => '    ' + file.replace(/[\r\n]/g, ' ')).join('\n');
        fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `## 测试分拣\n\n${summary}\n\n${list}\n`);
    } else if (args.includes('--dry-run')) {
        for (const file of filters ?? []) console.log(file);
    } else {
        run(filters);
    }
}
