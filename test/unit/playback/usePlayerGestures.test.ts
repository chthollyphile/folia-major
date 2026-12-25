// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
    classifyPlayerGesture,
    isPlayerGestureBlocked,
    usePlayerGestures,
    type PlayerGestureOptions,
} from '@/components/app/playback/bridges/usePlayerGestures';
import { useInteractionSettingsStore } from '@/stores/useInteractionSettingsStore';
import { useVisualizerSettingsStore } from '@/stores/useVisualizerSettingsStore';

// test/unit/playback/usePlayerGestures.test.ts
// The desktop player's Folia-Lite gestures: left/right swipes change song, double taps toggle
// playback, and controls or visuals that own a drag keep their pointer events.

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLElement;
let root: Root;

beforeEach(() => {
    useInteractionSettingsStore.setState({ playerGesturesEnabled: true });
    useVisualizerSettingsStore.setState({ visualizerMode: 'classic' });
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
});

afterEach(() => {
    act(() => root.unmount());
    host.remove();
    vi.restoreAllMocks();
});

interface PointerInit {
    x: number;
    y?: number;
    button?: number;
    pointerId?: number;
    pointerType?: string;
    isPrimary?: boolean;
}

const pointer = (type: string, { x, y = 0, button = 0, pointerId = 1, pointerType = 'mouse', isPrimary = true }: PointerInit) => {
    const event = new MouseEvent(type, { bubbles: true, cancelable: true, button, clientX: x, clientY: y });
    Object.defineProperties(event, {
        pointerId: { value: pointerId },
        pointerType: { value: pointerType },
        isPrimary: { value: isPrimary },
    });
    return event;
};

const fire = (target: Element, type: string, init: PointerInit) => {
    act(() => { target.dispatchEvent(pointer(type, init)); });
};

function renderSurface(overrides: Partial<PlayerGestureOptions> = {}) {
    const onTogglePlay = vi.fn();
    const onNext = vi.fn();
    const onPrevious = vi.fn();
    const options: PlayerGestureOptions = { active: true, onTogglePlay, onNext, onPrevious, ...overrides };
    const Harness = ({ value }: { value: PlayerGestureOptions }) => {
        const gesture = usePlayerGestures(value);
        return React.createElement(
            'div',
            { ...gesture.handlers, 'data-testid': 'surface', style: gesture.style },
            React.createElement('button', { 'data-testid': 'control' }, 'control'),
            React.createElement('span', { 'data-testid': 'blank' }, 'lyrics'),
        );
    };
    act(() => { root.render(React.createElement(Harness, { value: options })); });
    return {
        surface: host.querySelector('[data-testid="surface"]') as HTMLElement,
        control: host.querySelector('[data-testid="control"]') as HTMLElement,
        blank: host.querySelector('[data-testid="blank"]') as HTMLElement,
        onTogglePlay,
        onNext,
        onPrevious,
    };
}

describe('classifyPlayerGesture', () => {
    it('maps horizontal swipes to previous/next and refuses vertical drags', () => {
        expect(classifyPlayerGesture(80, 0, 200, null)).toBe('previous');
        expect(classifyPlayerGesture(-80, 0, 200, null)).toBe('next');
        expect(classifyPlayerGesture(80, 100, 200, null)).toBe('none');
        expect(classifyPlayerGesture(80, 0, 1200, null)).toBe('none');
    });

    it('turns a quick second tap into a double tap, but not a slow or moved one', () => {
        expect(classifyPlayerGesture(3, 3, 200, null)).toBe('tap');
        expect(classifyPlayerGesture(3, 3, 200, 299)).toBe('double-tap');
        expect(classifyPlayerGesture(3, 3, 200, 300)).toBe('tap');
        expect(classifyPlayerGesture(17, 0, 200, 100)).toBe('none');
    });
});

