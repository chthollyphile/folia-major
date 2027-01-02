import { describe, expect, it } from 'vitest';
import {
    IDLE_DELETE_SESSION,
    enterDeleteSession,
    exitDeleteSession,
    hiddenDeleteKeys,
    redoDeleteSession,
    removeInDeleteSession,
    settleDeleteBatch,
    undoDeleteSession,
    type BravaisDeleteSession,
} from '../../src/library/suites/bravais/bravaisDeleteSession';
import { explore, type FormalAction, type FormalModel } from './explorer';

// test/formal/bravaisDeleteSession.model.test.ts
// Bravais 集合页删除模式（src/library/suites/bravais/bravaisDeleteSession.ts）的有界穷举模型。系统照 useBravaisDeleteMode
// 的接法搭：歌单里有三首（a、b、c）；进入、按 X、撤销、重做、退出（退出时草稿成为写入中的一批）；写入中的每一批可以成功
// （先从歌单里删掉，再 settle，与 removeEntries 在返回前提交给资源的顺序一致）或失败（歌单不变，再 settle）。
// 要保证的是：
//   - 同一个 key 不会同时在草稿和写入中的批里，也不会在两批里（不会被写两次）；
//   - 模式关着时草稿和重做栈都是空的；撤销栈与草稿没有交集；
//   - 屏幕上（歌单减去藏起来的）的歌：退出那一刻不变，成功的写入回来时不变（不闪回来），失败的写入回来时那几首重新出现；
//   - 按下 X 的歌在退出前都还能撤销回来（草稿没写进歌单）；
//   - 放着不管：写入都回来以后，模式关着时什么都不藏。

const SONGS = ['a', 'b', 'c'] as const;

interface System {
    session: BravaisDeleteSession;
    playlist: string[];
}

type Observed = {
    active: boolean;
    removed: readonly string[];
    undone: readonly string[];
    committing: readonly (readonly string[])[];
    playlist: string[];
    shown: string[];
};

const shown = (system: System) => {
    const hidden = hiddenDeleteKeys(system.session);
    return system.playlist.filter(key => !hidden.has(key));
};

const settle = (system: System, index: number, ok: boolean) => {
    const batch = system.session.committing[index];
    if (ok) system.playlist = system.playlist.filter(key => !batch.includes(key));
    system.session = settleDeleteBatch(system.session, batch);
};

const model: FormalModel<System, Observed> = {
    name: 'bravaisDeleteSession',
    setup: () => ({ session: IDLE_DELETE_SESSION, playlist: [...SONGS] }),
    actions: (system) => {
        const actions: FormalAction<System>[] = [];
        const { session } = system;
        if (!session.active) {
            actions.push({ label: 'enter', run: s => { s.session = enterDeleteSession(s.session, false); } });
        } else {
            // 已经藏起来的也给 X（列表或墙上可能还留着旧的一帧）：再按一次不能再记一遍。
            for (const key of system.playlist) {
                actions.push({ label: `x ${key}`, run: s => { s.session = removeInDeleteSession(s.session, key); } });
            }
            actions.push({ label: 'undo', run: s => { s.session = undoDeleteSession(s.session); } });
            actions.push({ label: 'redo', run: s => { s.session = redoDeleteSession(s.session); } });
            actions.push({ label: 'exit', run: s => { s.session = exitDeleteSession(s.session).session; } });
        }
        session.committing.forEach((batch, index) => {
            actions.push({ label: `ok ${batch.join('')}`, run: s => settle(s, index, true) });
            actions.push({ label: `fail ${batch.join('')}`, run: s => settle(s, index, false) });
        });
        return actions;
    },
    observe: system => ({
        active: system.session.active,
        removed: system.session.removed,
        undone: system.session.undone,
        committing: system.session.committing,
        playlist: [...system.playlist],
        shown: shown(system),
    }),
    invariants: {
        'a key is hidden at most once': (observed) => {
            const all = [...observed.removed, ...observed.committing.flat()];
            return new Set(all).size === all.length ? null : `重复：${all.join(',')}`;
        },
        'drafts only exist while the mode is on': observed => (
            observed.active || (observed.removed.length === 0 && observed.undone.length === 0) ? null : '模式关着还有草稿'
        ),
        'undone and removed do not overlap': observed => (
            observed.undone.some(key => observed.removed.includes(key)) ? '同一首既在草稿里又在重做栈里' : null
        ),
        'the draft is still in the playlist': observed => (
            observed.removed.every(key => observed.playlist.includes(key)) ? null : '草稿里的歌已经从歌单里没了（没退出就写了）'
        ),
    },
    transitions: {
        'leaving or a successful write does not flash rows back': (before, label, after) => {
            if (label !== 'exit' && !label.startsWith('ok ')) return null;
            return JSON.stringify(before.shown) === JSON.stringify(after.shown) ? null : `屏幕上的歌变了：${before.shown} → ${after.shown}`;
        },
        'a failed write brings its rows back': (before, label, after) => {
            if (!label.startsWith('fail ')) return null;
            const batch = label.slice(5).split('');
            return batch.every(key => after.shown.includes(key)) && before.playlist.join() === after.playlist.join()
                ? null
                : `失败的那批没回来：${after.shown}`;
        },
        'x hides exactly that song, and nothing when it is already hidden': (before, label, after) => {
            if (!label.startsWith('x ')) return null;
            const key = label.slice(2);
            if (!before.shown.includes(key)) return JSON.stringify(before) === JSON.stringify(after) ? null : `再按已藏起的 ${key} 改了状态`;
            return !after.shown.includes(key) && after.shown.length === before.shown.length - 1 ? null : `按了 ${key}：${before.shown} → ${after.shown}`;
        },
    },
    eventually: {
        'nothing stays hidden once writes are back and the mode is off': {
            drive: (system) => {
                if (system.session.active) system.session = exitDeleteSession(system.session).session;
                while (system.session.committing.length > 0) settle(system, 0, true);
            },
            holds: (observed, system) => (
                hiddenDeleteKeys(system.session).size === 0 && observed.shown.join() === observed.playlist.join() ? null : `还藏着：${[...hiddenDeleteKeys(system.session)]}`
            ),
        },
    },
    maxDepth: 12,
};

describe('bravais delete mode session (formal)', () => {
    it('keeps every property over all orders of enter, x, undo, redo, exit and write results', async () => {
        const result = await explore(model);
        expect(result.exhausted).toBe(true);
    });
});
