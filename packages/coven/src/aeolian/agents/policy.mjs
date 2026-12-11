import os from 'node:os';
import path from 'node:path';
// packages/coven/src/aeolian/agents/policy.mjs
// 代理要用工具时由编排器裁决（ACP 的 session/request_permission）。访问级别：
//   read-only：外部 PR 的筛查（reviewer 的 screen）这类不能执行工作区代码的场合。只读工作区里的文件，只跑登记过的只读命令，
//     不许联网。这是安全边界，全是固定规则，不交给模型。
//   write：worker、reviewer 平时的级别。硬规则先定（受保护的路径、登记的禁止命令）；工作区里的读写直接放行；
//     剩下的（联网、碰工作区以外的路径、跑命令、别的工具）配了判断模型（policy.judge）就交给它（见 judge.mjs），
//     没配就按原来的固定规则：命令放行、工作区以外的路径和联网（allowFetch 除外）拒绝。
//   none：判断模型自己，什么工具都不给。
// 谁都不许切换代理自己的权限模式。这里只裁决代理来问的调用；代理自己放行的（claude-agent-acp 的 auto 模式由它的分类器判断）不经过这里。

/** ACP 工具调用的种类（toolCall.kind）。 */
const READ_KINDS = new Set(['read', 'search', 'think']);
const WRITE_KINDS = new Set(['edit', 'delete', 'move']);
/**
 * 只读命令里会让它变成执行或写文件的选项：git grep -O / --open-files-in-pager（拿参数当程序跑）、
 * rg --pre（每个文件先过一个程序）、--hostname-bin、-z / --search-zip（起解压程序）、--output（写文件）、--ext-diff / --textconv（起外部程序）、
 * git -c / --config-env / --exec-path（改配置可以挂任何程序）、--upload-pack / --receive-pack。
 * git 的长选项认唯一前缀（--open= 就是 --open-files-in-pager=），所以长选项只要是其中任一个的前缀就算；
 * 短选项能连写（-nO…），所以单横线的词里带 O 或 z 也算。
 */
const DANGEROUS_LONG = ['open-files-in-pager', 'pre', 'pre-glob', 'search-zip', 'output', 'output-directory', 'ext-diff', 'textconv', 'config-env',
    'exec-path', 'exec', 'upload-pack', 'receive-pack', 'paginate', 'git-dir', 'work-tree', 'hostname-bin', 'namespace', 'super-prefix'];
const DANGEROUS_SHORT = /^-[^-]*[Oz]/;

/** 命令的哪个词是危险选项（见上），没有就 null。git 后面紧跟的 -c 也算。 */
export function dangerousArg(words) {
    for (const [index, word] of words.entries()) {
        if (index === 0) continue;
        if (word.startsWith('--') && word.length > 2) {
            const name = word.slice(2).split('=')[0].toLowerCase();
            if (DANGEROUS_LONG.some(option => option.startsWith(name))) return word;
            continue;
        }
        if (DANGEROUS_SHORT.test(word)) return word;
        if (word === '-c' && words[0] === 'git') return word;
    }
    return null;
}

