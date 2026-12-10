// packages/coven/src/aeolian/reply.mjs
// Aeolian 发到 GitHub 上的文字。回复正文是模型根据不可信的 issue 写的，又是用维护者本人的账号发出去，
// 发之前在这里清洗：去掉 HTML 和隐藏注释（不能伪造认领、triage 的标记）、@提及（不替别人叫人）、
// 白名单以外的链接（不贴钓鱼链接）和图片；#编号只留给这次给过的候选。首行总是固定的抬头，
// 所以模型的文字不会被当成 `coven:` 认领或 `/triage`、`/aeolian` 这类命令（它们都只看首行）。

const MARKER_PREFIX = '<!-- aeolian:v1 ';
const MARKER = /<!-- aeolian:v1 (\{[\s\S]*?\}) -->/;
const MAX_REPLY_CHARS = 6000;

/** 评论里给脚本读的隐藏标记。JSON 里的 `>` 转义掉，免得提前结束注释。 */
export const renderMarker = data => `${MARKER_PREFIX}${JSON.stringify(data).replace(/>/g, '\\u003e')} -->`;

export function parseMarker(body) {
    const match = MARKER.exec(String(body ?? ''));
    if (!match) return null;
    try {
        return JSON.parse(match[1]);
    } catch {
        return null;
    }
}

/** 链接留不留：前缀在白名单里；指向 issue、PR、讨论的，编号还得在这次允许引用的里面（不然等于绕过 #编号 的限制）。 */
function allowedUrl(url, prefixes, allowedRefs = []) {
    if (!prefixes.some(prefix => url === prefix || url.startsWith(prefix.endsWith('/') ? prefix : `${prefix}/`) || url.startsWith(`${prefix}#`) || url.startsWith(`${prefix}?`))) return false;
    const ref = /\/(?:issues|pull|discussions)\/(\d+)/.exec(url);
    return !ref || allowedRefs.includes(Number(ref[1]));
}

/**
 * 清洗模型写的回复。
 * @param {string} text
 * @param {{ linkPrefixes?: string[], allowedRefs?: number[], scrub?: (text: string) => string, maxChars?: number }} options
 */
export function sanitizeReply(text, { linkPrefixes = [], allowedRefs = [], scrub = value => value, maxChars = MAX_REPLY_CHARS } = {}) {
    let out = scrub(String(text ?? ''))
        .replace(/\r\n/g, '\n')
        .replace(/<!--[\s\S]*?(?:-->|$)/g, '')
        .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
        .replace(/<[^>\n]*>/g, '');
    // HTML 实体（&#64; 就是 @）原样显示，不让它在渲染时变成别的字符
    out = out.replace(/&(?=#|[a-z][a-z0-9]*;)/gi, '&amp;');
    // 引用式链接的定义（[1]: //example.com）：不在白名单的整行去掉
    out = out.replace(/^ {0,3}\[[^\]\n]+\]:[ \t]*(\S+).*$/gm, (whole, url) => (allowedUrl(url.replace(/^<|>$/g, ''), linkPrefixes, allowedRefs) ? whole : ''));
    // Markdown 链接：白名单里的留着，别的只留文字
    out = out.replace(/\[([^\]]*)\]\(([^)\s]*)[^)]*\)/g, (whole, label, url) => (allowedUrl(url, linkPrefixes, allowedRefs) ? whole : `${label}（链接已移除）`));
    // 裸链接
    out = out.replace(/\b(?:https?|ftp|file|javascript|data):\/*[^\s)\]>]*/gi, url => (allowedUrl(url, linkPrefixes, allowedRefs) ? url : '[链接已移除]'));
    out = out.replace(/\bwww\.[^\s)\]>]+/gi, '[链接已移除]');
    // 省掉协议的链接（//example.com/x）
    out = out.replace(/(?<![\w:/])\/\/[\w-]+(?:\.[\w-]+)+[^\s)\]>]*/g, '[链接已移除]');
    out = out.replace(/@(?=[\w-])/g, '@\u200b');
    // 别的仓库的引用（owner/repo#12）和 GH-12 也会在对方时间线上留痕：一律去掉链接效果
    out = out.replace(/([\w.-]+\/[\w.-]+)#(\d+)/g, '$1#\u200b$2');
    out = out.replace(/\bGH-(\d+)/gi, (whole, number) => `${whole.slice(0, 3)}\u200b${number}`);
    out = out.replace(/(^|[^\w&])#(\d+)\b/g, (whole, before, number) => (allowedRefs.includes(Number(number)) ? whole : `${before}#\u200b${number}`));
    out = out.trim();
    if (out.length > maxChars) out = `${out.slice(0, maxChars - 1)}…`;
    return out;
}

/**
 * 给 issue 作者的回复。
 * @param {{ body: string, owner: string, verdict: string, trigger: { at: string }, round?: number|null, closing: boolean, footer?: string }} input
 */
export function renderReply({ body, owner, verdict, trigger, round = null, closing, footer }) {
    const head = closing
        ? `**Aeolian 自动回复**（维护者 ${owner} 请求处理）：这个 issue 会先关闭；判断有误请直接回复，维护者会复核。`
        : `**Aeolian 自动回复**（维护者 ${owner} 请求处理）：判断有误请直接回复，维护者会复核。`;
    return [head, '', body, ...(footer ? ['', `<sub>${footer}</sub>`] : []), renderMarker({ kind: 'reply', verdict, trigger: trigger.at, round })].join('\n');
}

/**
 * 停下等维护者时留的说明：首行一句原因，下面是模型给维护者的总结（Markdown 原样排，保留分段和列表），最后是怎么重来。
 * @param {{ owner: string, code: string, reason: string, summary?: string|null, trigger: { at: string }, label: string }} input
 */
export function renderNote({ owner, code, reason, summary = null, trigger, label }) {
    return [
        `**Aeolian 停下来等维护者**：${reason}（${code}）`,
        ...(summary ? ['', summary] : []),
        '',
        `<sub>维护者 ${owner}：处理完后撤掉再加上 \`${label}\`，Aeolian 会从头再来一次。</sub>`,
        renderMarker({ kind: 'note', code, trigger: trigger.at }),
    ].join('\n');
}