describe('isPlayerGestureBlocked', () => {
    it('lets a blank surface through but not controls or a visual that owns its drag', () => {
        const blank = document.createElement('div');
        const button = document.createElement('button');
        const drag = document.createElement('div');
        drag.setAttribute('data-takes-drag', '');
        const seekableLyric = document.createElement('div');
        seekableLyric.setAttribute('data-gesture-ignore', '');
        const modHost = document.createElement('div');
        modHost.setAttribute('data-folium-kind', 'visualizer');
        const declaredModHost = document.createElement('div');
        declaredModHost.setAttribute('data-folium-kind', 'visualizer');
        declaredModHost.setAttribute('data-folium-touch-gestures', '');
        const declaredBackground = document.createElement('div');
        declaredBackground.setAttribute('data-folium-kind', 'background');
        declaredBackground.setAttribute('data-folium-touch-gestures', '');
        const declaredStageLayer = document.createElement('div');
        declaredStageLayer.setAttribute('data-folium-kind', 'stage-layer');
        declaredStageLayer.setAttribute('data-folium-touch-gestures', '');
        const modControl = document.createElement('div');
        modControl.setAttribute('data-folium-kind', 'progress-button');
        expect(isPlayerGestureBlocked(blank, 'classic')).toBe(false);
        expect(isPlayerGestureBlocked(button, 'classic')).toBe(true);
        expect(isPlayerGestureBlocked(drag, 'classic')).toBe(true);
        expect(isPlayerGestureBlocked(seekableLyric, 'classic')).toBe(true);
        expect(isPlayerGestureBlocked(modHost, 'classic')).toBe(false);
        expect(isPlayerGestureBlocked(declaredModHost, 'classic')).toBe(true);
        expect(isPlayerGestureBlocked(declaredBackground, 'classic')).toBe(true);
        expect(isPlayerGestureBlocked(declaredStageLayer, 'classic')).toBe(true);
        expect(isPlayerGestureBlocked(modControl, 'classic')).toBe(true);
        expect(isPlayerGestureBlocked(blank, 'monet')).toBe(true);
        expect(isPlayerGestureBlocked(blank, 'diorama')).toBe(false);
        expect(isPlayerGestureBlocked(blank, 'machi')).toBe(true);
        expect(isPlayerGestureBlocked(blank, 'mod:probe')).toBe(false);
    });

    it('sees a control or gesture-ignoring line inside an open shadow root through the composed path', () => {
        const modHost = document.createElement('div');
        modHost.setAttribute('data-folium-kind', 'visualizer');
        const shadowHost = document.createElement('div');
        modHost.appendChild(shadowHost);
        const shadow = shadowHost.attachShadow({ mode: 'open' });
        const button = document.createElement('button');
        const seeking = document.createElement('div');
        seeking.setAttribute('data-gesture-ignore', '');
        shadow.append(button, seeking);
        const path = [button, shadow, shadowHost, modHost];
        expect(isPlayerGestureBlocked(shadowHost, 'mod:probe')).toBe(false);
        expect(isPlayerGestureBlocked(shadowHost, 'mod:probe', path)).toBe(true);
        expect(isPlayerGestureBlocked(shadowHost, 'mod:probe', [seeking, shadow, shadowHost, modHost])).toBe(true);
    });
});

describe('usePlayerGestures', () => {
    it('calls next on a left swipe and previous on a right swipe', () => {
        const { surface, blank, onNext, onPrevious } = renderSurface();
        fire(blank, 'pointerdown', { x: 200 });
        fire(blank, 'pointerup', { x: 120 });
        expect(onNext).toHaveBeenCalledTimes(1);
        expect(onPrevious).not.toHaveBeenCalled();

        fire(blank, 'pointerdown', { x: 120, pointerId: 2 });
        fire(blank, 'pointerup', { x: 200, pointerId: 2 });
        expect(onPrevious).toHaveBeenCalledTimes(1);
        expect(surface.style.touchAction).toBe('none');
    });

    it('toggles playback on a double tap but leaves a single tap to the surface click', () => {
        const { surface, onTogglePlay } = renderSurface();
        fire(surface, 'pointerdown', { x: 100 });
        fire(surface, 'pointerup', { x: 100 });
        expect(onTogglePlay).not.toHaveBeenCalled();
        fire(surface, 'pointerdown', { x: 100 });
        fire(surface, 'pointerup', { x: 100 });
        expect(onTogglePlay).toHaveBeenCalledTimes(1);
    });

    it('ignores controls, blocked visuals, disabled settings and inactive views', () => {
        const { control, onNext, onTogglePlay } = renderSurface();
        fire(control, 'pointerdown', { x: 200 });
        fire(control, 'pointerup', { x: 120 });
        expect(onNext).not.toHaveBeenCalled();

        act(() => { useVisualizerSettingsStore.setState({ visualizerMode: 'machi' }); });
        const blank = host.querySelector('[data-testid="blank"]') as HTMLElement;
        fire(blank, 'pointerdown', { x: 200 });
        fire(blank, 'pointerup', { x: 120 });
        expect(onNext).not.toHaveBeenCalled();

        act(() => { useVisualizerSettingsStore.setState({ visualizerMode: 'classic' }); });
        act(() => { useInteractionSettingsStore.setState({ playerGesturesEnabled: false }); });
        fire(blank, 'pointerdown', { x: 200 });
        fire(blank, 'pointerup', { x: 120 });
        expect(onNext).not.toHaveBeenCalled();

        act(() => { useInteractionSettingsStore.setState({ playerGesturesEnabled: true }); });
        const currentControl = host.querySelector('[data-testid="control"]') as HTMLElement;
        fire(currentControl, 'pointerdown', { x: 100 });
        fire(currentControl, 'pointerup', { x: 100 });
        fire(currentControl, 'pointerdown', { x: 100 });
        fire(currentControl, 'pointerup', { x: 100 });
        expect(onTogglePlay).not.toHaveBeenCalled();
    });

    it('does not let another pointer lifting cancel the active pointer gesture', () => {
        const { blank, onNext } = renderSurface();
        fire(blank, 'pointerdown', { x: 200, pointerId: 1 });
        fire(blank, 'pointerdown', { x: 300, pointerId: 2, isPrimary: false });
        fire(blank, 'pointerup', { x: 300, pointerId: 2, isPrimary: false });
        fire(blank, 'pointerup', { x: 120, pointerId: 1 });
        expect(onNext).toHaveBeenCalledTimes(1);
    });

    it('does nothing while inactive', () => {
        const { surface, onNext } = renderSurface({ active: false });
        fire(surface, 'pointerdown', { x: 200 });
        fire(surface, 'pointerup', { x: 120 });
        expect(onNext).not.toHaveBeenCalled();
        expect(surface.style.touchAction).not.toBe('none');
    });
});
