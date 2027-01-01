import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createWorkbench } from '../../src/aeolian/workbench.mjs';

// packages/coven/test/aeolian/workbench.test.mjs
// 工作台对真的 git 做了什么：临时目录里一个裸仓库当 origin、一个检出当维护者的仓库。

let tmp;
let remote;
let root;
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const IDENTITY = ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false'];

beforeEach(() => {
    tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'aeolian-bench-')));
    remote = path.join(tmp, 'remote.git');
    root = path.join(tmp, 'repo');
    git(tmp, 'init', '-q', '--bare', '-b', 'main', remote);
    git(tmp, 'clone', '-q', remote, root);
    fs.writeFileSync(path.join(root, 'a.txt'), 'one\n');
    git(root, 'add', '-A');
    git(root, ...IDENTITY, 'commit', '-q', '-m', 'init');
    git(root, 'push', '-q', 'origin', 'HEAD:main');
    for (const [key, value] of [['user.name', 't'], ['user.email', 't@example.com']]) git(root, 'config', key, value);
});
afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

function bench() {
    const setups = [];
    const host = { root, config: { baseBranch: 'main', git: { signCommits: false } }, adapter: { worktree: { setup: ({ worktree }) => setups.push(worktree) } } };
    return { bench: createWorkbench({ host, aeolian: { workspace: '../ws' } }), setups };
}

describe('aeolian workbench', () => {
    it('builds on a fresh branch, commits unsigned and pushes the verified commit', () => {
        const { bench: wb, setups } = bench();
        const item = { kind: 'issue', number: 7 };
        const { dir, start } = wb.prepareIssue(item, { fresh: true });
        expect(dir).toBe(path.join(tmp, 'ws', 'issue-7'));
        expect(setups).toEqual([dir]);
        fs.writeFileSync(path.join(dir, 'a.txt'), 'two\n');
        const sha = wb.commit(dir, 'fix: 改一行', start);
        expect(git(dir, 'log', '-1', '--format=%s')).toBe('fix: 改一行');
        // evaluator 的实验改动做完丢掉
        fs.writeFileSync(path.join(dir, 'scratch.txt'), 'x');
        wb.resetTo(dir, sha);
        expect(fs.existsSync(path.join(dir, 'scratch.txt'))).toBe(false);
        expect(wb.push(item, { dir, sha })).toBe(sha);
        expect(git(remote, 'rev-parse', 'refs/heads/aeolian/issue-7')).toBe(sha);
        expect(wb.changedFiles(dir, 'origin/main')).toEqual(['a.txt']);
    });

    it('continues from the last commit in later rounds and refuses to overwrite someone else\'s push', () => {
        const { bench: wb, setups } = bench();
        const item = { kind: 'issue', number: 7 };
        let { dir, start } = wb.prepareIssue(item, { fresh: true });
        fs.writeFileSync(path.join(dir, 'a.txt'), 'two\n');
        const first = wb.commit(dir, 'fix: 一', start);
        wb.push(item, { dir, sha: first });
        fs.writeFileSync(path.join(dir, 'leftover.txt'), 'x');
        ({ dir, start } = wb.prepareIssue(item, { fresh: false }));
        expect(start).toBe(first);
        expect(fs.existsSync(path.join(dir, 'leftover.txt'))).toBe(false);
        // 依赖没变就不重装
        expect(setups).toHaveLength(1);
        expect(() => wb.commit(dir, 'fix: 空', start)).toThrow(/没有改任何文件/);

        // 别人往分支上推了提交
        const other = path.join(tmp, 'other');
        git(tmp, 'clone', '-q', '-b', 'aeolian/issue-7', remote, other);
        fs.writeFileSync(path.join(other, 'b.txt'), 'theirs\n');
        git(other, 'add', '-A');
        git(other, ...IDENTITY, 'commit', '-q', '-m', 'theirs');
        git(other, 'push', '-q', 'origin', 'HEAD:aeolian/issue-7');
        fs.writeFileSync(path.join(dir, 'a.txt'), 'three\n');
        const second = wb.commit(dir, 'fix: 二', start);
        expect(() => wb.push(item, { dir, sha: second, expected: first })).toThrow(/不覆盖/);
        // 新的一次触发不知道上次推了什么（expected 为空）也不覆盖
        expect(() => wb.push(item, { dir, sha: second })).toThrow(/不覆盖/);
        // 远端已经是要推的提交：推过了，不再推
        const theirs = git(remote, 'rev-parse', 'refs/heads/aeolian/issue-7');
        expect(wb.push(item, { dir, sha: theirs, expected: 'whatever' })).toBe(theirs);
    });

    it('takes a commit the generator made itself', () => {
        const { bench: wb } = bench();
        const item = { kind: 'issue', number: 8 };
        const { dir, start } = wb.prepareIssue(item, { fresh: true });
        fs.writeFileSync(path.join(dir, 'a.txt'), 'self\n');
        git(dir, 'add', '-A');
        git(dir, ...IDENTITY, 'commit', '-q', '-m', 'self');
        expect(wb.commit(dir, 'unused', start)).toBe(git(dir, 'rev-parse', 'HEAD'));
    });

    it('screens and reviews the same PR in two worktrees, in either order', () => {
        const { bench: wb, setups } = bench();
        git(root, 'mv', 'a.txt', 'b.txt');
        git(root, ...IDENTITY, 'commit', '-q', '-m', 'rename');
        const head = git(root, 'rev-parse', 'HEAD');
        git(root, 'push', '-q', 'origin', `${head}:refs/pull/21/head`);
        const pull = { number: 21, head, base: 'main', headRef: 'patch', crossRepo: false };
        const item = { kind: 'pr', number: 21 };
        const screened = wb.preparePr(item, pull, { sha: head, install: false });
        // 改名的新旧路径都算
        expect(wb.changedFiles(screened.dir, screened.base).sort()).toEqual(['a.txt', 'b.txt']);
        const reviewed = wb.preparePr(item, pull, { sha: head, install: true });
        expect(reviewed.dir).not.toBe(screened.dir);
        expect(setups).toEqual([reviewed.dir]);
        // 评审之后再 screen 一次（作者又推了）也不撞分支
        expect(() => wb.preparePr(item, pull, { sha: head, install: false })).not.toThrow();
        expect(() => wb.preparePr(item, pull, { sha: head, install: true })).not.toThrow();
    });

    it('checks out a PR head without installing when asked', () => {
        const { bench: wb, setups } = bench();
        fs.writeFileSync(path.join(root, 'pr.txt'), 'pr\n');
        git(root, 'add', '-A');
        git(root, ...IDENTITY, 'commit', '-q', '-m', 'pr');
        const head = git(root, 'rev-parse', 'HEAD');
        // GitHub 的 PR 头在 refs/pull/<号>/head
        git(root, 'push', '-q', 'origin', `${head}:refs/pull/20/head`);
        const pull = { number: 20, head, base: 'main', headRef: 'patch', crossRepo: false };
        const { dir, start } = wb.preparePr({ kind: 'pr', number: 20 }, pull, { sha: head, install: false });
        expect(dir).toBe(path.join(tmp, 'ws', 'pr-20-screen'));
        expect(start).toBe(head);
        expect(setups).toEqual([]);
        expect(wb.topLevel(dir).sort()).toEqual(['a.txt', 'pr.txt']);
        expect(wb.changedFiles(dir, 'origin/main')).toEqual(['pr.txt']);
    });
});
