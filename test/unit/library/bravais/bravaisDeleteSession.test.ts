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
} from '@/library/suites/bravais/bravaisDeleteSession';

// test/unit/library/bravais/bravaisDeleteSession.test.ts
// 删除模式的草稿：按 X、撤销、重做、退出成为写入中的一批、写入回来放开。所有先后顺序由 test/formal 的模型穷举，这里是几条具体的走法。

const sorted = (keys: Iterable<string>) => [...keys].sort();

describe('bravais delete session', () => {
    it('hides removed songs, undoes the last one first and redoes in order', () => {
        let session = enterDeleteSession(IDLE_DELETE_SESSION, false);
        session = removeInDeleteSession(session, 'a');
        session = removeInDeleteSession(session, 'b');
        expect(sorted(hiddenDeleteKeys(session))).toEqual(['a', 'b']);
        session = undoDeleteSession(session);
        expect(session.removed).toEqual(['a']);
        expect(session.undone).toEqual(['b']);
        session = redoDeleteSession(session);
        expect(session.removed).toEqual(['a', 'b']);
        expect(session.undone).toEqual([]);
    });

    it('drops the redo stack on a new removal', () => {
        let session = enterDeleteSession(IDLE_DELETE_SESSION, false);
        session = removeInDeleteSession(session, 'a');
        session = undoDeleteSession(session);
        session = removeInDeleteSession(session, 'c');
        expect(session.removed).toEqual(['c']);
        expect(redoDeleteSession(session)).toBe(session);
    });

    it('ignores removals while the mode is off and a second X on a hidden song', () => {
        expect(removeInDeleteSession(IDLE_DELETE_SESSION, 'a')).toBe(IDLE_DELETE_SESSION);
        const session = removeInDeleteSession(enterDeleteSession(IDLE_DELETE_SESSION, false), 'a');
        expect(removeInDeleteSession(session, 'a')).toBe(session);
    });

    it('turns the draft into one batch on exit, keeps it hidden until it settles and remembers the panel', () => {
        let session = enterDeleteSession(IDLE_DELETE_SESSION, true);
        expect(session.panelWasOpen).toBe(true);
        session = removeInDeleteSession(session, 'a');
        session = removeInDeleteSession(session, 'b');
        const exited = exitDeleteSession(session);
        expect(exited.batch).toEqual(['a', 'b']);
        expect(exited.session.active).toBe(false);
        expect(sorted(hiddenDeleteKeys(exited.session))).toEqual(['a', 'b']);
        const settled = settleDeleteBatch(exited.session, exited.batch);
        expect(hiddenDeleteKeys(settled).size).toBe(0);
    });

    it('writes nothing when the draft is empty', () => {
        const exited = exitDeleteSession(enterDeleteSession(IDLE_DELETE_SESSION, false));
        expect(exited.batch).toEqual([]);
        expect(exited.session.committing).toEqual([]);
        expect(exitDeleteSession(IDLE_DELETE_SESSION).session).toBe(IDLE_DELETE_SESSION);
    });
});
