import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { runAcp, usageOf } from '../../src/aeolian/agents/acp.mjs';
import { parseCliOutput, runCliAgent } from '../../src/aeolian/agents/cli.mjs';
import { askForJson, createRunner, parseAgentOverride, roleSetup } from '../../src/aeolian/agents/index.mjs';
import { extractJson } from '../../src/aeolian/agents/output.mjs';
import { commandOf, decidePermission, pathArgsOutside, splitReadCommand } from '../../src/aeolian/agents/policy.mjs';
import { fillArgs } from '../../src/aeolian/agents/spawn.mjs';

// packages/coven/test/aeolian/agents.test.mjs
// 角色怎么调模型：从回复里取 JSON、权限裁决、ACP 客户端（对一个假代理真的走一遍 stdio 上的 JSON-RPC）、
// 命令行代理的输出解析、--agent 覆盖。

const FAKE_AGENT = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures', 'fakeAcpAgent.mjs');
const ROOT = path.join(os.tmpdir(), 'aeolian-root');
const readOnly = { access: 'read-only', roots: [ROOT], readCommands: ['^git (log|diff|show|grep)( |$)', '^cat( |$)'] };
const writer = { access: 'write', roots: [ROOT], protectedPaths: ['AGENTS.md', 'dev/coven/'], denyCommands: ['^git push', '(^|\\s)gh(\\s|$)'] };

describe('extractJson', () => {
    it('prefers the last json fence', () => {
        expect(extractJson('看这个：\n```json\n{"a":1}\n```\n最后：\n```json\n{"a":2}\n```')).toEqual({ a: 2 });
    });

    it('finds the last balanced object after prose, ignoring braces inside strings', () => {
        expect(extractJson('结论如下 {"reply":"用 {curly} 括号 \\"引号\\"","n":1} 完')).toEqual({ reply: '用 {curly} 括号 "引号"', n: 1 });
    });

    it('refuses output without a JSON object (D851)', () => {
        expect(() => extractJson('我做完了')).toThrow(/D851/);
    });
});

