import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { SongResult } from '../../../types';
import { hasBlockingWindow, isTextEntryTarget } from '../../../utils/keyboardTargets';
import type { CollectionMutationController, LibraryEntryRef } from '../../core/collection/mutations/mutations.contract';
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
} from './bravaisDeleteSession';
import type { BravaisDeleteMode } from './bravaisSeamModels';
import { closeBravaisPanel, openBravaisPanel } from './bravaisPanelHistory';
import { useBravaisSeamStore } from './bravaisSeamLevel';
import { useBravaisUiStore } from './bravaisUiStore';
import type { useBravaisMutationNotice } from './useBravaisMutationNotice';

// src/library/suites/bravais/useBravaisDeleteMode.ts
// 集合页的删除模式（Folia 歌单）：进入时打开列表面板、墙翻成有限拼贴，列表行和磁贴上都有 X；按 X 只记进草稿
// （bravaisDeleteSession），Ctrl+Z / Ctrl+Shift+Z 与面板上的按钮撤销、重做；退出时整批写进歌单。
// 不管怎么退出（「完成」、Esc、‹ 或浏览器后退关掉面板、离开这一层、组件卸载）都是写入：草稿是用户已经按下的删除，
// 没有「放弃」这一条路。例外：退出应用、刷新页面时 React 不跑清理，草稿不写入（歌单的写入是 IndexedDB 异步事务，
// 页面卸载途中开不起来；在 pagehide 里补写试过，写不进去）。
// 进入时信息条若收起出屏，先恢复它，退出时再收回去。只移出歌单，不碰文件、曲库，也不碰播放队列。

type Notice = ReturnType<typeof useBravaisMutationNotice>;

/** 两次按 X 至少隔这么久：挡住双击的第二下，不挡有意的连点。 */
const REMOVE_REPEAT_GUARD_MS = 250;