/** 引号外能出现的字符：字母数字和少数标点。别的（\ ' ( ) { } % ! ^ @ ; & | < > ` $ 智能引号……）在 bash、PowerShell、cmd 里各有特殊含义，一律不认。 */
const BARE_CHAR = /[\p{L}\p{N}_\-./:=,+*?[\]#~]/u;
/** 双引号里还能多出现空格和这些（三种 shell 在双引号里都按字面算）；$ ` \ % ! 和智能引号照样不许。 */
const QUOTED_CHAR = /[\p{L}\p{N}_\-./:=,+*?[\]#~ |()^{}<>;&@']/u;

/**
 * 只读角色的命令拆成词。代理的命令可能在 bash、PowerShell 或 cmd 里跑，三者的引号和转义规则不一样，
 * 这里不去模拟哪一种，只认三者都按字面理解的那一小块：引号只认双引号，每个字符走白名单。
 * 正则里常见的 "a|b" 能过；反斜杠转义、单引号、$()、%VAR% 这类都拆不了。拆不了返回 null。
 * @returns {string[]|null}
 */
export function splitReadCommand(command) {
    const words = [];
    let word = '';
    let quoted = false;
    let started = false;
    for (const char of command) {
        if (quoted) {
            if (char === '"') quoted = false;
            else if (QUOTED_CHAR.test(char)) word += char;
            else return null;
            continue;
        }
        if (char === '"') {
            quoted = true;
            started = true;
        } else if (char === ' ' || char === '\t') {
            if (started) words.push(word);
            word = '';
            started = false;
        } else if (BARE_CHAR.test(char)) {
            word += char;
            started = true;
        } else {
            return null;
        }
    }
    if (quoted) return null;
    if (started) words.push(word);
    return words;
}

/**
 * @typedef {{ access: 'read-only'|'write'|'none', roots: string[], protectedPaths?: string[], readCommands?: string[], denyCommands?: string[], allowFetch?: boolean,
 *   judge?: ((toolCall: ToolCall) => Promise<{ allow: boolean, reason: string }>)|null }} AgentPolicy
 * @typedef {{ kind?: string, title?: string, locations?: Array<{ path?: string }>, rawInput?: Record<string, unknown>, args?: Record<string, unknown> }} ToolCall
 */

/** PowerShell 的驱动器（环境变量、注册表……）：cat env:OPENAI_API_KEY 这种读的不是文件，一律算工作区外。 */
const PS_DRIVE = /^(env|hkcu|hklm|hkcr|hku|hkcc|alias|function|variable|cert|wsman):/i;

/** 相对第一个根目录解析；path.resolve 能正确处理 C:x（盘符相对）和 \\x（当前盘的根）。~ 是家目录。 */
const resolveIn = (roots, file) => (file.startsWith('~') ? path.join(os.homedir(), file.slice(1)) : path.resolve(roots[0], file));

/** 有的代理（agy）把 Windows 路径写成 /D:/x，去掉开头的斜杠。 */
const unslash = value => (/^\/[a-z]:[\\/]/i.test(value) ? value.slice(1) : value);
const normalize = value => path.resolve(unslash(value)).replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();

/** 路径在不在某个根目录里（Windows 上大小写不敏感，统一按小写比）。 */
export function isInside(file, roots) {
    const target = normalize(file);
    return roots.some(root => {
        const base = normalize(root);
        return target === base || target.startsWith(`${base}/`);
    });
}

/** 工具调用涉及的文件：ACP 的 locations，加上常见的 rawInput 字段（不同代理写法不同）。 */
export function pathsOf(toolCall) {
    const raw = toolCall.rawInput ?? toolCall.args ?? {};
    const fromInput = ['file_path', 'path', 'Path', 'notebook_path', 'filePath', 'target', 'destination', 'source', 'AbsolutePath', 'DirectoryPath', 'SearchPath']
        .map(key => raw[key])
        .filter(value => typeof value === 'string' && value.length > 0);
    // Glob 的 pattern 可以是绝对路径（C:/Users/**/hosts.yml）或者往上走（src/../../**）：这几种也当路径查。
    // Grep 的 pattern 是正则（/api/lyric 不是路径），不查
    const pattern = raw.pattern ?? raw.glob;
    if (typeof pattern === 'string' && !isGrep(toolCall)) {
        const escapes = path.isAbsolute(unslash(pattern)) || pattern.startsWith('~') || PS_DRIVE.test(pattern) || /^[a-z]:/i.test(pattern) || pattern.split(/[\\/]/).includes('..');
        if (escapes) fromInput.push(pattern);
    }
    const fromLocations = (toolCall.locations ?? []).map(location => location?.path).filter(value => typeof value === 'string' && value.length > 0);
    return [...new Set([...fromLocations, ...fromInput])];
}

/** 是不是 Grep 一类（pattern 是正则）：看 Grep 特有的参数，或者标题是 grep / search。 */
function isGrep(toolCall) {
    const raw = toolCall.rawInput ?? toolCall.args ?? {};
    if (['output_mode', '-n', '-i', '-A', '-B', '-C', 'multiline', 'type', 'head_limit'].some(key => key in raw)) return true;
    return /^\s*(grep|search)\b/i.test(String(toolCall.title ?? '')) && !/^\s*(find|glob)\b/i.test(String(toolCall.title ?? ''));
}

/** 命令行：rawInput 的 command、cmd、CommandLine（agy）……（字符串或数组），没有就看不出来。 */
export function commandOf(toolCall) {
    const raw = toolCall.rawInput ?? toolCall.args ?? {};
    const command = raw.command ?? raw.cmd ?? raw.CommandLine ?? raw.commandLine;
    if (Array.isArray(command)) return command.map(String).join(' ');
    return typeof command === 'string' ? command.trim() : null;
}

/** 受保护的路径（适配层或配置给的前缀，相对仓库根目录）。 */
function protectedHit(file, roots, protectedPaths) {
    for (const root of roots) {
        if (!isInside(file, [root])) continue;
        const relative = path.relative(root, path.resolve(file)).replace(/\\/g, '/');
        const hit = protectedPaths.find(prefix => (prefix.endsWith('/') ? relative.startsWith(prefix) || `${relative}/` === prefix : relative === prefix));
        if (hit) return hit;
    }
    return null;
}

const matchesAny = (command, patterns) => patterns.some(pattern => new RegExp(pattern).test(command));

/**
 * 只读命令的参数里有没有指向工作区以外的路径（`cat ~/.ssh/id_rsa`、`cat ../../x`）：登记的命令本身无害，参数可以拿来读令牌。
 * 带斜杠或以 ~ 开头的参数按路径算（相对的按工作目录解析）；返回第一个越界的参数。
 */
export function pathArgsOutside(command, roots) {
    const words = splitReadCommand(command) ?? command.split(/\s+/);
    for (const raw of words.slice(1)) {
        const token = unslash(raw.replace(/^--?[\w-]+=/, ''));
        if (token.startsWith('~') || PS_DRIVE.test(token)) return token;
        // 带斜杠的、往上走的、盘符开头的（C:x 是 C 盘当前目录下的 x）都当路径
        const looksLikePath = /[\\/]/.test(token) || token.startsWith('..') || /^[a-z]:/i.test(token);
        if (!looksLikePath || /^[a-z][\w+.-]*:\/\//i.test(token)) continue;
        if (!isInside(resolveIn(roots, token), roots)) return token;
    }
    return null;
}

/**
 * 裁决一次工具调用。
 * @param {ToolCall} toolCall
 * @param {AgentPolicy} policy
 * @returns {{ allow: boolean, reason: string } | { judge: true, reason: string }} judge：交给判断模型（policy.judge）
 */
export function decidePermission(toolCall, policy) {
    const kind = toolCall.kind ?? 'other';
    if (policy.access === 'none') return { allow: false, reason: '这个角色不用工具' };
    if (policy.access === 'write' && policy.judge) return decideWithJudge(toolCall, policy);
    const roots = policy.roots;
    // 相对路径按代理的工作目录算，工作目录就是第一个根目录
    const files = pathsOf(toolCall).map(unslash);
    if (files.some(file => PS_DRIVE.test(file))) return { allow: false, reason: `涉及工作区以外的路径：${files.find(file => PS_DRIVE.test(file))}` };
    const outside = files.filter(file => !isInside(resolveIn(roots, file), roots));
    if (kind === 'switch_mode') return { allow: false, reason: '不许切换代理的权限模式' };
    if (kind === 'fetch') return policy.allowFetch ? { allow: true, reason: '配置允许联网' } : { allow: false, reason: '不许联网取页面' };
    if (outside.length > 0) return { allow: false, reason: `涉及工作区以外的路径：${outside.slice(0, 3).join('、')}` };
    if (READ_KINDS.has(kind)) return { allow: true, reason: '只读' };
    if (WRITE_KINDS.has(kind)) {
        if (policy.access !== 'write') return { allow: false, reason: '只读角色不能改文件' };
        const hit = files.map(file => protectedHit(resolveIn(roots, file), roots, policy.protectedPaths ?? [])).find(Boolean);
        return hit ? { allow: false, reason: `受保护的路径 ${hit}` } : { allow: true, reason: '工作区内的改动' };
    }
    if (kind === 'execute') {
        const command = commandOf(toolCall);
        if (!command) return { allow: false, reason: '看不出要跑的命令' };
        if (policy.access === 'write') {
            return matchesAny(command, policy.denyCommands ?? []) ? { allow: false, reason: `登记为禁止的命令：${command.slice(0, 80)}` } : { allow: true, reason: '命令' };
        }
        const words = splitReadCommand(command);
        if (!words) return { allow: false, reason: '只读角色的命令不能串联、重定向或替换' };
        const risky = dangerousArg(words);
        if (risky) return { allow: false, reason: `只读命令不许带会执行程序或写文件的选项：${risky}` };
        if (!matchesAny(command, policy.readCommands ?? [])) return { allow: false, reason: `不是登记的只读命令：${command.slice(0, 80)}` };
        const stray = pathArgsOutside(command, roots);
        return stray ? { allow: false, reason: `命令读工作区以外的路径：${stray}` } : { allow: true, reason: '登记的只读命令' };
    }
    return policy.access === 'write' ? { allow: true, reason: `其他工具（${toolCall.title ?? kind}）` } : { allow: false, reason: `只读角色不能用 ${toolCall.title ?? kind}` };
}

/**
 * 写级别、配了判断模型时：硬规则先定，工作区里的读写放行，其余交给判断模型（返回 { judge: true }，由调用方去问）。
 * @returns {{ allow: boolean, reason: string } | { judge: true, reason: string }}
 */
function decideWithJudge(toolCall, policy) {
    const kind = toolCall.kind ?? 'other';
    const roots = policy.roots;
    if (kind === 'switch_mode') return { allow: false, reason: '不许切换代理的权限模式' };
    const files = pathsOf(toolCall).map(unslash);
    const hit = files.map(file => protectedHit(resolveIn(roots, file), roots, policy.protectedPaths ?? [])).find(Boolean);
    if (hit) return { allow: false, reason: `受保护的路径 ${hit}` };
    if (kind === 'execute') {
        const command = commandOf(toolCall);
        if (!command) return { allow: false, reason: '看不出要跑的命令' };
        if (matchesAny(command, policy.denyCommands ?? [])) return { allow: false, reason: `登记为禁止的命令：${command.slice(0, 80)}` };
    }
    const inside = files.length > 0 && !files.some(file => PS_DRIVE.test(file)) && files.every(file => isInside(resolveIn(roots, file), roots));
    if (inside && READ_KINDS.has(kind)) return { allow: true, reason: '只读' };
    if (inside && WRITE_KINDS.has(kind)) return { allow: true, reason: '工作区内的改动' };
    if (kind === 'think') return { allow: true, reason: '只读' };
    return { judge: true, reason: '交给判断模型' };
}

/** ACP 的权限选项里挑一个：允许挑 allow_once，拒绝挑 reject_once（没有就退到 always 那一档）。 */
export function pickOption(options, allow) {
    const order = allow ? ['allow_once', 'allow_always'] : ['reject_once', 'reject_always'];
    for (const kind of order) {
        const option = (options ?? []).find(entry => entry?.kind === kind);
        if (option) return option.optionId;
    }
    return null;
}
