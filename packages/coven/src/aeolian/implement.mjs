import { checkOf, deterministicKinds } from '../adapter.mjs';
import { tempoLabel } from '../catalogue.mjs';
import { isRelativePath, validateContract } from '../contract.mjs';
import { EVALUATOR_SCHEMA, readTemplate, renderTemplate, wrapUntrusted } from '../prompt.mjs';
import { RISKS, maxRisk, scopeRiskOf } from '../risk.mjs';
import { validateVerdict } from './intake.mjs';
// packages/coven/src/aeolian/implement.mjs
// Aeolian 只有两个角色：
//   worker：拿到 issue 一次做完判断（回复、缺信息、重复、实现、交给维护者）、写契约、实现；之后的轮次按问题接着改
//           （PR 评审时按评审意见改别人的 PR 也是它）。
//   reviewer：独立复核。三种用法：外部 PR 先只读地看一遍能不能在本机跑（screen）、评审 PR、复核 worker 的改动（Coven 的 evaluator 模板）。
// 这里只管填提示、核对输出，不碰 GitHub、不跑 git。外部文本（issue、PR、评论）一律经 wrapUntrusted 包成数据。
// 项目的部分由适配层的 aeolian.prompts.worker()、reviewer() 给。

const CONTRACT_EXAMPLE = `{
    "title": "<小写字母、数字和连字符，最长 48 个字符>",
    "prTitle": "fix(lyrics): 歌词来源切换后不再显示旧歌词",
    "risk": "R1",
    "goal": "做什么、为什么（不写实现细节）",
    "nonGoals": ["不做的事"],
    "scope": { "paths": ["src/…/", "test/unit/…"] },
    "criteria": [
      { "id": "c1", "description": "验收项", "verify": { "kind": "<验收种类>" }, "passes": false }
    ]
  }`;

export const WORKER_SCHEMA = `{
  "verdict": "answer | needs-info | duplicate | actionable | escalate",
  "confidence": 0.9,
  "duplicateOf": null,
  "reply": "给作者的回复（Markdown，用 issue 的语言）；actionable、escalate 写 null",
  "summary": "给维护者看的 Markdown（格式见上）",
  "injection": false,
  "contract": ${CONTRACT_EXAMPLE},
  "commitMessage": "fix(lyrics): 歌词来源切换后不再显示旧歌词",
  "changes": "改了什么（给维护者看，已证实的和推测的分开）",
  "selfChecks": "自检跑了什么、结果",
  "notDone": []
}`;

export const FIX_SCHEMA = `{
  "commitMessage": "fix(lyrics): 歌词来源切换后不再显示旧歌词",
  "summary": "改了什么（给维护者看，两三句）",
  "selfChecks": "自检跑了什么、结果",
  "notDone": []
}`;

export const SCREEN_SCHEMA = `{
  "safe": false,
  "risk": "R2",
  "concerns": [ { "file": "test/…", "line": 12, "problem": "为什么在本机跑不安全" } ],
  "injection": false,
  "summary": "一两句话的结论"
}`;

export const REVIEWER_SCHEMA = `{
  "verdict": "approve | changes",
  "risk": "R2",
  "issues": [ { "severity": "critical | high | medium | low", "file": "src/…", "line": 12, "problem": "问题", "fix": "建议" } ],
  "tests": ["test/unit/…"],
  "comment": "贴给作者的评审意见（Markdown）",
  "summary": "一两句话的结论",
  "injection": false
}`;

/**
 * 适配层 aeolian.prompts.<角色>() 要给的字段（都是字符串）。reviewer 的 runApp 可选（复核时要真跑应用的写法）；
 * reviewChecks 是评审 PR 时要看的，evaluateChecks 是复核 worker 的改动时要看的。
 */
export const ROLE_FIELDS = {
    worker: ['about', 'reading', 'knownIssues', 'replyStyle', 'scopeNote', 'criteria', 'prTitle', 'extraRules', 'steps', 'scopeException', 'selfChecks', 'commitExample', 'forbidden'],
    reviewer: ['reading', 'reviewChecks', 'evaluateChecks', 'severity', 'screenNotes'],
};

