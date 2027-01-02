// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PolaroidCard, type PolaroidCardProps } from '@/library/suites/grid/shared/PolaroidCard';
import { noteWallPress } from '@/components/wall/wallDoubleClick';
import { usePlaybackStore } from '@/stores/usePlaybackStore';
import { PlayerState, type SongResult } from '@/types';

// test/unit/gridView/polaroidCardDoubleClick.test.ts
// The grid's song cards play on a double click of the same card, as Bravais tiles do. The playback
// button and the other controls stay their own; double clicking the song already playing never pauses it.

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const song = {
    id: 1, name: 'Track 1', artists: [], album: { id: 1, name: 'Album' }, durationMs: 1000,
    sourceRef: { kind: 'local', mediaId: '1' },
} as unknown as SongResult;
const item = { id: 'track-1', name: 'Track 1', rawTrack: song };
const initialPlayback = usePlaybackStore.getState();

let host: HTMLElement | null = null;
let root: Root | null = null;

const clearPress = () => noteWallPress({ detail: 1 } as React.MouseEvent<Element>, '');
const fire = (target: Element, type: string, detail: number) => {
    act(() => { target.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, detail })); });
};
const doubleClick = (card: Element) => {
    fire(card, 'click', 1);
    fire(card, 'click', 2);
    fire(card, 'dblclick', 2);
};

const renderCard = (overrides: Partial<PolaroidCardProps> = {}) => {
    const props: PolaroidCardProps = {
        item, isDaylight: false, theme: {} as never, onSelect: vi.fn(), onCenter: vi.fn(),
        mode: 'tracks', t: (key: string) => key, cardWidth: 180, cardHeight: 240,
        ...overrides,
    };
    act(() => { root!.render(React.createElement(PolaroidCard, props)); });
    return props;
};
const cardElement = () => host!.firstElementChild!;

beforeEach(() => {
    vi.useFakeTimers();
    clearPress();
    usePlaybackStore.setState(initialPlayback, true);
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
});

afterEach(() => {
    act(() => root?.unmount());
    host?.remove();
    root = null;
    host = null;
    clearPress();
    vi.useRealTimers();
    vi.restoreAllMocks();
});

describe('PolaroidCard double-click playback', () => {
    it.each([false, true])('double-clicking the same song card calls onSelect once (fullBleed=%s)', (fullBleedCover) => {
        const { onSelect, onCenter } = renderCard({ fullBleedCover });
        const card = cardElement();
        fire(card, 'click', 1);
        expect(onCenter).toHaveBeenCalledTimes(1);
        expect(onSelect).not.toHaveBeenCalled();
        fire(card, 'click', 2);
        fire(card, 'dblclick', 2);
        expect(onSelect).toHaveBeenCalledTimes(1);
    });

    it('forgets the card when the first click lands on a control', () => {
        const onSelect = vi.fn();
        const onCollect = vi.fn();
        renderCard({ onSelect, onCollect });
        const card = cardElement();
        fire(card, 'click', 1);
        const collect = host!.querySelector('[data-grid-card-quick="collect"]')!;
        fire(collect, 'click', 1);
        expect(onCollect).toHaveBeenCalledTimes(1);
        // The second click slips off the control onto the card, and the browser sends the dblclick there.
        fire(card, 'click', 2);
        fire(card, 'dblclick', 2);
        expect(onSelect).not.toHaveBeenCalled();
    });

    it('never pauses the song already playing; a paused one can resume', () => {
        const onSelect = vi.fn();
        renderCard({ onSelect });
        const card = cardElement();
        usePlaybackStore.setState({ currentSong: song, playerState: PlayerState.PLAYING });
        doubleClick(card);
        expect(onSelect).not.toHaveBeenCalled();
        usePlaybackStore.setState({ playerState: PlayerState.PAUSED });
        doubleClick(card);
        expect(onSelect).toHaveBeenCalledTimes(1);
    });

    it('does not double-click-play while editing', () => {
        const onSelect = vi.fn();
        renderCard({ isEditMode: true, onSelect });
        doubleClick(cardElement());
        expect(onSelect).not.toHaveBeenCalled();
    });
});
