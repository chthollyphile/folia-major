import { gh as runGh } from '../common.mjs';
// packages/coven/src/aeolian/tracker.mjs
// Aeolian 读写 GitHub 的唯一入口（借本机 gh 的登录，用维护者本人的账号）。代理不碰这里：它们只返回 JSON，
// 由守护进程把结果交给这里执行。干跑时读照常、写只打日志并返回假的 id。

const ISSUE_JQ = '{number, title, body: (.body // ""), state, locked, author: .user.login, authorType: .user.type, association: .author_association, labels: [.labels[].name], assignees: (.assignees | length), milestone: (.milestone != null), isPullRequest: (.pull_request != null), createdAt: .created_at, updatedAt: .updated_at}';
const COMMENT_JQ = '.[] | {id, author: .user.login, authorType: .user.type, association: .author_association, createdAt: .created_at, updatedAt: .updated_at, body}';
const TIMELINE_JQ = '.[] | select(.event == "labeled" or .event == "unlabeled" or .event == "closed" or .event == "reopened") | {event, actor: {login: (.actor.login // "")}, label: {name: (.label.name // null)}, created_at}';
const WRITE_PERMISSIONS = new Set(['admin', 'maintain', 'write']);

/**
 * @param {{ repo: string, dryRun: boolean, log?: (line: string) => void, gh?: (args: string[]) => string }} options gh 只给测试替换
 */
export function createTracker({ repo, dryRun, log = () => {}, gh = runGh }) {
    const permissions = new Map();
    let dryIds = 0;
    const api = (endpoint, jq, extra = []) => gh(['api', ...extra, endpoint, ...(jq ? ['--jq', jq] : [])]);
    const lines = (endpoint, jq) => api(endpoint, jq, ['--paginate']).split('\n').filter(line => line.trim()).map(line => JSON.parse(line));
    const write = (what, run) => {
        if (dryRun) {
            log(`[干跑] ${what}`);
            return null;
        }
        log(what);
        return run();
    };
    return {
        dryRun,
        /** 当前 gh 登录的账号。 */
        me: () => api('user', '.login').trim(),
        /** 带某个标签、还开着的 issue 和 PR（issues 接口两种都列）。 */
        listLabeled: label => lines(`repos/${repo}/issues?state=open&per_page=100&labels=${encodeURIComponent(label)}`, `.[] | ${ISSUE_JQ}`),
        /** 最近还开着的 issue（给 intake 当重复候选），不含 PR。 */
        recentOpenIssues: (limit = 100) => JSON.parse(api(`repos/${repo}/issues?state=open&per_page=${limit}&sort=created&direction=desc`, `[.[] | select(.pull_request == null) | {number, title}]`)),
        issue: number => JSON.parse(api(`repos/${repo}/issues/${number}`, ISSUE_JQ)),
        comments: number => lines(`repos/${repo}/issues/${number}/comments?per_page=100`, COMMENT_JQ),
        /** 时间线里和标签、开关有关的事件（字段和 REST 原样一致，triage 的 summarizeTimeline 能直接用）。 */
        timeline: number => lines(`repos/${repo}/issues/${number}/timeline?per_page=100`, TIMELINE_JQ),
        /** 有没有写权限（admin、maintain、write）。标签可以由有 triage 权限的人加，那不算维护者。 */
        isMaintainer(login) {
            if (!login) return false;
            if (!permissions.has(login)) {
                let permission = 'none';
                try {
                    permission = api(`repos/${repo}/collaborators/${encodeURIComponent(login)}/permission`, '.permission').trim();
                } catch (error) {
                    // 不是协作者时接口返回 404，记下“不是”；别的错（网络、限流）往上抛，这一轮先不处理，下一轮再查，不能缓存成“不是”
                    if (!/\b404\b|Not Found/i.test(String(error?.message ?? error))) throw error;
                }
                permissions.set(login, WRITE_PERMISSIONS.has(permission));
            }
            return permissions.get(login);
        },
        comment(number, body) {
            const created = write(`评论 #${number}`, () => JSON.parse(api(`repos/${repo}/issues/${number}/comments`, null, ['-X', 'POST', '-f', `body=${body}`])));
            return created ? { id: created.id, url: created.html_url, createdAt: created.created_at } : { id: `dry-${++dryIds}`, url: null, createdAt: null };
        },
        editComment(number, id, body) {
            write(`改评论 #${number}/${id}`, () => api(`repos/${repo}/issues/comments/${id}`, null, ['-X', 'PATCH', '-f', `body=${body}`]));
        },
        addLabels(number, labels) {
            if (labels.length === 0) return;
            write(`#${number} 加标签 ${labels.join('、')}`, () => api(`repos/${repo}/issues/${number}/labels`, null, ['-X', 'POST', ...labels.flatMap(label => ['-f', `labels[]=${label}`])]));
        },
        removeLabel(number, label) {
            write(`#${number} 去掉标签 ${label}`, () => {
                try {
                    api(`repos/${repo}/issues/${number}/labels/${encodeURIComponent(label)}`, null, ['-X', 'DELETE']);
                } catch (error) {
                    // 标签已经不在了（别人刚撤掉）不算错
                    if (!/404|Label does not exist/i.test(String(error?.message))) throw error;
                }
            });
        },
        close(number, reason = 'not_planned') {
            write(`关闭 #${number}（${reason}）`, () => api(`repos/${repo}/issues/${number}`, null, ['-X', 'PATCH', '-f', 'state=closed', '-f', `state_reason=${reason}`]));
        },
        /** 仓库里没有的标签建出来（颜色、说明来自配置）。 */
        ensureLabels(definitions) {
            const existing = new Set(lines(`repos/${repo}/labels?per_page=100`, '.[] | .name | {name: .}').map(entry => entry.name));
            for (const [name, def] of Object.entries(definitions)) {
                if (existing.has(name)) continue;
                write(`建标签 ${name}`, () => api(`repos/${repo}/labels`, null, ['-X', 'POST', '-f', `name=${name}`, '-f', `color=${def.color}`, '-f', `description=${def.description}`]));
            }
        },
    };
}

/**
 * 触发标签最近一次是谁、什么时候加的（标签现在不在就是 null）。
 * @param {Array<{ event: string, actor: { login: string }, label: { name: string|null }, created_at: string }>} timeline
 */
export function triggerOf(timeline, label, currentLabels) {
    if (!currentLabels.includes(label)) return null;
    const added = timeline.filter(event => event.event === 'labeled' && event.label?.name === label).at(-1);
    return added ? { at: added.created_at, by: added.actor?.login ?? '' } : null;
}

/** 某个标签在某个时间之后加过没有（判断别的维护者的 Aeolian 是不是已经处理完这一次触发）。 */
export const labeledAfter = (timeline, label, at) => timeline.some(event => event.event === 'labeled' && event.label?.name === label && event.created_at > at);
