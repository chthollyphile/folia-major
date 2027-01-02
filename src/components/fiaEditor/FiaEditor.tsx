import React, { useLayoutEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useMotionValue } from 'framer-motion';
import { Pause, Play, Redo2, Undo2, Repeat1, LocateFixed, ListMusic, AudioLines } from 'lucide-react';
import { PlayerState, type Line, type LyricData } from '../../types';
import { lyricCurrentTime } from '../../stores/motionSignals';
import { usePlaybackStore } from '../../stores/usePlaybackStore';
import { buildTimedWords } from '../../utils/lyrics/estimatedLineTiming';
import { buildLyricFileBaseName, buildLyricFileContent, downloadLyricFile } from '../../services/lyricExport/lyricExportFiles';
import type { ExportableLyric } from '../../services/lyricExport/types';
import Sheet, { SheetButton } from '../shared/Sheet';
import { editTiming, ms, stamp } from './timing';
import { TranslationField } from './TranslationField';
import { OriginalLine } from './OriginalLine';
import { Timeline } from './Timeline';

// Changes remain local until the listener explicitly exports or imports the draft.
type Props = {
    entry: ExportableLyric;
    active: boolean;
    playable: boolean;
    isDaylight: boolean;
    apply?: (content: string, name: string) => Promise<boolean>;
    preview?: (lyrics: LyricData) => void;
    download?: (lyrics: LyricData) => void;
    close: () => void;
    seek: (time: number) => void;
    listenFrom?: (time: number) => void;
    toggle: () => void;
};

// Row identities stay stable for undo even when a phrase is dragged past its neighbours.
function buildLocator(lines: Line[]) {
    const ordered = lines.map(({ startTime }, row) => ({ startTime, row })).sort((a, b) => a.startTime - b.startTime);
    return (time: number) => {
        let low = 0;
        let high = ordered.length;
        while (low < high) {
            const mid = Math.floor((low + high) / 2);
            if (ordered[mid].startTime <= time) low = mid + 1;
            else high = mid;
        }
        return ordered[Math.max(0, low - 1)].row;
    };
}

const options = { includeTranslation: true, includeRomanization: true };
const field = 'block w-full rounded-xl bg-[var(--st-fill)] px-3 py-2 text-base text-[color:var(--st-t1)]';
const icon = 'grid size-8 shrink-0 place-items-center rounded-full transition-colors hover:bg-[var(--st-fill2)] disabled:opacity-30';
const blurOnEnter = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Enter' && !event.nativeEvent.isComposing) event.currentTarget.blur();
};

