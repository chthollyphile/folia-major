import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { withoutTokens } from '../../common.mjs';
// packages/coven/src/aeolian/agents/spawn.mjs
// 起代理进程。命令和参数来自配置（可信），提示走 stdin（不可信的 issue 正文不进命令行）。
// Windows 上 npx、codex 这类是 .cmd：Node 不许不经 shell 直接起 .cmd，要找出真实路径、按需经 cmd.exe 起，参数自己加引号。
// 代理不碰 GitHub，写 GitHub 只由编排器做。光去掉环境里的令牌不够：gh 的登录存在钥匙串和 hosts.yml 里，
// git 有凭据助手和 ssh 密钥。所以代理进程的 gh 指向一个空配置目录、令牌换成无效值，git 的凭据助手清空、不许弹窗问、
// 不许走 ssh。这只是纵深防御：同一个用户的进程总有办法读到本机凭据，真正的边界是 policy.mjs 不让只读角色跑任意命令。

/** 在 PATH 里找命令（Windows 按 PATHEXT 补扩展名）；找不到原样返回，让 spawn 报错。 */
export function resolveCommand(command, env = process.env) {
    if (path.isAbsolute(command) || command.includes('/') || command.includes('\\')) return command;
    // Windows 上不带扩展名的同名文件（npm 给 Git Bash 装的 npx 脚本）起不来，只认 PATHEXT 里的扩展名
    const exts = process.platform === 'win32' ? (env.PATHEXT ?? '.COM;.EXE;.BAT;.CMD').split(';').filter(Boolean).map(ext => ext.toLowerCase()) : [''];
    for (const dir of String(env.PATH ?? env.Path ?? '').split(path.delimiter).filter(Boolean)) {
        for (const ext of exts) {
            const candidate = path.join(dir, `${command}${ext}`);
            try {
                if (fs.statSync(candidate).isFile()) return candidate;
            } catch {
                // 这个目录里没有
            }
        }
    }
    return command;
}

/** 代理进程里压过一切的环境变量：让 gh、git 拿不到维护者的凭据。 */
export function lockedEnv() {
    const emptyGhConfig = path.join(os.tmpdir(), 'aeolian-agent-no-gh');
    fs.mkdirSync(emptyGhConfig, { recursive: true });
    return {
        GH_TOKEN: 'aeolian-agent-has-no-github-access',
        GITHUB_TOKEN: 'aeolian-agent-has-no-github-access',
        GH_CONFIG_DIR: emptyGhConfig,
        GH_PROMPT_DISABLED: '1',
        GIT_TERMINAL_PROMPT: '0',
        GCM_INTERACTIVE: 'never',
        // 空的 credential.helper 把之前配的助手全部清掉；代理不该提交，真提交了也不签名（GPG 的密码框会把无人值守的进程卡住）
        GIT_CONFIG_COUNT: '2',
        GIT_CONFIG_KEY_0: 'credential.helper',
        GIT_CONFIG_VALUE_0: '',
        GIT_CONFIG_KEY_1: 'commit.gpgsign',
        GIT_CONFIG_VALUE_1: 'false',
        // git 走 ssh 时用维护者的密钥和 ssh-agent：换成一个必然失败的命令
        GIT_SSH_COMMAND: 'exit 1',
    };
}

/** 代理进程里要去掉的环境变量（ssh-agent 的套接字）。 */
const DROPPED_ENV = ['SSH_AUTH_SOCK', 'SSH_AGENT_PID', 'GIT_SSH'];

const quoteForCmd = arg => (/^[\w@%+=:,./\\-]+$/.test(arg) ? arg : `"${String(arg).replace(/"/g, '""')}"`);

/**
 * 起一个代理进程，stdio 全是管道。
 * @param {{ command: string, args?: string[], cwd: string, env?: Record<string, string> }} spec
 */
export function spawnAgent({ command, args = [], cwd, env = {} }) {
    const fullEnv = { ...withoutTokens(), ...env, ...lockedEnv() };
    for (const name of DROPPED_ENV) delete fullEnv[name];
    const resolved = resolveCommand(command, fullEnv);
    const viaShell = process.platform === 'win32' && /\.(cmd|bat)$/i.test(resolved);
    const child = viaShell
        ? spawn(process.env.ComSpec ?? 'cmd.exe', ['/d', '/s', '/c', `"${[resolved, ...args].map(quoteForCmd).join(' ')}"`], { cwd, env: fullEnv, windowsHide: true, windowsVerbatimArguments: true })
        : spawn(resolved, args, { cwd, env: fullEnv, windowsHide: true });
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    return child;
}

/** 把 {{model}} 这类占位换成值；值是空的那一对“选项 值”整个去掉（例如没配 effort 就不传 --effort）。 */
export function fillArgs(args, vars) {
    const out = [];
    for (let index = 0; index < args.length; index++) {
        const arg = String(args[index]);
        const filled = arg.replace(/\{\{\s*(\w+)\s*\}\}/g, (_match, name) => (vars[name] == null ? '\u0000' : String(vars[name])));
        if (!filled.includes('\u0000')) {
            out.push(filled);
            continue;
        }
        // 占位没有值：去掉它，前一个是选项名（--xxx）的话一起去掉
        if (out.length > 0 && /^--?[\w-]+$/.test(out.at(-1)) && filled === '\u0000') out.pop();
    }
    return out;
}

const PIPE_DRAIN_MS = 3000;

/**
 * 进程退出（或起不来）时 resolve，带退出码。平时等 'close'（输出读完）；进程已经退出、管道却被还活着的孙进程占着时，
 * 等 PIPE_DRAIN_MS 后自己关掉管道，不然会一直挂着。
 */
export const exited = child => new Promise(resolve => {
    child.once('error', error => resolve({ code: null, error }));
    child.once('close', code => resolve({ code, error: null }));
    child.once('exit', (code) => {
        const timer = setTimeout(() => {
            child.stdout?.destroy();
            child.stderr?.destroy();
            resolve({ code, error: null });
        }, PIPE_DRAIN_MS);
        timer.unref?.();
    });
});

/**
 * 连同子孙进程一起停掉。Windows 上经 cmd.exe 起的 .cmd（npx、codex）真正干活的是孙进程，child.kill() 只杀得到 cmd.exe。
 */
export function killTree(child) {
    if (child.exitCode !== null || child.signalCode !== null || !child.pid) return;
    if (process.platform === 'win32') {
        spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
    } else {
        child.kill('SIGTERM');
    }
}

/** 留住输出的最后一段，出错时报给人看。 */
export function tail(limit = 4000) {
    let text = '';
    return {
        push(chunk) {
            text = `${text}${chunk}`.slice(-limit);
        },
        get text() {
            return text;
        },
    };
}
