import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createAeolian } from '../../src/aeolian/daemon.mjs';
import { fakeGitHub } from './fakes.mjs';

// packages/coven/test/aeolian/flow.test.mjs
// 实现和 PR 评审两条路，守护进程对 GitHub 和本地 git 做了什么：假 GitHub、假代理、假工作台（不碰真的 git）。
// 两个角色，按这次在做什么（stage）记：
// issue：worker（intake：判断、契约、第一轮实现）→ verify + reviewer（evaluate）→ 推送、开 PR → 等 CI → 合并（或停下等维护者）；
//        没过就 worker（fix）接着改。
// PR：reviewer（screen，外部代码先只读地看）→ reviewer（review）→ 通过就等 CI 合并；要改就 worker（fix）→ reviewer（evaluate）→ 推回 PR 分支。

const LABELS = { go: 'aeolian: go', review: 'aeolian: review', working: 'aeolian: con moto', waiting: 'aeolian: fermata', done: 'aeolian: fine' };

const ACTIONABLE = { verdict: 'actionable', confidence: 0.9, duplicateOf: null, reply: null, summary: '歌词切换后没刷新', injection: false };
const PLAN = (extra = {}) => ({
    title: 'lyric-refresh', prTitle: 'fix(lyrics): 切换后刷新歌词', risk: 'R1',
    goal: '切换来源后刷新歌词', nonGoals: [], scope: { paths: ['src/lyrics/', 'test/unit/lyrics.test.ts'] },
    criteria: [{ id: 'c1', description: '类型检查', verify: { kind: 'typecheck' } }, { id: 'c2', description: '读 diff', verify: { kind: 'review' } }],
    ...extra,
});
const BUILT = { commitMessage: 'fix(lyrics): 切换后刷新歌词', summary: '改好了', selfChecks: '都过了', notDone: [] };
/** worker 第一轮：结论、契约和第一轮实现一起。 */
const WORK = (plan = {}, extra = {}) => ({ ...ACTIONABLE, contract: PLAN(plan), commitMessage: BUILT.commitMessage, changes: BUILT.summary, selfChecks: BUILT.selfChecks, notDone: [], ...extra });
const PASS = head => ({ verdict: 'pass', head, criteria: { c1: { passes: true }, c2: { passes: true, evidence: '只改了刷新' } }, issues: [], summary: '没问题' });
const FAIL = head => ({ verdict: 'fail', head, criteria: { c1: { passes: true }, c2: { passes: false, evidence: '没处理空歌词' } }, issues: [], summary: '还差一点' });
const SAFE = { safe: true, risk: 'R1', concerns: [], injection: false, summary: '只是改了一个函数' };
const APPROVE = { verdict: 'approve', risk: 'R1', issues: [], tests: [], comment: '改得对。', summary: '通过', injection: false };
const CHANGES = { verdict: 'changes', risk: 'R1', issues: [{ severity: 'high', file: 'src/a.ts', line: 3, problem: '没判空', fix: '加判空' }], tests: ['test/unit/a.test.ts'], comment: '有一处要改：没判空。', summary: '要改', injection: false };

let root;
beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'aeolian-flow-'));
});
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

