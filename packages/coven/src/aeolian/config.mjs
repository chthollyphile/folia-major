import { RISKS } from '../risk.mjs';
import { ACCESSES, agentProblems } from './agents/index.mjs';
import { ROLE_FIELDS } from './implement.mjs';
// packages/coven/src/aeolian/config.mjs
// Coven 配置里的 aeolian 段：标签、轮询间隔、代理和角色、各种上限。缺的字段用默认值补上，形状不对直接报错。
// 角色只有两个：worker（判断、写契约、实现、按意见改）和 reviewer（外部 PR 先只读地看、评审、复核）。
// judge 可选：代理来要权限、又不是硬规则能直接定的调用，交给它判断（见 agents/judge.mjs）。
// 适配层的 aeolian 段（项目的提示片段、清洗、关闭护栏）也在这里核对。

export const LABEL_KEYS = ['go', 'review', 'working', 'waiting', 'blocked', 'done'];
export const ROLES = ['worker', 'reviewer'];
const LEGACY_ROLES = ['intake', 'planner', 'generator', 'evaluator', 'screen'];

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
    review: false,
    maxBuildRounds: 3,
    mergeMethod: 'merge',
    // 不算进 CI 的检查（正则，不分大小写），比如额度被封、总是失败的第三方部署检查
    ignoreChecks: [],
    // 必须出现并成功的检查（正则），比如分支保护要求的那些；空表示已经出现的检查全绿就算
    requiredChecks: [],
    // 项目自己的、会在类型检查或验收时自动执行的路径（正则），加在 unsafePaths 后面
    extraUnsafePaths: [],
    // 外部 PR 改了这些路径就不在本机跑（装依赖、构建、跑测试时会自动执行的东西），正则
    unsafePaths: [
        '(^|/)package\\.json$', '(^|/)package-lock\\.json$', '(^|/)npm-shrinkwrap\\.json$', '(^|/)yarn\\.lock$', '(^|/)pnpm-lock\\.yaml$', '(^|/)\\.npmrc$', '(^|/)\\.yarnrc',
        '^\\.github/', '^\\.husky/', '(^|/)\\.gitattributes$', '(^|/)\\.gitmodules$',
        '(^|/)(vite|vitest|vue|tsup|rollup|webpack|esbuild|babel|postcss|tailwind|eslint|prettier|electron-builder|playwright)\\.config\\.[cm]?[jt]s$',
        '(^|/)tsconfig[^/]*\\.json$', '(^|/)\\.(babelrc|eslintrc)', '(^|/)vitest\\.setup', '(^|/)setupTests\\.', '\\.(node|dll|so|dylib|exe|wasm)$',
        // 提交进仓库的 node_modules 会盖掉装好的依赖（锁文件没变时不重装）；LFS 的配置决定检出时去哪下载
        '(^|/)node_modules/', '(^|/)\\.lfsconfig$',
    ],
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
    // 旧的六个角色合成了两个：配置还写着旧名字的，指出来，不默默忽略
    const legacy = Object.keys(merged.roles ?? {}).filter(role => LEGACY_ROLES.includes(role));
    if (legacy.length > 0) problems.push(`aeolian.roles 里的 ${legacy.join('、')} 已经合并：只写 worker（判断、写契约、实现）和 reviewer（筛查、评审、复核）`);
    for (const role of Object.keys(merged.roles ?? {}).filter(role => !ROLES.includes(role) && !LEGACY_ROLES.includes(role))) problems.push(`aeolian.roles.${role} 不是认识的角色（${ROLES.join('、')}）`);
    // 评审（复核实现、评审 PR）打开时 reviewer 也要配
    const requiredRoles = ['worker', ...(merged.implement || merged.review ? ['reviewer'] : [])];
    for (const role of requiredRoles) {
        const entry = merged.roles?.[role];
        if (!entry?.agent) problems.push(`aeolian.roles.${role}.agent 要写用哪个代理`);
        else if (!merged.agents?.[entry.agent]) problems.push(`aeolian.roles.${role}.agent 的 ${entry.agent} 没有登记在 aeolian.agents 里`);
    }
    for (const [role, entry] of Object.entries(merged.roles ?? {})) {
        if (entry?.access !== undefined && !ACCESSES.includes(entry.access)) problems.push(`aeolian.roles.${role}.access 只能是 ${ACCESSES.join('、')}`);
        if (entry?.readCommands !== undefined && (!Array.isArray(entry.readCommands) || entry.readCommands.some(pattern => typeof pattern !== 'string'))) problems.push(`aeolian.roles.${role}.readCommands 要是正则字符串的数组`);
    }
    if (merged.judge !== undefined && merged.judge !== null) {
        if (!merged.judge.agent) problems.push('aeolian.judge.agent 要写用哪个代理');
        else if (!merged.agents?.[merged.judge.agent]) problems.push(`aeolian.judge.agent 的 ${merged.judge.agent} 没有登记在 aeolian.agents 里`);
    }
    if (!RISKS.includes(merged.autoMergeMaxRisk)) problems.push(`aeolian.autoMergeMaxRisk 只能是 ${RISKS.join('、')}`);
    for (const key of ['pollSeconds', 'maxAttempts', 'maxIntakeRounds', 'maxBuildRounds']) {
        if (!Number.isInteger(merged[key]) || merged[key] < 1) problems.push(`aeolian.${key} 要是正整数`);
    }
    if (!(merged.answerCloseConfidence > 0 && merged.answerCloseConfidence <= 1)) problems.push('aeolian.answerCloseConfidence 要在 0 到 1 之间');
    if (!['merge', 'squash', 'rebase'].includes(merged.mergeMethod)) problems.push('aeolian.mergeMethod 只能是 merge、squash、rebase');
    for (const key of ['implement', 'review']) {
        if (typeof merged[key] !== 'boolean') problems.push(`aeolian.${key} 要是 true 或 false`);
    }
    for (const key of ['readCommands', 'denyCommands', 'ignoreChecks', 'requiredChecks', 'unsafePaths', 'extraUnsafePaths']) {
        if (!Array.isArray(merged[key])) {
            problems.push(`aeolian.${key} 要是正则字符串的数组`);
            continue;
        }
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

/** 适配层的 aeolian 段：worker 的提示片段必须有；实现、评审打开时 reviewer 的也要有。其余可选。 */
export function aeolianAdapterOf(adapter, config) {
    const hooks = adapter.aeolian ?? {};
    const problems = [];
    const aeolian = config.aeolian ?? {};
    const roles = ['worker', ...(aeolian.implement || aeolian.review ? ['reviewer'] : [])];
    for (const role of roles) {
        if (typeof hooks.prompts?.[role] !== 'function') {
            problems.push(`aeolian.prompts.${role} 要是函数（返回 ${role} 提示里的项目片段）`);
            continue;
        }
        const fragment = hooks.prompts[role]({ config });
        const missing = ROLE_FIELDS[role].filter(field => typeof fragment?.[field] !== 'string');
        if (missing.length > 0) problems.push(`aeolian.prompts.${role} 返回的片段缺字段（要是字符串）：${missing.join('、')}`);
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
