// src/library/suites/bravais/bravaisDeleteSession.ts
// 集合页「删除模式」的状态（纯规则，useBravaisDeleteMode 持有）：按 X 只是把条目放进草稿、从墙和列表上藏起来，
// 退出模式时整批写进歌单（与 #1293 排序编辑器一样：编辑期间每一步都能撤销、重做，结束时才动歌单）。
// 退出后写入还没回来的那一批照样藏着，写入回来（成功时资源里已经没有它们）再放开；失败时它们重新出现。
// 一条已经藏起来的条目（草稿里或写入中）不能再移除一次，所以各批之间、草稿与写入中的批之间没有重复的 key。

export type BravaisDeleteSession = {
    active: boolean;
    /** 进入时列表面板是不是已经开着：退出时只收起自己打开的面板。 */
    panelWasOpen: boolean;
    /** 草稿里移除的条目 key，按移除的先后。 */
    removed: readonly string[];
    /** 撤销掉、还能重做的（最近撤销的在末尾）。 */
    undone: readonly string[];
    /** 已经退出、写入还没回来的各批。 */
    committing: readonly (readonly string[])[];
};

export const IDLE_DELETE_SESSION: BravaisDeleteSession = {
    active: false,
    panelWasOpen: false,
    removed: [],
    undone: [],
    committing: [],
};

/** 墙和列表上要藏起来的条目：草稿里的与写入中的。 */
export const hiddenDeleteKeys = (session: BravaisDeleteSession): ReadonlySet<string> => (
    new Set([...session.removed, ...session.committing.flat()])
);

export const enterDeleteSession = (session: BravaisDeleteSession, panelWasOpen: boolean): BravaisDeleteSession => (
    session.active ? session : { ...session, active: true, panelWasOpen, removed: [], undone: [] }
);

export const removeInDeleteSession = (session: BravaisDeleteSession, key: string): BravaisDeleteSession => (
    !session.active || hiddenDeleteKeys(session).has(key)
        ? session
        : { ...session, removed: [...session.removed, key], undone: [] }
);

export const undoDeleteSession = (session: BravaisDeleteSession): BravaisDeleteSession => {
    const last = session.removed.at(-1);
    return session.active && last !== undefined
        ? { ...session, removed: session.removed.slice(0, -1), undone: [...session.undone, last] }
        : session;
};

export const redoDeleteSession = (session: BravaisDeleteSession): BravaisDeleteSession => {
    const next = session.undone.at(-1);
    return session.active && next !== undefined
        ? { ...session, removed: [...session.removed, next], undone: session.undone.slice(0, -1) }
        : session;
};

/** 退出模式：草稿成为写入中的一批（空草稿不写）。返回要写入的那一批（没有就是空数组）。 */
export const exitDeleteSession = (session: BravaisDeleteSession): { session: BravaisDeleteSession; batch: readonly string[] } => {
    if (!session.active) return { session, batch: [] };
    const batch = session.removed;
    return {
        session: {
            active: false,
            panelWasOpen: false,
            removed: [],
            undone: [],
            committing: batch.length > 0 ? [...session.committing, batch] : session.committing,
        },
        batch,
    };
};

/** 一批写入回来了（成功或失败都一样）：放开它。 */
export const settleDeleteBatch = (session: BravaisDeleteSession, batch: readonly string[]): BravaisDeleteSession => {
    const index = session.committing.indexOf(batch);
    return index < 0 ? session : { ...session, committing: session.committing.filter((_, at) => at !== index) };
};
