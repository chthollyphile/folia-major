import { RISKS } from '../risk.mjs';
import { VERDICTS } from './machine.mjs';
// packages/coven/src/aeolian/intake.mjs
// worker 第一轮给出的结论（回复、缺信息、重复、实现、交给维护者）怎么核对。提示和契约的部分在 implement.mjs。
// 不合格按 D851 处理，不猜。

/**
 * 结论合不合格。合格时返回规整后的结论，否则抛错（D851）。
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
    if (problems.length > 0) throw new Error(`worker 的结论不合格（D851）：${problems.join('；')}`);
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