/** 假工作台：记下做了什么，提交号按顺序编，verify 的结果可以指定。 */
function fakeBench(gh, { verifyOk = () => true } = {}) {
    const calls = [];
    let commits = 0;
    const heads = new Map();
    const dirOf = item => path.join(root, `${item.kind}-${item.number}`);
    return {
        calls,
        dirOf,
        branchOf: item => `aeolian/${item.kind}-${item.number}`,
        prepareIssue(item, { fresh }) {
            calls.push(['prepareIssue', item.number, fresh]);
            if (fresh) heads.set(dirOf(item), 'base');
            return { dir: dirOf(item), base: 'origin/main', start: heads.get(dirOf(item)) };
        },
        preparePr(item, pull, { sha, install, fresh }) {
            calls.push(['preparePr', item.number, sha, install, fresh]);
            const dir = install ? dirOf(item) : `${dirOf(item)}-screen`;
            if (fresh) heads.set(dir, sha);
            return { dir, base: `origin/${pull.base}`, start: heads.get(dir) };
        },
        // 检出的 PR 改了哪些文件：假 GitHub 上登记的那份
        changedFiles: dir => [...gh.pulls.get(Number(/pr-(\d+)/.exec(dir)[1])).files],
        topLevel: () => ['src/', 'test/', 'package.json'],
        commit(dir, message) {
            const sha = `c${++commits}`;
            calls.push(['commit', path.basename(dir), message, sha]);
            heads.set(dir, sha);
            return sha;
        },
        head: dir => heads.get(dir),
        resetTo(dir, sha) {
            calls.push(['resetTo', path.basename(dir), sha]);
            heads.set(dir, sha);
        },
        verify(item, { dir, contract }) {
            const head = heads.get(dir);
            const ok = verifyOk(head);
            calls.push(['verify', item.number, head, ok]);
            return {
                head, base: 'origin/main', mergeBase: 'base', ok,
                // 确定性的验收项（review 以外）都按 ok 记
                criteria: Object.fromEntries(contract.criteria.filter(criterion => criterion.verify.kind !== 'review').map(criterion => [criterion.id, ok])), changed: [],
                checks: [{ id: 'clean', kind: 'worktree', ok: true, summary: '' }, { id: 'c1', kind: 'typecheck', ok, summary: ok ? '通过' : '类型错误' }],
                contract,
            };
        },
        push(item, { sha, pull, expected }) {
            calls.push(['push', item.number, sha, pull ? pull.headRef : 'origin']);
            // 和真的工作台一样：远端是别人推的提交就不覆盖
            const remote = pull ? null : gh.branches.get(`aeolian/${item.kind}-${item.number}`);
            if (remote && remote !== sha && remote !== expected) throw Object.assign(new Error('不覆盖'), { code: 'D855' });
            if (pull) gh.push(pull.number, sha);
            else {
                const branch = `aeolian/${item.kind}-${item.number}`;
                gh.branches.set(branch, sha);
                // 推到 PR 的分支，PR 的头跟着变
                for (const entry of gh.pulls.values()) if (entry.headRef === branch && entry.state === 'open') gh.push(entry.number, sha);
            }
            return sha;
        },
    };
}

function setup({ replies = [], verifyOk, limits = {}, dryRun = false, during = () => {} } = {}) {
    const { gh, tracker, claimIo } = fakeGitHub();
    tracker.dryRun = dryRun;
    const prompts = [];
    const queue = [...replies];
    // 按 stage 记（intake、fix、evaluate、screen、review），真正的角色另记在 agent 里
    const runRole = async ({ role, stage, access, prompt, cwd }) => {
        prompts.push({ role: stage, agent: role, access, prompt, cwd });
        role = stage;
        // during：代理还在跑的时候 GitHub 上发生的事
        during(role, gh);
        const next = queue.shift();
        if (!next) throw new Error(`假代理没有给 ${role} 准备回复`);
        const json = typeof next === 'function' ? next() : next;
        return { json, text: JSON.stringify(json), usage: { tokens: 5, approx: false }, denied: [], agent: 'fake', model: 'm1' };
    };
    const role = { agent: 'fake', model: 'm1' };
    const fragment = fields => () => Object.fromEntries(fields.map(field => [field, `<${field}>`]));
    const host = {
        root,
        config: {
            repo: 'o/r', baseBranch: 'main', leaseHours: 12, timeZone: 'UTC', timeZoneLabel: 'UTC', hd0Confirmed: true,
            budget: { perTaskTokens: 1000 }, prLabels: ['bot: skip'],
            risk: { r4: [{ prefix: '.github/', why: 'CI' }], r3: [{ prefix: 'electron/', why: '主进程' }] },
            aeolian: {
                agents: { fake: { protocol: 'acp', command: 'fake' } },
                roles: { worker: role, reviewer: role },
                implement: true, review: true, maxBuildRounds: 2, ignoreChecks: ['^Vercel'],
                linkPrefixes: ['https://github.com/o/r'], closeLabels: {}, needsInfoLabels: [],
                ...limits,
            },
        },
        adapter: {
            id: 'test',
            checks: {
                typecheck: { deterministic: true, order: 1, run: () => ({ ok: true, summary: '' }) },
                unit: { deterministic: true, order: 2, run: () => ({ ok: true, summary: '' }) },
                dedicatus: { deterministic: true, order: 3, run: () => ({ ok: true, summary: '' }) },
                review: { deterministic: false },
                manual: { deterministic: false, manual: true },
            },
            aeolian: {
                prompts: {
                    worker: fragment(['about', 'reading', 'knownIssues', 'replyStyle', 'scopeNote', 'criteria', 'prTitle', 'extraRules', 'steps', 'scopeException', 'selfChecks', 'commitExample', 'forbidden']),
                    reviewer: fragment(['reading', 'reviewChecks', 'evaluateChecks', 'severity', 'screenNotes']),
                },
            },
        },
    };
    const state = { version: 1, items: {}, claims: null };
    const bench = fakeBench(gh, { verifyOk });
    const instance = createAeolian({ host, tracker, runRole, state, save: () => {}, workspace: () => root, claimIo, workbench: bench });
    return { gh, instance, state, prompts, bench, queue };
}