describe('permission policy', () => {
    const inside = file => path.join(ROOT, file);

    it('lets read-only roles read inside the workspace but not outside it', () => {
        expect(decidePermission({ kind: 'read', locations: [{ path: inside('src/a.ts') }] }, readOnly).allow).toBe(true);
        expect(decidePermission({ kind: 'read', rawInput: { file_path: path.join(os.homedir(), '.ssh', 'id_rsa') } }, readOnly).allow).toBe(false);
        expect(decidePermission({ kind: 'read', rawInput: { file_path: '../../etc/passwd' } }, readOnly).allow).toBe(false);
    });

    it('never lets read-only roles write, fetch or switch modes', () => {
        expect(decidePermission({ kind: 'edit', locations: [{ path: inside('a.ts') }] }, readOnly).allow).toBe(false);
        expect(decidePermission({ kind: 'fetch', title: 'WebFetch' }, readOnly).allow).toBe(false);
        expect(decidePermission({ kind: 'switch_mode' }, readOnly).allow).toBe(false);
        expect(decidePermission({ kind: 'other', title: 'mcp tool' }, readOnly).allow).toBe(false);
    });

    it('runs only registered read commands, without chaining or paths outside the workspace', () => {
        expect(decidePermission({ kind: 'execute', rawInput: { command: 'git log --oneline -5' } }, readOnly).allow).toBe(true);
        expect(decidePermission({ kind: 'execute', rawInput: { command: 'git log; rm -rf .' } }, readOnly).allow).toBe(false);
        expect(decidePermission({ kind: 'execute', rawInput: { command: 'npm test' } }, readOnly).allow).toBe(false);
        expect(decidePermission({ kind: 'execute', rawInput: { command: 'cat ~/.config/gh/hosts.yml' } }, readOnly).allow).toBe(false);
        expect(decidePermission({ kind: 'execute', rawInput: { command: 'cat ../../secret' } }, readOnly).allow).toBe(false);
        expect(decidePermission({ kind: 'execute', rawInput: { command: 'git show HEAD:src/a.ts' } }, readOnly).allow).toBe(true);
        expect(pathArgsOutside('git diff origin/main -- src/x', [ROOT])).toBeNull();
    });

    it('only takes what bash, PowerShell and cmd all read literally: double quotes and a character whitelist', () => {
        const run = command => decidePermission({ kind: 'execute', rawInput: { command } }, { ...readOnly, readCommands: [...readOnly.readCommands, '^rg( |$)'] }).allow;
        expect(splitReadCommand('git grep -n "a|b (c)" -- src/x')).toEqual(['git', 'grep', '-n', 'a|b (c)', '--', 'src/x']);
        expect(run('git grep -n "browser-closed-early|sign-in-failed" -- sources')).toBe(true);
        expect(run('git show HEAD:src/a.ts')).toBe(true);
        // 第二轮审查实测能跑任意程序的写法
        expect(run("rg x\\'; cat ~/.ssh/id_rsa; echo \\'")).toBe(false);
        expect(run('rg (echo PWNED)')).toBe(false);
        expect(run('rg \'x\u2019; echo PWNED; echo \u2018\'')).toBe(false);
        expect(run("rg 'x & echo PWNED & '")).toBe(false);
        expect(run('rg "x\u201d; echo PWNED; \u201c"')).toBe(false);
        expect(run('git grep "$(whoami)"')).toBe(false);
        expect(run('git grep "`whoami`"')).toBe(false);
        expect(run('git grep "a\\|b"')).toBe(false);
        expect(run('git grep "%USERPROFILE%"')).toBe(false);
        expect(run('git grep "unterminated')).toBe(false);
        expect(run('git log | tee out')).toBe(false);
        // 引号包着的工作区外路径照样拦
        expect(run(`git grep x -- "${path.join(os.homedir(), '.ssh').replace(/\\/g, '/')}"`)).toBe(false);
    });

    it('refuses abbreviated dangerous long options (git accepts unique prefixes)', () => {
        const run = command => decidePermission({ kind: 'execute', rawInput: { command } }, readOnly).allow;
        expect(run('git grep --open=echo x')).toBe(false);
        expect(run('git grep --open-files=echo x')).toBe(false);
        expect(run('git log --out=x')).toBe(false);
        expect(run('git log --oneline --stat')).toBe(true);
    });

    it('checks Windows path forms and PowerShell drives', () => {
        const run = command => decidePermission({ kind: 'execute', rawInput: { command } }, readOnly).allow;
        expect(run('cat env:OPENAI_API_KEY')).toBe(false);
        expect(run('cat HKCU:/Software/x')).toBe(false);
        if (process.platform === 'win32') {
            const otherDrive = ROOT.toLowerCase().startsWith('c:') ? 'D' : 'C';
            expect(run(`cat ${otherDrive}:Users/me/.ssh/id_rsa`)).toBe(false);
        }
        expect(decidePermission({ kind: 'read', rawInput: { path: 'env:GH_TOKEN' } }, readOnly).allow).toBe(false);
    });

    it('treats Glob patterns as paths but not Grep regexes', () => {
        expect(decidePermission({ kind: 'search', title: 'Find `src/../../../../x/**`', rawInput: { pattern: 'src/../../../../x/**' } }, readOnly).allow).toBe(false);
        expect(decidePermission({ kind: 'search', title: 'Find `*/../../**/hosts.yml`', rawInput: { pattern: '*/../../**/hosts.yml' } }, readOnly).allow).toBe(false);
        expect(decidePermission({ kind: 'search', title: 'grep "/api/lyric"', rawInput: { pattern: '/api/lyric', output_mode: 'content' } }, readOnly).allow).toBe(true);
        expect(decidePermission({ kind: 'search', title: 'grep "~/"', rawInput: { pattern: '~/', path: 'src' } , locations: [] }, readOnly).allow).toBe(true);
    });

    it('refuses read commands whose options run programs or write files', () => {
        const run = command => decidePermission({ kind: 'execute', rawInput: { command } }, { ...readOnly, readCommands: [...readOnly.readCommands, '^rg( |$)'] }).allow;
        expect(run(`git grep "--open-files-in-pager=node -e x" -e x`)).toBe(false);
        expect(run('git grep -Onode -e x -- scripts')).toBe(false);
        expect(run('git grep -nOnode -e x')).toBe(false);
        expect(run('rg --pre node x scripts')).toBe(false);
        expect(run('rg --pre=node x')).toBe(false);
        expect(run('rg -z x')).toBe(false);
        expect(run('git log --output=out.txt')).toBe(false);
        expect(run('git log -p --ext-diff')).toBe(false);
        expect(run('rg -n x src')).toBe(true);
        expect(run('git log --oneline -5')).toBe(true);
    });

    it('treats .., ~ and absolute glob patterns as paths', () => {
        expect(decidePermission({ kind: 'execute', rawInput: { command: 'cat ..' } }, readOnly).allow).toBe(false);
        expect(decidePermission({ kind: 'execute', rawInput: { command: 'cat ../x' } }, readOnly).allow).toBe(false);
        expect(decidePermission({ kind: 'search', rawInput: { pattern: `${os.homedir().replace(/\\/g, '/')}/**/hosts.yml` } }, readOnly).allow).toBe(false);
        expect(decidePermission({ kind: 'search', rawInput: { pattern: '../**/*.json' } }, readOnly).allow).toBe(false);
        expect(decidePermission({ kind: 'search', rawInput: { pattern: '~/.config/**' } }, readOnly).allow).toBe(false);
        expect(decidePermission({ kind: 'search', rawInput: { pattern: 'src/**/*.ts' } }, readOnly).allow).toBe(true);
    });

    it('understands agy: CommandLine in rawInput, Path, and /D:/ style paths', () => {
        expect(commandOf({ rawInput: { CommandLine: 'git log -1' } })).toBe('git log -1');
        expect(commandOf({ args: { CommandLine: 'git log -2' } })).toBe('git log -2');
        expect(decidePermission({ kind: 'execute', rawInput: { CommandLine: 'git log -1' } }, readOnly).allow).toBe(true);
        expect(decidePermission({ kind: 'read', rawInput: { Path: path.join(os.homedir(), '.gitconfig') } }, readOnly).allow).toBe(false);
        if (process.platform === 'win32') {
            const slashed = `/${inside('src/a.ts').replace(/\\/g, '/')}`;
            expect(decidePermission({ kind: 'read', locations: [{ path: slashed }] }, readOnly).allow).toBe(true);
        }
    });

    it('lets the generator edit the workspace except protected paths, and run commands except denied ones', () => {
        expect(decidePermission({ kind: 'edit', locations: [{ path: inside('src/a.ts') }] }, writer).allow).toBe(true);
        expect(decidePermission({ kind: 'edit', locations: [{ path: inside('AGENTS.md') }] }, writer).allow).toBe(false);
        expect(decidePermission({ kind: 'delete', locations: [{ path: inside('dev/coven/config.json') }] }, writer).allow).toBe(false);
        expect(decidePermission({ kind: 'edit', locations: [{ path: path.join(os.tmpdir(), 'elsewhere', 'a.ts') }] }, writer).allow).toBe(false);
        expect(decidePermission({ kind: 'execute', rawInput: { command: 'npm run typecheck' } }, writer).allow).toBe(true);
        expect(decidePermission({ kind: 'execute', rawInput: { command: 'git push origin HEAD' } }, writer).allow).toBe(false);
        expect(decidePermission({ kind: 'execute', rawInput: { command: 'echo x && gh pr merge 1' } }, writer).allow).toBe(false);
    });
});

