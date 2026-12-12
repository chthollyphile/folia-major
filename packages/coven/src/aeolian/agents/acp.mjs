import fs from 'node:fs';
import readline from 'node:readline';
import { approxTokens } from './output.mjs';
import { commandOf, decidePermission, pathsOf, pickOption } from './policy.mjs';
import { exited, killTree, spawnAgent, tail } from './spawn.mjs';
// packages/coven/src/aeolian/agents/acp.mjs
// Agent Client Protocol（https://agentclientprotocol.com）的最小客户端：stdio 上一行一个 JSON-RPC 2.0 消息。
// 一次角色调用 = 起进程 → initialize → session/new → （可选）设模型、思考档位、模式 → session/prompt（回复里没有 JSON 时追问）→ 关进程。
// 代理自己跑工具；它要权限时（session/request_permission）由 policy.mjs 按角色裁决，这是 ACP 相对 `claude -p` 的好处。
// 但代理自己先放行的工具调用不会来问（Claude Code 会按本机设置放行），所以要靠配置的 modes、sessionMeta 让它都来问；
// 见 packages/coven/README.md 的 Aeolian 一节。客户端不声明 fs、terminal 能力，代理用它自己的工具。

/** 日志里的一行：多行的命令（heredoc 之类）只留第一行，写上一共几行；超长截断。 */
export function clip(text, max = 200) {
    const lines = String(text ?? '').split(/\r?\n/);
    const first = lines[0].trim();
    const cut = first.length > max ? `${first.slice(0, max - 1)}…` : first;
    return lines.length > 1 ? `${cut}（共 ${lines.length} 行）` : cut;
}

/**
 * 一次工具调用在日志里怎么写：命令写命令，读写文件写路径，搜索写模式；都看不出来时返回 null（参数还没到：
 * claude-agent-acp 先发只有标题的 tool_call，比如 “Terminal”、“Preparing file…”，参数在之后的 tool_call_update 里）。
 */
export function describeToolCall(toolCall) {
    const command = commandOf(toolCall);
    if (command) return `命令 ${clip(command)}`;
    const title = clip(toolCall.title ?? toolCall.kind ?? '?', 80);
    const paths = pathsOf(toolCall);
    if (paths.length > 0) return `${title} ${clip(paths.join(' '), 160)}`;
    const raw = toolCall.rawInput ?? {};
    const pattern = raw.pattern ?? raw.query ?? raw.url;
    if (typeof pattern === 'string' && pattern) return `${title} ${clip(pattern, 160)}`;
    return null;
}

const PROTOCOL_VERSION = 1;
const MAX_FOLLOW_UPS = 2;
const CANCEL_GRACE_MS = 5000;

/**
 * 跑一次 ACP 代理。
 * @param {{
 *   command: string, args?: string[], env?: Record<string, string>, cwd: string, prompt: string,
 *   model?: string|null, effort?: string|null, mode?: string|null, sessionMeta?: Record<string, unknown>|null,
 *   followUp?: ((turn: { text: string, denied: Array<{ title: string, reason: string }>, round: number }) => string|null)|null, policy: import('./policy.mjs').AgentPolicy, timeoutMs: number,
 *   log?: (line: string) => void,
 * }} options
 * @returns {Promise<{ text: string, stopReason: string, usage: { tokens: number, approx: boolean }, denied: Array<{ title: string, reason: string }> }>}
 */
