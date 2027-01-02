// sources/ytm/main/browserHandoff.cjs
// Windows 浏览器登录首进程秒退时的环境清理、接管进程识别、跟踪、清理与安全诊断辅助。

// Windows 下设置 `__COMPAT_LAYER`（如 DetectorsAppHealth）时，Edge 首进程会在几十毫秒内重启自己并退出，
// 同时给新进程加上此开关。实测非 Edge 的 Chromium 系浏览器（Chrome）会静默忽略该开关。
const SKIP_COMPAT_RELAUNCH = '--edge-skip-compat-layer-relaunch';
// 允许的时钟或 WMI CreationDate 精度偏差（毫秒），用于核对未登记接管进程是否属于本次启动。
const PROCESS_TIME_SKEW_MS = 2000;
// 首进程快速退出后寻找接管进程的上限与轮询间隔。
const HANDOFF_DISCOVER_LIMIT_MS = 1500;
const HANDOFF_DISCOVER_INTERVAL_MS = 250;
const HANDOFF_DISCOVER_TRIES = 3;
// 跟踪接管进程存活的轮询间隔与全量重查进程表的间隔（全部存活时约 30 秒复核一次，有 PID 退出则立即重查）。
const HANDOFF_POLL_MS = 500;
const READ_HANDOFF_POLL_MS = 200;
const HANDOFF_RELIST_MS = 30_000;
// openSignIn 独立调用时跟踪接管进程的总等待上限（长于 webSignIn.cjs 的 10 分钟登录上限）。
const HANDOFF_TRACK_LIMIT_MS = 12 * 60 * 1000;
// 已知进程均已退出时，允许连续进程列举失败的次数。
const HANDOFF_LIST_FAILURES = 3;

/** 默认等待函数（unref 避免阻塞进程退出），供未注入自定义 wait 的生产路径统一使用。 */
const defaultWait = ms => new Promise(resolve => {
    const timer = setTimeout(resolve, ms);
    timer.unref?.();
});

/** 返回去掉 `__COMPAT_LAYER`（不区分大小写）的环境浅拷贝，不修改父进程环境对象。 */
function withoutCompatLayer(sourceEnv) {
    const cleaned = {};
    for (const [key, value] of Object.entries(sourceEnv ?? {})) {
        if (key.toLowerCase() !== '__compat_layer') cleaned[key] = value;
    }
    return cleaned;
}

/** 仅保留退出码、存活时长与接管进程数量三个安全字段，过滤任何其他属性。 */
function sanitizeDiagnostics(info) {
    if (!info || typeof info !== 'object') return null;
    const clean = {};
    if (typeof info.exitCode === 'number' && Number.isInteger(info.exitCode)) clean.exitCode = info.exitCode;
    else if (info.exitCode === null) clean.exitCode = null;
    if (typeof info.aliveMs === 'number' && Number.isFinite(info.aliveMs)) clean.aliveMs = Math.max(0, Math.round(info.aliveMs));
    if (typeof info.handoffCount === 'number' && Number.isInteger(info.handoffCount) && info.handoffCount >= 0) {
        clean.handoffCount = info.handoffCount;
    }
    return Object.keys(clean).length > 0 ? Object.freeze(clean) : null;
}

/** 将安全诊断对象格式化为简短文本后缀，不含命令行、路径、cookie 或账号信息。 */
function formatBrowserDiagnostics(info) {
    const clean = sanitizeDiagnostics(info);
    if (!clean) return '';
    const parts = [];
    if ('exitCode' in clean) parts.push(`exitCode=${clean.exitCode === null ? 'none' : clean.exitCode}`);
    if ('aliveMs' in clean) parts.push(`aliveMs=${clean.aliveMs}`);
    if ('handoffCount' in clean) parts.push(`handoffCount=${clean.handoffCount}`);
    return parts.length > 0 ? ` [${parts.join(', ')}]` : '';
}

/** 解析进程列表输出：支持 `<pid>\t<createdMs>\t<commandLine>` 与 `<pid> <commandLine>`。 */
function parseProcessList(stdout) {
    return String(stdout ?? '').split(/\r?\n/).map(line => {
        const tabbed = /^\s*(\d+)\t(\d*)\t(.*)$/.exec(line);
        if (tabbed) {
            const created = tabbed[2] ? Number(tabbed[2]) : null;
            return { pid: Number(tabbed[1]), createdAt: Number.isFinite(created) ? created : null, commandLine: tabbed[3] };
        }
        const plain = /^\s*(\d+)\s(.*)$/.exec(line);
        return plain ? { pid: Number(plain[1]), createdAt: null, commandLine: plain[2] } : null;
    }).filter(Boolean);
}