describe('ACP client', () => {
    const base = { command: process.execPath, args: [FAKE_AGENT], cwd: process.cwd(), policy: { ...readOnly, roots: [process.cwd()] }, timeoutMs: 20_000 };

    it('runs a whole session: picks the model, answers permission requests by policy, joins message chunks, reads usage', async () => {
        const denied = [];
        const result = await runAcp({ ...base, prompt: '判断这个 issue', model: 'opus' });
        const reply = extractJson(result.text);
        expect(reply).toMatchObject({ model: 'claude-opus-x', read: 'yes', write: 'no', prompt: '判断这个 issue' });
        // 缓存读取不算进用量
        expect(result.usage).toEqual({ tokens: 120, approx: false });
        expect(result.stopReason).toBe('end_turn');
        denied.push(...result.denied);
        expect(denied).toEqual([expect.objectContaining({ title: 'Write' })]);
    });

    it('logs every tool call once with its command or path, also those the agent allowed on its own', async () => {
        const lines = [];
        const writer = { ...base.policy, access: 'write' };
        await runAcp({ ...base, policy: writer, prompt: 'x', env: { FAKE_ACP_MODE: 'tools' }, log: line => lines.push(line) });
        expect(lines.filter(line => !line.startsWith('设不了') && !line.includes('模型'))).toEqual([
            "工具 命令 python - <<'EOF'（共 3 行）",
            expect.stringMatching(/^允许：/),
            `工具 Write ${process.cwd()}/notes.md`,
            '工具 命令 ls -la',
            '工具 Think（失败）',
        ]);
    });

    it('sets model and effort through configOptions on newer agents', async () => {
        const result = await runAcp({ ...base, prompt: 'x', model: 'opus', effort: 'high', env: { FAKE_ACP_OPTIONS: 'config' } });
        expect(extractJson(result.text)).toMatchObject({ model: 'claude-opus-x', effort: 'high' });
    });

    it('hands the per-access session _meta to session/new', async () => {
        const meta = { claudeCode: { options: { tools: ['Read'] } } };
        expect(extractJson((await runAcp({ ...base, prompt: 'x', sessionMeta: meta })).text)).toMatchObject({ meta });
        expect(extractJson((await runAcp({ ...base, prompt: 'x' })).text)).toMatchObject({ meta: null });
    });

    it('keeps the agent default when the configured model is not offered', async () => {
        const lines = [];
        const result = await runAcp({ ...base, prompt: 'x', model: 'gpt-9', effort: 'max', env: { FAKE_ACP_OPTIONS: 'config' }, log: line => lines.push(line) });
        expect(extractJson(result.text)).toMatchObject({ model: 'default', effort: 'default' });
        expect(lines.join('\n')).toMatch(/没有 gpt-9[\s\S]*没有 max/);
    });

    it('counts usage without cache reads', () => {
        expect(usageOf({ usage: { inputTokens: 10, outputTokens: 5, cachedReadTokens: 1000, cachedWriteTokens: 50, totalTokens: 1065 } })).toEqual({ tokens: 65, approx: false });
        expect(usageOf({ _meta: { usage: { input_tokens: 3, output_tokens: 4 } } })).toEqual({ tokens: 7, approx: false });
        expect(usageOf({})).toBeNull();
    });

    it('asks again in the same session when a turn ends without JSON, adding up usage', async () => {
        const result = await runAcp({ ...base, prompt: 'x', env: { FAKE_ACP_MODE: 'silent' }, followUp: askForJson });
        const reply = extractJson(result.text);
        expect(reply.turns).toBe(2);
        expect(reply.followUp).toMatch(/没有要求的 JSON/);
        expect(result.usage).toEqual({ tokens: 15, approx: false });
        expect(askForJson({ text: '{"a":1}', denied: [] })).toBeNull();
        expect(askForJson({ text: '', denied: [{ title: 'git log; rm x', reason: '不能串联' }] })).toMatch(/git log; rm x（不能串联）/);
    });

    it.skipIf(process.platform !== 'win32')('kills the whole tree of a .cmd agent that hangs past the timeout', async () => {
        const pidFile = path.join(os.tmpdir(), `aeolian-hang-${process.pid}-${Date.now()}.pid`);
        const hang = { command: path.join(path.dirname(FAKE_AGENT), 'hangAgent.cmd'), args: [pidFile], cwd: process.cwd(), prompt: 'x', timeoutMs: 1500 };
        const started = Date.now();
        await expect(runAcp({ ...hang, policy: { ...readOnly, roots: [process.cwd()] } })).rejects.toThrow(/没做完/);
        await expect(runCliAgent({ ...hang, parse: 'text' })).rejects.toThrow(/没做完/);
        expect(Date.now() - started).toBeLessThan(25_000);
        const pid = Number(fs.readFileSync(pidFile, 'utf8'));
        fs.rmSync(pidFile, { force: true });
        expect(() => process.kill(pid, 0)).toThrow();
    }, 40_000);

    it('reports an agent that exits mid-session', async () => {
        await expect(runAcp({ ...base, prompt: 'x', env: { FAKE_ACP_MODE: 'crash' } })).rejects.toThrow(/退出码 3/);
    });
});

