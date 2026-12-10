import fs from 'node:fs';
import path from 'node:path';
import { claimItems, githubIo, updateClaims } from '../claim.mjs';
import { covenPath, git, nowIso, parseArgs, readJson, tryGit, writeJson } from '../common.mjs';
import { createRunner, parseAgentOverride } from './agents/index.mjs';
import { aeolianAdapterOf, aeolianConfigOf } from './config.mjs';
import { intakePrompt, validateVerdict } from './intake.mjs';
import { ACTIVE_PHASES, closeIntended, decide, reduce } from './machine.mjs';
import { parseMarker, renderNote, renderReply, sanitizeReply } from './reply.mjs';
import { createTracker, labeledAfter, triggerOf } from './tracker.mjs';
// packages/coven/src/aeolian/daemon.mjs
// Aeolian 的常驻进程（coven aeolian run）：每隔 pollSeconds 拉一次带触发标签的 issue，
// 逐条按 machine.mjs 的 decide 执行动作、reduce 记结果，直到这一条停在 idle。调度是确定性的代码：
// 代理只在 intake（以后还有 planner、generator、evaluator、reviewer）里被调用，返回 JSON；写 GitHub 只在这里经 tracker 做。
// 账本在 .coven/aeolian/state.json（干跑是 state.dry.json，互不影响），动作日志在 log.jsonl。

export const usage = () => [
    'coven aeolian run [--once] [--dry-run] [--item issue:<号>] [--agent <代理> | --agent <角色>=<代理>,…] [--poll <秒>]',
    '    常驻：每隔 aeolian.pollSeconds 拉一次带 aeolian 触发标签的条目并处理；--once 只跑一遍；',
    '    --dry-run 照常读 GitHub、照常调用代理，但不写 GitHub（评论、标签、关闭只打日志）',
    'coven aeolian status [--dry-run]           本机账本里每个条目的阶段',
    'coven aeolian labels                       在仓库里建出配置里的 aeolian 标签（已有的不动）',
].join('\n');

const STATE_VERSION = 1;
const MAX_STEPS_PER_ITEM = 12;
const STATUS_KEYS = ['working', 'waiting', 'blocked', 'done'];

/** 到秒的 ISO 时间（和 GitHub 的 createdAt 同一格式，可以按字典序比）。 */
const nowSecond = () => new Date().toISOString().replace(/\.\d+Z$/, 'Z');

/** 停下时公开说明的默认话：不带出错的原文（原文在本机 log.jsonl）。 */
function publicReasonOf(code) {
    if (code === 'D813') return '这一条的用量到了上限。';
    if (code === 'D851') return '代理的输出不合格式，重试用完了。细节在维护者本机的日志里。';
    return '处理出错，重试用完了。细节在维护者本机的日志里。';
}

const stateFileOf = (root, dryRun) => covenPath(root, 'aeolian', dryRun ? 'state.dry.json' : 'state.json');

export function loadAeolianState(root, dryRun) {
    const state = readJson(stateFileOf(root, dryRun), null) ?? { version: STATE_VERSION, items: {}, claims: null };
    if (state.version !== STATE_VERSION) throw new Error(`${stateFileOf(root, dryRun)} 的格式版本是 ${state.version}，这一版只认 ${STATE_VERSION}`);
    return state;
}

/** 阶段对应的状态标签（null 表示不挂状态标签）。new 还没认领到，不挂 working：认领可能输给别的维护者。 */
export function statusLabelOf(phase) {
    if (['intake', 'reply', 'close', 'plan'].includes(phase)) return 'working';
    if (phase === 'waiting') return 'waiting';
    if (phase === 'blocked') return 'blocked';
    if (phase === 'done') return 'done';
    return null;
}

/**
 * 一个 Aeolian 实例：给定宿主、GitHub、代理调用器，跑一遍（pass）或处理一个条目。守护进程和测试共用。
 * @param {{ host: any, tracker: ReturnType<typeof createTracker>, runRole: Function, state: any, save: () => void,
 *   log?: (line: string) => void, workspace?: () => string, claimIo?: any, shouldStop?: () => boolean }} deps workspace、claimIo 只给测试替换；
 *   shouldStop 为真时做完手上这一步就不再往下走
 */