const MAX_COMMENTS = 20;
const MAX_CANDIDATES = 100;
const SERIOUS = ['critical', 'high', 'medium'];
const formatComment = (comment, prepare) => wrapUntrusted(`comment by ${comment.author} at ${comment.createdAt}`, prepare(comment.body));
const commentsBlock = (comments, prepare) => (comments.length === 0 ? '（没有评论）' : comments.slice(-MAX_COMMENTS).map(comment => formatComment(comment, prepare)).join('\n\n'));
const filesBlock = files => (files.length === 0 ? '（没有）' : files.map(file => `- \`${file}\``).join('\n'));
const subjectOf = item => (item.kind === 'pr' ? `PR #${item.number} 的评审意见` : `issue #${item.number}`);

/** 给 worker、reviewer、维护者看的契约。 */
export function renderAeolianContract(contract) {
    const cell = text => String(text).replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
    const verifyLabel = ({ kind, target }) => `${kind}${target ? ` \`${[].concat(target).join(' ')}\`` : ''}`;
    return [
        `**${contract.title}** · ${tempoLabel(contract.risk)}`,
        '',
        `**目标**：${contract.goal}`,
        '',
        `**不做**：${contract.nonGoals.length > 0 ? contract.nonGoals.join('；') : '无'}`,
        '',
        `**能动的路径**：${contract.scope.paths.map(entry => `\`${entry}\``).join('、')}`,
        '',
        '| 项 | 内容 | 验证 |',
        '| --- | --- | --- |',
        ...contract.criteria.map(criterion => `| ${criterion.id} | ${cell(criterion.description)} | ${cell(verifyLabel(criterion.verify))} |`),
    ].join('\n');
}

/** 契约里要维护者实测的项（适配层 checks 里 manual 的）：代理不做、evaluator 不判，开 PR 后交给维护者，PR 不自动合并。 */
export const manualCriteria = (contract, checks) => (contract?.criteria ?? []).filter(criterion => checkOf(checks, criterion.verify?.kind)?.manual === true);

const MAX_RELATED = 5;
const RELATED_BODY = 2000;

/**
 * issue 正文和讨论里提到的别的 issue 编号（最多 MAX_RELATED 个）。worker 第一轮拿到它们的内容自己核对：
 * 代理不做 GitHub 操作，读不到别的 issue。
 */
export function relatedIssueNumbers(texts, self) {
    const numbers = [];
    for (const text of texts) {
        for (const match of String(text ?? '').matchAll(/(?<![\w/&])#(\d{1,6})\b/g)) {
            const number = Number(match[1]);
            if (number !== self && !numbers.includes(number)) numbers.push(number);
        }
    }
    return numbers.slice(0, MAX_RELATED);
}

const relatedBlock = (related, prepare) => (related.length === 0 ? '（没有）' : related
    .map(entry => wrapUntrusted(`issue #${entry.number} by ${entry.author}${entry.state ? ` (${entry.state})` : ''}`, `标题：${entry.title}\n\n${prepare(String(entry.body ?? '')).slice(0, RELATED_BODY)}`))
    .join('\n\n'));

// ---- worker：第一轮（判断 + 契约 + 实现） ----

/**
 * worker 第一轮的提示。implement 为 false 时只判断、写契约，不改代码（工作区也不装依赖）。
 * @param {{ issue: any, comments: any[], candidates: Array<{ number: number, title: string }>, triage: string|null, related?: any[],
 *   workspace: string, branch: string, baseBranch: string, implement: boolean, maxRounds: number, project: Record<string, string>,
 *   prepare?: (text: string) => string }} input
 */
