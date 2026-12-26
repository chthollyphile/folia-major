import type React from 'react';
import { useMemo, useRef } from 'react';
import { useInteractionSettingsStore } from '../../../../stores/useInteractionSettingsStore';
import { useVisualizerSettingsStore } from '../../../../stores/useVisualizerSettingsStore';

// src/components/app/playback/bridges/usePlayerGestures.ts
// The player page's Folia-Lite gestures: double tap toggles pause/play, a horizontal swipe goes
// to the previous (right) or next (left) song. Pointer events cover mouse, touch and pen; buttons,
// links and visuals that own their own drag/click are left alone, and the interaction setting can
// turn the whole recognizer off.

/** A horizontal drag at least this long (CSS px) on the player page is a swipe. */
export const PLAYER_GESTURE_SWIPE_PX = 48;
/** A swipe has to finish within this many ms. */
export const PLAYER_GESTURE_SWIPE_MAX_MS = 1200;
/** A tap stays inside this many CSS px (each axis) for this long. */
export const PLAYER_GESTURE_TAP_MAX_PX = 16;
export const PLAYER_GESTURE_TAP_MAX_MS = 420;
/** A tap ending this soon after the previous tap is a double tap. */
export const PLAYER_GESTURE_DOUBLE_TAP_MS = 300;

export type PlayerGestureAction = 'none' | 'tap' | 'double-tap' | 'next' | 'previous';

/**
 * What a pointer gesture that started `dx`/`dy` away and ended after `elapsed` ms means. A tap
 * only becomes a double tap when it ends within PLAYER_GESTURE_DOUBLE_TAP_MS of the previous tap.
 */
export const classifyPlayerGesture = (
    dx: number,
    dy: number,
    elapsed: number,
    sinceLastTap: number | null,
): PlayerGestureAction => {
    if (Math.abs(dx) > PLAYER_GESTURE_SWIPE_PX && Math.abs(dx) > Math.abs(dy) * 1.1 && elapsed < PLAYER_GESTURE_SWIPE_MAX_MS) {
        return dx > 0 ? 'previous' : 'next';
    }
    if (Math.abs(dx) <= PLAYER_GESTURE_TAP_MAX_PX && Math.abs(dy) <= PLAYER_GESTURE_TAP_MAX_PX && elapsed <= PLAYER_GESTURE_TAP_MAX_MS) {
        return sinceLastTap !== null && sinceLastTap < PLAYER_GESTURE_DOUBLE_TAP_MS ? 'double-tap' : 'tap';
    }
    return 'none';
};

const GESTURE_BLOCKED_SELECTOR = [
    'button', 'a', 'input', 'select', 'textarea', 'label', '[contenteditable="true"]', '[role="button"]',
    '[data-gesture-ignore]', '[data-scene]', '[data-scene-surface]', '[data-takes-drag]',
    // Mod player layers own their touches only when their definition declares it. Other mod hosts are
    // controls: a drag starting in one is never a player swipe.
    '[data-folium-touch-gestures]',
    '[data-folium-kind]:not([data-folium-kind="visualizer"]):not([data-folium-kind="background"])',
].join(',');

/** Builtin visuals that turn a drag or a click into their own action. */
const GESTURE_BLOCKED_MODES: ReadonlySet<string> = new Set(['monet', 'machi']);

/**
 * Whether this pointer press belongs to a widget or visual that handles its own drag/click.
 * `path` is the event's composed path: an open ShadowRoot retargets its inner control to the host
 * for `target`, so only the composed path can still see a button (or a gesture-ignoring line) inside.
 */
export const isPlayerGestureBlocked = (
    target: EventTarget | null,
    mode: string,
    path: readonly EventTarget[] = target === null ? [] : [target],
): boolean => {
    if (GESTURE_BLOCKED_MODES.has(mode)) return true;
    if (typeof Element === 'undefined') return false;
    return path.some(node => node instanceof Element && node.closest(GESTURE_BLOCKED_SELECTOR) !== null);
};