export default function FiaEditor({ entry, active, playable, isDaylight, apply, preview, download, close, seek, listenFrom, toggle }: Props) {
    const { t } = useTranslation();
    const localClock = useMotionValue(0);
    const clock = download ? localClock : lyricCurrentTime;
    const hostPlaying = usePlaybackStore(state => state.playerState === PlayerState.PLAYING);
    const [audioPlaying, setAudioPlaying] = useState(false);
    const playing = download ? audioPlaying : hostPlaying;
    const [loop, setLoop] = useState(false);
    const [editing, setEditing] = useState(false);
    const [audio, setAudio] = useState<File>();
    const input = useRef<HTMLInputElement>(null);
    const media = useRef<HTMLAudioElement>(null);
    const enabled = download ? Boolean(audio) : playable;
    React.useEffect(() => {
        const element = media.current;
        if (!audio || !element) return;
        const url = URL.createObjectURL(audio);
        element.src = url;
        return () => {
            element.pause();
            element.removeAttribute('src');
            URL.revokeObjectURL(url);
        };
    }, [audio]);
    const listen = (time?: number) => {
        if (!download) {
            if (time === undefined) toggle();
            else if (listenFrom) listenFrom(time);
            else seek(time);
            return;
        }
        const player = media.current;
        if (!player) return;
        if (time !== undefined) player.currentTime = time;
        if (time === undefined && !player.paused) player.pause();
        else void player.play().catch((error: unknown) => console.warn('[FiaEditor] Preview failed', error));
    };
    const [history, setHistory] = useState([entry.lyrics]);
    const [cursor, setCursor] = useState(0);
    const [discard, setDiscard] = useState(false);
    const [saving, setSaving] = useState(false);
    const [saveFailed, setSaveFailed] = useState(false);
    const lyrics = history[cursor];
    const locate = React.useMemo(() => buildLocator(lyrics.lines), [lyrics.lines]);
    const [selectedRow, setRow] = useState(() => locate(clock.get()));
    const [scrubRow, setScrubRow] = useState<number | null>(null);
    const [selectedWord, select] = useState(-1);
    const row = scrubRow ?? selectedRow;
    const word = scrubRow === null ? selectedWord : -1;
    const textClock = useMotionValue(clock.get());
    const current = useRef<HTMLButtonElement>(null);
    // Line-only FIA files get provisional handles. Keep unedited lines intact on export.
    const timelineLines = React.useMemo(() => lyrics.lines.map(item => (
        item.words.length || item.endTime <= item.startTime ? item : {
            ...item, words: buildTimedWords(item.fullText, item.startTime, item.endTime),
        }
    )), [lyrics.lines]);
    const line = timelineLines[row];
    const selected = line.words[word] ?? line;
    // Keep row indices stable while editing, but hand playback and exports chronological lines.
    const outputLyrics = React.useMemo(() => ({
        ...lyrics, lines: [...lyrics.lines].sort((a, b) => a.startTime - b.startTime),
    }), [lyrics]);
    const draft = { ...entry, lyrics: outputLyrics };
    const position = React.useCallback((time: number) => {
        if (download) {
            if (media.current && audio) media.current.currentTime = time;
            localClock.set(time);
        } else if (playable) seek(time);
    }, [download, audio, localClock, playable, seek]);

    // timeupdate alone can miss most of a short phrase. Sample the external audio on the same
    // cadence as the playhead, without rendering React on each frame.
    React.useEffect(() => {
        const player = media.current;
        if (!player || !audioPlaying) return;
        let frame: number;
        const sample = () => {
            localClock.set(player.currentTime);
            frame = requestAnimationFrame(sample);
        };
        frame = requestAnimationFrame(sample);
        return () => cancelAnimationFrame(frame);
    }, [audioPlaying, localClock]);

    const { startTime, endTime } = lyrics.lines[selectedRow];
    const canLoop = enabled && startTime >= 0 && endTime > startTime;
    React.useEffect(() => {
        if (!canLoop || !loop || !playing) return;
        const check = (time: number) => {
            if (time >= endTime || time < startTime) position(startTime);
        };
        check(clock.get());
        return clock.on('change', check);
    }, [clock, canLoop, loop, playing, startTime, endTime, position]);
    useLayoutEffect(() => {
        current.current?.scrollIntoView({ block: 'nearest' });
    }, [row]);

    const commit = (next: Line, index = -1, targetRow = row) => {
        if (next === timelineLines[targetRow]) return;
        const lines = [...lyrics.lines];
        const original = lines[targetRow];
        lines[targetRow] = index < 0 && !original.words.length && original.fullText === next.fullText
            ? { ...next, words: original.words } : next;
        const updated = { ...lyrics, lines };
        if (index >= 0) {
            updated.isWordByWord = true;
            if (updated.ttml) updated.ttml = { ...updated.ttml, timingMode: 'Word' };
        }
        const states = [...history.slice(0, cursor + 1), updated].slice(-101);
        setHistory(states);
        setCursor(states.length - 1);
    };
    const choose = (index: number, wordIndex = -1) => {
        setRow(index);
        select(wordIndex);
    };
    // Drag previews must not retarget the loop or overwrite an input being edited.
    const followTime = (time: number) => {
        if (loop || editing || document.activeElement instanceof HTMLInputElement) return;
        const next = locate(time);
        if (next !== selectedRow) choose(next);
    };
    const previewTime = (time: number | null) => {
        const next = time === null ? null : locate(time);
        if (next !== scrubRow) setScrubRow(next);
    };
    const seekTimeline = (time: number) => {
        choose(locate(time));
        position(time);
    };
    const restore = (index: number) => {
        setCursor(index);
        select(-1);
    };
    const save = async () => {
        if (!active || saving) return;
        setSaving(true);
        setSaveFailed(false);
        try {
            if (apply) {
                const saved = await apply(buildLyricFileContent(draft, 'fia', options), buildLyricFileBaseName(draft) + '.fia');
                if (!saved) {
                    setSaveFailed(true);
                    return;
                }
            } else preview?.(outputLyrics);
            close();
        } catch (error) {
            console.error('[FiaEditor] Could not apply lyrics', error);
            setSaveFailed(true);
        } finally {
            setSaving(false);
        }
    };
    const timeField = (edge: 'startTime' | 'endTime') => (
        <label className="flex min-w-0 items-center gap-1.5 rounded-full bg-[var(--st-fill)] px-3 py-1.5 text-xs text-[color:var(--st-t2)]">
            <span className="truncate">{t(edge === 'startTime' ? 'fia.from' : 'fia.to')}</span>
            <input type="number" step={1} min={0} key={ms(selected[edge])} defaultValue={ms(selected[edge])}
                aria-label={t(edge === 'startTime' ? 'fia.start' : 'fia.end')}
                className="w-20 min-w-0 bg-transparent text-right text-sm font-medium tabular-nums text-[color:var(--st-t1)]" onKeyDown={blurOnEnter}
                onBlur={event => {
                    if (event.currentTarget.valueAsNumber === ms(selected[edge])) return;
                    const next = editTiming(line, word, edge, event.currentTarget.valueAsNumber / 1000);
                    event.currentTarget.value = String(ms((next.words[word] ?? next)[edge]));
                    commit(next, word);
                }} />
            <span>ms</span>
        </label>
    );
    return (
        <Sheet
            isOpen isDaylight={isDaylight} size="xl" title={t('fia.title')} subtitle={entry.song.title}
            closeDisabled={saving}
            titleLead={<ListMusic size={18} />}
            headerActions={<>
                <button className={icon} disabled={saving || !cursor} onClick={() => restore(cursor - 1)} aria-label={t('fia.undo')} title={t('fia.undo')}><Undo2 size={17} /></button>
                <button className={icon} disabled={saving || cursor === history.length - 1} onClick={() => restore(cursor + 1)} aria-label={t('fia.redo')} title={t('fia.redo')}><Redo2 size={17} /></button>
            </>}
            onClose={() => lyrics === entry.lyrics && !(document.activeElement instanceof HTMLInputElement) ? close() : setDiscard(true)}
            footerNote={saveFailed ? <span role="alert">{t('fia.applyFailed')}</span> : !active ? t('fia.switched') : apply ? t('fia.applyHint') : undefined}
            footer={discard ? (
                <>
                    <SheetButton onClick={() => setDiscard(false)}>{t('fia.keep')}</SheetButton>
                    <SheetButton variant="danger" onClick={close}>{t('fia.discard')}</SheetButton>
                </>
            ) : (
                <>
                    <SheetButton variant={download ? 'primary' : undefined} onClick={() => download ? download(outputLyrics) : downloadLyricFile(draft, 'fia', options)}>{t('fia.download')}</SheetButton>
                    {(apply || preview) && <SheetButton variant="primary" disabled={!active || saving} onClick={() => void save()}>{t(apply ? 'fia.apply' : 'fia.temporary')}</SheetButton>}
                </>
            )}
        >
            <div inert={saving} className="mt-2 grid gap-5 sm:grid-cols-[minmax(13rem,1fr)_2fr]">
                <div className="st-scroll h-32 overflow-y-auto rounded-2xl bg-[var(--st-fill)] p-1.5 sm:h-[310px]">
                    {lyrics.lines.map((item, i) => (
                        <button key={i} ref={i === row ? current : undefined} aria-pressed={i === row}
                            onClick={() => { choose(i); position(item.startTime); }}
                            className="flex w-full items-center gap-3 rounded-xl px-3 py-3 text-left text-sm hover:bg-[var(--st-fill)] aria-pressed:bg-[var(--st-card)] aria-pressed:font-medium aria-pressed:text-[color:var(--st-accent)]">
                            <span className="text-[11px] tabular-nums opacity-65">{stamp(item.startTime)}</span>
                            <span className="truncate">{item.fullText}</span>
                        </button>
                    ))}
                </div>
                <div className="flex min-w-0 flex-col items-center justify-between gap-3 py-1">
                    <div className="flex flex-wrap items-center justify-center gap-2">
                        <button className="rounded-full px-3 py-2 text-xs hover:bg-[var(--st-fill)] aria-pressed:bg-[var(--st-fill2)]" onClick={() => select(-1)} aria-pressed={word < 0}>{t('fia.line')}</button>
                        {timeField('startTime')}
                        {timeField('endTime')}
                        <button className="rounded-full bg-[var(--st-fill)] px-4 py-2 text-sm hover:bg-[var(--st-fill2)]" onClick={() => setEditing(!editing)}>
                            {t(editing ? 'fia.done' : 'fia.edit')}
                        </button>
                    </div>
                    {editing ? (
                        <div className="w-full space-y-2 text-xs text-[color:var(--st-t2)]">
                            <label className="block">
                                {t('fia.text')}
                                <input key={`${row}:${line.fullText}`} className={field} defaultValue={line.fullText} onKeyDown={blurOnEnter}
                                    onBlur={event => {
                                        const fullText = event.currentTarget.value;
                                        if (!fullText.trim() || fullText === line.fullText) {
                                            event.currentTarget.value = line.fullText;
                                            return;
                                        }
                                        select(-1);
                                        commit({ ...line, fullText, wordSegments: undefined, words: buildTimedWords(fullText, line.startTime, line.endTime) });
                                    }} />
                            </label>
                            <label className="block">
                                {t('fia.translation')}
                                <TranslationField key={row} line={line} commit={commit} />
                            </label>
                        </div>
                    ) : (
                        <OriginalLine key={row} line={line} word={word} select={select} clock={textClock} commit={commit} />
                    )}
                    <div className="flex w-full items-center justify-center gap-2">
                        {download && <>
                            <input ref={input} className="hidden" type="file" accept="audio/*" onChange={event => setAudio(event.target.files?.[0])} />
                            <audio ref={media} onPlay={() => setAudioPlaying(true)} onPause={() => setAudioPlaying(false)}
                                onTimeUpdate={event => localClock.set(event.currentTarget.currentTime)} />
                            <button className={icon} title={t('fia.audio')} aria-label={t('fia.audio')} onClick={() => input.current?.click()}><AudioLines size={18} /></button>
                        </>}
                        <button className="grid size-10 place-items-center rounded-full bg-[var(--st-t1)] text-[color:var(--st-win)] disabled:opacity-30"
                            disabled={!enabled} onClick={() => listen()} aria-label={t(playing ? 'fia.pause' : 'fia.play')}>
                            {playing ? <Pause size={17} /> : <Play size={17} />}
                        </button>
                        <button disabled={!enabled && !download} className="rounded-full bg-[var(--st-fill)] px-4 py-2 text-sm hover:bg-[var(--st-fill2)] disabled:opacity-40"
                            onClick={() => download && !audio ? input.current?.click() : listen(Math.max(loop ? line.startTime : 0, selected.startTime - 0.4))}>
                            {t(download && !audio ? 'fia.audio' : 'fia.listen')}
                        </button>
                        <button className="flex shrink-0 items-center gap-1.5 rounded-full px-3 py-2 text-sm hover:bg-[var(--st-fill)] disabled:opacity-40 aria-pressed:bg-[var(--st-accent)] aria-pressed:text-[color:var(--st-on-accent)]"
                            disabled={!canLoop} aria-pressed={loop && canLoop} aria-label={t('fia.loop')}
                            onClick={() => setLoop(!loop)}>
                            <Repeat1 size={16} /><span className="hidden lg:inline">{t('fia.loop')}</span>
                        </button>
                        <button className={icon} disabled={!enabled && !download} title={t('fia.locate')} aria-label={t('fia.locate')}
                            onClick={() => choose(locate(clock.get()))}><LocateFixed size={17} /></button>
                    </div>
                </div>
            </div>
            <div inert={saving} className="contents">
                <Timeline lines={timelineLines} row={row} choose={choose} word={word} commit={commit}
                    clock={clock} textClock={textClock} playing={playing && enabled} seek={seekTimeline}
                    followTime={followTime} previewTime={previewTime} />
            </div>
        </Sheet>
    );
}