export function workerPrompt({ issue, comments, candidates, triage, related = [], workspace, branch, baseBranch, implement, maxRounds, project, prepare = text => text }) {
    const others = candidates.filter(entry => entry.number !== issue.number).slice(0, MAX_CANDIDATES);
    return renderTemplate(readTemplate('aeolian-worker'), {
        workspace, branch, baseBranch, number: String(issue.number), maxRounds: String(maxRounds), project, schema: WORKER_SCHEMA,
        depsNote: implement ? '，依赖已经装好' : '',
        implementRule: implement
            ? '并在第三步实现它。契约的 `risk` 到了 R4（项目规则、CI、依赖、检查规则本身）时只写契约、不改代码，等维护者。'
            : '但这一次只判断、写契约，不实现：不改代码，`commitMessage`、`changes` 写 null。',
        issue: wrapUntrusted(`issue #${issue.number} by ${issue.author}`, `标题：${issue.title}\n标签：${(issue.labels ?? []).join('、') || '无'}\n\n${prepare(issue.body)}`),
        comments: commentsBlock(comments, prepare),
        // 分类机器人的结论里有它的模型根据正文写的摘要，一样当外部数据
        triage: triage ? wrapUntrusted('triage bot', triage) : '（没有）',
        related: relatedBlock(related, prepare),
        candidates: others.length === 0 ? '（没有）' : wrapUntrusted('open issue titles', others.map(entry => `#${entry.number} ${entry.title}`).join('\n')),
    });
}

/**
 * worker 第一轮的输出。不是 actionable 时只有结论；actionable 时还有契约（risk 取模型的和路径规则算出的下限里高的），
 * 要实现时（implement 打开、风险不到 R4）还要有提交信息和说明。不合格抛错（D851）。
 * @param {any} json
 * @param {{ number: number, candidates: number[], checks: Record<string, any>, riskRules: any, filesUnder?: (dir: string) => string[], implement: boolean }} options
 * @returns {{ verdict: any, contract: any|null, risk: string|null, build: { commitMessage: string, summary: string, notDone: string[] }|null }}
 */
export function validateWork(json, { number, candidates, checks, riskRules, filesUnder = () => [], implement }) {
    const contractRisk = RISKS.includes(json?.contract?.risk) ? json.contract.risk : null;
    const verdict = validateVerdict({ ...json, risk: contractRisk }, { number, candidates });
    if (verdict.verdict !== 'actionable') return { verdict, contract: null, risk: null, build: null };
    if (!json.contract || typeof json.contract !== 'object') throw new Error('worker 的输出不合格（D851）：actionable 要写 contract');
    const plan = validatePlan(json.contract, { checks, riskRules, filesUnder });
    const building = implement && plan.risk !== 'R4';
    const build = building ? validateBuild({ commitMessage: json.commitMessage, summary: json.changes, notDone: json.notDone }, plan.contract) : null;
    return { verdict: { ...verdict, risk: plan.risk }, contract: plan.contract, risk: plan.risk, build };
}

/**
 * 契约的形状：返回 { contract, risk }，risk 取模型的和路径规则算出的下限里高的。不合格抛错（D851）。
 * @param {any} json
 * @param {{ checks: Record<string, any>, riskRules: any, filesUnder?: (dir: string) => string[] }} options
 */
export function validatePlan(json, { checks, riskRules, filesUnder = () => [] }) {
    const contract = {
        title: json?.title, risk: json?.risk, action: 'issue-to-pr', goal: json?.goal, nonGoals: json?.nonGoals, scope: json?.scope,
        criteria: Array.isArray(json?.criteria) ? json.criteria.map(criterion => ({ ...criterion, passes: false })) : json?.criteria,
    };
    // 风险往下写了不算错，按路径规则抬上去（validateContract 的 D807 只在批准时拦，这里直接取高的）
    const floor = Array.isArray(contract.scope?.paths) ? scopeRiskOf(contract.scope.paths.filter(isRelativePath), riskRules, filesUnder).risk : null;
    if (floor && RISKS.includes(contract.risk)) contract.risk = maxRisk(contract.risk, floor);
    const problems = validateContract(contract, { checks, riskRules, filesUnder, standalone: true }).map(problem => problem.message);
    if (typeof json?.prTitle !== 'string' || !json.prTitle.trim() || json.prTitle.length > 100) problems.push('prTitle 要是一行不超过 100 个字符的标题');
    if (problems.length > 0) throw new Error(`worker 的契约不合格（D851）：${problems.join('；')}`);
    return { contract: { ...contract, prTitle: json.prTitle.trim() }, risk: contract.risk };
}

