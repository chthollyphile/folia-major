import React, { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { clearFolderIgnore, LocalFolderReadDeniedError, LocalFolderUnavailableError } from '../../../../../services/localMusicService';
import { LOCAL_MUSIC_UPDATED_EVENT } from '../../../../../services/localMusicEvents';
import {
    ignoreFilePathInFolder,
    listLocalLibraryIgnoreRoots,
    previewLocalLibraryIgnoreFile,
    readLocalLibraryIgnoreFile,
    saveLocalLibraryIgnoreFile,
    type LocalLibraryIgnoreRoot,
} from '../../../../../services/localLibraryIgnoreFiles';
import { setStatusMessage } from '../../../../../stores/useStatusMessageStore';
import ConfirmDialog from '../../../../shared/ConfirmDialog';
import { Button, Group, Link, Row, Status, TextArea, TextField, Value, useSettingsKitTheme } from '../../kit';
import { IGNORE, O } from './options';

// src/components/modal/settings/pages/localLibrary/IgnoreRulesGroup.tsx
// The 忽略规则 group: under each imported folder, the .foliaignore files its last scan read, each one opened, edited
// and saved back to disk here (saving rescans the folder), a field to start a new one in the folder or a subfolder of
// it, and the subfolders ignored inside the app, each with a way back in. Read again whenever the library changes.
// Reads come back in any order: only the answer to the latest request is shown. Edits not saved yet are not dropped
// for another file, a new one or closing without asking first. A save that would take songs out of the library (and
// out of playlists) says how many and asks first; one that takes none out goes straight through.

const SYNTAX_DOC_URL = `https://github.com/chthollyphile/folia-major/blob/main/docs/local-library-management.md#${encodeURIComponent('使用-foliaignore-排除内容')}`;

/** `original` is the text as read (or as last saved): the editor has changes of its own while `text` differs. */
/** `checking`: working out, before a save, which songs it would take out; `saving`: writing and rescanning. */
type Editor = { path: string; text: string; original: string; state: 'loading' | 'ready' | 'checking' | 'saving' };

const hasUnsavedChanges = (editor: Editor | null): boolean => editor?.state === 'ready' && editor.text !== editor.original;

/** A save under way (checked first, then written): nothing else may be opened, started or closed meanwhile. */
const isSaving = (editor: Editor | null): boolean => editor?.state === 'checking' || editor?.state === 'saving';

/** A save held back until the user agrees to the songs it takes out. */
type PendingRemoval = { path: string; text: string; original: string; count: number; inPlaylists: number };

/** A folder typed relative to the imported folder, as the snapshot writes it: `Root/a/b`, or the root for nothing. */
const folderPathInRoot = (rootFolderName: string, typed: string): string => {
    const relative = typed.replace(/\\/g, '/').split('/').map(part => part.trim()).filter(Boolean).join('/');
    return relative ? `${rootFolderName}/${relative}` : rootFolderName;
};

export const IgnoreRulesGroup: React.FC = () => {
    const { t } = useTranslation();
    const { isDaylight } = useSettingsKitTheme();
    const [roots, setRoots] = useState<LocalLibraryIgnoreRoot[] | null>(null);
    const [editor, setEditor] = useState<Editor | null>(null);
    const [newFolders, setNewFolders] = useState<Record<string, string>>({});
    const [unignoring, setUnignoring] = useState<string | null>(null);
    /** What to do once the user agrees to drop the editor's unsaved changes. */
    const [discardThen, setDiscardThen] = useState<(() => void) | null>(null);
    const [pendingRemoval, setPendingRemoval] = useState<PendingRemoval | null>(null);
    /** The file asked for last: a read that answers after another was asked for is dropped. */
    const requestedPath = useRef<string | null>(null);

    useEffect(() => {
        let alive = true;
        let latest = 0;
        const load = () => {
            const request = ++latest;
            listLocalLibraryIgnoreRoots()
                .then(next => { if (alive && request === latest) setRoots(next); })
                .catch((error: unknown) => console.warn('[LocalLibrarySettings] Listing the .foliaignore files failed:', error));
        };
        load();
        window.addEventListener(LOCAL_MUSIC_UPDATED_EVENT, load);
        return () => {
            alive = false;
            window.removeEventListener(LOCAL_MUSIC_UPDATED_EVENT, load);
        };
    }, []);

    const sayAccessProblem = (access: 'denied' | 'unavailable') => setStatusMessage({
        type: 'error',
        text: t(access === 'denied' ? 'options.localLibraryIgnoreReadDenied' : 'options.localLibraryIgnoreUnavailable'),
    });

    /** Runs `action` at once, or after asking when the open editor has changes not saved yet. */
    const afterUnsavedChanges = (action: () => void) => {
        if (hasUnsavedChanges(editor)) setDiscardThen(() => action);
        else action();
    };

    const closeEditor = () => {
        requestedPath.current = null;
        setEditor(null);
    };

    const openFile = async (path: string) => {
        requestedPath.current = path;
        setEditor({ path, text: '', original: '', state: 'loading' });
        const stillAsked = () => requestedPath.current === path;
        // Only the editor this read opened is replaced or closed: another file may have been opened meanwhile.
        const closeThis = () => setEditor(current => (current?.path === path ? null : current));
        try {
            const { access, text } = await readLocalLibraryIgnoreFile(path);
            if (!stillAsked()) return;
            if (text === null) {
                closeThis();
                if (access !== 'granted') sayAccessProblem(access);
                return;
            }
            setEditor(current => (current?.path === path ? { path, text, original: text, state: 'ready' } : current));
        } catch (error) {
            console.warn(`[LocalLibrarySettings] Reading "${path}" failed:`, error);
            if (!stillAsked()) return;
            closeThis();
            setStatusMessage({ type: 'error', text: t('options.localLibraryIgnoreReadFailed') });
        }
    };

    const startNewFile = (root: LocalLibraryIgnoreRoot) => {
        const folderPath = folderPathInRoot(root.rootFolderName, newFolders[root.rootFolderName] ?? '');
        if (!root.folderPaths.includes(folderPath)) {
            setStatusMessage({ type: 'error', text: t('options.localLibraryIgnoreNewMissingFolder', { folder: folderPath }) });
            return;
        }
        const path = ignoreFilePathInFolder(folderPath);
        if (editor?.path === path) return;
        afterUnsavedChanges(() => {
            setNewFolders(current => ({ ...current, [root.rootFolderName]: '' }));
            // Always read from disk, never started empty: the list only has what the last scan recorded (an old
            // snapshot recorded nothing, a file made outside since is not in it), and saving overwrites the whole
            // file. One that is not there reads as empty.
            void openFile(path);
        });
    };

    const write = async (path: string, text: string, original: string) => {
        setEditor({ path, text, original, state: 'saving' });
        try {
            const result = await saveLocalLibraryIgnoreFile(path, text);
            if (result.status !== 'saved') {
                setEditor({ path, text, original, state: 'ready' });
                setStatusMessage({
                    type: 'error',
                    text: t(result.status === 'denied' ? 'options.localLibraryIgnoreWriteDenied' : 'options.localLibraryIgnoreUnavailable'),
                });
                return;
            }
            closeEditor();
            setStatusMessage({
                type: result.rescanned ? 'success' : 'info',
                text: t(result.rescanned ? 'options.localLibraryIgnoreSaved' : 'options.localLibraryIgnoreSavedNoRescan', { path }),
            });
        } catch (error) {
            console.error(`[LocalLibrarySettings] Writing "${path}" failed:`, error);
            setEditor({ path, text, original, state: 'ready' });
            setStatusMessage({ type: 'error', text: t('options.localLibraryIgnoreWriteFailed') });
        }
    };

    // Works out first, writing nothing, which songs the rescan after the save would take out: none, it saves; some,
    // it asks (the editor keeps the text either way until the save goes through).
    const save = async () => {
        if (!editor || editor.state !== 'ready') return;
        const { path, text, original } = editor;
        const backToEditing = () => setEditor({ path, text, original, state: 'ready' });
        setEditor({ path, text, original, state: 'checking' });
        let preview: Awaited<ReturnType<typeof previewLocalLibraryIgnoreFile>>;
        try {
            preview = await previewLocalLibraryIgnoreFile(path, text);
        } catch (error) {
            console.error(`[LocalLibrarySettings] Working out what "${path}" would take out failed:`, error);
            backToEditing();
            setStatusMessage({ type: 'error', text: t('options.localLibraryIgnoreReadFailed') });
            return;
        }
        if (preview.status !== 'ready') {
            backToEditing();
            setStatusMessage({
                type: 'error',
                text: t(preview.status === 'denied' ? 'options.localLibraryIgnoreWriteDenied' : 'options.localLibraryIgnoreUnavailable'),
            });
            return;
        }
        if (preview.removedSongIds.length > 0) {
            backToEditing();
            setPendingRemoval({ path, text, original, count: preview.removedSongIds.length, inPlaylists: preview.inPlaylistCount });
            return;
        }
        await write(path, text, original);
    };

    const unignore = async (folderPath: string) => {
        setUnignoring(folderPath);
        try {
            await clearFolderIgnore(folderPath);
            setStatusMessage({ type: 'success', text: t('options.localLibraryUnignoreDone', { folder: folderPath }) });
        } catch (error) {
            console.error(`[LocalLibrarySettings] Taking "${folderPath}" back in failed:`, error);
            if (error instanceof LocalFolderReadDeniedError) sayAccessProblem('denied');
            // A lost handle (the flag stays on) or a folder unreadable during the rescan (the flag is off already, its
            // songs come in on the next scan that can read it): either way the folder could not be reached.
            else if (error instanceof LocalFolderUnavailableError) sayAccessProblem('unavailable');
            else setStatusMessage({ type: 'error', text: t('options.localLibraryUnignoreFailed') });
        } finally {
            setUnignoring(null);
        }
    };

    const editorRow = (path: string) => (
        <Row
            key={path}
            sub
            label={path}
            below={(
                <TextArea
                    value={editor?.text ?? ''}
                    placeholder={t('options.localLibraryIgnorePlaceholder')}
                    disabled={editor?.state !== 'ready'}
                    onChange={text => setEditor(current => (current ? { ...current, text } : current))}
                />
            )}
        >
            <Button onClick={() => afterUnsavedChanges(closeEditor)} disabled={isSaving(editor)}>
                {t('options.localLibraryIgnoreClose')}
            </Button>
            <Button variant="primary" onClick={() => void save()} disabled={editor?.state !== 'ready'}>
                {t(editor?.state === 'checking'
                    ? 'options.localLibraryIgnoreChecking'
                    : editor?.state === 'saving' ? 'options.localLibraryIgnoreSaving' : 'options.localLibraryIgnoreSave')}
            </Button>
        </Row>
    );

    const foot = (
        <>
            {t('options.localLibraryIgnoreSyntax')}{' '}
            <Link href={SYNTAX_DOC_URL}>{t('options.localLibraryIgnoreSyntaxLink')}</Link>
        </>
    );

    if (roots === null || roots.length === 0) {
        return (
            <Group def={IGNORE} foot={foot}>
                <Row option={O.ignoreFiles}>
                    <Status>{t(roots === null ? 'options.localLibraryIgnoreLoading' : 'options.localLibraryIgnoreNoFolders')}</Status>
                </Row>
            </Group>
        );
    }

    const ignoredFolders = roots.flatMap(root => root.ignoredFolderPaths);
    return (
        <Group def={IGNORE} foot={foot}>
            <Row option={O.ignoreFiles} hint={t('options.localLibraryIgnoreFilesDesc')} />
            {roots.map(root => {
                const editingNew = editor && editor.path.startsWith(`${root.rootFolderName}/`) && !root.ignoreFilePaths.includes(editor.path);
                return (
                    <React.Fragment key={root.rootFolderName}>
                        {root.ignoreFilePaths.length === 0 && (
                            <Row sub label={root.rootFolderName}>
                                <Value>{t(root.ignoreFilesRecorded ? 'options.localLibraryIgnoreNoFiles' : 'options.localLibraryIgnoreNotRecorded')}</Value>
                            </Row>
                        )}
                        {root.ignoreFilePaths.map(path => (editor?.path === path ? editorRow(path) : (
                            <Row key={path} sub label={path}>
                                <Button onClick={() => afterUnsavedChanges(() => void openFile(path))} disabled={isSaving(editor)}>
                                    {t('options.localLibraryIgnoreEdit')}
                                </Button>
                            </Row>
                        )))}
                        {editingNew && editorRow(editor.path)}
                        <Row sub label={t('options.localLibraryIgnoreNew', { folder: root.rootFolderName })}>
                            <TextField
                                value={newFolders[root.rootFolderName] ?? ''}
                                placeholder={t('options.localLibraryIgnoreNewPlaceholder')}
                                onChange={value => setNewFolders(current => ({ ...current, [root.rootFolderName]: value }))}
                            />
                            <Button onClick={() => startNewFile(root)} disabled={isSaving(editor)}>
                                {t('options.localLibraryIgnoreNewCreate')}
                            </Button>
                        </Row>
                    </React.Fragment>
                );
            })}
            <Row option={O.ignoredFolders} hint={t('options.localLibraryIgnoredFoldersDesc')}>
                {ignoredFolders.length === 0 && <Value>{t('options.localLibraryIgnoredFoldersNone')}</Value>}
            </Row>
            {ignoredFolders.map(folderPath => (
                <Row key={folderPath} sub label={folderPath}>
                    <Button onClick={() => void unignore(folderPath)} disabled={unignoring !== null}>
                        {t(unignoring === folderPath ? 'options.localLibraryUnignoring' : 'options.localLibraryUnignore')}
                    </Button>
                </Row>
            ))}
            <ConfirmDialog
                isOpen={pendingRemoval !== null}
                title={t('options.localLibraryIgnoreRemovalTitle')}
                description={pendingRemoval && (pendingRemoval.inPlaylists > 0
                    ? t('options.localLibraryIgnoreRemovalConfirm', { count: pendingRemoval.count, inPlaylists: pendingRemoval.inPlaylists })
                    : t('options.localLibraryIgnoreRemovalConfirmNoPlaylists', { count: pendingRemoval.count }))}
                confirmText={t('options.localLibraryIgnoreRemovalAction')}
                confirmVariant="danger"
                isDaylight={isDaylight}
                onConfirm={() => {
                    const removal = pendingRemoval;
                    setPendingRemoval(null);
                    if (removal) void write(removal.path, removal.text, removal.original);
                }}
                onClose={() => setPendingRemoval(null)}
            />
            <ConfirmDialog
                isOpen={discardThen !== null}
                title={t('options.localLibraryIgnoreDiscardTitle')}
                description={t('options.localLibraryIgnoreDiscardConfirm')}
                confirmText={t('options.localLibraryIgnoreDiscardAction')}
                confirmVariant="danger"
                isDaylight={isDaylight}
                onConfirm={() => {
                    const action = discardThen;
                    setDiscardThen(null);
                    action?.();
                }}
                onClose={() => setDiscardThen(null)}
            />
        </Group>
    );
};

export default IgnoreRulesGroup;
