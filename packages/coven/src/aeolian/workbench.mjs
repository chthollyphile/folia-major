import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { git, tryGit } from '../common.mjs';
import { verifyTask } from '../verify.mjs';
// packages/coven/src/aeolian/workbench.mjs
// 实现和 PR 评审要的本地 git 操作：每个条目一个 worktree（<workspace>/issue-<号>、pr-<号>），装依赖、提交、跑确定性验收、推送。
// 全是确定性的代码，代理不碰：generator 只改文件，提交和推送在这里用维护者本机的 git 做。守护进程经它操作，测试换成假的。


/**
 * @param {{ host: { root: string, config: any, adapter: any }, aeolian: any, log?: (line: string) => void }} options
 */
export function createWorkbench({ host, aeolian, log = () => {} }) {
    const { root, config, adapter } = host;
    const baseBranch = config.baseBranch ?? 'main';
    const signCommits = Boolean(config.git?.signCommits);
    const dirOf = item => path.resolve(root, aeolian.workspace, `${item.kind}-${item.number}`);
    const branchOf = item => `aeolian/${item.kind}-${item.number}`;

    const fetch = (...refspecs) => {
        const result = tryGit(root, ['fetch', '--force', 'origin', ...refspecs]);
        if (!result.ok) throw new Error(`git fetch 失败：${result.output.slice(0, 300)}`);
    };

    const head = dir => git(dir, ['rev-parse', 'HEAD']).trim();

    /** worktree 在不在；不在就从 ref 建一个（分离头）。 */
    function ensureDir(dir, ref) {
        if (fs.existsSync(path.join(dir, '.git'))) return;
        fs.mkdirSync(path.dirname(dir), { recursive: true });
        git(root, ['worktree', 'add', '--detach', '--force', dir, ref]);
    }

    /** 回到某个提交、切到本地分支，丢掉没提交的改动和未跟踪的文件（node_modules 这类忽略的文件留着）。 */
    function checkout(dir, branch, ref) {
        git(dir, ['checkout', '--force', '-B', branch, ref]);
        git(dir, ['clean', '-fd']);
    }

    /**
     * 装依赖：锁文件没变、node_modules 还在就不重装。标记放在 worktree 旁边（<workspace>/.issue-7.setup），
     * 不放进 worktree：不然没忽略 node_modules 的仓库里它会被 git add -A 提交上去。
     */
    function setup(dir) {
        const lock = path.join(dir, 'package-lock.json');
        const hash = fs.existsSync(lock) ? crypto.createHash('sha256').update(fs.readFileSync(lock)).digest('hex') : 'none';
        const mark = path.join(path.dirname(dir), `.${path.basename(dir)}.setup`);
        const installed = !fs.existsSync(path.join(dir, 'package.json')) || fs.existsSync(path.join(dir, 'node_modules'));
        if (installed && fs.existsSync(mark) && fs.readFileSync(mark, 'utf8') === hash) return;
        log(`装依赖：${dir}`);
        adapter.worktree.setup?.({ root, worktree: dir, flags: {} });
        fs.writeFileSync(mark, hash);
    }

    return {
        dirOf,
        branchOf,

        /**
         * issue 这条路：第一轮从 origin/<base> 新开分支，之后的轮次接着上一轮的提交（只丢掉没提交的东西）。
         * @returns {{ dir: string, base: string, start: string }}
         */
        prepareIssue(item, { fresh }) {
            fetch(baseBranch);
            const dir = dirOf(item);
            ensureDir(dir, `origin/${baseBranch}`);
            if (fresh) checkout(dir, branchOf(item), `origin/${baseBranch}`);
            else {
                git(dir, ['reset', '--hard']);
                git(dir, ['clean', '-fd']);
            }
            setup(dir);
            return { dir, base: `origin/${baseBranch}`, start: head(dir) };
        },

        /**
         * PR 这条路：取 PR 的头（refs/aeolian/pr-<号>），检出到 sha（必须是 PR 现在的头，或者之前推上去的那个）。
         * install 为 false 时（screen）用另一个从来不装依赖的目录（<workspace>/pr-<号>-screen）：clean -fd 不清忽略的文件，
         * 评审用的目录里还留着上一轮装好的 node_modules。fresh 为 false 时接着本地分支上一轮的提交。
         * @returns {{ dir: string, base: string, start: string }}
         */
        preparePr(item, pull, { sha, install, fresh = true }) {
            fetch(`pull/${pull.number}/head:refs/aeolian/pr-${pull.number}`, pull.base);
            const dir = install ? dirOf(item) : `${dirOf(item)}-screen`;
            ensureDir(dir, sha);
            // screen 的目录用分离头：同一个分支不能同时在两个 worktree 里检出（评审的目录占着 aeolian/pr-<号>）
            if (!install) {
                git(dir, ['checkout', '--detach', '--force', sha]);
                git(dir, ['clean', '-fd']);
            } else if (fresh) checkout(dir, branchOf(item), sha);
            else {
                git(dir, ['reset', '--hard']);
                git(dir, ['clean', '-fd']);
            }
            if (install) setup(dir);
            return { dir, base: `origin/${pull.base}`, start: head(dir) };
        },

        /** 和基点比改到的文件（改名的新旧路径都算）。 */
        changedFiles(dir, base) {
            const mergeBase = git(dir, ['merge-base', base, 'HEAD']).trim();
            // -z：路径原样输出（不然带引号、反斜杠、换行的文件名会被加引号转义，按路径的规则就对不上）
            const parts = git(dir, ['diff', '-z', '--name-status', '-M', mergeBase, 'HEAD']).split('\0').filter(Boolean);
            const files = [];
            for (let index = 0; index < parts.length;) {
                const status = parts[index++];
                const count = /^[RC]/.test(status) ? 2 : 1;
                files.push(...parts.slice(index, index + count));
                index += count;
            }
            return [...new Set(files)];
        },

        /** 仓库根目录下的条目（目录以 / 结尾）：PR 评审的契约不限路径。 */
        topLevel(dir) {
            return git(dir, ['ls-tree', 'HEAD']).split('\n').filter(Boolean).map(line => {
                const [meta, name] = line.split('\t');
                return meta.split(' ')[1] === 'tree' ? `${name}/` : name;
            });
        },

        /**
         * generator 留下的改动提交成一个提交，返回新的头。它自己提交了（不该，但不算错）就用它的；什么都没改就报错。
         * @param {string} start generator 开工时的头
         */
        commit(dir, message, start) {
            if (!git(dir, ['status', '--porcelain']).trim()) {
                if (head(dir) !== start) return head(dir);
                throw new Error('generator 没有改任何文件');
            }
            git(dir, ['add', '-A']);
            git(dir, ['-c', `commit.gpgsign=${signCommits}`, 'commit', '-q', '-m', message]);
            return head(dir);
        },

        head,

        /** 回到某个提交（evaluator、reviewer 可以改文件做实验，做完丢掉）。 */
        resetTo(dir, sha) {
            git(dir, ['reset', '--hard', sha]);
            git(dir, ['clean', '-fd']);
        },

        /** 确定性验收（Coven 的 verify）：契约是这次触发里 planner 给的，就当批准过。 */
        verify(item, { dir, base, contract }) {
            return verifyTask(host, { taskId: item.key, worktree: dir, base, contract, approved: { contract } });
        },

        /**
         * 推送。issue 这条路推到本仓库的 aeolian/issue-<号>：远端已经是 sha 就不再推；远端有提交、又不是 Aeolian 上次推的
         * （expected，跨触发记在账本里）就不覆盖，抛 code 为 D855 的错；
         * PR 这条路推回 PR 的分支（fork 的推到 fork），不强推。推的是 sha（verify 通过的那个提交），不是工作区现在的头。
         * @returns {string} 推上去的提交
         */
        push(item, { dir, sha, pull = null, expected = null }) {
            if (!pull) {
                const branch = branchOf(item);
                const remote = git(root, ['ls-remote', 'origin', `refs/heads/${branch}`]).split('\t')[0].trim();
                if (remote === sha) return sha;
                if (remote && remote !== expected) {
                    throw Object.assign(new Error(`${branch} 上有别人推的提交（${remote.slice(0, 7)}），不覆盖`), { code: 'D855' });
                }
                git(dir, ['push', `--force-with-lease=refs/heads/${branch}:${remote}`, 'origin', `${sha}:refs/heads/${branch}`]);
                return sha;
            }
            const origin = git(root, ['remote', 'get-url', 'origin']).trim();
            const url = pull.crossRepo
                ? (/^git@|^ssh:/.test(origin) ? `git@github.com:${pull.headRepo}.git` : `https://github.com/${pull.headRepo}.git`)
                : 'origin';
            git(dir, ['push', url, `${sha}:refs/heads/${pull.headRef}`]);
            return sha;
        },
    };
}