describe('command-line agents', () => {
    it('parses claude -p json, codex jsonl and generic json output', () => {
        expect(parseCliOutput('claude-json', JSON.stringify({ type: 'result', result: '{"a":1}', usage: { input_tokens: 10, output_tokens: 5, cache_creation_input_tokens: 3, cache_read_input_tokens: 9999 } })))
            .toEqual({ text: '{"a":1}', tokens: 18, error: null });
        const codex = [
            { type: 'item.completed', item: { type: 'agent_message', text: 'draft' } },
            { type: 'item.completed', item: { type: 'agent_message', text: '{"b":2}' } },
            { type: 'turn.completed', usage: { input_tokens: 50, cached_input_tokens: 20, output_tokens: 7 } },
        ].map(event => JSON.stringify(event)).join('\n');
        expect(parseCliOutput('codex-jsonl', codex)).toEqual({ text: '{"b":2}', tokens: 37, error: null });
        expect(parseCliOutput('json', JSON.stringify({ response: 'hi', stats: { inputTokens: 1, outputTokens: 2 } }))).toEqual({ text: 'hi', tokens: 3, error: null });
    });

    it('feeds the prompt through stdin and reads the reply', async () => {
        const echo = 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>console.log(JSON.stringify({result:JSON.stringify({got:s.trim()})})))';
        const result = await runCliAgent({ command: process.execPath, args: ['-e', echo], cwd: process.cwd(), prompt: '你好', parse: 'json', timeoutMs: 20_000 });
        expect(extractJson(result.text)).toEqual({ got: '你好' });
        expect(result.usage.approx).toBe(true);
    });

    it('drops an option whose placeholder has no value', () => {
        expect(fillArgs(['-p', '--model', '{{model}}', '--effort', '{{effort}}', '--x={{effort}}'], { model: 'opus', effort: null })).toEqual(['-p', '--model', 'opus']);
    });
});