export function createAeolian({ host, tracker, runRole, state, save, log = () => {}, workspace, claimIo: injectedClaimIo, shouldStop = () => false }) {
    const { config } = host;
    const aeolian = aeolianConfigOf(config);
    const hooks = aeolianAdapterOf(host.adapter, config);
    const labels = Object.fromEntries(Object.entries(aeolian.labels).map(([key, def]) => [key, def.name]));
    const limits = { maxAttempts: aeolian.maxAttempts, maxIntakeRounds: aeolian.maxIntakeRounds, answerCloseConfidence: aeolian.answerCloseConfidence, implement: Boolean(aeolian.implement) };
    const owner = tracker.me();
    state.claims ??= { owner, scope: 'aeolian', run: null, trackingIssue: null, items: {}, github: [], dryComments: [] };
    state.claims.owner = owner;
    const claimConfig = { ...config, leaseHours: config.leaseHours };
    const claimIo = injectedClaimIo ?? githubIo(state.claims, claimConfig, { dryRun: tracker.dryRun, readRemote: true, persist: save });
    const closesThisPass = { count: 0 };
    const issueCache = new Map();
    let candidatesCache = null;
    // 每次拉取都会看到的情况（PR 打了 issue 的标签、标签不是维护者加的）只提醒一次
    const warned = new Set();
    const warnOnce = (key, line) => {
        if (warned.has(key)) return;
        warned.add(key);
        log(line);
    };

    const record = (item, event) => {
        const line = { at: nowIso(), key: item?.key, phase: item?.phase, ...event };
        try {
            fs.mkdirSync(covenPath(host.root, 'aeolian'), { recursive: true });
            fs.appendFileSync(covenPath(host.root, 'aeolian', tracker.dryRun ? 'log.dry.jsonl' : 'log.jsonl'), `${JSON.stringify(line)}\n`);
        } catch (error) {
            log(`写不了动作日志：${error?.message ?? error}`);
        }
    };

    /** 现在 GitHub 上的事实。 */
    function factsOf(number, listed) {
        const issue = listed ?? tracker.issue(number);
        issueCache.set(number, issue);
        const timeline = tracker.timeline(number);
        const trigger = triggerOf(timeline, labels.go, issue.labels);
        const byMaintainer = trigger ? trigger.by === owner || tracker.isMaintainer(trigger.by) : false;
        return { issue, timeline, facts: { trigger: trigger ? { ...trigger, byMaintainer } : null, open: issue.state === 'open', lastAuthorAt: null } };
    }

    /** Aeolian、认领、机器人发的评论（作者是维护者本人时，Aeolian 的回复也是“作者”发的，不能算）。 */
    const isMachineComment = comment => comment.authorType === 'Bot' || comment.author.endsWith('[bot]')
        || /^coven:/i.test(comment.body.trimStart()) || parseMarker(comment.body) !== null;

    function lastAuthorCommentAt(issue) {
        const comments = tracker.comments(issue.number).filter(comment => comment.author === issue.author && !isMachineComment(comment));
        return comments.at(-1)?.createdAt ?? null;
    }

    /** 这一次触发里 Aeolian 已经发过的评论（标记里的 trigger 对得上）。 */
    const markersOf = (comments, trigger) => comments
        .map(comment => ({ comment, marker: parseMarker(comment.body) }))
        .filter(entry => entry.marker && entry.marker.trigger === trigger.at);

    // ---- 认领 ----

    function claim(item) {
        state.claims.items[item.key] = { action: 'issue' };
        const { won, skipped } = claimItems({ keys: [item.key], state: state.claims, config: claimConfig, io: claimIo });
        return { won: won.includes(item.key), reason: skipped[0]?.reason ?? null };
    }

    function setClaim(item, change) {
        const mine = state.claims.items[item.key];
        if (!mine?.commentId || !['claimed', 'working', 'blocked'].includes(mine.claim?.state)) return;
        const { lost } = updateClaims({ keys: [item.key], state: state.claims, config: claimConfig, io: claimIo, change });
        if (lost.length > 0) log(`#${item.number} 的认领已经不归这里：${lost[0].holder ? `@${lost[0].holder.owner} 持有` : '没有有效认领'}`);
    }

    // ---- 动作 ----

    function ensureWorkspace() {
        if (workspace) return workspace();
        const dir = path.resolve(host.root, aeolian.workspace, 'main');
        const base = config.baseBranch ?? 'main';
        const fetched = tryGit(host.root, ['fetch', 'origin', base]);
        if (!fetched.ok) log(`git fetch 失败，用本地已有的 origin/${base}：${fetched.output.slice(0, 200)}`);
        if (!fs.existsSync(dir)) git(host.root, ['worktree', 'add', '--detach', dir, `origin/${base}`]);
        else {
            git(dir, ['checkout', '--detach', '--force', `origin/${base}`]);
            git(dir, ['clean', '-fd']);
        }
        return dir;
    }

    async function intake(item) {
        const budget = config.budget?.perTaskTokens;
        if (budget && item.tokens >= budget) return { ok: false, fatal: true, code: 'D813', error: `用量 ${item.tokens} 已经到了每条 ${budget} 的上限` };
        // 轮数到了就不再调代理（reduce 看到 intakeRounds 到顶会停在 waiting）
        if (item.intakeRounds >= limits.maxIntakeRounds) return { ok: true, verdict: null, tokens: 0 };
        const issue = issueCache.get(item.number) ?? tracker.issue(item.number);
        const comments = tracker.comments(item.number);
        // 给代理看的是人写的讨论：机器人的评论（分类机器人的结论另由 triageFacts 摘出来）、认领评论、Aeolian 自己的评论不放进去
        const discussion = comments.filter(comment => !isMachineComment(comment) && !comment.body.includes('<!-- aeolian:v1'));
        const authorSeenAt = discussion.filter(comment => comment.author === issue.author).at(-1)?.createdAt ?? null;
        candidatesCache ??= tracker.recentOpenIssues();
        const dir = ensureWorkspace();
        const prompt = intakePrompt({
            issue, comments: discussion,
            candidates: candidatesCache, triage: hooks.triageFacts(comments), workspace: dir, baseBranch: config.baseBranch ?? 'main',
            project: hooks.prompts.intake({ config, issue }), prepare: hooks.prepare,
        });
        let result;
        try {
            result = await runRole({ role: 'intake', prompt, cwd: dir });
        } catch (error) {
            // 维护者按了 Ctrl+C：同一控制台里的代理也收到了中断，这不算一次失败
            if (shouldStop()) throw error;
            // 回复不合格式时 tokens 已经花了，照样记进用量（D813 的预算）
            return { ok: false, code: /D851/.test(String(error?.message)) ? 'D851' : 'D810', error: String(error?.message ?? error).slice(0, 500), tokens: error?.usage?.tokens ?? 0 };
        }
        const tokens = result.usage.tokens;
        try {
            const verdict = validateVerdict(result.json, { number: item.number, candidates: candidatesCache.map(entry => entry.number) });
            record(item, { action: 'intake', agent: result.agent, model: result.model, tokens, approx: result.usage.approx, verdict: verdict.verdict, confidence: verdict.confidence, denied: result.denied });
            log(`#${item.number} intake → ${verdict.verdict}（${verdict.confidence}）${verdict.injection ? ' · 疑似注入 D805' : ''}：${verdict.summary.slice(0, 120)}`);
            return { ok: true, verdict, tokens, authorSeenAt };
        } catch (error) {
            return { ok: false, code: 'D851', error: String(error?.message ?? error).slice(0, 500), tokens };
        }
    }

    function reply(item, timeline) {
        const verdict = item.verdict;
        // 幂等：这一次触发、这一轮的回复已经发出去了（上次发完没来得及记账就崩了、gh 超时但其实发成功了），不再发
        const sent = markersOf(tracker.comments(item.number), item.trigger)
            .find(entry => entry.marker.kind === 'reply' && entry.marker.round === item.intakeRounds && entry.comment.author === owner);
        if (sent) {
            record(item, { action: 'reply', alreadySent: sent.comment.id });
            return { ok: true, at: sent.comment.createdAt };
        }
        const allowedRefs = verdict.duplicateOf ? [verdict.duplicateOf] : [];
        const body = sanitizeReply(verdict.reply, { linkPrefixes: aeolian.linkPrefixes, allowedRefs, scrub: hooks.scrub });
        if (!body) return { ok: false, error: '清洗后回复是空的' };
        // 回复里说“会先关闭”之前先问护栏：护栏不放行（作者是维护者、有指派人、重开过……）就不这么说
        const closing = closeIntended(verdict, limits) && guardOf(item, timeline).allowed;
        const footer = verdict.verdict === 'duplicate' ? `和 #${verdict.duplicateOf} 是同一个问题，后续请在那边跟进。` : null;
        const created = tracker.comment(item.number, renderReply({ body, owner, verdict: verdict.verdict, trigger: item.trigger, round: item.intakeRounds, closing, footer }));
        record(item, { action: 'reply', verdict: verdict.verdict, closing });
        // 标签是附带的：失败了只记一笔，不能让回复按失败重试（那会再发一遍）
        try {
            const issue = issueCache.get(item.number) ?? tracker.issue(item.number);
            if (verdict.verdict === 'needs-info') tracker.addLabels(item.number, aeolian.needsInfoLabels);
            else for (const label of aeolian.needsInfoLabels.filter(name => issue.labels.includes(name))) tracker.removeLabel(item.number, label);
        } catch (error) {
            log(`#${item.number} 回复后改标签失败：${error?.message ?? error}`);
        }
        return { ok: true, at: created?.createdAt ?? nowSecond() };
    }

    function guardOf(item, timeline) {
        const issue = issueCache.get(item.number) ?? tracker.issue(item.number);
        return hooks.canClose({ issue, verdict: item.verdict, timeline, closesSoFar: closesThisPass.count, requestedBy: item.trigger.by });
    }

    function close(item, timeline) {
        const guard = guardOf(item, timeline);
        if (!guard.allowed) {
            record(item, { action: 'close', allowed: false, blockedBy: guard.blockedBy });
            return { closed: false, blockedBy: guard.blockedBy };
        }
        tracker.addLabels(item.number, aeolian.closeLabels[item.verdict.verdict] ?? []);
        tracker.close(item.number, 'not_planned');
        closesThisPass.count++;
        record(item, { action: 'close', allowed: true });
        return { closed: true };
    }

    async function execute(item, action, context) {
        switch (action.type) {
            case 'start': return { kind: 'issue', number: context.number };
            case 'claim': return claim(item);
            case 'intake': return intake(item);
            case 'reply': return reply(item, context.timeline);
            case 'close': return close(item, context.timeline);
            case 'plan': throw new Error('实现这条路还没接上（aeolian.implement 应为 false）');
            default: return {};
        }
    }

    // ---- 进了新阶段之后：状态标签、认领、给维护者的说明 ----

    function syncStatusLabels(item, issue) {
        const wanted = statusLabelOf(item.phase);
        const current = new Set(issue.labels);
        const add = wanted && !current.has(labels[wanted]) ? [labels[wanted]] : [];
        tracker.addLabels(item.number, add);
        for (const key of STATUS_KEYS) {
            if (key !== wanted && current.has(labels[key])) tracker.removeLabel(item.number, labels[key]);
        }
        issue.labels = [...issue.labels.filter(label => !STATUS_KEYS.some(key => labels[key] === label)), ...(wanted ? [labels[wanted]] : [])];
    }

    function enterPhase(before, item, issue) {
        if (before?.phase === item.phase && before?.trigger?.at === item.trigger.at) return;
        // 认领输给了别的维护者：状态标签是对方的，不动
        if (item.phase !== 'skipped') syncStatusLabels(item, issue);
        if (item.phase === 'blocked' || item.phase === 'waiting') {
            setClaim(item, { state: 'blocked', code: item.code ?? 'D812' });
            // 公开的说明只用 note（machine 只往里放能公开的话）和模型给维护者的总结；出错的原文只在本机日志
            const clean = (text, maxChars) => sanitizeReply(text, { linkPrefixes: aeolian.linkPrefixes, scrub: hooks.scrub, maxChars });
            const reason = clean(item.note ?? publicReasonOf(item.code), 300).replace(/\s*\n\s*/g, ' ');
            const summary = item.phase === 'waiting' && item.verdict?.summary ? clean(item.verdict.summary, 4000) : null;
            const code = item.code ?? 'D812';
            // 补做同步时说明可能已经发出去了（gh 超时但其实成功）：同一次触发、同一个代码的说明只发一次
            const posted = markersOf(tracker.comments(item.number), item.trigger).some(entry => entry.marker.kind === 'note' && entry.marker.code === code && entry.comment.author === owner);
            if (!posted) tracker.comment(item.number, renderNote({ owner, code, reason, summary, trigger: item.trigger, label: labels.go, phase: item.phase }));
        } else if (['done', 'stopped', 'skipped', 'author-wait'].includes(item.phase)) {
            setClaim(item, { state: 'released' });
        }
        const detail = item.note ?? item.error;
        log(`#${item.number} ${before?.phase ?? '—'} → ${item.phase}${item.code ? `（${item.code}）` : ''}${detail ? `：${String(detail).slice(0, 160)}` : ''}`);
        record(item, { event: 'phase', from: before?.phase ?? null, code: item.code, note: item.note, error: item.error });
    }

    /** 处理一个条目，直到它停在 idle（或者走满步数）。 */
    async function processIssue(number, listed) {
        const key = `issue:${number}`;
        let { issue, timeline, facts } = factsOf(number, listed);
        let item = state.items[key] ?? null;
        if (item?.phase === 'author-wait') facts.lastAuthorAt = lastAuthorCommentAt(issue);
        // 上次进新阶段后的同步（状态标签、认领、说明）没做完：补上
        // 触发已经换了、撤了，或者条目关了：不再补旧的那次，下面的 decide 会收尾
        if (item && item.synced === false) {
            if (facts.open && facts.trigger?.byMaintainer && facts.trigger.at === item.trigger.at) enterPhase(null, item, issue);
            state.items[key] = item = { ...item, synced: true };
            save();
        }
        if (facts.trigger && !facts.trigger.byMaintainer) warnOnce(`D850:${number}:${facts.trigger.at}`, `#${number} 的 ${labels.go} 是 @${facts.trigger.by} 加的，不是维护者，不处理（D850）`);
        for (let step = 0; step < MAX_STEPS_PER_ITEM; step++) {
            const action = decide(item, facts);
            if (action.type === 'idle') return;
            // 本机没有记录、别的维护者的 Aeolian 已经处理过这一次触发（挂过状态标签）：不重做
            if (action.type === 'start' && STATUS_KEYS.filter(statusKey => statusKey !== 'working').some(statusKey => labeledAfter(timeline, labels[statusKey], facts.trigger.at))) {
                log(`#${number} 这一次触发已经有人处理过，跳过`);
                return;
            }
            // 别的维护者的 Aeolian 在这一次触发里回复过（等作者时认领已经放掉、也不挂状态标签）：归它，不重做
            if (action.type === 'start') {
                // 只认维护者发的标记：标记谁都能贴，不然外人贴一条就能让这次触发被跳过
                const other = markersOf(tracker.comments(number), facts.trigger).find(entry => entry.comment.author !== owner && tracker.isMaintainer(entry.comment.author));
                if (other) {
                    log(`#${number} 这一次触发由 @${other.comment.author} 的 Aeolian 在处理，跳过`);
                    return;
                }
            }
            const before = item;
            let outcome;
            try {
                outcome = await execute(item, action, { number, timeline });
            } catch (error) {
                log(`#${number} ${action.type} 出错：${error?.message ?? error}`);
                record(item, { action: action.type, error: String(error?.message ?? error).slice(0, 500) });
                // 认领、开始这类写 GitHub 出错的，下一轮再来；会消耗重试次数的动作按失败算
                if (['reply', 'close'].includes(action.type)) outcome = action.type === 'close' ? { closed: false, error: String(error?.message ?? error) } : { ok: false, error: String(error?.message ?? error) };
                else return;
            }
            // intake 可能跑了很久：先重新看一眼标签和开关。维护者在这期间撤了标签、关了 issue、重新加了标签的，
            // 这次的结论作废（用量照记），下一步由 decide 按新的事实收尾或重来，不发说明、不挂标签
            if (action.type === 'intake') {
                ({ issue, timeline, facts } = factsOf(number));
                if (decide(item, facts).type !== 'intake') {
                    state.items[key] = item = { ...item, tokens: item.tokens + (outcome?.tokens ?? 0) };
                    save();
                    record(item, { action: 'intake', discarded: true, reason: '判断期间触发或开关变了' });
                    continue;
                }
            }
            item = reduce(item, action, outcome, facts, limits);
            state.items[key] = item = { ...item, synced: false };
            save();
            if (action.type === 'start' && before) setClaimReleased(key);
            enterPhase(action.type === 'start' ? null : before, item, issue);
            state.items[key] = item = { ...item, synced: true };
            save();
            if (shouldStop()) return;
            if (item.phase === 'author-wait') facts.lastAuthorAt = lastAuthorCommentAt(issue);
        }
        log(`#${number} 一轮里走了 ${MAX_STEPS_PER_ITEM} 步还没停，下一轮再看`);
    }

    /** 新的一次触发开始前，上一次的认领要是还占着就放掉。 */
    function setClaimReleased(key) {
        const previous = state.claims.items[key];
        if (previous?.commentId && ['claimed', 'working', 'blocked'].includes(previous.claim?.state)) {
            updateClaims({ keys: [key], state: state.claims, config: claimConfig, io: claimIo, change: { state: 'released' } });
        }
        delete state.claims.items[key];
    }

    /** 跑一遍：带触发标签的 issue，加上本机账本里还在进行中的（标签被撤、被关掉的要收尾）。 */
    async function pass({ only = null } = {}) {
        closesThisPass.count = 0;
        candidatesCache = null;
        issueCache.clear();
        const listed = tracker.listLabeled(labels.go);
        for (const entry of listed.filter(entry => entry.isPullRequest)) warnOnce(`pr-go:${entry.number}`, `#${entry.number} 是 PR：PR 用 ${labels.review}，${labels.go} 只管 issue`);
        const byNumber = new Map(listed.filter(entry => !entry.isPullRequest).map(entry => [entry.number, entry]));
        for (const item of Object.values(state.items)) {
            if (item.kind === 'issue' && ACTIVE_PHASES.has(item.phase) && !byNumber.has(item.number)) byNumber.set(item.number, null);
        }
        const numbers = [...byNumber.keys()].filter(number => !only || only === `issue:${number}`).sort((a, b) => a - b);
        for (const number of numbers) {
            if (shouldStop()) break;
            try {
                await processIssue(number, byNumber.get(number) ?? undefined);
            } catch (error) {
                log(`#${number} 这一轮出错，下一轮再来：${error?.message ?? error}`);
            }
        }
        // 进行中的认领续租（一小时内续过的只核对、不改评论）
        const held = Object.values(state.items).filter(item => ['new', 'intake', 'reply', 'close', 'plan'].includes(item.phase)).map(item => item.key);
        if (held.length > 0) {
            const { lost } = updateClaims({ keys: held.filter(key => state.claims.items[key]?.commentId), state: state.claims, config: claimConfig, io: claimIo });
            // 停机超过租约、被别的维护者接手了：这边不再碰
            for (const entry of lost) {
                const item = state.items[entry.item];
                if (!item) continue;
                state.items[entry.item] = { ...item, phase: 'skipped', note: `认领已归 @${entry.holder?.owner ?? '?'}` };
                log(`#${item.number} 的认领被接手了，这边停下`);
            }
        }
        const reviewed = tracker.listLabeled(labels.review).filter(entry => entry.isPullRequest);
        for (const entry of reviewed) warnOnce(`review:${entry.number}`, `PR #${entry.number} 带 ${labels.review}：PR 评审还没接上，先跳过`);
        save();
    }

    return { pass, processIssue, owner, labels, aeolian };
}