const roles = prompts => prompts.map(entry => entry.role);
const commentsBy = (gh, number) => gh.comments(number).filter(comment => comment.author === 'm' && !comment.body.startsWith('coven:'));

describe('aeolian issue → PR', () => {
    it('judges, plans and builds in one worker pass, verifies, opens a PR, then merges once CI is green', async () => {
        const { gh, instance, state, prompts, bench } = setup({ replies: [WORK(), () => PASS('c1')] });
        gh.open(7);
        gh.label(7, LABELS.go, 'm');
        await instance.pass();
        expect(roles(prompts)).toEqual(['intake', 'evaluate']);
        expect(prompts.map(entry => entry.agent)).toEqual(['worker', 'reviewer']);
        const item = state.items['issue:7'];
        expect(item).toMatchObject({ phase: 'ci', pr: 100, head: 'c1', built: 'c1', round: 1, risk: 'R1' });
        expect(gh.writes.filter(write => write[0] === 'pr')).toEqual([['pr', 100, 'fix(lyrics): 切换后刷新歌词', 'aeolian/issue-7', 'main', 'bot: skip']]);
        expect(gh.pulls.get(100).body).toMatch(/^Closes #7\n/);
        expect(commentsBy(gh, 7).at(-1).body).toMatch(/^\*\*Exposition\*\* · \*by Aeolian Composer\*：开了 PR #100/);
        // 推的是 verify 过的提交；reviewer 复核完回到这个提交
        expect(bench.calls).toContainEqual(['push', 7, 'c1', 'origin']);
        expect(bench.calls).toContainEqual(['resetTo', 'issue-7', 'c1']);

        // CI 还在跑：不动
        await instance.pass();
        expect(state.items['issue:7'].phase).toBe('ci');
        // Vercel 的失败不算，test 绿了就合并，合并的正是评审过的提交
        gh.ci(100, 'success');
        await instance.pass();
        expect(gh.writes).toContainEqual(['merge', 100, 'c1', 'merge']);
        expect(state.items['issue:7']).toMatchObject({ phase: 'done' });
        expect(commentsBy(gh, 7).at(-1).body).toMatch(/^\*\*Fine\*\* · \*by Aeolian Composer\*：PR #100 已合并/);
    });

    it('starts another round on the reviewer\'s feedback and stops after the last one', async () => {
        const { gh, instance, state, prompts, bench } = setup({ replies: [WORK(), () => FAIL('c1'), BUILT, () => FAIL('c2')] });
        gh.open(7);
        gh.label(7, LABELS.go, 'm');
        await instance.pass();
        expect(roles(prompts)).toEqual(['intake', 'evaluate', 'fix', 'evaluate']);
        // 第二轮接着第一轮的提交，worker 拿到第一轮没过的原因
        expect(bench.calls.filter(call => call[0] === 'prepareIssue')).toEqual([['prepareIssue', 7, true], ['prepareIssue', 7, false]]);
        expect(prompts[2].prompt).toContain('没处理空歌词');
        expect(state.items['issue:7']).toMatchObject({ phase: 'waiting', code: 'D811', round: 2 });
        expect(gh.writes.some(write => write[0] === 'pr')).toBe(false);
        const note = commentsBy(gh, 7).at(-1).body;
        expect(note).toMatch(/^\*\*Fermata\*\*/);
        expect(note).toContain('没处理空歌词');
    });

    it('skips the reviewer when the deterministic checks fail', async () => {
        const { gh, instance, state, prompts } = setup({ replies: [WORK(), BUILT, () => PASS('c2')], verifyOk: head => head !== 'c1' });
        gh.open(7);
        gh.label(7, LABELS.go, 'm');
        await instance.pass();
        expect(roles(prompts)).toEqual(['intake', 'fix', 'evaluate']);
        expect(prompts[1].prompt).toContain('类型错误');
        expect(state.items['issue:7']).toMatchObject({ phase: 'ci', head: 'c2', round: 2 });
    });

    it('only plans R4 work and posts the plan for a maintainer', async () => {
        const { gh, instance, state, prompts, bench } = setup({ replies: [WORK({ scope: { paths: ['.github/workflows/ci.yml'] }, risk: 'R1' })], during: () => {} });
        gh.open(7);
        gh.label(7, LABELS.go, 'm');
        await instance.pass();
        expect(roles(prompts)).toEqual(['intake']);
        // R4 不提交 worker 改过的文件
        expect(bench.calls.some(call => call[0] === 'commit')).toBe(false);
        // worker 写了 R1，但路径规则算出 R4：取高的
        expect(state.items['issue:7']).toMatchObject({ phase: 'waiting', code: 'D853', risk: 'R4' });
        const note = commentsBy(gh, 7).at(-1).body;
        expect(note).toContain('D853');
        expect(note).toContain('切换来源后刷新歌词');
    });

    it('leaves the tests only a maintainer can run to the maintainer: not judged, listed in the PR, never merged automatically', async () => {
        const manualWork = WORK({ criteria: [...PLAN().criteria, { id: 'c3', description: '用管理员身份在 Windows 上登录一次', verify: { kind: 'manual' } }] });
        // reviewer 不判 c3（不写它）也能过
        const { gh, instance, state, prompts } = setup({ replies: [manualWork, () => PASS('c1')] });
        gh.open(7);
        gh.label(7, LABELS.go, 'm');
        await instance.pass();
        expect(state.items['issue:7']).toMatchObject({ phase: 'ci', manual: ['c3'] });
        expect(prompts.find(entry => entry.role === 'evaluate').prompt).toContain('## 维护者实测的项');
        const body = gh.pulls.get(100).body;
        expect(body).toContain('### 要维护者实测');
        expect(body).toContain('- [ ] c3 用管理员身份在 Windows 上登录一次');
        expect(commentsBy(gh, 7).at(-1).body).toContain('不自动合并');
        gh.ci(100, 'success');
        await instance.pass();
        expect(gh.writes.some(write => write[0] === 'merge')).toBe(false);
        expect(state.items['issue:7']).toMatchObject({ phase: 'waiting', code: 'D854' });
        expect(commentsBy(gh, 7).at(-1).body).toContain('c3 要维护者实测');
    });

    it('gives the worker the issues it mentions, and the reviewer and the PR what the worker left undone', async () => {
        const work = WORK({}, { summary: '和 #5 可能是同一个问题', changes: '已证实：子进程秒退。推测：降权重启。', notDone: ['没在管理员身份下实测'] });
        const { gh, instance, prompts } = setup({ replies: [work, () => PASS('c1')] });
        gh.open(5, { body: '另一个人的报告：窗口还开着' });
        gh.open(7, { body: '登录失败，见 #5 和 #6' });
        gh.label(7, LABELS.go, 'm');
        await instance.pass();
        const worker = prompts.find(entry => entry.role === 'intake').prompt;
        expect(worker).toContain('issue #5 by user');
        expect(worker).toContain('另一个人的报告：窗口还开着');
        // #6 不存在：跳过，不报错
        expect(worker).not.toContain('issue #6 by');
        const evaluator = prompts.find(entry => entry.role === 'evaluate').prompt;
        expect(evaluator).toContain('## 实现者的说明');
        expect(evaluator).toContain('没在管理员身份下实测');
        const body = gh.pulls.get(100).body;
        expect(body).toContain('### 实现说明');
        expect(body).toContain('已证实：子进程秒退。推测：降权重启。');
        expect(body).toContain('### 没做完、没证实的');
        expect(body).toContain('- 没在管理员身份下实测');
    });

    it('holds R3 work for a maintainer to merge after CI passes', async () => {
        const { gh, instance, state } = setup({ replies: [WORK({ risk: 'R3' }), () => PASS('c1')] });
        gh.open(7);
        gh.label(7, LABELS.go, 'm');
        await instance.pass();
        expect(state.items['issue:7']).toMatchObject({ phase: 'ci', risk: 'R3' });
        gh.ci(100, 'success');
        await instance.pass();
        expect(gh.writes.some(write => write[0] === 'merge')).toBe(false);
        expect(state.items['issue:7']).toMatchObject({ phase: 'waiting', code: 'D854' });
    });

    it('does not merge after a maintainer pushes to the PR', async () => {
        const { gh, instance, state } = setup({ replies: [WORK(), () => PASS('c1')] });
        gh.open(7);
        gh.label(7, LABELS.go, 'm');
        await instance.pass();
        gh.push(100, 'theirs');
        gh.ci(100, 'success');
        await instance.pass();
        expect(gh.writes.some(write => write[0] === 'merge')).toBe(false);
        expect(state.items['issue:7']).toMatchObject({ phase: 'waiting', code: 'D854' });
    });

    it('refuses to overwrite a maintainer\'s commits when re-triggered', async () => {
        const { gh, instance, state } = setup({ replies: [WORK(), () => PASS('c1'), WORK(), () => PASS('c2')] });
        gh.open(7);
        gh.label(7, LABELS.go, 'm');
        await instance.pass();
        // 维护者在 Aeolian 的分支上推了修改，Aeolian 停下；维护者又重新加了标签
        gh.branches.set('aeolian/issue-7', 'theirs');
        gh.push(100, 'theirs');
        await instance.pass();
        expect(state.items['issue:7']).toMatchObject({ phase: 'waiting', code: 'D854' });
        gh.unlabel(7, LABELS.go);
        gh.label(7, LABELS.go, 'm');
        await instance.pass();
        expect(state.items['issue:7']).toMatchObject({ phase: 'blocked', code: 'D855' });
        expect(gh.branches.get('aeolian/issue-7')).toBe('theirs');
    });

    it('cleans the commit message and keeps local paths out of public notes', async () => {
        const evidence = '类型检查在 D:\\me\\repo\\src\\a.ts 报错';
        const failing = head => ({ ...FAIL(head), criteria: { c1: { passes: true }, c2: { passes: false, evidence } } });
        const { gh, instance, bench } = setup({ replies: [WORK({}, { commitMessage: 'fix: closes #12，感谢 @someone' }), () => failing('c1'), BUILT, () => failing('c2')] });
        gh.open(7);
        gh.label(7, LABELS.go, 'm');
        await instance.pass();
        const message = bench.calls.find(call => call[0] === 'commit')[2];
        expect(message).not.toMatch(/#12|@someone/);
        const note = commentsBy(gh, 7).at(-1).body;
        expect(note).toContain('[本机路径]');
        expect(note).not.toContain('D:\\me');
    });

    it('goes another round when CI fails', async () => {
        const { gh, instance, state, prompts } = setup({ replies: [WORK(), () => PASS('c1'), BUILT, () => PASS('c2')] });
        gh.open(7);
        gh.label(7, LABELS.go, 'm');
        await instance.pass();
        gh.ci(100, 'failure');
        await instance.pass();
        expect(prompts[2].prompt).toContain('CI 没过：test');
        // 第二轮推到同一个分支，PR 不重开
        expect(state.items['issue:7']).toMatchObject({ phase: 'ci', head: 'c2', round: 2, pr: 100 });
        expect(gh.writes.filter(write => write[0] === 'pr')).toHaveLength(1);
        expect(gh.pulls.get(100).head).toBe('c2');
    });

    it('stops before pushing in a dry run', async () => {
        const { gh, instance, state, bench } = setup({ replies: [WORK(), () => PASS('c1')], dryRun: true });
        gh.open(7);
        gh.label(7, LABELS.go, 'm');
        await instance.pass();
        expect(bench.calls.some(call => call[0] === 'push')).toBe(false);
        expect(gh.writes.some(write => write[0] === 'pr')).toBe(false);
        expect(state.items['issue:7']).toMatchObject({ phase: 'blocked', code: 'D854' });
    });
});

describe('aeolian PR review', () => {
    it('approves a safe outside PR and merges it once CI is green', async () => {
        const { gh, instance, state, prompts, bench } = setup({ replies: [SAFE, APPROVE] });
        gh.openPull(20, { ci: 'pending' });
        gh.label(20, LABELS.review, 'm');
        await instance.pass();
        expect(roles(prompts)).toEqual(['screen', 'review']);
        // 两步都是 reviewer；screen 固定只读（不能执行 PR 里的代码），评审按配置
        expect(prompts.map(entry => [entry.agent, entry.access])).toEqual([['reviewer', 'read-only'], ['reviewer', null]]);
        // screen 只检出不装依赖；评审之前才装
        expect(bench.calls.filter(call => call[0] === 'preparePr')).toEqual([['preparePr', 20, 'h1', false, true], ['preparePr', 20, 'h1', true, true]]);
        expect(state.items['pr:20']).toMatchObject({ phase: 'ci', head: 'h1' });
        expect(commentsBy(gh, 20).at(-1).body).toMatch(/^\*\*Recitativo\*\* · \*by Aeolian Composer\*：评审通过/);
        gh.ci(20, 'success');
        await instance.pass();
        expect(gh.writes).toContainEqual(['merge', 20, 'h1', 'merge']);
        expect(state.items['pr:20'].phase).toBe('done');
    });

    it('never runs an outside PR that touches install or build files', async () => {
        const { gh, instance, state, prompts, bench } = setup();
        gh.openPull(20, { files: ['src/a.ts', 'package.json'] });
        gh.label(20, LABELS.review, 'm');
        await instance.pass();
        expect(prompts).toEqual([]);
        // 只检出到不装依赖的目录看改了什么
        expect(bench.calls).toEqual([['preparePr', 20, 'h1', false, true]]);
        expect(state.items['pr:20']).toMatchObject({ phase: 'waiting', code: 'D820' });
        expect(commentsBy(gh, 20).at(-1).body).toContain('package.json');
    });

    it('stops when the screen finds a problem', async () => {
        const { gh, instance, state, bench } = setup({ replies: [{ ...SAFE, safe: false, concerns: [{ file: 'test/x.test.ts', line: 1, problem: '读了 ~/.ssh' }] }] });
        gh.openPull(20);
        gh.label(20, LABELS.review, 'm');
        await instance.pass();
        expect(state.items['pr:20']).toMatchObject({ phase: 'waiting', code: 'D820' });
        expect(bench.calls.filter(call => call[0] === 'preparePr').every(call => call[3] === false)).toBe(true);
    });

    it('waits for the author when an approved PR fails CI', async () => {
        const { gh, instance, state, prompts } = setup({ replies: [SAFE, APPROVE] });
        gh.openPull(20, { ci: 'failure' });
        gh.label(20, LABELS.review, 'm');
        await instance.pass();
        expect(roles(prompts)).toEqual(['screen', 'review']);
        expect(state.items['pr:20']).toMatchObject({ phase: 'waiting', code: 'D856' });
        expect(commentsBy(gh, 20).at(-1).body).toContain('CI 没过：test');
    });

    it('fixes the review findings, pushes to the PR branch and merges after CI', async () => {
        const { gh, instance, state, prompts, bench } = setup({ replies: [SAFE, CHANGES, BUILT, () => PASS('c1')] });
        gh.openPull(20);
        gh.label(20, LABELS.review, 'm');
        await instance.pass();
        expect(roles(prompts)).toEqual(['screen', 'review', 'fix', 'evaluate']);
        expect(prompts[2].prompt).toContain('没判空');
        expect(bench.calls).toContainEqual(['push', 20, 'c1', 'patch']);
        expect(state.items['pr:20']).toMatchObject({ phase: 'ci', head: 'c1', round: 1 });
        const posted = commentsBy(gh, 20).map(comment => comment.body.split('\n')[0]);
        expect(posted.some(line => line.startsWith('**Recitativo** · *by Aeolian Composer*：评审意见'))).toBe(true);
        expect(posted.some(line => line.startsWith('**Variations** · *by Aeolian Composer*：按评审意见改好了'))).toBe(true);
        // 自己推的提交不算“别人改了头”：不重新 screen
        gh.ci(20, 'success');
        await instance.pass();
        expect(gh.writes).toContainEqual(['merge', 20, 'c1', 'merge']);
        expect(roles(prompts)).toHaveLength(4);
    });

    it('posts the findings and waits when the PR branch cannot be pushed to', async () => {
        const { gh, instance, state, prompts } = setup({ replies: [SAFE, CHANGES] });
        gh.openPull(20, { canModify: false });
        gh.label(20, LABELS.review, 'm');
        await instance.pass();
        expect(roles(prompts)).toEqual(['screen', 'review']);
        expect(state.items['pr:20']).toMatchObject({ phase: 'waiting', code: 'D855' });
        expect(commentsBy(gh, 20).some(comment => comment.body.includes('有一处要改'))).toBe(true);
    });

    it('screens again when someone else pushes to the PR mid-review', async () => {
        const { gh, instance, state, prompts } = setup({ replies: [SAFE, APPROVE, SAFE, APPROVE] });
        gh.openPull(20, { ci: 'pending' });
        gh.label(20, LABELS.review, 'm');
        await instance.pass();
        expect(state.items['pr:20']).toMatchObject({ phase: 'ci', head: 'h1' });
        gh.push(20, 'h2');
        gh.ci(20, 'success');
        await instance.pass();
        expect(roles(prompts)).toEqual(['screen', 'review', 'screen', 'review']);
        // 合并的是重新评审过的头
        expect(gh.writes).toContainEqual(['merge', 20, 'h2', 'merge']);
        expect(gh.writes.some(write => write[0] === 'merge' && write[2] === 'h1')).toBe(false);
    });

    it('skips the screen for a maintainer\'s own PR', async () => {
        const { gh, instance, prompts } = setup({ replies: [APPROVE] });
        gh.openPull(20, { author: 'm2', crossRepo: false, ci: 'pending' });
        gh.label(20, LABELS.review, 'm');
        await instance.pass();
        expect(roles(prompts)).toEqual(['review']);
    });

    it('screens a maintainer\'s PR whose branch lives in a contributor\'s fork', async () => {
        const { gh, instance, prompts } = setup({ replies: [SAFE, APPROVE] });
        gh.openPull(20, { author: 'm2', crossRepo: true, forkOwner: 'contributor', ci: 'pending' });
        gh.label(20, LABELS.review, 'm');
        await instance.pass();
        expect(roles(prompts)).toEqual(['screen', 'review']);
    });

    it('posts no review when the label is removed while the reviewer runs', async () => {
        const { gh, instance, state } = setup({ replies: [SAFE, CHANGES], during: (role, github) => role === 'review' && github.unlabel(20, LABELS.review) });
        gh.openPull(20);
        gh.label(20, LABELS.review, 'm');
        await instance.pass();
        expect(commentsBy(gh, 20).some(comment => comment.body.includes('评审意见'))).toBe(false);
        expect(state.items['pr:20'].phase).toBe('stopped');
    });

    it('ignores a review label added by a non-maintainer', async () => {
        const { gh, instance, state, prompts } = setup();
        gh.openPull(20);
        gh.label(20, LABELS.review, 'outsider');
        await instance.pass();
        expect(prompts).toEqual([]);
        expect(state.items).toEqual({});
    });
});