export const useBravaisDeleteMode = ({
    layerKey,
    enabled,
    isActive,
    mutations,
    trackByKey,
    notice,
}: {
    layerKey: string;
    /** 这个集合能进删除模式（Folia 歌单，suite 声明了 remove-entry，控制器也支持）。 */
    enabled: boolean;
    /** surface 此刻可交互：不可交互了（上面压了一层、离开）就退出并写入。 */
    isActive: boolean;
    mutations: CollectionMutationController | null;
    trackByKey: ReadonlyMap<string, SongResult>;
    notice: Notice;
}) => {
    const { t } = useTranslation();
    const [session, setSession] = useState<BravaisDeleteSession>(IDLE_DELETE_SESSION);
    // 退出可能发生在卸载的清理里：读写都经 ref，卸载后只改 ref、不再 setState。
    const sessionRef = useRef(session);
    const mountedRef = useRef(true);
    /** 进入时信息条是收起出屏的（进入时恢复了它，退出时收回去；模式里用户自己改过等级就不动）。 */
    const seamWasHiddenRef = useRef(false);
    /** 上一次按 X 的时刻：双击的第二下（行、磁贴会复用，第二下落在下一首上）与按住键的自动重复不算。 */
    const lastRemoveAtRef = useRef(-Infinity);
    const latest = useRef({ mutations, trackByKey, notice, t, layerKey });
    latest.current = { mutations, trackByKey, notice, t, layerKey };

    const apply = useCallback((next: BravaisDeleteSession) => {
        if (next === sessionRef.current) return;
        sessionRef.current = next;
        if (mountedRef.current) setSession(next);
    }, []);

    const commit = useCallback((batch: readonly string[]) => {
        const { mutations: controller, trackByKey: tracks, notice: notices, t: translate } = latest.current;
        const entries: LibraryEntryRef[] = batch.flatMap(key => {
            const track = tracks.get(key);
            return track ? [{ entryKey: key, track }] : [];
        });
        if (!controller || entries.length === 0) {
            apply(settleDeleteBatch(sessionRef.current, batch));
            return;
        }
        void notices.run(() => controller.removeEntries(entries)).then((result) => {
            // 成功时资源里已经没有它们，放开后不会闪回来；失败时它们重新出现，提示由 notice.run 给。
            apply(settleDeleteBatch(sessionRef.current, batch));
            if (result?.ok) notices.show(translate('libraryBravaisCollection.deleteModeSaved', { count: entries.length }), 'info');
        });
    }, [apply]);

    const exit = useCallback(() => {
        const current = sessionRef.current;
        if (!current.active) return;
        const { session: next, batch } = exitDeleteSession(current);
        apply(next);
        const key = latest.current.layerKey;
        if (!current.panelWasOpen && useBravaisUiStore.getState().panelFor === key) closeBravaisPanel();
        if (seamWasHiddenRef.current) {
            seamWasHiddenRef.current = false;
            useBravaisSeamStore.getState().setLevel('hidden');
        }
        if (batch.length > 0) commit(batch);
    }, [apply, commit]);

    const enter = useCallback(() => {
        if (!enabled || sessionRef.current.active) return;
        const key = latest.current.layerKey;
        const panelWasOpen = useBravaisUiStore.getState().panelFor === key;
        // 面板开着时缝按完整等级画（书脊、折叠都一样），等级本身不动，退出后回到原来的样子；只有收起出屏时先恢复，
        // 退出时再收回去。
        seamWasHiddenRef.current = useBravaisSeamStore.getState().level === 'hidden';
        if (seamWasHiddenRef.current) useBravaisSeamStore.getState().restore();
        openBravaisPanel(key);
        apply(enterDeleteSession(sessionRef.current, panelWasOpen));
    }, [apply, enabled]);

    const remove = useCallback((key: string) => {
        const now = performance.now();
        if (now - lastRemoveAtRef.current < REMOVE_REPEAT_GUARD_MS) return;
        lastRemoveAtRef.current = now;
        apply(removeInDeleteSession(sessionRef.current, key));
    }, [apply]);
    const undo = useCallback(() => apply(undoDeleteSession(sessionRef.current)), [apply]);
    const redo = useCallback(() => apply(redoDeleteSession(sessionRef.current)), [apply]);
    const toggle = useCallback(() => (sessionRef.current.active ? exit() : enter()), [enter, exit]);

    // 面板被关掉（Esc、‹、浏览器后退）、离开这一层、集合不再支持：退出并写入。
    const panelFor = useBravaisUiStore(state => state.panelFor);
    useEffect(() => {
        if (session.active && (!enabled || !isActive || panelFor !== layerKey)) exit();
    }, [enabled, exit, isActive, layerKey, panelFor, session.active]);

    // 模式里信息条等级被改过（收起、展开、换书脊）：那是用户自己的选择，退出时不再收回去。
    useEffect(() => {
        if (!session.active) return;
        return useBravaisSeamStore.subscribe((state, previous) => {
            if (state.level !== previous.level) seamWasHiddenRef.current = false;
        });
    }, [session.active]);

    useEffect(() => {
        mountedRef.current = true;
        return () => {
            exit();
            mountedRef.current = false;
        };
    }, [exit]);

    // 撤销 / 重做的快捷键（与排序编辑器一样）：输入框里的 Ctrl+Z 留给输入框自己，命令面板、对话框开着时也不接。
    useEffect(() => {
        if (!session.active || !isActive) return;
        const onKeyDown = (event: KeyboardEvent) => {
            if (event.defaultPrevented || !(event.ctrlKey || event.metaKey) || event.altKey) return;
            if (isTextEntryTarget(event.target) || hasBlockingWindow()) return;
            const key = event.key.toLowerCase();
            if (key !== 'z' && key !== 'y') return;
            event.preventDefault();
            event.stopPropagation();
            if (key === 'y' || event.shiftKey) redo();
            else undo();
        };
        document.addEventListener('keydown', onKeyDown);
        return () => document.removeEventListener('keydown', onKeyDown);
    }, [isActive, redo, session.active, undo]);

    const hidden = useMemo(() => hiddenDeleteKeys(session), [session]);
    const removedCount = session.removed.length;
    const canUndo = removedCount > 0;
    const canRedo = session.undone.length > 0;
    const model = useMemo<BravaisDeleteMode | undefined>(() => (session.active ? {
        title: t('libraryBravaisCollection.deleteModeTitle'),
        status: removedCount > 0
            ? t('libraryBravaisCollection.deleteModeCount', { count: removedCount })
            : t('libraryBravaisCollection.deleteModeHint'),
        doneLabel: t('libraryBravaisCollection.deleteModeDone'),
        undoLabel: t('libraryBravaisCollection.deleteModeUndo'),
        redoLabel: t('libraryBravaisCollection.deleteModeRedo'),
        removeLabel: title => t('libraryBravaisCollection.deleteModeRemoveItem', { title }),
        canUndo,
        canRedo,
        remove,
        undo,
        redo,
        exit,
    } : undefined), [canRedo, canUndo, exit, redo, remove, removedCount, session.active, t, undo]);

    return { active: session.active, hidden, model, toggle };
};