describe('choosing agents', () => {
    const aeolian = {
        agents: { a: { protocol: 'acp', command: 'a' }, b: { protocol: 'cli', command: 'b', model: 'b-model' } },
        roles: { intake: { agent: 'a', model: 'opus', effort: 'high' }, generator: { agent: 'a', model: 'opus' } },
    };

    it('reads --agent as all roles or per role', () => {
        expect(parseAgentOverride('b')).toEqual({ '*': 'b' });
        expect(parseAgentOverride('intake=b, generator=a')).toEqual({ intake: 'b', generator: 'a' });
    });

    it('uses the agent\'s own default model after a switch', () => {
        expect(roleSetup(aeolian, 'intake')).toMatchObject({ agentName: 'a', model: 'opus', effort: 'high', access: 'write' });
        expect(roleSetup({ ...aeolian, roles: { intake: { ...aeolian.roles.intake, access: 'read-only' } } }, 'intake')).toMatchObject({ access: 'read-only' });
        expect(roleSetup(aeolian, 'intake', { '*': 'b' })).toMatchObject({ agentName: 'b', model: 'b-model', effort: null });
        expect(roleSetup(aeolian, 'generator')).toMatchObject({ access: 'write' });
        expect(() => roleSetup(aeolian, 'intake', { intake: 'zzz' })).toThrow(/没有登记/);
    });

    it('keeps the screen role read-only and away from commands that run project code', () => {
        const withScreen = { ...aeolian, readCommands: ['^git (diff|log)( |$)', '^npm run (typecheck|codemap)$', '^node x$'], roles: { ...aeolian.roles, screen: { agent: 'a' } } };
        expect(roleSetup(withScreen, 'screen')).toMatchObject({ access: 'read-only', readCommands: ['^git (diff|log)( |$)'] });
        expect(roleSetup(withScreen, 'intake').readCommands).toHaveLength(3);
        expect(roleSetup({ ...withScreen, roles: { ...withScreen.roles, screen: { agent: 'a', readCommands: ['^rg '] } } }, 'screen').readCommands).toEqual(['^rg ']);
    });

    it('dispatches by protocol and returns the parsed JSON', async () => {
        const calls = [];
        const backends = {
            acp: async (options) => {
                calls.push(['acp', options.model, options.effort, options.policy.access, options.sessionMeta]);
                return { text: '```json\n{"ok":true}\n```', stopReason: 'end_turn', usage: { tokens: 5, approx: false }, denied: [] };
            },
            cli: async (options) => {
                calls.push(['cli', options.args]);
                return { text: '{"ok":false}', stopReason: 'exit', usage: { tokens: 1, approx: true }, denied: [] };
            },
        };
        const withMeta = { ...aeolian, agents: { ...aeolian.agents, a: { ...aeolian.agents.a, sessionMeta: { write: { m: 1 } } } } };
        const viaAcp = await createRunner({ aeolian: withMeta, backends })({ role: 'intake', prompt: 'p', cwd: ROOT });
        const viaCli = await createRunner({ aeolian: { ...aeolian, agents: { ...aeolian.agents, b: { ...aeolian.agents.b, args: ['--model', '{{model}}'] } } }, overrides: { '*': 'b' }, backends })({ role: 'intake', prompt: 'p', cwd: ROOT });
        expect(viaAcp).toMatchObject({ json: { ok: true }, agent: 'a', model: 'opus' });
        expect(viaCli).toMatchObject({ json: { ok: false }, agent: 'b', model: 'b-model' });
        expect(calls).toEqual([['acp', 'opus', expect.anything(), 'write', { m: 1 }], ['cli', ['--model', 'b-model']]]);
    });
});
