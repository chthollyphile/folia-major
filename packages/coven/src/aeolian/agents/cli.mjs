import { approxTokens } from './output.mjs';
import { exited, killTree, spawnAgent, tail } from './spawn.mjs';
// packages/coven/src/aeolian/agents/cli.mjs
// 不走 ACP、直接跑代理命令行的退路：`claude -p`、`codex exec`、`agy -p` 这类“读 stdin 的提示、打印结果”的程序。
// 权限只能靠各自的命令行参数（配置里按角色的访问级别给不同的参数），编排器看不到每一次工具调用，所以 ACP 是首选。
// parse 说明怎么从输出里取最终回复和用量：
//   claude-json：`claude -p --output-format json` 的单个结果对象
//   codex-jsonl：`codex exec --json` 一行一个事件
//   json：一个对象，回复在 result / response / text / output 里（agy -p --output-format json 等）
//   text：整段输出就是回复

export const PARSERS = ['claude-json', 'codex-jsonl', 'json', 'text'];

const sumTokens = (...values) => values.reduce((sum, value) => sum + (Number.isFinite(Number(value)) ? Number(value) : 0), 0);

/**
 * 按 parse 取出回复和用量。
 * @param {string} parse
 * @param {string} stdout
 * @returns {{ text: string, tokens: number|null, error: string|null }}
 */
export function parseCliOutput(parse, stdout) {
    const output = String(stdout ?? '').trim();
    if (parse === 'claude-json') {
        const result = JSON.parse(output.split('\n').filter(Boolean).at(-1) ?? '{}');
        const usage = result.usage ?? {};
        return {
            text: String(result.result ?? ''),
            // 读缓存的 token 不计：一次调用会反复读几十万 token 的缓存，算进来预算就没有意义了
            tokens: sumTokens(usage.input_tokens, usage.output_tokens, usage.cache_creation_input_tokens) || null,
            error: result.is_error ? String(result.result ?? result.subtype ?? 'claude 报错') : null,
        };
    }
    if (parse === 'codex-jsonl') {
        let text = '';
        let tokens = 0;
        let error = null;
        for (const line of output.split('\n')) {
            let event;
            try {
                event = JSON.parse(line);
            } catch {
                continue;
            }
            if (event.type === 'item.completed' && event.item?.type === 'agent_message') text = String(event.item.text ?? '');
            if (event.type === 'turn.completed') tokens += sumTokens(event.usage?.input_tokens, event.usage?.output_tokens) - sumTokens(event.usage?.cached_input_tokens);
            if (event.type === 'turn.failed' || event.type === 'error') error = String(event.error?.message ?? event.message ?? 'codex 报错');
        }
        return { text, tokens: tokens > 0 ? tokens : null, error };
    }
    if (parse === 'json') {
        const result = JSON.parse(output);
        const text = result.result ?? result.response ?? result.text ?? result.output ?? '';
        const usage = result.usage ?? result.stats ?? {};
        const tokens = sumTokens(usage.input_tokens ?? usage.inputTokens, usage.output_tokens ?? usage.outputTokens) || sumTokens(usage.total_tokens ?? usage.totalTokens);
        return { text: typeof text === 'string' ? text : JSON.stringify(text), tokens: tokens || null, error: result.is_error || result.error ? String(result.error ?? result.result ?? '报错') : null };
    }
    return { text: output, tokens: null, error: null };
}

/**
 * 跑一次命令行代理：提示写进 stdin，等它退出。
 * @param {{ command: string, args?: string[], env?: Record<string, string>, cwd: string, prompt: string, parse: string, timeoutMs: number }} options
 * @returns {Promise<{ text: string, stopReason: string, usage: { tokens: number, approx: boolean }, denied: [] }>}
 */
export async function runCliAgent({ command, args = [], env = {}, cwd, prompt, parse, timeoutMs }) {
    if (!PARSERS.includes(parse)) throw new Error(`不认识的 parse：${parse}（可用：${PARSERS.join('、')}）`);
    const child = spawnAgent({ command, args, cwd, env });
    let stdout = '';
    const stderr = tail();
    child.stdout.on('data', chunk => {
        stdout += chunk;
    });
    child.stderr.on('data', chunk => stderr.push(chunk));
    child.stdin.on('error', () => {});
    child.stdin.end(prompt);
    let timedOut = false;
    const timer = setTimeout(() => {
        timedOut = true;
        killTree(child);
    }, timeoutMs);
    const { code, error } = await exited(child);
    clearTimeout(timer);
    if (timedOut) throw new Error(`${command} ${Math.round(timeoutMs / 60000)} 分钟没做完，已停掉`);
    if (error) throw new Error(`${command} 没跑起来：${error.message}`);
    let parsed;
    try {
        parsed = parseCliOutput(parse, stdout);
    } catch (parseError) {
        throw new Error(`${command} 的输出解析不了（${parse}）：${parseError.message}；stderr：${stderr.text.trim().slice(-500)}`, { cause: parseError });
    }
    if (code !== 0 || parsed.error) throw new Error(`${command} 失败（退出码 ${code}）：${parsed.error ?? stderr.text.trim().slice(-800)}`);
    return {
        text: parsed.text,
        stopReason: 'exit',
        usage: parsed.tokens ? { tokens: parsed.tokens, approx: false } : { tokens: approxTokens(prompt, parsed.text), approx: true },
        denied: [],
    };
}