/** 发信号 0 只检查进程在不在，不打扰它。 */
function processAlive(pid) {
    try {
        process.kill(pid, 0);
        return true;
    } catch {
        return false;
    }
}

/** 同一个检出只许一个守护进程：两个进程写同一份账本会互相覆盖。 */
function acquireLock(root, dryRun) {
    const file = covenPath(root, 'aeolian', dryRun ? 'daemon.dry.lock' : 'daemon.lock');
    if (fs.existsSync(file)) {
        const pid = Number(fs.readFileSync(file, 'utf8'));
        if (pid !== process.pid && processAlive(pid)) throw new Error(`另一个 Aeolian（进程 ${pid}）已经在这个检出里跑着`);
    }
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, String(process.pid));
    return () => fs.rmSync(file, { force: true });
}

const stamp = () => new Date().toTimeString().slice(0, 8);

export async function run(host, argv) {
    const { positional, options } = parseArgs(argv, ['once', 'dry-run'], ['item', 'agent', 'poll']);
    const command = positional[0] ?? 'run';
    const dryRun = Boolean(options['dry-run']) || !host.config.hd0Confirmed;
    const aeolian = aeolianConfigOf(host.config);
    const log = line => console.log(`[Aeolian ${stamp()}]${dryRun ? ' [干跑]' : ''} ${line}`);
    if (command === 'status') {
        const state = loadAeolianState(host.root, dryRun);
        const items = Object.values(state.items).sort((a, b) => a.number - b.number);
        if (items.length === 0) console.log('账本里还没有条目。');
        for (const item of items) console.log(`${item.key.padEnd(12)} ${item.phase.padEnd(12)} ${item.code ?? ''} ${item.verdict?.verdict ?? ''} ${item.tokens} token${item.note ? ` · ${String(item.note).slice(0, 80)}` : ''}`);
        return;
    }
    const tracker = createTracker({ repo: host.config.repo, dryRun, log });
    if (command === 'labels') {
        tracker.ensureLabels(Object.fromEntries(Object.values(aeolian.labels).map(def => [def.name, def])));
        return;
    }
    if (command !== 'run') throw new Error(`用法：\n${usage()}`);
    const release = acquireLock(host.root, dryRun);
    const state = loadAeolianState(host.root, dryRun);
    const save = () => writeJson(stateFileOf(host.root, dryRun), state);
    const runRole = createRunner({ aeolian, overrides: parseAgentOverride(options.agent), log });
    let stopping = false;
    const instance = createAeolian({ host, tracker, runRole, state, save, log, shouldStop: () => stopping });
    process.on('SIGINT', () => {
        if (stopping) process.exit(130);
        stopping = true;
        log('收到中断：做完手上这一步就停（再按一次立刻退出）');
    });
    const pollMs = (options.poll ? Number(options.poll) : aeolian.pollSeconds) * 1000;
    log(`上线：@${instance.owner}，触发标签 ${instance.labels.go}，每 ${Math.round(pollMs / 1000)} 秒拉一次${options.item ? `，只处理 ${options.item}` : ''}`);
    try {
        while (!stopping) {
            try {
                await instance.pass({ only: options.item ?? null });
            } catch (error) {
                log(`这一轮出错：${error?.message ?? error}`);
            }
            if (options.once) break;
            const until = Date.now() + pollMs;
            while (!stopping && Date.now() < until) await new Promise(resolve => setTimeout(resolve, 1000));
        }
    } finally {
        release();
        log('下线');
    }
}