/** 判断进程是否确实使用本次专用 profile 目录且身份对得上，同时防御 PID 复用与系统时间回拨。 */
function isOwnedHandoffProcess(proc, profileDir, startedAt, { startedOn, excludePid, knownPids, maxCreatedAt } = {}) {
    if (!proc || !startedOn) return false;
    if (excludePid !== undefined && proc.pid === excludePid) return false;
    if (!startedOn(proc.commandLine, profileDir)) return false;
    if (typeof proc.createdAt !== 'number' || !Number.isFinite(proc.createdAt)) return false;
    // 已登记的接管进程凭 (pid, createdAt) 精确核对，不受系统时钟回拨影响；若 createdAt 改变则说明 PID 已复用。
    if (knownPids?.has(proc.pid)) return knownPids.get(proc.pid) === proc.createdAt;
    if (proc.createdAt < startedAt - PROCESS_TIME_SKEW_MS) return false;
    if (maxCreatedAt !== undefined && proc.createdAt > maxCreatedAt + PROCESS_TIME_SKEW_MS) return false;
    return true;
}

/** 构造带唤醒（wake）与取消（cancel）能力的等待器，未注入自定义 wait 时可直接 clearTimeout。 */
function createWaitSignal(customWait = null) {
    let cancelled = false;
    const listeners = new Set();
    const notifyAll = () => {
        for (const notify of [...listeners]) notify();
    };
    return {
        isCancelled: () => cancelled,
        wake: notifyAll,
        cancel() {
            if (cancelled) return;
            cancelled = true;
            notifyAll();
            listeners.clear();
        },
        wait(ms) {
            if (cancelled) return Promise.resolve();
            if (!customWait) {
                return new Promise(resolve => {
                    let done = false;
                    const finish = () => {
                        if (done) return;
                        done = true;
                        clearTimeout(timer);
                        listeners.delete(finish);
                        resolve();
                    };
                    const timer = setTimeout(finish, ms);
                    timer.unref?.();
                    listeners.add(finish);
                });
            }
            return new Promise(resolve => {
                let done = false;
                const finish = () => {
                    if (done) return;
                    done = true;
                    listeners.delete(finish);
                    resolve();
                };
                listeners.add(finish);
                Promise.resolve(customWait(ms)).then(finish, finish);
            });
        },
    };
}