// ---- worker：之后的轮次（按 reviewer、CI 的问题接着改） ----

const manualNote = (contract, checks) => {
    const ids = manualCriteria(contract, checks).map(criterion => criterion.id);
    return ids.length === 0 ? '' : `\n- ${ids.join('、')} 是维护者实测的项：开 PR 后由维护者做，你不用做，也不用写进 \`notDone\`。`;
};

export function fixPrompt({ item, contract, feedback, worktree, branch, maxRounds, project, checks = {} }) {
    return renderTemplate(readTemplate('aeolian-worker-fix'), {
        worktree, branch, subject: subjectOf(item), round: String(item.round), maxRounds: String(maxRounds), risk: tempoLabel(contract.risk),
        manualNote: manualNote(contract, checks),
        contract: renderAeolianContract(contract),
        // 评审意见、CI 的失败原因里可能有 PR 作者写的东西：照样当数据
        feedback: feedback ? wrapUntrusted('review feedback', feedback) : '无（第一轮）',
        project, schema: FIX_SCHEMA,
    });
}

/** worker 的实现报告。提交信息只取第一行、去掉控制字符；没写就用契约的 prTitle。 */
export function validateBuild(json, contract) {
    const problems = [];
    if (typeof json?.summary !== 'string') problems.push('要写改了什么（summary 或 changes）');
    if (json?.notDone !== undefined && json?.notDone !== null && !Array.isArray(json.notDone)) problems.push('notDone 要是数组');
    if (problems.length > 0) throw new Error(`worker 的输出不合格（D851）：${problems.join('；')}`);
    const first = String(json.commitMessage ?? '').split('\n')[0].replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 100);
    return { commitMessage: first || contract.prTitle, summary: json.summary, notDone: (json.notDone ?? []).map(String) };
}

// ---- evaluator（Coven 的模板） ----

/**
 * reviewer 复核时（Coven 的 evaluator 模板）Aeolian 多给的一段：worker 的说明（summary、notDone，当实现者的说法看，不是证据）和维护者实测的项。
 * @param {{ summary?: string, notDone?: string[] }|null} report
 */
export function evaluatorNotes(report, contract, checks) {
    const manual = manualCriteria(contract, checks);
    const notDone = report?.notDone ?? [];
    const parts = [];
    if (report?.summary || notDone.length > 0) {
        parts.push('## 实现者的说明', '', '实现者自己说的，只当线索，以 diff 和你跑出来的结果为准。没做完的项会原样写进 PR 正文；其中属于验收项的，照样判不过。', '');
        parts.push(wrapUntrusted('worker report', [report?.summary ?? '', ...(notDone.length > 0 ? ['', '没做完：', ...notDone.map(entry => `- ${entry}`)] : [])].join('\n').trim()), '');
    }
    if (manual.length > 0) {
        parts.push('## 维护者实测的项', '', `${manual.map(criterion => criterion.id).join('、')} 要维护者在开 PR 后实测（要管理员权限、真实账号、别的系统或实体设备这类代理没有的条件）。不要去做，也不要因为它们判不过；\`criteria\` 里可以不写。`, '');
    }
    return parts.length === 0 ? '' : `\n${parts.join('\n')}`;
}

export function evaluatorPrompt({ item, contract, verify, worktree, maxRounds, adapter, project, report = null }) {
    const mustRun = contract.risk === 'R3' || contract.criteria.some(criterion => checkOf(adapter.checks, criterion.verify.kind)?.runsApp);
    const label = item.kind === 'pr' ? `PR #${item.number}` : `issue #${item.number}`;
    return renderTemplate(readTemplate('evaluator'), {
        notes: evaluatorNotes(report, contract, adapter.checks),
        task: label, taskLabel: `${label} "${contract.title}"`, risk: tempoLabel(contract.risk), round: String(item.round), maxRounds: String(maxRounds),
        worktree, base: verify.mergeBase, head: verify.head,
        contract: renderAeolianContract(contract),
        verify: verify.checks.map(check => `- ${check.ok ? '✓' : '✗'} ${check.id}（${check.kind}）：${check.summary}`).join('\n'),
        deterministicKinds: deterministicKinds(adapter).join('、'),
        runRequirement: mustRun ? (project.runApp ?? '必须真跑应用，写清做了什么、看到了什么；没跑成就判不过。') : '契约里没有这一项，R2 及以下可以不跑应用。',
        schema: EVALUATOR_SCHEMA,
        project,
    });
}

