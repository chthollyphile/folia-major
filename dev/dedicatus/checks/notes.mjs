// dev/dedicatus/checks/notes.mjs
// D506：`@note` 注释被删除、改写或翻译。AGENTS.md 规定没有明确指令不能动 `@note`，这里拿 diff 机器核对。
// 保护的是整条注释：`@note` 那一行，加上紧跟着的注释续行（多行说明、水印下面配套的那行）。
// 字符串和文档里提到这个词不算。只是挪了位置（同一行原样出现在新增的行里，哪个文件都算，按出现次数配对）不报。
// 得到明确指令的改动登记在 `dev/dedicatus/noteApprovals.json`：只认这次 diff 新加的条目（和基点上的表比），
// 一条只放行它点名的那个文件；合进 main 以后它就成了基点上的旧条目，不再放行以后的改动。

const NOTE_COMMENT = /^\s*(?:\/\/+|\/\*+|\*+|#+)\s*@note\b/;
const COMMENT_LINE = /^\s*(?:\/\/|\/\*|\*|#)/;

/** 一行是不是 `@note` 注释的开头。 */
export const isNoteComment = text => NOTE_COMMENT.test(text);

/**
 * 一个文件里属于 `@note` 注释的行号（从 1 起）：`@note` 那行，以及紧跟着的、不空的注释行。
 * @param {string} text
 * @returns {Set<number>}
 */
export function noteBlockLines(text) {
    const lines = new Set();
    let inBlock = false;
    text.split('\n').forEach((line, index) => {
        if (isNoteComment(line)) inBlock = true;
        else if (!inBlock || !COMMENT_LINE.test(line) || line.trim() === '') inBlock = false;
        if (inBlock) lines.add(index + 1);
    });
    return lines;
}

/**
 * 被删掉、且没有原样出现在新增行里的 `@note` 注释行（含续行）。
 * @param {import('../diff.mjs').FileDiff[]} files parseDiff 的结果
 * @param {(oldPath: string) => string | null} readOld 改动前的文件内容（用来认出续行）；读不到就只认 `@note` 那一行
 * @returns {{ file: string, line: number | null, text: string }[]} file、line 尽量给改动后的位置（注解要落在 PR 的新代码上）
 */
export function findNoteChanges(files, readOld = () => null) {
    const addedCounts = new Map();
    for (const file of files) {
        for (const entry of file.added) {
            const text = entry.text.trim();
            addedCounts.set(text, (addedCounts.get(text) ?? 0) + 1);
        }
    }
    const changes = [];
    for (const file of files) {
        if (file.removed.length === 0) continue;
        const old = file.oldPath ? readOld(file.oldPath) : null;
        const blocks = old === null ? null : noteBlockLines(old);
        for (const entry of file.removed) {
            const protectedLine = isNoteComment(entry.text) || Boolean(blocks?.has(entry.oldLine));
            if (!protectedLine) continue;
            const text = entry.text.trim();
            const left = addedCounts.get(text) ?? 0;
            if (left > 0) {
                addedCounts.set(text, left - 1);
                continue;
            }
            changes.push(file.newPath
                ? { file: file.newPath, line: entry.newLine, text }
                : { file: file.oldPath ?? '', line: null, text });
        }
    }
    return changes;
}

/** 记录 `@note` 改动得到明确指令的登记表（仓库根目录起的路径）。 */
export const NOTE_APPROVALS_FILE = 'dev/dedicatus/noteApprovals.json';

/** 登记表的条目；文本读不出或格式不对时抛错。缺文件（null）当成空表。 */
function parseApprovals(text) {
    if (text === null) return [];
    const data = JSON.parse(text);
    if (!Array.isArray(data?.approvals)) throw new Error('顶层要是 { "approvals": [...] }');
    return data.approvals;
}

const approvalKey = entry => JSON.stringify([entry?.file, entry?.reason, entry?.approvedBy]);

/**
 * 这次 diff 新加的批准：当前登记表里有、基点上的登记表里没有的条目（改过任何字段的旧条目也算新加的）。
 * 每条要写 `file`（改动后的路径，删掉的文件写原路径）、`reason`（改了什么）、`approvedBy`（谁、在哪里给的指令，如 PR 或 issue 链接），缺一项报问题、不放行。
 * @param {string | null} currentText 当前（工作区）的登记表
 * @param {string | null} baseText 基点上的登记表
 * @returns {{ files: Set<string>, problems: string[] }}
 */
export function newNoteApprovals(currentText, baseText) {
    let current;
    let base;
    try {
        current = parseApprovals(currentText);
    } catch (error) {
        return { files: new Set(), problems: [`读不出登记表：${error?.message ?? error}`] };
    }
    try {
        base = parseApprovals(baseText);
    } catch {
        // 基点上的表坏了就分不出哪些是新加的：一条都不放行，免得旧条目全被当成新的
        return { files: new Set(), problems: [] };
    }
    const old = new Set(base.map(approvalKey));
    const files = new Set();
    const problems = [];
    for (const entry of current) {
        if (old.has(approvalKey(entry))) continue;
        const missing = ['file', 'reason', 'approvedBy'].filter(field => typeof entry?.[field] !== 'string' || entry[field].trim() === '');
        if (missing.length > 0) {
            problems.push(`条目缺少 ${missing.join('、')}：${JSON.stringify(entry)}`);
            continue;
        }
        files.add(entry.file.trim());
    }
    return { files, problems };
}

/**
 * D506 的结果。approvals 是 newNoteApprovals 的结果：点名的文件里的改动不报，登记表本身的问题报在登记表上。
 * @param {import('../diff.mjs').FileDiff[]} files
 * @param {(oldPath: string) => string | null} readOld
 * @param {{ files: Set<string>, problems: string[] }} [approvals]
 */
export function checkNotes(files, readOld, approvals = { files: new Set(), problems: [] }) {
    const findings = approvals.problems.map(problem => ({
        code: 'D506',
        file: NOTE_APPROVALS_FILE,
        message: `@note 改动登记表有问题，没有放行：${problem}`,
        key: `D506:${NOTE_APPROVALS_FILE}:${problem}`,
    }));
    // findNoteChanges 给的 file 是改动后的路径，删掉的文件是原路径，和登记表的写法一致
    return [...findings, ...findNoteChanges(files, readOld).filter(entry => !approvals.files.has(entry.file)).map(entry => ({
        code: 'D506',
        file: entry.file,
        ...(entry.line ? { line: entry.line } : {}),
        message: `@note 注释被删除或改写：${entry.text.length > 80 ? `${entry.text.slice(0, 80)}…` : entry.text}`,
        key: `D506:${entry.file}:${entry.text}`,
    }))];
}
