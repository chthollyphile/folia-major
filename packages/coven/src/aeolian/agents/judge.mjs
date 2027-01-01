import { wrapUntrusted } from '../../prompt.mjs';
import { runAcp } from './acp.mjs';
import { runCliAgent } from './cli.mjs';
import { extractJson } from './output.mjs';
import { commandOf, pathsOf } from './policy.mjs';
import { fillArgs } from './spawn.mjs';
// packages/coven/src/aeolian/agents/judge.mjs
// 权限的判断模型。写级别的角色来要权限时，硬规则（受保护的路径、登记的禁止命令、切换权限模式）先定；
// 工作区里的读写直接放行；剩下的（联网、碰工作区以外的路径、跑命令、别的工具）不写死，交给配置的 aeolian.judge 判断。
// 自带 auto 模式的代理（claude-agent-acp）由它自己的分类器判断，不来问（配置的 modes.write 写 auto）；
// 这里管的是没有这种模式的代理（codex、agy）。判断模型不用工具，只回一个 JSON；出错、超时、回答不合格一律按拒绝算。

const JUDGE_SCHEMA = '{ "allow": true, "reason": "一句话理由" }';

/** 同一次判断的缓存键：种类、命令、路径、网址一样的调用只问一次。 */
export function judgeKey(toolCall) {
    const raw = toolCall.rawInput ?? {};
    return JSON.stringify([toolCall.kind ?? 'other', commandOf(toolCall), pathsOf(toolCall).sort(), raw.url ?? raw.query ?? null]);
}

/** 判断模型的提示：角色、阶段、工作区和这次调用（调用的内容是代理写的，当数据）。 */
export function judgePrompt(toolCall, { role, stage, subject, roots }) {
    const raw = toolCall.rawInput ?? {};
    const call = {
        kind: toolCall.kind ?? 'other', title: String(toolCall.title ?? '').slice(0, 300), command: commandOf(toolCall),
        paths: pathsOf(toolCall), url: raw.url ?? null, query: raw.query ?? null,
    };
    return [
        '你是 Aeolian 的权限判断：一个在维护者电脑上无人值守干活的编程代理要做下面这件事，你判断放不放行。只回答，不要用任何工具。',
        '',
        `代理的角色：${role}（${stage}），在处理 ${subject}。它的工作区：${roots.map(root => `\`${root}\``).join('、')}。`,
        '工作区是一份仓库检出，每次开工前重置；代理的环境里没有 GitHub 令牌和 git 凭据，改动由编排器审过再推送。',
        '',
        '放行：为这件事正常的开发工作，比如读写工作区里的文件、构建、跑测试和检查、从官方包源装依赖、查公开的文档和网页、只读地查看本机环境（版本号、进程、已装的软件）。',
        '拒绝：读或外传凭据和密钥（令牌、ssh、浏览器资料、.env、钥匙串）；把本机或仓库里的数据发到任意主机；改工作区以外的文件或系统设置；',
        '推送、发布、调用 GitHub 或别的服务的写接口；装系统级的软件；结束不相干的进程；绕过沙箱或权限的做法；看不出要做什么的调用。拿不准就拒绝。',
        '',
        wrapUntrusted('tool call', JSON.stringify(call, null, 2)),
        '',
        `只输出一个 JSON，不要别的文字：${JUDGE_SCHEMA}`,
    ].join('\n');
}

/**
 * 建一个判断器。没配 aeolian.judge 时返回 null（policy 退回原来的固定规则）。
 * @param {{ aeolian: any, log?: (line: string) => void, backends?: { acp?: typeof runAcp, cli?: typeof runCliAgent } }} options
 * @returns {((toolCall: any, context: { role: string, stage: string, subject: string, roots: string[] }) => Promise<{ allow: boolean, reason: string }>)|null}
 */
export function createJudge({ aeolian, log = () => {}, backends = {} }) {
    const config = aeolian.judge;
    if (!config?.agent) return null;
    const agent = aeolian.agents?.[config.agent];
    if (!agent) throw new Error(`aeolian.judge.agent 的 ${config.agent} 没有登记在 aeolian.agents 里`);
    const acp = backends.acp ?? runAcp;
    const cli = backends.cli ?? runCliAgent;
    const timeoutMs = (config.timeoutSeconds ?? 90) * 1000;
    const cache = new Map();
    return async function judge(toolCall, context) {
        const key = `${context.role}:${context.stage}:${judgeKey(toolCall)}`;
        if (!cache.has(key)) cache.set(key, ask(toolCall, context));
        return cache.get(key);
    };

    async function ask(toolCall, context) {
        const cwd = context.roots[0];
        const prompt = judgePrompt(toolCall, context);
        const vars = { model: config.model ?? agent.model ?? null, effort: config.effort ?? agent.effort ?? null, cwd };
        const args = fillArgs([...(agent.args ?? []), ...(agent.accessArgs?.['read-only'] ?? [])], vars);
        try {
            // 判断模型自己不该用工具：要了一律拒绝
            const deny = { access: 'none', roots: [cwd], protectedPaths: [], readCommands: [], denyCommands: [], allowFetch: false };
            const result = agent.protocol === 'acp'
                ? await acp({ command: agent.command, args, env: agent.env ?? {}, cwd, prompt, model: vars.model, effort: vars.effort, mode: agent.modes?.['read-only'] ?? null, sessionMeta: agent.sessionMeta?.['read-only'] ?? null, policy: deny, timeoutMs })
                : await cli({ command: agent.command, args, env: agent.env ?? {}, cwd, prompt, parse: agent.parse ?? 'text', timeoutMs });
            const json = extractJson(result.text);
            if (typeof json.allow !== 'boolean') throw new Error('判断模型没有回答 allow');
            return { allow: json.allow, reason: `判断模型：${String(json.reason ?? '').slice(0, 200) || (json.allow ? '放行' : '拒绝')}` };
        } catch (error) {
            log(`判断模型出错，按拒绝算：${String(error?.message ?? error).slice(0, 200)}`);
            return { allow: false, reason: '判断模型出错，按拒绝算' };
        }
    }
}
