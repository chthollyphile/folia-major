import { createElement, useLayoutEffect, useMemo, useRef, useState, type FC } from 'react';
import { useTranslation } from 'react-i18next';
import { findLatestActiveLineIndex } from '../../../utils/appPlaybackHelpers';
import { resolveLyricSeekMediaTime } from '../../../utils/lyrics/lyricSeekTime';
import type { AppOverlaysModel } from '../../app/overlays/buildAppOverlaysModel';
import type { LyricsTimelineModalProps } from '../LyricsTimelineModal';
import { backgroundLock, useBackgroundLock, type BackgroundLock } from '../../visualizer/songBackground/control';

// Keep the lyric clock and the existing seek callback in the player. The panel sees only cue rows.
type Row = { startTime: number; fullText: string; translation?: string };
type Song = {
    type: 'song'; id: string; lines: Row[]; active: number; daylight: boolean; disabled: boolean;
    accent?: string;
    lock: BackgroundLock;
    labels: Record<'title' | 'empty' | 'find' | 'noMatch' | 'follow' | 'timestamps'
        | 'lockBackground' | 'lockHint' | 'lockFailed'
        | 'start' | 'stop' | 'black' | 'resume' | 'preview' | 'screen' | 'fullscreen' | 'windowed' | 'failed' | 'fallback', string>;
};
type Update = Song | { type: 'current'; id: string; active: number }
    | { type: 'disabled'; id: string; disabled: boolean } | { type: 'close' | 'focus' };
type Action = { owner: string; type: 'closed' } | { owner: string; type: 'seek'; id: string; index: number }
    | { owner: string; type: 'lock'; token: string; value: boolean };
export interface TimelineBridge {
    publish(owner: string, update: Update): void;
    listen(callback: (action: Action) => void): () => void;
    toggleTimestamps(): void;
}

function DesktopTimeline({ bridge, ...props }: LyricsTimelineModalProps & { bridge: TimelineBridge }) {
    const { t } = useTranslation();
    const lock = useBackgroundLock();
    const { lyrics, currentTime, isDaylight, disabled = false } = props;
    const accent = props.theme?.accentColor;
    const owner = useMemo(() => crypto.randomUUID(), []);
    const sourceLines = props.duration > 0 ? lyrics?.lines : undefined;
    const { id, lines } = useMemo(() => ({ id: crypto.randomUUID(), lines: sourceLines }), [sourceLines]);
    const latest = useRef({ props, id, lines });
    useLayoutEffect(() => { latest.current = { props, id, lines }; });
    useLayoutEffect(() => {
        const focus = () => bridge.publish(owner, { type: 'focus' });
        window.addEventListener(openEvent, focus);
        const unsubscribe = bridge.listen(action => {
            if (action.owner !== owner) return;
            const state = latest.current;
            if (action.type === 'closed') {
                state.props.onClose();
            } else if (action.type === 'lock') {
                backgroundLock.set(action.token, action.value);
            } else if (!state.props.disabled && action.id === state.id && Number.isInteger(action.index)) {
                const row = state.lines?.[action.index];
                if (row && Number.isFinite(row.startTime)) state.props.onSeek(row.startTime);
            }
        });
        return () => {
            window.removeEventListener(openEvent, focus);
            unsubscribe();
            bridge.publish(owner, { type: 'close' });
        };
    }, [bridge, owner]);

    useLayoutEffect(() => {
        const activeAt = (time: number) => lines ? findLatestActiveLineIndex(lines, time) : -1;
        let active = activeAt(currentTime.get());
        bridge.publish(owner, {
            type: 'song', id, active, accent, lock, daylight: isDaylight, disabled: Boolean(latest.current.props.disabled),
            lines: (lines ?? []).map(({ startTime, fullText, translation }) => ({ startTime, fullText, translation })),
            labels: {
                title: t('timeline.title'), empty: t('timeline.noLyrics'), find: t('timeline.find'),
                lockBackground: t('timeline.lockBackground'), lockHint: t('timeline.lockHint'), lockFailed: t('timeline.lockFailed'),
                follow: t('timeline.follow'), timestamps: t('timeline.timestamps'), noMatch: t('libraryBravaisHome.noMatch'),
                start: t('timeline.start'), stop: t('timeline.stop'), black: t('timeline.black'), resume: t('timeline.resume'),
                preview: t('timeline.preview'), screen: t('timeline.screen'), fullscreen: t('timeline.fullscreen'),
                windowed: t('timeline.windowed'), failed: t('timeline.failed'), fallback: t('timeline.fallback'),
            },
        });
        return currentTime.on('change', time => {
            const next = activeAt(time);
            if (next === active) return;
            active = next;
            bridge.publish(owner, { type: 'current', id, active });
        });
    }, [bridge, owner, id, lines, currentTime, isDaylight, accent, t, lock]);

    useLayoutEffect(() => {
        bridge.publish(owner, { type: 'disabled', id, disabled });
    }, [bridge, owner, id, disabled]);
    return null;
}

// The bar and the Lattice poster replace one another. They can request the native timeline,
// but only the stable overlay layer owns it and supplies live playback callbacks.
const openEvent = 'folia:open-lyric-timeline';
export function DesktopTimelineHost({ controls }: { controls: NonNullable<AppOverlaysModel['floatingControls']> }) {
    const [open, setOpen] = useState(false);
    useLayoutEffect(() => {
        const show = () => setOpen(true);
        window.addEventListener(openEvent, show);
        return () => window.removeEventListener(openEvent, show);
    }, []);
    const bridge = window.electron?.lyricTimeline;
    if (!open || !bridge) return null;
    const { currentTime, lyricCurrentTime, duration, lyrics, isDaylight, theme, controlsDisabled, onSeek } = controls;
    const clock = lyricCurrentTime ?? currentTime;
    return createElement(DesktopTimeline, {
        bridge, isOpen: true, onClose: () => setOpen(false), duration, lyrics, isDaylight, theme,
        currentTime: clock, disabled: controlsDisabled,
        onSeek: (time: number) => {
            const target = resolveLyricSeekMediaTime(time, {
                mediaTimeSec: currentTime.get(), lyricTimeSec: clock.get(), durationSec: duration,
            });
            if (target !== null) onSeek(target);
        },
    });
}

export function withDesktopTimeline(Inline: FC<LyricsTimelineModalProps>): FC<LyricsTimelineModalProps> {
    return function LyricsTimeline(props) {
        const bridge = window.electron?.lyricTimeline;
        const { isOpen, onClose } = props;
        useLayoutEffect(() => {
            if (!bridge || !isOpen) return;
            window.dispatchEvent(new Event(openEvent));
            onClose();
        }, [bridge, isOpen, onClose]);
        return bridge ? null : createElement(Inline, props);
    };
}