/**
 * evaluator 的结论：确定性验收项以 verify 为准，verify 没过的不能判过。
 * @returns {{ pass: boolean, escalate: boolean, feedback: string, summary: string }}
 */
export function judgeEvaluation(json, { contract, verify, checks, head }) {
    if (!['pass', 'fail', 'escalate'].includes(json?.verdict)) throw new Error('evaluator 的输出不合格（D851）：verdict 只能是 pass、fail、escalate');
    if (json.head && json.head !== head) return { pass: false, escalate: false, feedback: '评审的不是当前提交，重新来一轮', summary: '' };
    const failing = [];
    for (const criterion of contract.criteria) {
        const judged = json.criteria?.[criterion.id];
        const check = checkOf(checks, criterion.verify.kind);
        // 维护者实测的项不归 evaluator 判（开 PR 后由维护者做，PR 不自动合并）
        if (check?.manual) continue;
        const deterministic = check?.deterministic;
        const passes = deterministic ? verify.criteria?.[criterion.id] === true && judged?.passes !== false : judged?.passes === true;
        if (!passes) failing.push(`${criterion.id} ${criterion.description}${judged?.evidence ? `：${judged.evidence}` : ''}`);
    }
    const issues = (json.issues ?? []).filter(issue => SERIOUS.includes(issue?.severity));
    const feedback = [
        ...failing.map(entry => `- 验收项没过：${entry}`),
        ...issues.map(issue => `- [${issue.severity}] ${issue.file ?? ''}${issue.line ? `:${issue.line}` : ''} ${issue.problem}${issue.fix ? `（建议：${issue.fix}）` : ''}`),
        ...verify.checks.filter(check => !check.ok && !(check.id in (verify.criteria ?? {}))).map(check => `- ${check.id}（${check.kind}）：${check.summary}`),
    ].join('\n');
    const pass = json.verdict === 'pass' && verify.ok && failing.length === 0 && issues.length === 0;
    return { pass, escalate: json.verdict === 'escalate', feedback, summary: String(json.summary ?? '') };
}

// ---- screen（外部 PR 先静态读） ----

/**
 * 确定性的一关：改了装依赖、构建、跑测试时会自动执行的文件，不交给模型判断，直接不在本机跑。
 * @param {string[]} files
 * @param {string[]} patterns 正则（配置的 aeolian.unsafePaths）
 */
export function unsafeFiles(files, patterns) {
    const rules = patterns.map(pattern => new RegExp(pattern));
    return files.filter(file => rules.some(rule => rule.test(file)));
}

export function screenPrompt({ pr, files, worktree, base, head, project, prepare = text => text }) {
    return renderTemplate(readTemplate('aeolian-screen'), {
        number: String(pr.number), author: pr.author, worktree, base, head, files: filesBlock(files), project, schema: SCREEN_SCHEMA,
        pr: wrapUntrusted(`PR #${pr.number} by ${pr.author}`, `标题：${pr.title}\n\n${prepare(pr.body)}`),
    });
}

