// packages/coven/test/aeolian/fakes.mjs
// Aeolian 测试用的内存里的假 GitHub（issue、PR、评论、时间线、检查）。只给测试用。

export function fakeGitHub() {
    const issues = new Map();
    const comments = new Map();
    const timelines = new Map();
    const writes = [];
    const pulls = new Map();
    // 推到本仓库的分支：分支名 → 提交
    const branches = new Map();
    let clock = 0;
    let commentId = 1;
    const tick = () => new Date(Date.UTC(2026, 11, 10, 0, 0, clock++)).toISOString().replace(/\.\d+Z$/, 'Z');
    const listComments = number => comments.get(number) ?? [];
    const addComment = (number, author, body, association = 'OWNER') => {
        const at = tick();
        const comment = { id: commentId++, author, authorType: author.endsWith('[bot]') ? 'Bot' : 'User', association, createdAt: at, updatedAt: at, body };
        comments.set(number, [...listComments(number), comment]);
        return comment;
    };
    const gh = {
        issues, writes,
        open(number, { author = 'user', body = '打不开', association = 'NONE' } = {}) {
            issues.set(number, { number, title: `问题 ${number}`, body, state: 'open', locked: false, author, authorType: 'User', association, labels: [], assignees: 0, milestone: false, isPullRequest: false });
            timelines.set(number, []);
        },
        label(number, label, by) {
            const issue = issues.get(number);
            if (!issue.labels.includes(label)) issue.labels.push(label);
            timelines.get(number).push({ event: 'labeled', actor: { login: by }, label: { name: label }, created_at: tick() });
        },
        unlabel(number, label, by = 'm') {
            const issue = issues.get(number);
            issue.labels = issue.labels.filter(name => name !== label);
            timelines.get(number).push({ event: 'unlabeled', actor: { login: by }, label: { name: label }, created_at: tick() });
        },
        /** 开一个 PR（也是一个 issue）。 */
        openPull(number, { author = 'outsider', head = 'h1', files = ['src/a.ts'], crossRepo = true, canModify = true, ci = 'success', forkOwner = author } = {}) {
            gh.open(number, { author });
            issues.get(number).isPullRequest = true;
            pulls.set(number, { number, title: `PR ${number}`, body: '修了个问题', state: 'open', merged: false, draft: false, author, head, headRef: 'patch', headRepo: crossRepo ? `${forkOwner}/r` : 'o/r', base: 'main', canModify, crossRepo, files, ci });
        },
        pulls,
        branches,
        /** 有人往 PR 上推了新提交。 */
        push(number, head) {
            Object.assign(pulls.get(number), { head, ci: 'pending' });
        },
        ci(number, state) {
            pulls.get(number).ci = state;
        },
        authorSays: (number, body) => addComment(number, issues.get(number).author, body, 'NONE'),
        othersSay: (number, author, body) => addComment(number, author, body, 'MEMBER'),
        labelledAt: (number, label) => timelines.get(number).filter(event => event.event === 'labeled' && event.label.name === label).at(-1).created_at,
        comments: listComments,
    };
    const tracker = {
        dryRun: false,
        me: () => 'm',
        listLabeled: label => [...issues.values()].filter(issue => issue.state === 'open' && issue.labels.includes(label)).map(issue => structuredClone(issue)),
        recentOpenIssues: () => [...issues.values()].filter(issue => issue.state === 'open').map(issue => ({ number: issue.number, title: issue.title })),
        issue: number => structuredClone(issues.get(number)),
        comments: listComments,
        timeline: number => timelines.get(number),
        isMaintainer: login => login === 'm' || login === 'm2',
        comment(number, body) {
            writes.push(['comment', number, body]);
            const created = addComment(number, 'm', body);
            return { id: created.id, createdAt: created.createdAt };
        },
        editComment: () => {},
        addLabels(number, labels) {
            for (const label of labels) {
                writes.push(['label+', number, label]);
                gh.label(number, label, 'm');
            }
        },
        removeLabel(number, label) {
            writes.push(['label-', number, label]);
            gh.unlabel(number, label);
        },
        close(number, reason) {
            writes.push(['close', number, reason]);
            issues.get(number).state = 'closed';
        },
        pull: number => {
            const { files, ci, ...pull } = pulls.get(number);
            return structuredClone(pull);
        },
        pullFiles: number => [...pulls.get(number).files],
        checks(sha) {
            const pull = [...pulls.values()].find(entry => entry.head === sha);
            const state = pull?.ci ?? 'pending';
            return { runs: [{ name: 'Vercel', status: 'completed', conclusion: 'failure' }, { name: 'test', status: state === 'pending' ? 'in_progress' : 'completed', conclusion: state === 'pending' ? null : state }], statuses: [] };
        },
        findPull: branch => {
            const found = [...pulls.values()].find(entry => entry.headRef === branch && !entry.crossRepo);
            return found ? { number: found.number, state: found.state, merged: found.merged } : null;
        },
        createPull({ title, body, head, base, labels }) {
            const number = 100 + pulls.size;
            writes.push(['pr', number, title, head, base, labels.join(',')]);
            gh.openPull(number, { author: 'm', head: branches.get(head) ?? 'pending', crossRepo: false, ci: 'pending' });
            Object.assign(pulls.get(number), { title, body, headRef: head });
            return { number, url: null };
        },
        mergePull(number, sha, method) {
            writes.push(['merge', number, sha, method]);
            const pull = pulls.get(number);
            if (pull.head !== sha) throw new Error('409 Head branch was modified');
            Object.assign(pull, { state: 'closed', merged: true });
            issues.get(number).state = 'closed';
        },
    };
    // 认领评论走 claim.mjs 的接口：和 tracker 共用同一份评论
    const claimIo = {
        dryRun: false,
        persist() {},
        list: listComments,
        create(number, body) {
            writes.push(['claim', number, body.split('\n')[0]]);
            return addComment(number, 'm', body);
        },
        edit(number, id, body) {
            writes.push(['claim-edit', number, body.split('\n')[0]]);
            const comment = listComments(number).find(entry => entry.id === id);
            Object.assign(comment, { body, updatedAt: tick() });
        },
    };
    return { gh, tracker, claimIo };
}
