import React, { useRef, useState } from 'react';
import { FileMusic } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { buildFoliaLyricDocument, parseFoliaLyricDocument, type FoliaLyricDocument } from '../../utils/lyrics/foliaLyricDocument';
import { triggerBlobDownload } from '../../services/lyricExport/lyricExportFiles';
import Sheet from '../shared/Sheet';
import FiaEditor from './FiaEditor';

// A separate file never enters the song library. Preserve the original envelope on save-as.
type OpenFile = { name: string; document: FoliaLyricDocument };

export default function FiaFileTool({ isDaylight, close }: { isDaylight: boolean; close?: () => void }) {
    const { t } = useTranslation();
    const input = useRef<HTMLInputElement>(null);
    const [file, setFile] = useState<OpenFile>();
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState(false);
    const read = async (source: File) => {
        if (busy) return;
        setBusy(true);
        setError(false);
        try {
            const text = (await source.text()).replace(/^\uFEFF/, '');
            const lyrics = parseFoliaLyricDocument(text);
            if (!lyrics?.lines.length) {
                setError(true);
                return;
            }
            const original = JSON.parse(text) as FoliaLyricDocument;
            setFile({ name: source.name, document: { ...original, lyrics } });
        } catch (reason) {
            console.warn('[FiaFileTool] Could not open file', reason);
            setError(true);
        } finally {
            setBusy(false);
        }
    };
    if (file) {
        const name = file.name.replace(/\.fia$/i, '');
        return (
            <FiaEditor active playable={false} isDaylight={isDaylight}
                entry={{ songKey: name, song: { title: file.name }, source: 'imported', lyrics: file.document.lyrics }}
                close={() => setFile(undefined)} toggle={() => undefined} seek={() => undefined}
                download={lyrics => {
                    const parsed = buildFoliaLyricDocument(lyrics);
                    const data = { ...file.document, exportedAt: parsed.exportedAt, lyrics: parsed.lyrics };
                    triggerBlobDownload(new Blob([JSON.stringify(data, null, 2) + '\n'], { type: 'application/json' }), name + '.edited.fia');
                }} />
        );
    }
    const pick = () => input.current?.click();
    const picker = (
        <div className="flex flex-col items-center gap-4 rounded-2xl p-8 text-center"
            onDragOver={event => event.preventDefault()}
            onDrop={event => {
                event.preventDefault();
                const source = event.dataTransfer.files.item(0);
                if (source) void read(source);
            }}>
            <FileMusic size={38} strokeWidth={1.4} />
            <h1 className="text-xl font-semibold">{t('fia.external')}</h1>
            <p className="text-sm opacity-70">{t('fia.fileHint')}</p>
            <input ref={input} type="file" className="hidden" accept=".fia" onChange={event => {
                const source = event.target.files?.[0];
                event.target.value = '';
                if (source) void read(source);
            }} />
            <button className="rounded-full bg-teal-700 px-6 py-2 text-sm font-medium text-white hover:bg-teal-600" disabled={busy} onClick={pick}>{t('fia.pick')}</button>
            {error && <p role="alert">{t('fia.failed')}</p>}
        </div>
    );
    if (close) return <Sheet isOpen isDaylight={isDaylight} title={t('fia.title')} onClose={close}>{picker}</Sheet>;
    return (
        <main className={`grid min-h-dvh place-items-center ${isDaylight ? 'bg-stone-100 text-zinc-900' : 'bg-zinc-950 text-white'}`}>
            <div className="rounded-3xl border border-current/10 bg-current/5">{picker}</div>
        </main>
    );
}
