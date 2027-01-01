import React, { useLayoutEffect, useRef, useState } from 'react';
import type { MotionValue } from 'framer-motion';
import { useTranslation } from 'react-i18next';
import { Search, ScanLine } from 'lucide-react';
import PanelSlider from '../panelTab/controls/PanelSlider';
import type { Line } from '../../types';
import { editTiming, stamp, type Grip } from './timing';

// Every visible phrase and its words share the same song-time coordinates.
type Props = {
    lines: Line[];
    row: number;
    word: number;
    choose: (row: number, word: number) => void;
    commit: (line: Line, word: number, row: number) => void;
    clock: MotionValue<number>;
    playing: boolean;
    seek: (time: number) => void;
    textClock: MotionValue<number>;
    followTime: (time: number) => void;
    previewTime: (time: number | null) => void;
};

type Drag = {
    row: number;
    index: number;
    grip: Grip | 'pan' | 'seek' | 'strip';
    x: number;
    scroll: number;
    id: number;
};

const tool = 'grid size-8 shrink-0 place-items-center rounded-full hover:bg-[var(--st-fill2)] disabled:opacity-30 aria-pressed:bg-[var(--st-fill2)]';

export function Timeline({ lines, row, word, choose, commit, clock, playing, seek, textClock, followTime, previewTime }: Props) {
    const { t } = useTranslation();
    const [zoom, setZoom] = useState(160);
    const previousZoom = useRef(zoom);
    const zoomText = `${Number((zoom / 160).toFixed(2))}×`;
    const guide = useRef<HTMLSpanElement>(null);
    const pendingZoom = useRef(zoom);
    const lastZoom = useRef(-Infinity);
    const applyZoom = () => {
        if (pendingZoom.current !== zoom) setZoom(pendingZoom.current);
    };
    const previewZoom = (value: number) => {
        pendingZoom.current = 80 * 2 ** (value * 4);
        const now = performance.now();
        if (now - lastZoom.current < 80) return;
        lastZoom.current = now;
        applyZoom();
    };
    const [follow, setFollow] = useState(true);
    const browsing = useRef(false);
    const [page, setPage] = useState(0);
    const drag = useRef<Drag | null>(null);
    const trackLyrics = React.useEffectEvent(followTime);
    const viewport = useRef<HTMLDivElement>(null);
    const head = useRef<HTMLDivElement>(null);
    const output = useRef<HTMLOutputElement>(null);
    const line = lines[row];
    const focus = line.words[word] ?? line;
    const span = lines.reduce((end, item) => Math.max(end, item.endTime), 0) + 3;
    const step = zoom >= 640 ? 0.2 : zoom >= 240 ? 0.5 : zoom >= 100 ? 1 : 2;
    const first = Math.max(0, Math.floor((page - 1) * 600 / zoom / step));
    const last = Math.ceil((page + 4) * 600 / zoom / step);
    const timeAt = (x: number) => {
        const box = viewport.current;
        if (!box) return clock.get();
        return Math.max(0, Math.min(span, (x - box.getBoundingClientRect().left + box.scrollLeft) / zoom));
    };

    useLayoutEffect(() => {
        const box = viewport.current;
        if (!box || drag.current) return;
        const prior = previousZoom.current;
        previousZoom.current = zoom;
        if (prior !== zoom) {
            const x = focus.startTime * prior - box.scrollLeft;
            const anchor = x >= 0 && x < box.clientWidth ? x : box.clientWidth / 2;
            box.scrollLeft = (box.scrollLeft + anchor) * zoom / prior - anchor;
            return;
        }
        const x = focus.startTime * zoom;
        const playhead = textClock.get() * zoom;
        if (word < 0 && textClock.get() >= line.startTime && textClock.get() <= line.endTime
            && playhead >= box.scrollLeft && playhead < box.scrollLeft + box.clientWidth) return;
        if (x < box.scrollLeft + 24 || x > box.scrollLeft + box.clientWidth - 60) {
            box.scrollLeft = x - Math.min(box.clientWidth * 0.24, 150);
        }
    }, [zoom, row, focus.startTime, word, line.startTime, line.endTime, textClock]);

    useLayoutEffect(() => {
        if (!playing || !follow) browsing.current = false;
        const draw = (time: number) => {
            if (drag.current?.grip === 'seek') return;
            textClock.set(time);
            const x = time * zoom;
            if (head.current) head.current.style.transform = `translateX(${x}px)`;
            if (output.current) output.current.textContent = stamp(time);
            const box = viewport.current;
            if (!box || !follow || !playing || drag.current) return;
            const relative = x - box.scrollLeft;
            if (browsing.current && (relative < 0 || relative > box.clientWidth)) return;
            browsing.current = false;
            trackLyrics(time);
            if (relative < 0 || relative > box.clientWidth * 0.85) box.scrollLeft = x - box.clientWidth * 0.22;
        };
        draw(clock.get());
        return clock.on('change', draw);
    }, [clock, zoom, follow, playing, textClock]);

    const scrub = (time: number) => {
        textClock.set(time);
        previewTime(time);
        if (head.current) head.current.style.transform = `translateX(${time * zoom}px)`;
        if (output.current) output.current.textContent = stamp(time);
    };
    const begin = (event: React.PointerEvent, grip: Drag['grip'], index = -1, targetRow = row) => {
        if (event.button !== 0 || drag.current) return;
        event.stopPropagation();
        const box = viewport.current;
        if (!box) return;
        box.setPointerCapture(event.pointerId);
        drag.current = { row: targetRow, index, grip, x: event.clientX, scroll: box.scrollLeft, id: event.pointerId };
        if (grip === 'seek') scrub(timeAt(event.clientX));
        else if (grip !== 'pan' && grip !== 'strip') choose(targetRow, index);
    };
    // Paint only the dragged phrase, including neighbours sharing an edge. Restore the
    // original geometry before React applies the single edit or cancels the gesture.
    const paint = (owner: number, phrase: Line) => {
        viewport.current?.querySelectorAll<HTMLButtonElement>(`[data-phrase="${owner}"]`).forEach(button => {
            const part = phrase.words[Number(button.dataset.word)] ?? phrase;
            button.style.left = `${part.startTime * zoom}px`;
            button.style.width = `${Math.max(3, (part.endTime - part.startTime) * zoom - 2)}px`;
        });
    };
    const reset = () => {
        const action = drag.current;
        if (action && (action.grip === 'move' || action.grip === 'startTime' || action.grip === 'endTime')) {
            paint(action.row, lines[action.row]);
            if (guide.current) guide.current.textContent = t('fia.guide');
        }
        if (drag.current?.grip === 'seek') previewTime(null);
        drag.current = null;
    };
    const cancel = () => {
        if (drag.current?.grip === 'seek') scrub(clock.get());
        reset();
    };
    const update = (event: React.PointerEvent, finish: boolean) => {
        const action = drag.current;
        if (!action || action.id !== event.pointerId) return;
        const delta = event.clientX - action.x;
        const { grip, index } = action;
        if (grip === 'strip' || (grip === 'pan' && Math.abs(delta) > 3)) {
            browsing.current = playing;
            event.currentTarget.scrollLeft = action.scroll - delta;
        } else if (grip === 'pan' || grip === 'seek') {
            if (finish) {
                browsing.current = false;
                const time = timeAt(event.clientX);
                textClock.set(time);
                seek(time);
            } else if (grip === 'seek') scrub(timeAt(event.clientX));
        } else {
            const original = lines[action.row];
            const target = original.words[index] ?? original;
            const base = grip === 'endTime' ? target.endTime : target.startTime;
            const next = delta === 0 ? original : editTiming(original, index, grip, base + delta / zoom);
            if (finish) commit(next, index, action.row);
            else {
                paint(action.row, next);
                const detail = next.words[index] ?? next;
                if (guide.current) guide.current.textContent = stamp(detail.startTime) + ' – ' + stamp(detail.endTime);
            }
        }
        if (finish) reset();
    };
    const block = (owner: number, index: number, label: string, from: number, to: number) => (
        <button
            type="button" key={index} aria-pressed={owner === row && index === word}
            data-phrase={owner} data-word={index}
            title={`${label} · ${stamp(from)} – ${stamp(to)}`}
            className={`absolute flex cursor-grab items-center overflow-hidden rounded-lg text-[13px] font-medium active:cursor-grabbing ${index < 0 ? 'top-12 h-8' : 'top-[86px] h-12'} ${owner !== row ? 'bg-[var(--st-fill2)] text-[color:var(--st-t2)] hover:text-[color:var(--st-t1)]' : index === word ? 'z-10 bg-[var(--st-accent)] text-[color:var(--st-on-accent)]' : 'bg-[color-mix(in_srgb,var(--st-accent)_16%,var(--st-card))]'}`}
            style={{ left: from * zoom, width: Math.max(3, (to - from) * zoom - 2) }}
            onPointerDown={event => begin(event, 'move', index, owner)}
            onClick={() => choose(owner, index)}
        >
            <span className="grid h-full w-3 max-w-[30%] shrink-0 cursor-ew-resize place-items-center hover:bg-current/10" onPointerDown={event => begin(event, 'startTime', index, owner)}>
                <span className="h-3 w-0.5 rounded-full bg-current opacity-40" />
            </span>
            <span className="min-w-0 flex-1 truncate">{label}</span>
            <span className="grid h-full w-3 max-w-[30%] shrink-0 cursor-ew-resize place-items-center hover:bg-current/10" onPointerDown={event => begin(event, 'endTime', index, owner)}>
                <span className="h-3 w-0.5 rounded-full bg-current opacity-40" />
            </span>
        </button>
    );
    return (
        <section className="mt-4 text-xs" aria-label={t('fia.timeline')}>
            <div className="flex items-center gap-2 pb-2">
                <output ref={output} className="text-sm font-semibold tabular-nums text-[color:var(--st-accent)]" />
                <span ref={guide} className="mr-auto truncate text-[color:var(--st-t2)]">{t('fia.guide')}</span>
                <button aria-label={t('fia.follow')} title={t('fia.follow')} aria-pressed={follow} className={tool} onClick={() => setFollow(!follow)}><ScanLine size={16} /></button>
                <Search size={15} className="shrink-0 opacity-70" />
                <div className="w-24 shrink-0 sm:w-36">
                    <PanelSlider value={Math.log2(zoom / 80) / 4} label={t('fia.zoom')} valueText={zoomText}
                        onPreview={previewZoom} onCommit={applyZoom} />
                </div>
                <span className="w-10 text-right tabular-nums">{zoomText}</span>
            </div>
            <div ref={viewport} className="st-scroll touch-none overflow-x-auto overscroll-contain rounded-2xl bg-[var(--st-fill)]"
                onScroll={event => {
                    const next = Math.floor(event.currentTarget.scrollLeft / 600);
                    if (next !== page) setPage(next);
                }}
                onPointerMove={event => update(event, false)}
                onPointerUp={event => update(event, true)}
                onLostPointerCapture={cancel} onPointerCancel={cancel}>
                <div className="relative h-40 min-w-full cursor-grab select-none overflow-hidden active:cursor-grabbing"
                    style={{ width: span * zoom }}
                    onPointerDown={event => begin(event, 'pan')}>
                    <div className="absolute inset-x-0 top-0 h-6 cursor-ew-resize" onPointerDown={event => begin(event, 'seek')}>
                        {Array.from({ length: last - first }, (_, i) => (
                            <span key={first + i} className="absolute top-2 h-4 border-l border-[var(--st-line2)] pl-2 text-[11px] tabular-nums text-[color:var(--st-t2)]" style={{ left: (first + i) * step * zoom }}>
                                {stamp((first + i) * step)}
                            </span>
                        ))}
                    </div>
                    <div className="absolute inset-x-0 top-6 h-6 cursor-grab active:cursor-grabbing"
                        onPointerDown={event => begin(event, 'strip')}
                        style={{ background: 'repeating-linear-gradient(to right,var(--st-line2) 0 1px,transparent 1px ' + String(step * zoom / 5) + 'px) left 14px / 100% 6px no-repeat' }} />
                    {lines.map((phrase, i) => {
                        if (phrase.endTime < first * step || phrase.startTime > last * step) return null;
                        return (
                            <React.Fragment key={i}>
                                {block(i, -1, phrase.fullText, phrase.startTime, phrase.endTime)}
                                {phrase.words.map((part, j) => block(i, j, part.text, part.startTime, part.endTime))}
                            </React.Fragment>
                        );
                    })}
                    <div ref={head} title={t('fia.head')} onPointerDown={event => begin(event, 'seek')}
                        className="pointer-events-none absolute inset-y-0 left-0 z-20 w-0.5 bg-rose-500">
                        <span className="pointer-events-auto absolute -left-2 top-0 h-5 w-4 cursor-ew-resize rounded-b-full bg-rose-500" />
                    </div>
                </div>
            </div>
        </section>
    );
}