export async function runAcp({ command, args = [], env = {}, cwd, prompt, model = null, effort = null, mode = null, sessionMeta = null, followUp = null, policy, timeoutMs, log = () => {} }) {
    const child = spawnAgent({ command, args, cwd, env });
    child.stdin.on('error', () => {});
    const stderr = tail();
    child.stderr.on('data', chunk => stderr.push(chunk));
    const done = exited(child);
    let nextId = 1;
    const pending = new Map();
    const chunks = [];
    const denied = [];
    // 每次工具调用记一行（不管是不是来要权限）：代理自己放行的命令也要在日志里看得到。参数到了才记，结束时还没记的按标题记
    const toolCalls = new Map();
    const noteToolCall = (update) => {
        const id = update.toolCallId ?? `#${toolCalls.size}`;
        const seen = toolCalls.get(id) ?? { logged: false, call: {} };
        const call = { ...seen.call };
        for (const key of ['title', 'kind', 'rawInput', 'locations']) if (update[key] !== undefined && update[key] !== null) call[key] = update[key];
        const finished = update.status === 'completed' || update.status === 'failed';
        let { logged } = seen;
        if (!logged) {
            const described = describeToolCall(call);
            if (described || finished) {
                log(`工具 ${described ?? clip(call.title ?? call.kind ?? '?', 80)}${update.status === 'failed' ? '（失败）' : ''}`);
                logged = true;
            }
        }
        toolCalls.set(id, { logged, call });
    };

    // 排查代理行为用：AEOLIAN_ACP_TRACE 指一个文件，双向的原始报文都追加进去
    const traceFile = process.env.AEOLIAN_ACP_TRACE;
    const trace = (direction, line) => {
        if (traceFile) fs.appendFileSync(traceFile, `${direction} ${line}\n`);
    };
    const write = message => {
        const line = JSON.stringify({ jsonrpc: '2.0', ...message });
        trace('>>', line);
        if (child.stdin.writable) child.stdin.write(`${line}\n`);
    };
    const request = (method, params) => new Promise((resolve, reject) => {
        const id = nextId++;
        pending.set(id, { resolve, reject, method });
        write({ id, method, params });
    });

    const onRequest = async (message) => {
        if (message.method === 'session/request_permission') {
            const toolCall = message.params?.toolCall ?? {};
            let verdict = decidePermission(toolCall, policy);
            // 硬规则定不了的交给判断模型（只有写级别、配了 judge 时）
            if (verdict.judge) verdict = policy.judge ? await policy.judge(toolCall) : { allow: false, reason: '没有判断模型' };
            if (!verdict.allow) denied.push({ title: clip(toolCall.title ?? toolCall.kind ?? '?', 300), reason: verdict.reason });
            // 这次调用已经记过一行（参数先到了）就只记裁决，不再重复命令
            const seen = toolCall.toolCallId ? toolCalls.get(toolCall.toolCallId) : null;
            log(`${verdict.allow ? '允许' : '拒绝'}${seen?.logged ? '' : ` ${describeToolCall(toolCall) ?? clip(toolCall.title ?? toolCall.kind ?? '?')}`}：${verdict.reason}`);
            if (toolCall.toolCallId) toolCalls.set(toolCall.toolCallId, { logged: true, call: { ...seen?.call, ...toolCall } });
            const optionId = pickOption(message.params?.options, verdict.allow);
            write({ id: message.id, result: { outcome: optionId ? { outcome: 'selected', optionId } : { outcome: 'cancelled' } } });
            return;
        }
        // 没声明 fs / terminal 能力，代理不该来要；来了就说不支持
        write({ id: message.id, error: { code: -32601, message: `client does not implement ${message.method}` } });
    };

    const onNotification = (message) => {
        if (message.method !== 'session/update') return;
        const update = message.params?.update ?? {};
        if (update.sessionUpdate === 'agent_message_chunk' && update.content?.type === 'text') chunks.push(update.content.text);
        else if (update.sessionUpdate === 'tool_call' || update.sessionUpdate === 'tool_call_update') noteToolCall(update);
    };

    const lines = readline.createInterface({ input: child.stdout });
    lines.on('line', (line) => {
        if (!line.trim()) return;
        trace('<<', line);
        let message;
        try {
            message = JSON.parse(line);
        } catch {
            log(`忽略不是 JSON 的输出：${line.slice(0, 120)}`);
            return;
        }
        if (message.method && message.id !== undefined) {
            onRequest(message).catch(error => {
                log(`处理 ${message.method} 出错，按拒绝算：${error?.message ?? error}`);
                write({ id: message.id, result: { outcome: { outcome: 'cancelled' } } });
            });
        }
        else if (message.method) onNotification(message);
        else if (pending.has(message.id)) {
            const entry = pending.get(message.id);
            pending.delete(message.id);
            if (message.error) entry.reject(new Error(`${entry.method} 出错：${message.error.message ?? JSON.stringify(message.error)}`));
            else entry.resolve(message.result);
        }
    });

    // 进程提前退出：还在等的请求全部失败，带上 stderr 的最后一段
    done.then(({ code, error }) => {
        for (const entry of pending.values()) entry.reject(new Error(`ACP 代理退出了（${error ? error.message : `退出码 ${code}`}）：${stderr.text.trim().slice(-800)}`));
        pending.clear();
    });

    let timer = null;
    const timeout = new Promise((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error(`ACP 代理 ${Math.round(timeoutMs / 60000)} 分钟没做完，已取消`)), timeoutMs);
    });
    let sessionId = null;
    try {
        const conversation = (async () => {
            await request('initialize', { protocolVersion: PROTOCOL_VERSION, clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false } });
            const session = await request('session/new', { cwd, mcpServers: [], ...(sessionMeta ? { _meta: sessionMeta } : {}) });
            sessionId = session?.sessionId;
            if (!sessionId) throw new Error('session/new 没有返回 sessionId');
            await applySessionOptions({ session, model, effort, sessionId, request, log });
            if (mode) await request('session/set_mode', { sessionId, modeId: mode }).catch(error => log(`设不了模式 ${mode}：${error.message}`));
            let result = await request('session/prompt', { sessionId, prompt: [{ type: 'text', text: prompt }] });
            const turnUsages = [usageOf(result)];
            // 回复不合要求时在同一个会话里追问（上下文还在），最多 MAX_FOLLOW_UPS 次；只看这一轮的回复和被拒的工具
            let deniedBefore = 0;
            for (let round = 1; followUp && round <= MAX_FOLLOW_UPS; round++) {
                const next = followUp({ text: chunks.join(''), denied: denied.slice(deniedBefore), round });
                if (!next || result?.stopReason === 'cancelled') break;
                log(`追问第 ${round} 次`);
                chunks.length = 0;
                deniedBefore = denied.length;
                result = await request('session/prompt', { sessionId, prompt: [{ type: 'text', text: next }] });
                turnUsages.push(usageOf(result));
            }
            // 用量按轮报（claude-agent-acp 报的是这一轮相对开始时的差），几轮加起来；有一轮没报就整体估算
            const usage = turnUsages.every(Boolean) ? { tokens: turnUsages.reduce((sum, entry) => sum + entry.tokens, 0), approx: false } : null;
            return { result, usage };
        })();
        // 超时先到时，会话这边稍后也会因进程退出而失败：接住，免得变成未处理的 rejection
        conversation.catch(() => {});
        const { result, usage } = await Promise.race([conversation, timeout]);
        const text = chunks.join('');
        return {
            text,
            stopReason: String(result?.stopReason ?? 'unknown'),
            usage: usage ?? { tokens: approxTokens(prompt, text), approx: true },
            denied,
        };
    } catch (error) {
        if (sessionId) write({ method: 'session/cancel', params: { sessionId } });
        throw error;
    } finally {
        clearTimeout(timer);
        child.stdin.end();
        const killer = setTimeout(() => killTree(child), CANCEL_GRACE_MS);
        await done;
        clearTimeout(killer);
        lines.close();
    }
}

