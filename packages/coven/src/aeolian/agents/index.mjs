import { runAcp } from './acp.mjs';
import { runCliAgent } from './cli.mjs';
import { createJudge } from './judge.mjs';
import { extractJson } from './output.mjs';
import { fillArgs } from './spawn.mjs';
// packages/coven/src/aeolian/agents/index.mjs
// 角色怎么调模型：配置的 aeolian.agents 登记可用的代理（ACP 或命令行），aeolian.roles 给每个角色选一个代理和模型。
// 启动时可以用 --agent 换掉（全部角色，或者 角色=代理）。调用的结果一律要是 JSON 对象，取不出来报 D851。

// 两个角色（worker、reviewer）默认都是写级别：能改工作区里的文件、跑命令，权限由硬规则加判断模型定（policy.mjs、judge.mjs）。
// 工作区每次开工前重置，改动只有编排器提交的才留下。想收紧某个角色，在 aeolian.roles.<角色>.access 写 read-only。
// 调用时也可以按阶段要求只读：reviewer 筛查外部 PR（screen）时不能执行工作区里的代码，固定按只读跑。
export const ACCESSES = ['read-only', 'write'];
export const DEFAULT_ACCESS = 'write';
/** 会执行工作区里的代码的命令（npm run 跑的是检出里的脚本）：按阶段只读时，只读命令表里去掉。 */
const RUNS_PROJECT_CODE = /\b(npm|npx|pnpm|yarn|node|tsc|vitest|bun|deno)\b/;
export const PROTOCOLS = ['acp', 'cli'];

/**
 * 解析 --agent：`claude-acp`（全部角色）或 `intake=agy-acp,generator=codex-cli`。
 * @returns {Record<string, string>} 角色 → 代理名；键 `*` 表示全部角色
 */
export function parseAgentOverride(value) {
    if (!value) return {};
    const result = {};
    for (const part of String(value).split(',').map(entry => entry.trim()).filter(Boolean)) {
        const [left, right] = part.split('=').map(entry => entry.trim());
        if (right === undefined) result['*'] = left;
        else result[left] = right;
    }
    return result;
}

/**
 * 某个角色实际用的代理和模型。access 是这次调用要求的访问级别（screen 要求 read-only），比配置的严就用它。
 */
export function roleSetup(aeolian, role, overrides = {}, access = null) {
    const roleConfig = aeolian.roles?.[role];
    if (!roleConfig) throw new Error(`aeolian.roles 里没有 ${role}`);
    const agentName = overrides[role] ?? overrides['*'] ?? roleConfig.agent;
    const agent = aeolian.agents?.[agentName];
    if (!agent) throw new Error(`代理 ${agentName} 没有登记在 aeolian.agents 里（有：${Object.keys(aeolian.agents ?? {}).join('、')}）`);
    // 换了代理时，原角色的模型名多半对不上（opus 不是 codex 的模型）：用代理自己登记的默认模型
    const switched = agentName !== roleConfig.agent;
    return {
        agentName,
        agent,
        model: switched ? agent.model ?? null : roleConfig.model ?? agent.model ?? null,
        effort: switched ? agent.effort ?? null : roleConfig.effort ?? agent.effort ?? null,
        timeoutMs: (roleConfig.timeoutMinutes ?? 30) * 60_000,
        access: access === 'read-only' ? 'read-only' : roleConfig.access ?? DEFAULT_ACCESS,
        // 只读命令表可以按角色给；按阶段要求只读时（不能执行工作区代码）去掉会跑项目代码的那些
        readCommands: access === 'read-only'
            ? (roleConfig.readCommands ?? aeolian.readCommands ?? []).filter(pattern => !RUNS_PROJECT_CODE.test(pattern))
            : roleConfig.readCommands ?? aeolian.readCommands ?? [],
    };
}

/**
 * 建一个角色调用器。
 * @param {{ aeolian: any, overrides?: Record<string, string>, log?: (line: string) => void,
 *   backends?: { acp?: typeof runAcp, cli?: typeof runCliAgent } }} options backends 只给测试替换
 */