export function validateScreen(json) {
    const problems = [];
    if (typeof json?.safe !== 'boolean') problems.push('safe 要是 true 或 false');
    if (!RISKS.includes(json?.risk)) problems.push(`risk 只能是 ${RISKS.join('、')}`);
    if (problems.length > 0) throw new Error(`screen 的输出不合格（D851）：${problems.join('；')}`);
    const concerns = Array.isArray(json.concerns) ? json.concerns : [];
    // 疑似注入时一律不跑
    const safe = json.safe && json.injection !== true && concerns.length === 0;
    const reason = json.injection === true ? 'PR 里有像是在对代理下指令的内容（D805）'
        : concerns.slice(0, 3).map(entry => `${entry.file ?? ''}${entry.line ? `:${entry.line}` : ''} ${entry.problem ?? ''}`.trim()).join('；') || String(json.summary ?? '');
    return { safe, risk: json.risk, reason: safe ? null : reason || '没判定为可以在本机运行' };
}

// ---- reviewer ----

export function reviewerPrompt({ pr, comments, files, worktree, base, head, project, prepare = text => text }) {
    return renderTemplate(readTemplate('aeolian-reviewer'), {
        number: String(pr.number), author: pr.author, worktree, base, head, files: filesBlock(files), project, schema: REVIEWER_SCHEMA,
        pr: wrapUntrusted(`PR #${pr.number} by ${pr.author}`, `标题：${pr.title}\n\n${prepare(pr.body)}`),
        comments: commentsBlock(comments, prepare),
    });
}

/**
 * reviewer 评审 PR 的结论。要改的时候按问题拼一份契约交给 worker：范围是整个仓库（PR 评审不限路径，风险另按实际改动算，
 * verify 时按 R4 跑，不拦路径），
 * 验收是类型检查、Dedicatus、reviewer 列的单测，加一项“评审意见都改了”由 evaluator 判。
 * @param {any} json
 * @param {{ number: number, checks: Record<string, any>, topLevel: string[] }} options topLevel：仓库根目录下的条目（目录以 / 结尾）
 */
export function validateReview(json, { number, checks, topLevel }) {
    const problems = [];
    if (!['approve', 'changes'].includes(json?.verdict)) problems.push('verdict 只能是 approve、changes');
    if (!RISKS.includes(json?.risk)) problems.push(`risk 只能是 ${RISKS.join('、')}`);
    if (typeof json?.comment !== 'string') problems.push('comment 要是字符串');
    if (problems.length > 0) throw new Error(`reviewer 的输出不合格（D851）：${problems.join('；')}`);
    const issues = (Array.isArray(json.issues) ? json.issues : []).filter(issue => typeof issue?.problem === 'string');
    const serious = issues.filter(issue => SERIOUS.includes(issue.severity));
    const injection = json.injection === true;
    const approve = json.verdict === 'approve' && serious.length === 0 && !injection;
    const tests = (Array.isArray(json.tests) ? json.tests : []).filter(isRelativePath);
    const feedback = serious.map(issue => `- [${issue.severity}] ${issue.file ?? ''}${issue.line ? `:${issue.line}` : ''} ${issue.problem}${issue.fix ? `（建议：${issue.fix}）` : ''}`).join('\n');
    const has = kind => Boolean(checkOf(checks, kind));
    const criteria = [
        { id: 'c1', description: '评审意见里 medium 及以上的问题都改了，没有带进新问题', verify: { kind: has('review') ? 'review' : Object.keys(checks).find(kind => !checks[kind].deterministic) } },
        ...(has('typecheck') ? [{ id: 'c2', description: '类型检查通过', verify: { kind: 'typecheck' } }] : []),
        ...(has('dedicatus') ? [{ id: 'c3', description: '没有新的架构检查 error', verify: { kind: 'dedicatus' } }] : []),
        ...(has('unit') && tests.length > 0 ? [{ id: 'c4', description: '相关单测通过', verify: { kind: 'unit', target: tests } }] : []),
    ].filter(criterion => criterion.verify.kind).map(criterion => ({ ...criterion, passes: false }));
    const contract = {
        title: `pr-${number}-review`, prTitle: `PR #${number} 的评审修复`, risk: json.risk, action: 'fix',
        goal: `按评审意见修 PR #${number}：\n${feedback}`, nonGoals: ['评审意见以外的改动'],
        scope: { paths: topLevel }, criteria,
    };
    return { approve, injection, risk: json.risk, feedback, contract, comment: json.comment, summary: String(json.summary ?? ''), issues };
}
