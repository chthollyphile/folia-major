import { RISKS } from '../risk.mjs';
import { ACCESSES, agentProblems } from './agents/index.mjs';
import { INTAKE_FIELDS } from './intake.mjs';
// packages/coven/src/aeolian/config.mjs
// Coven 配置里的 aeolian 段：标签、轮询间隔、代理和角色、各种上限。缺的字段用默认值补上，形状不对直接报错。
// 适配层的 aeolian 段（项目的提示片段、清洗、关闭护栏）也在这里核对。

export const LABEL_KEYS = ['go', 'review', 'working', 'waiting', 'blocked', 'done'];

const DEFAULT_LABELS = {
    go: { name: 'aeolian: go', color: '0e8a16', description: '维护者请 Aeolian 处理这个 issue（只认维护者加的）' },
    review: { name: 'aeolian: review', color: '0e8a16', description: '维护者请 Aeolian 评审、修复并合并这个 PR（只认维护者加的）' },
    // 状态标签按 Coven 的乐谱术语起名（键仍是 working、waiting……，代码只认键）
    working: { name: 'aeolian: con moto', color: 'c2e0c6', description: 'Con moto（进行中）：Aeolian 正在处理' },
    waiting: { name: 'aeolian: fermata', color: 'fbca04', description: 'Fermata（延长记号）：Aeolian 停下来等维护者决定' },
    blocked: { name: 'aeolian: caesura', color: 'd93f0b', description: 'Caesura（中断）：Aeolian 出错停下，重试用完' },
    done: { name: 'aeolian: fine', color: 'ededed', description: 'Fine（曲终）：Aeolian 处理完了这一次触发' },
};

const DEFAULTS = {
    pollSeconds: 300,
    maxAttempts: 2,
    maxIntakeRounds: 3,
    answerCloseConfidence: 0.8,
    autoMergeMaxRisk: 'R2',
    implement: false,
    readCommands: [],
    denyCommands: [],
    allowFetch: false,
    linkPrefixes: [],
    closeLabels: {},
    needsInfoLabels: [],
    workspace: '../coven-worktrees/aeolian',
};

/**
 * 补默认值、核对形状。
 * @param {any} config 整份 Coven 配置
 * @returns {any} aeolian 段（补全后的）
 */
export function aeolianConfigOf(config) {
    const raw = config.aeolian;
    if (!raw || typeof raw !== 'object') throw new Error('Coven 配置里没有 aeolian 段：Aeolian 不知道用哪些代理和标签');
    const labels = Object.fromEntries(LABEL_KEYS.map(key => [key, { ...DEFAULT_LABELS[key], ...(typeof raw.labels?.[key] === 'string' ? { name: raw.labels[key] } : raw.labels?.[key] ?? {}) }]));
    const merged = { ...DEFAULTS, ...raw, labels };
    const problems = [...agentProblems(merged.agents)];
    if (!merged.agents || Object.keys(merged.agents).length === 0) problems.push('aeolian.agents 至少登记一个代理');
    for (const role of ['intake']) {
        const entry = merged.roles?.[role];
        if (!entry?.agent) problems.push(`aeolian.roles.${role}.agent 要写用哪个代理`);
        else if (!merged.agents?.[entry.agent]) problems.push(`aeolian.roles.${role}.agent 的 ${entry.agent} 没有登记在 aeolian.agents 里`);
    }
    for (const [role, entry] of Object.entries(merged.roles ?? {})) {
        if (entry?.access !== undefined && !ACCESSES.includes(entry.access)) problems.push(`aeolian.roles.${role}.access 只能是 ${ACCESSES.join('、')}`);
    }
    if (!RISKS.includes(merged.autoMergeMaxRisk)) problems.push(`aeolian.autoMergeMaxRisk 只能是 ${RISKS.join('、')}`);
    for (const key of ['pollSeconds', 'maxAttempts', 'maxIntakeRounds']) {
        if (!Number.isInteger(merged[key]) || merged[key] < 1) problems.push(`aeolian.${key} 要是正整数`);
    }
    if (!(merged.answerCloseConfidence > 0 && merged.answerCloseConfidence <= 1)) problems.push('aeolian.answerCloseConfidence 要在 0 到 1 之间');
    for (const key of ['readCommands', 'denyCommands']) {
        for (const pattern of merged[key]) {
            try {
                new RegExp(pattern);
            } catch {
                problems.push(`aeolian.${key} 里的 ${pattern} 不是合法的正则`);
            }
        }
    }
    const names = LABEL_KEYS.map(key => labels[key].name);
    if (new Set(names).size !== names.length) problems.push('aeolian.labels 的标签名不能重复');
    if (problems.length > 0) throw new Error(`aeolian 配置不对：\n${problems.map(problem => `- ${problem}`).join('\n')}`);
    return merged;
}

/** 适配层的 aeolian 段：intake 的提示片段必须有，其余可选。 */
export function aeolianAdapterOf(adapter, config) {
    const hooks = adapter.aeolian ?? {};
    const problems = [];
    if (typeof hooks.prompts?.intake !== 'function') problems.push('aeolian.prompts.intake 要是函数（返回 intake 提示里的项目片段）');
    else {
        const fragment = hooks.prompts.intake({ config });
        const missing = INTAKE_FIELDS.filter(field => typeof fragment?.[field] !== 'string');
        if (missing.length > 0) problems.push(`aeolian.prompts.intake 返回的片段缺字段（要是字符串）：${missing.join('、')}`);
    }
    for (const hook of ['prepare', 'scrub', 'triageFacts', 'canClose']) {
        if (hooks[hook] !== undefined && typeof hooks[hook] !== 'function') problems.push(`aeolian.${hook} 要是函数`);
    }
    if (problems.length > 0) throw new Error(`适配层 ${adapter.id} 的 aeolian 段不合格：\n${problems.map(problem => `- ${problem}`).join('\n')}`);
    return {
        prompts: hooks.prompts,
        prepare: hooks.prepare ?? (text => String(text ?? '')),
        scrub: hooks.scrub ?? (text => String(text ?? '')),
        triageFacts: hooks.triageFacts ?? (() => null),
        canClose: hooks.canClose ?? (() => ({ allowed: true, blockedBy: [] })),
    };
}