/** 创建接管进程的发现、跟踪与安全清理辅助器。 */
function createHandoffHelper({ processesNaming, startedOn, kill, now, wait, warn }) {
    const customWait = typeof wait === 'function' ? wait : null;
    const sleep = customWait ?? defaultWait;

    const processRuns = pid => {
        try {
            kill(pid, 0);
            return true;
        } catch (error) {
            return error?.code !== 'ESRCH';
        }
    };

    const listOwned = async (profileDir, startedAt, options) => {
        const listed = await processesNaming(profileDir);
        return listed.filter(proc => isOwnedHandoffProcess(proc, profileDir, startedAt, { startedOn, ...options }));
    };

    const recordProcs = (procs, knownPids, seenHandoff) => {
        for (const proc of procs) {
            if (knownPids && !knownPids.has(proc.pid)) knownPids.set(proc.pid, proc.createdAt);
            seenHandoff?.add(`${proc.pid}:${proc.createdAt}`);
        }
    };

    /** 现场重查进程表，只结束命令行匹配专用目录且身份对得上的接管进程；可选有上限重查稍晚出现的新进程。 */
    const endProcesses = async (profileDir, startedAt, knownPids, stopAt, {
        endedLimitMs,
        endedCheckMs,
        seenHandoff,
        excludePid,
        discoverLimitMs = HANDOFF_DISCOVER_LIMIT_MS,
        discoverIntervalMs = HANDOFF_DISCOVER_INTERVAL_MS,
        maxTries = 1,
    }) => {
        const searchStart = now();
        const tries = Math.max(1, maxTries);
        let targets = [];
        let succeeded = false;
        let lastError = null;
        for (let attempt = 0; attempt < tries; attempt += 1) {
            const upperTime = Math.min(Math.max(stopAt, now()), stopAt + discoverLimitMs);
            try {
                targets = await listOwned(profileDir, startedAt, { excludePid, knownPids, maxCreatedAt: upperTime });
                succeeded = true;
                if (targets.length > 0) break;
            } catch (error) {
                lastError = error;
            }
            if (attempt + 1 >= tries || now() - searchStart >= discoverLimitMs) break;
            await sleep(discoverIntervalMs);
        }
        if (!succeeded && lastError) {
            warn(`[Ytm] The handed-off browser processes could not be listed (${lastError?.code ?? 'unknown'})`);
            return 0;
        }
        if (targets.length === 0) return 0;
        recordProcs(targets, knownPids, seenHandoff);
        const pids = targets.map(proc => proc.pid);
        for (const pid of pids) {
            try {
                kill(pid, 'SIGKILL');
            } catch { /* 进程已自行退出或无权结束，下面统一复核存活状态 */ }
        }
        const waitStartedAt = now();
        const maxChecks = Math.max(1, Math.ceil(endedLimitMs / Math.max(1, endedCheckMs)));
        for (let checks = 0; pids.some(processRuns) && checks < maxChecks; checks += 1) {
            if (now() - waitStartedAt >= endedLimitMs) break;
            await sleep(endedCheckMs);
        }
        return pids.length;
    };

    /** 在上限内查找首进程秒退后接管该 profile 目录的新进程。 */
    const discoverProcesses = async (profileDir, startedAt, {
        excludePid,
        discoverLimitMs = HANDOFF_DISCOVER_LIMIT_MS,
        discoverIntervalMs = HANDOFF_DISCOVER_INTERVAL_MS,
        maxTries = HANDOFF_DISCOVER_TRIES,
        signal,
        stopWhen = () => false,
        stopAfterEmpty = () => false,
    }) => {
        const discoverStart = now();
        const tries = Math.max(1, maxTries);
        let succeeded = false;
        let lastError = null;
        for (let attempt = 0; attempt < tries; attempt += 1) {
            if (signal?.isCancelled() || stopWhen()) return [];
            try {
                const matched = await listOwned(profileDir, startedAt, { excludePid });
                succeeded = true;
                if (matched.length > 0) return matched;
                if (stopAfterEmpty()) return [];
            } catch (error) {
                lastError = error;
            }
            if (signal?.isCancelled() || stopWhen()) return [];
            if (attempt + 1 >= tries || now() - discoverStart >= discoverLimitMs) break;
            if (signal) await signal.wait(discoverIntervalMs);
            else await sleep(discoverIntervalMs);
        }
        if (!succeeded && lastError) {
            warn(`[Ytm] The running processes could not be listed while checking browser handoff (${lastError?.code ?? 'unknown'})`);
        }
        return [];
    };

    /** 持续跟踪接管进程直至全部退出、被取消、满足早停条件或达到上限。 */
    const trackUntilGone = async ({
        profileDir,
        startedAt,
        excludePid,
        initial,
        knownPids,
        seenHandoff,
        pollMs = HANDOFF_POLL_MS,
        relistMs = HANDOFF_RELIST_MS,
        limitMs = HANDOFF_TRACK_LIMIT_MS,
        signal,
        shouldStopEarly = () => false,
    }) => {
        let activePids = new Set();
        const setActive = procs => {
            recordProcs(procs, knownPids, seenHandoff);
            activePids = new Set(procs.map(proc => proc.pid));
        };
        setActive(initial);

        let lastRelistAt = now();
        let goneListFailures = 0;
        let warnedAliveFailure = false;
        const maxPolls = Math.max(1, Math.ceil(limitMs / Math.max(1, pollMs)) + 2);

        for (let polls = 0; polls < maxPolls; polls += 1) {
            if (signal?.isCancelled()) return 'cancelled';
            if (shouldStopEarly()) return 'early-stop';
            if (now() - startedAt >= limitMs) return 'limit';

            if (signal) await signal.wait(pollMs);
            else await sleep(pollMs);

            if (signal?.isCancelled()) return 'cancelled';
            if (shouldStopEarly()) return 'early-stop';
            if (now() - startedAt >= limitMs) return 'limit';

            const currentNow = now();
            if (currentNow < lastRelistAt) lastRelistAt = currentNow;
            const allAlive = [...activePids].every(processRuns);
            const needRelist = !allAlive || currentNow - lastRelistAt >= relistMs;
            if (!needRelist) continue;

            try {
                const matched = await listOwned(profileDir, startedAt, { excludePid, knownPids });
                goneListFailures = 0;
                warnedAliveFailure = false;
                lastRelistAt = now();
                if (matched.length === 0) return 'gone';
                setActive(matched);
            } catch (error) {
                const stillAlive = [...activePids].filter(processRuns);
                if (stillAlive.length > 0) {
                    // 已知进程仍活着时不误判关窗：剔除已退出的 PID，拉平重查时间并继续按 PID 跟踪。
                    activePids = new Set(stillAlive);
                    lastRelistAt = now();
                    if (!warnedAliveFailure) {
                        warnedAliveFailure = true;
                        warn(`[Ytm] The handed-off browser processes could not be relisted (${error?.code ?? 'unknown'}); continuing PID tracking`);
                    }
                    continue;
                }
                goneListFailures += 1;
                if (goneListFailures >= HANDOFF_LIST_FAILURES) {
                    warn(`[Ytm] The handed-off browser could not be relisted after tracked processes exited (${error?.code ?? 'unknown'})`);
                    return 'gone';
                }
            }
        }
        return 'limit';
    };

    return {
        createSignal: () => createWaitSignal(customWait),
        processRuns,
        endProcesses,
        discoverProcesses,
        trackUntilGone,
    };
}

module.exports = {
    SKIP_COMPAT_RELAUNCH,
    PROCESS_TIME_SKEW_MS,
    HANDOFF_DISCOVER_LIMIT_MS,
    HANDOFF_DISCOVER_INTERVAL_MS,
    HANDOFF_DISCOVER_TRIES,
    HANDOFF_POLL_MS,
    READ_HANDOFF_POLL_MS,
    HANDOFF_RELIST_MS,
    HANDOFF_TRACK_LIMIT_MS,
    defaultWait,
    withoutCompatLayer,
    sanitizeDiagnostics,
    formatBrowserDiagnostics,
    parseProcessList,
    isOwnedHandoffProcess,
    createWaitSignal,
    createHandoffHelper,
};