/** 按配置的词在候选里挑：精确值优先，其次值或名字里含这个词的第一个。 */
export function pickChoice(choices, wanted) {
    const word = String(wanted).toLowerCase();
    return choices.find(choice => String(choice.value).toLowerCase() === word)
        ?? choices.find(choice => `${choice.value} ${choice.name ?? ''}`.toLowerCase().includes(word))
        ?? null;
}

/** select 型配置项的可选值，展开分组。 */
function choicesOf(option) {
    return (option?.options ?? []).flatMap(entry => Array.isArray(entry?.options) ? entry.options : [entry]).filter(entry => entry && entry.value !== undefined);
}

/**
 * 按配置设模型和思考档位。新版 ACP 走 configOptions（category model / thought_level，用 session/set_config_option），
 * 旧版只有 models（session/set_model）。代理不支持就用它的默认值，记一行日志。
 */
async function applySessionOptions({ session, model, effort, sessionId, request, log }) {
    let configOptions = Array.isArray(session?.configOptions) ? session.configOptions : [];
    const setOption = async (category, wanted, label) => {
        if (!wanted) return;
        const option = configOptions.find(entry => entry?.category === category && entry?.type === 'select');
        if (!option) return false;
        const choices = choicesOf(option);
        const match = pickChoice(choices, wanted);
        if (!match) {
            log(`可选${label}里没有 ${wanted}（有：${choices.map(choice => choice.value).join('、')}），用代理的默认值`);
            return true;
        }
        if (option.currentValue === match.value) return true;
        try {
            const result = await request('session/set_config_option', { sessionId, configId: option.id, value: match.value });
            if (Array.isArray(result?.configOptions)) configOptions = result.configOptions;
        } catch (error) {
            log(`设不了${label} ${match.value}：${error.message}`);
        }
        return true;
    };

    // 先设模型：换模型后可选的思考档位会变
    const modelHandled = await setOption('model', model, '模型');
    if (model && !modelHandled) await legacyModel({ session, model, sessionId, request, log });
    if (effort && !(await setOption('thought_level', effort, '思考档位'))) log(`代理没有思考档位选项，忽略 ${effort}`);
}