interface GestureStart {
    id: number;
    x: number;
    y: number;
    time: number;
}

export interface PlayerGestureOptions {
    /** The player page is on screen (not a stage playback and not another view). */
    active: boolean;
    onTogglePlay: () => void;
    onNext: () => unknown;
    onPrevious: () => unknown;
}

export interface PlayerGestureHandlers {
    onPointerDown: (event: React.PointerEvent<HTMLDivElement>) => void;
    onPointerMove: (event: React.PointerEvent<HTMLDivElement>) => void;
    onPointerUp: (event: React.PointerEvent<HTMLDivElement>) => void;
    onPointerCancel: (event: React.PointerEvent<HTMLDivElement>) => void;
}

/**
 * Builds the pointer handlers for the player surface. `style` holds the touch-action the browser
 * needs when gestures are on so a finger swipe is not taken as a page scroll.
 */
export const usePlayerGestures = ({ active, onTogglePlay, onNext, onPrevious }: PlayerGestureOptions): {
    handlers: PlayerGestureHandlers;
    style: React.CSSProperties | undefined;
} => {
    const enabledSetting = useInteractionSettingsStore(state => state.playerGesturesEnabled);
    const mode = useVisualizerSettingsStore(state => state.visualizerMode);
    const gestureRef = useRef<GestureStart | null>(null);
    const lastTapRef = useRef<number | null>(null);
    const latest = useRef({ active: active && enabledSetting, mode, onTogglePlay, onNext, onPrevious });
    latest.current = { active: active && enabledSetting, mode, onTogglePlay, onNext, onPrevious };

    const handlers = useMemo<PlayerGestureHandlers>(() => ({
        onPointerDown: (event) => {
            const current = latest.current;
            if (!current.active) return;
            if (!event.isPrimary) return;
            if (event.pointerType === 'mouse' && event.button !== 0) return;
            if (event.defaultPrevented) return;
            if (isPlayerGestureBlocked(event.target, current.mode, event.nativeEvent.composedPath())) {
                gestureRef.current = null;
                lastTapRef.current = null;
                return;
            }
            gestureRef.current = { id: event.pointerId, x: event.clientX, y: event.clientY, time: Date.now() };
        },
        // Capture once the press is clearly a drag, not before: capture on pointerdown would move the
        // click of an ordinary lyric-line click onto the surface. A plain tap never captures.
        onPointerMove: (event) => {
            const start = gestureRef.current;
            if (!start || start.id !== event.pointerId) return;
            if (Math.abs(event.clientX - start.x) <= PLAYER_GESTURE_TAP_MAX_PX) return;
            try { event.currentTarget.setPointerCapture(event.pointerId); } catch { /* best effort */ }
        },
        onPointerUp: (event) => {
            const start = gestureRef.current;
            if (!start || start.id !== event.pointerId) return;
            gestureRef.current = null;
            const current = latest.current;
            if (!current.active) { lastTapRef.current = null; return; }
            const now = Date.now();
            const last = lastTapRef.current;
            const action = classifyPlayerGesture(
                event.clientX - start.x,
                event.clientY - start.y,
                now - start.time,
                last === null ? null : now - last,
            );
            if (action === 'tap') { lastTapRef.current = now; return; }
            lastTapRef.current = null;
            if (action === 'double-tap') current.onTogglePlay();
            else if (action === 'next') current.onNext();
            else if (action === 'previous') current.onPrevious();
        },
        onPointerCancel: (event) => {
            if (gestureRef.current?.id === event.pointerId) gestureRef.current = null;
            lastTapRef.current = null;
        },
    }), []);

    return {
        handlers,
        // No pointerdown.preventDefault(): that would also suppress the compatible mousedown/mouseup
        // that other player interactions listen for. Instead, make the gesture surface unselectable,
        // so a drag over lyrics does not start a text selection that the browser later cancels.
        style: active && enabledSetting ? { touchAction: 'none', userSelect: 'none' } : undefined,
    };
};
