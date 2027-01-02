// packages/coven/src/aeolian/agents/output.mjs
// 从代理的最终回复里取出结构化结果。角色模板要求“只输出一个 JSON”，但不同代理会加说明文字或 ```json 围栏：
// 先认最后一个 ```json 围栏，再从末尾往前找最后一个完整的 {...}。取不出来按 D851 处理，不猜。

/** 从文本末尾往前找最后一个括号配平的 JSON 对象（跳过字符串里的括号）。 */
function lastBalancedObject(text) {
    for (let end = text.lastIndexOf('}'); end >= 0; end = text.lastIndexOf('}', end - 1)) {
        let depth = 0;
        let inString = false;
        for (let index = end; index >= 0; index--) {
            const char = text[index];
            if (inString) {
                // 往回扫时，前面是奇数个反斜杠的引号是转义过的
                if (char === '"') {
                    let slashes = 0;
                    for (let back = index - 1; back >= 0 && text[back] === '\\'; back--) slashes++;
                    if (slashes % 2 === 0) inString = false;
                }
                continue;
            }
            if (char === '"') inString = true;
            else if (char === '}') depth++;
            else if (char === '{') {
                depth--;
                if (depth === 0) {
                    const candidate = text.slice(index, end + 1);
                    try {
                        return JSON.parse(candidate);
                    } catch {
                        break;
                    }
                }
            }
        }
    }
    return undefined;
}

/**
 * 代理回复里的 JSON 对象；没有就抛错。
 * @param {string} text
 * @returns {Record<string, unknown>}
 */
export function extractJson(text) {
    const value = String(text ?? '');
    const fences = [...value.matchAll(/```(?:json)?\s*\n([\s\S]*?)```/g)];
    for (const fence of fences.reverse()) {
        try {
            const parsed = JSON.parse(fence[1]);
            if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed;
        } catch {
            // 围栏里不是 JSON（例如说明里贴的命令），接着找
        }
    }
    const found = lastBalancedObject(value);
    if (found && typeof found === 'object' && !Array.isArray(found)) return found;
    throw new Error(`代理的回复里没有 JSON 对象（D851）：${value.trim().slice(-300) || '（空回复）'}`);
}

/** 拿不到真实用量时按字数估：中英混排大约 3 个字符一个 token。 */
export const approxTokens = (...texts) => Math.ceil(texts.reduce((sum, text) => sum + String(text ?? '').length, 0) / 3);