/** 旧版 ACP 的 models / session/set_model。 */
async function legacyModel({ session, model, sessionId, request, log }) {
    const available = (session?.models?.availableModels ?? []).map(entry => ({ value: entry.modelId, name: entry.name }));
    if (available.length === 0) {
        log(`代理没有列出可选模型，用它的默认模型（配置写的是 ${model}）`);
        return;
    }
    const match = pickChoice(available, model);
    if (!match) {
        log(`可选模型里没有 ${model}（有：${available.map(entry => entry.value).join('、')}），用代理的默认模型`);
        return;
    }
    if (session.models.currentModelId === match.value) return;
    await request('session/set_model', { sessionId, modelId: match.value }).catch(error => log(`设不了模型 ${match.value}：${error.message}`));
}

/**
 * session/prompt 结果里的用量（较新的 ACP 版本才有）。
 * 和 CLI 解析同一口径：缓存读取不算（多轮工具调用每轮都重读上下文，算进去会把预算吃穿）。
 */
export function usageOf(result) {
    const usage = result?.usage ?? result?._meta?.usage;
    if (!usage || typeof usage !== 'object') return null;
    const num = (...keys) => {
        for (const key of keys) {
            const value = Number(usage[key]);
            if (Number.isFinite(value)) return value;
        }
        return null;
    };
    const cachedRead = num('cachedReadTokens', 'cached_read_tokens', 'cacheReadInputTokens', 'cache_read_input_tokens') ?? 0;
    const total = num('totalTokens', 'total_tokens')
        ?? (num('inputTokens', 'input_tokens') ?? 0) + (num('outputTokens', 'output_tokens') ?? 0) + (num('thoughtTokens', 'thought_tokens') ?? 0) + cachedRead + (num('cachedWriteTokens', 'cached_write_tokens') ?? 0);
    const tokens = total - cachedRead;
    return tokens > 0 ? { tokens, approx: false } : null;
}