export function createRunner({ aeolian, overrides = {}, log = () => {}, backends = {} }) {
    const acp = backends.acp ?? runAcp;
    const cli = backends.cli ?? runCliAgent;
    const judge = createJudge({ aeolian, log, backends });
    /**
     * @param {{ role: string, stage?: string, access?: string|null, subject?: string, prompt: string, cwd: string, roots?: string[], protectedPaths?: string[] }} call
     *   stage：这次调用在做什么（日志、判断模型用）；access：这次要求的访问级别
     * @returns {Promise<{ json: Record<string, unknown>, text: string, usage: { tokens: number, approx: boolean }, denied: Array<{ title: string, reason: string }>, agent: string, model: string|null }>}
     */
    return async function runRole({ role, stage = role, access = null, subject = '', prompt, cwd, roots = [cwd], protectedPaths = [] }) {
        const setup = roleSetup(aeolian, role, overrides, access);
        const label = stage === role ? role : `${role}·${stage}`;
        const vars = { model: setup.model, effort: setup.effort, cwd };
        const { agent } = setup;
        const args = fillArgs([...(agent.args ?? []), ...(agent.accessArgs?.[setup.access] ?? [])], vars);
        const env = Object.fromEntries(Object.entries(agent.env ?? {}).map(([key, value]) => [key, String(value).replace(/\{\{\s*(\w+)\s*\}\}/g, (_m, name) => vars[name] ?? '')]));
        log(`${label} → ${setup.agentName}${setup.model ? `（${setup.model}${setup.effort ? `，${setup.effort}` : ''}）` : ''}`);
        const policy = {
            access: setup.access, roots, protectedPaths,
            readCommands: setup.readCommands, denyCommands: aeolian.denyCommands ?? [], allowFetch: Boolean(aeolian.allowFetch),
            judge: judge ? toolCall => judge(toolCall, { role, stage, subject, roots }) : null,
        };
        const result = agent.protocol === 'acp'
            ? await acp({ command: agent.command, args, env, cwd, prompt, model: setup.model, effort: setup.effort, mode: agent.modes?.[setup.access] ?? null, sessionMeta: agent.sessionMeta?.[setup.access] ?? null, followUp: askForJson, policy, timeoutMs: setup.timeoutMs, log: line => log(`  ${label}: ${line}`) })
            : await cli({ command: agent.command, args, env, cwd, prompt, parse: agent.parse ?? 'text', timeoutMs: setup.timeoutMs });
        let json;
        try {
            json = extractJson(result.text);
        } catch (error) {
            // 有的代理（agy）工具被拒后直接结束这一轮、什么也不说：把被拒的工具带上，方便看是策略太严还是代理越界
            const denied = result.denied?.length ? `；被拒的工具：${result.denied.map(entry => `${entry.title}（${entry.reason}）`).join('、')}` : '';
            const wrapped = new Error(`${error.message}（${setup.agentName}，结束原因 ${result.stopReason}${denied}）`, { cause: error });
            // 花掉的用量带出去，调用方照样记账
            wrapped.usage = result.usage;
            throw wrapped;
        }
        return { ...result, json, agent: setup.agentName, model: setup.model };
    };
}

/** ACP 回复里没有 JSON 时的追问：有的代理（agy）工具被拒后直接结束这一轮，什么也不说。 */
export function askForJson({ text, denied }) {
    try {
        extractJson(text);
        return null;
    } catch {
        const why = denied.length > 0
            ? `刚才这些工具调用被编排器拒了：${denied.map(entry => `${entry.title}（${entry.reason}）`).join('；')}。命令一次只跑一条，不要串联、管道或重定向；也可以直接读文件。`
            : '刚才的回复里没有要求的 JSON。';
        return `${why}\n请接着完成任务，最后只输出要求的那个 JSON 对象（放在 \`\`\`json 代码块里）。`;
    }
}

/** 配置里 agents 的形状检查，返回问题列表。 */
export function agentProblems(agents) {
    const problems = [];
    for (const [name, agent] of Object.entries(agents ?? {})) {
        if (!PROTOCOLS.includes(agent?.protocol)) problems.push(`aeolian.agents.${name}.protocol 只能是 ${PROTOCOLS.join('、')}`);
        if (typeof agent?.command !== 'string' || !agent.command) problems.push(`aeolian.agents.${name}.command 要写命令`);
        if (agent?.args !== undefined && !Array.isArray(agent.args)) problems.push(`aeolian.agents.${name}.args 要是数组`);
        for (const field of ['accessArgs', 'modes', 'sessionMeta']) {
            for (const access of Object.keys(agent?.[field] ?? {})) {
                if (!['read-only', 'write'].includes(access)) problems.push(`aeolian.agents.${name}.${field} 的键只能是 read-only、write`);
            }
        }
    }
    return problems;
}
