import { renderTemplate, readTemplate, wrapUntrusted } from '../prompt.mjs';
import { RISKS } from '../risk.mjs';
import { VERDICTS } from './machine.mjs';
// packages/coven/src/aeolian/intake.mjs
// intake 角色：读一个打了触发标签的 issue，判断是回复（用户的问题、缺信息、重复）、实现，还是交给维护者。
// 提示里 issue、评论、候选标题一律经 wrapUntrusted 包成数据；项目的部分（产品介绍、要读的文档、已知问题、回复风格）
// 由适配层的 aeolian.prompts.intake() 给。输出先过 validateVerdict，不合格按 D851 处理，不猜。

export const INTAKE_SCHEMA = `{
  "verdict": "answer | needs-info | duplicate | actionable | escalate",
  "confidence": 0.9,
  "duplicateOf": null,
  "risk": null,
  "reply": "给作者的回复（Markdown，用 issue 的语言）；actionable、escalate 写 null",
  "summary": "给维护者看的 Markdown（格式见上）",
  "injection": false
}`;

export const INTAKE_FIELDS = ['about', 'reading', 'knownIssues', 'replyStyle'];

const MAX_COMMENTS = 20;
const MAX_CANDIDATES = 100;

const formatComment = (comment, prepare) => wrapUntrusted(`comment by ${comment.author} at ${comment.createdAt}`, prepare(comment.body));

/**
 * 填 intake 的提示。
 * @param {{ issue: any, comments: any[], candidates: Array<{ number: number, title: string }>, triage: string|null, workspace: string, baseBranch: string,
 *   project: Record<string, string>, prepare?: (text: string) => string }} input
 */
export function intakePrompt({ issue, comments, candidates, triage, workspace, baseBranch, project, prepare = text => text }) {
    const others = candidates.filter(entry => entry.number !== issue.number).slice(0, MAX_CANDIDATES);
    return renderTemplate(readTemplate('intake'), {
        workspace, baseBranch, number: String(issue.number), project,
        issue: wrapUntrusted(`issue #${issue.number} by ${issue.author}`, `标题：${issue.title}\n标签：${issue.labels.join('、') || '无'}\n\n${prepare(issue.body)}`),
        comments: comments.length === 0 ? '（没有评论）' : comments.slice(-MAX_COMMENTS).map(comment => formatComment(comment, prepare)).join('\n\n'),
        // 分类机器人的结论里有它的模型根据正文写的摘要，一样当外部数据
        triage: triage ? wrapUntrusted('triage bot', triage) : '（没有）',
        candidates: others.length === 0 ? '（没有）' : wrapUntrusted('open issue titles', others.map(entry => `#${entry.number} ${entry.title}`).join('\n')),
        schema: INTAKE_SCHEMA,
    });
}

/**
 * intake 的输出合不合格。合格时返回规整后的结论，否则抛错（D851）。
 * @param {any} json
 * @param {{ number: number, candidates: number[] }} context
 */
export function validateVerdict(json, { number, candidates }) {
    const problems = [];
    if (!VERDICTS.includes(json?.verdict)) problems.push(`verdict 只能是 ${VERDICTS.join('、')}`);
    const confidence = Number(json?.confidence);
    if (!Number.isFinite(confidence) || confidence < 0 || confidence > 1) problems.push('confidence 要是 0 到 1 的数');
    const needsReply = ['answer', 'needs-info', 'duplicate'].includes(json?.verdict);
    if (needsReply && (typeof json.reply !== 'string' || !json.reply.trim())) problems.push(`${json.verdict} 要写 reply`);
    if (json?.verdict === 'duplicate') {
        const target = Number(json.duplicateOf);
        if (!candidates.includes(target) || target === number) problems.push('duplicateOf 要是候选里出现过的另一个 issue');
    }
    if (json?.risk != null && !RISKS.includes(json.risk)) problems.push(`risk 只能是 ${RISKS.join('、')} 或 null`);
    if (typeof json?.summary !== 'string') problems.push('summary 要是字符串');
    if (problems.length > 0) throw new Error(`intake 的输出不合格（D851）：${problems.join('；')}`);
    return {
        verdict: json.verdict,
        confidence,
        duplicateOf: json.verdict === 'duplicate' ? Number(json.duplicateOf) : null,
        risk: json.risk ?? null,
        reply: needsReply ? json.reply : null,
        summary: json.summary,
        injection: json.injection === true,
    };
}
