import React, { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { clearFolderIgnore, LocalFolderReadDeniedError, LocalFolderUnavailableError } from '../../../../../services/localMusicService';
import { LOCAL_MUSIC_UPDATED_EVENT } from '../../../../../services/localMusicEvents';
import {
    ignoreFilePathInFolder,
    listLocalLibraryIgnoreRoots,
    readLocalLibraryIgnoreFile,
    saveLocalLibraryIgnoreFile,
    type LocalLibraryIgnoreRoot,
} from '../../../../../services/localLibraryIgnoreFiles';
import { setStatusMessage } from '../../../../../stores/useStatusMessageStore';
import { Button, Group, Link, Row, Status, TextArea, TextField, Value } from '../../kit';
import { IGNORE, O } from './options';

// src/components/modal/settings/pages/localLibrary/IgnoreRulesGroup.tsx
// The 忽略规则 group: under each imported folder, the .foliaignore files its last scan read, each one opened, edited
// and saved back to disk here (saving rescans the folder), a field to start a new one in the folder or a subfolder of
// it, and the subfolders ignored inside the app, each with a way back in. Read again whenever the library changes.

const SYNTAX_DOC_URL = `https://github.com/chthollyphile/folia-major/blob/main/docs/local-library-management.md#${encodeURIComponent('使用-foliaignore-排除内容')}`;

type Editor = { path: string; text: string; state: 'loading' | 'ready' | 'saving' };

/** A folder typed relative to the imported folder, as the snapshot writes it: `Root/a/b`, or the root for nothing. */
const folderPathInRoot = (rootFolderName: string, typed: string): string => {
    const relative = typed.replace(/\\/g, '/').split('/').map(part => part.trim()).filter(Boolean).join('/');
    return relative ? `${rootFolderName}/${relative}` : rootFolderName;
};

export const IgnoreRulesGroup: React.FC = () => {
    const { t } = useTranslation();
    const [roots, setRoots] = useState<LocalLibraryIgnoreRoot[] | null>(null);
    const [editor, setEditor] = useState<Editor | null>(null);
    const [newFolders, setNewFolders] = useState<Record<string, string>>({});
    const [unignoring, setUnignoring] = useState<string | null>(null);

    useEffect(() => {
        let alive = true;
        const load = () => {
            listLocalLibraryIgnoreRoots()
                .then(next => { if (alive) setRoots(next); })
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

    const openFile = async (path: string) => {
        setEditor({ path, text: '', state: 'loading' });
        try {
            const { access, text } = await readLocalLibraryIgnoreFile(path);
            if (text === null) {
                setEditor(null);
                if (access !== 'granted') sayAccessProblem(access);
                return;
            }
            setEditor(current => (current?.path === path ? { path, text, state: 'ready' } : current));
        } catch (error) {
            console.warn(`[LocalLibrarySettings] Reading "${path}" failed:`, error);
            setEditor(null);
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
        setNewFolders(current => ({ ...current, [root.rootFolderName]: '' }));
        // Always read from disk, never started empty: the list only has what the last scan recorded (an old snapshot
        // recorded nothing, a file made outside since is not in it), and saving overwrites the whole file. One that is
        // not there reads as empty.
        void openFile(path);
    };

    const save = async () => {
        if (!editor || editor.state !== 'ready') return;
        const { path, text } = editor;
        setEditor({ path, text, state: 'saving' });
        try {
            const result = await saveLocalLibraryIgnoreFile(path, text);
            if (result.status !== 'saved') {
                setEditor({ path, text, state: 'ready' });
                setStatusMessage({
                    type: 'error',
                    text: t(result.status === 'denied' ? 'options.localLibraryIgnoreWriteDenied' : 'options.localLibraryIgnoreUnavailable'),
                });
                return;
            }
            setEditor(null);
            setStatusMessage({
                type: result.rescanned ? 'success' : 'info',
                text: t(result.rescanned ? 'options.localLibraryIgnoreSaved' : 'options.localLibraryIgnoreSavedNoRescan', { path }),
            });
        } catch (error) {
            console.error(`[LocalLibrarySettings] Writing "${path}" failed:`, error);
            setEditor({ path, text, state: 'ready' });
            setStatusMessage({ type: 'error', text: t('options.localLibraryIgnoreWriteFailed') });
        }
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
            <Button onClick={() => setEditor(null)} disabled={editor?.state === 'saving'}>{t('options.localLibraryIgnoreClose')}</Button>
            <Button variant="primary" onClick={() => void save()} disabled={editor?.state !== 'ready'}>
                {t(editor?.state === 'saving' ? 'options.localLibraryIgnoreSaving' : 'options.localLibraryIgnoreSave')}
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
                                <Button onClick={() => void openFile(path)} disabled={editor?.state === 'saving'}>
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
                            <Button onClick={() => startNewFile(root)} disabled={editor?.state === 'saving'}>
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
        </Group>
    );
};

export default IgnoreRulesGroup;
