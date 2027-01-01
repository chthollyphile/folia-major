import React, { useCallback, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useReducedMotionFor } from '../../hooks/useReducedMotionFor';
import { createQueueLayout } from '../app/lattice/wallLayout';
import { MAX_RENDERED_INSTANCES, overlaps, toBounds, type Bounds, type QueueInstance } from '../wall/layout';
import { useWallCameraPan, type LatticeCamera } from '../wall/useWallCameraPan';
import { useWallPointerPan } from '../wall/useWallPointerPan';
import { findNearestInstance, pickAdjacentInstance, type WallDirection } from '../wall/wallNavigation';
import { cameraFromViewCenter, formatWorldTransform, getViewWorldBounds, viewCenterFromCamera } from '../wall/wallView';
import { useAvatarDoublePress } from './useAvatarDoublePress';
import { contributorFlight } from './contributorFlight';

// 头像复用 Lattice 的无限墙。焦点按墙上的副本定位，点亮状态按贡献者共享。
type Props = {
    count: number;
    renderTile: (index: number) => React.ReactNode;
    onPick: (index: number) => void;
    onProfile: (index: number) => void;
    locateRef: React.Ref<(index: number) => void>;
    nameAt: (index: number) => string;
    isLit: (index: number) => boolean;
};

const metrics = { cellSize: 34, gap: 8 };
const overscan = 256;
const arrows: Partial<Record<string, WallDirection>> = {
    ArrowUp: 'up', ArrowDown: 'down', ArrowLeft: 'left', ArrowRight: 'right',
};
const getWorldBounds = (camera: LatticeCamera, viewport: { width: number; height: number }) => {
    const view = { ...viewport, scale: camera.scale };
    return getViewWorldBounds(viewCenterFromCamera(camera, view), view);
};

export default function ContributorWall({ count, renderTile, onPick, onProfile, locateRef, nameAt, isLit }: Props) {
    const containerRef = useRef<HTMLDivElement>(null);
    const worldRef = useRef<HTMLDivElement>(null);
    const labelRef = useRef<HTMLSpanElement>(null);
    const cameraRef = useRef<LatticeCamera>({ x: 0, y: 0, scale: 1 });
    const viewportRef = useRef({ width: 0, height: 0 });
    const pendingFocus = useRef<string | null>(null);
    const isDoublePress = useAvatarDoublePress();
    const [hint, setHint] = useState<string | null>(null);
    const reducedMotion = useReducedMotionFor('lattice');
    const [bounds, setBounds] = useState<Bounds>({ left: 0, top: 0, right: 0, bottom: 0 });
    const layout = useMemo(() => createQueueLayout(count, metrics), [count]);
    const [flight, setFlight] = useState<QueueInstance[] | null>(null);
    const tiles = useMemo(() => flight ?? layout.near(bounds, overscan).posters, [bounds, layout, flight]);

    const reserveBounds = useCallback((camera: LatticeCamera) => {
        setBounds(getWorldBounds(camera, viewportRef.current));
    }, []);
    const applyCamera = useCallback((next: LatticeCamera, updateBounds = false) => {
        cameraRef.current = next;
        if (labelRef.current && !labelRef.current.hidden) labelRef.current.hidden = true;
        if (worldRef.current) worldRef.current.style.transform = formatWorldTransform(next.x, next.y, next.scale);
        if (updateBounds) {
            setFlight(null);
            reserveBounds(next);
        }
    }, [reserveBounds]);
    const { panTo, stopPan, animationRef } = useWallCameraPan({
        cameraRef, viewportRef, reducedMotion, applyCamera, reserveBounds,
    });
    const centre = useCallback((next: QueueInstance) => {
        const camera = cameraRef.current;
        const view = { ...viewportRef.current, scale: camera.scale };
        const destination = getViewWorldBounds({ x: next.x + next.width / 2, y: next.y + next.height / 2 }, view);
        const path = reducedMotion ? null : contributorFlight(layout, getWorldBounds(camera, view), destination);
        pendingFocus.current = next.instanceId;
        setFlight(path);
        panTo(next, !path);
    }, [layout, panTo, reducedMotion]);
    useImperativeHandle(locateRef, () => index => {
        const camera = cameraRef.current;
        const view = { ...viewportRef.current, scale: camera.scale };
        const next = layout.nearest(index, viewCenterFromCamera(camera, view));
        if (!next) return;
        setHint(next.instanceId);
        centre(next);
    }, [layout, centre]);
    // Pointer listeners cancel the current animation on cleanup. Keep this callback stable across camera moves.
    const interrupt = useCallback(() => {
        if (!animationRef.current) return;
        stopPan();
        setFlight(null);
        reserveBounds(cameraRef.current);
    }, [animationRef, reserveBounds, stopPan]);
    const pan = useWallPointerPan({
        cameraRef, viewportRef, containerRef, reducedMotion, applyCamera, animationRef,
        stopPan: interrupt, bounds, overscan, getWorldBounds,
    });

    useLayoutEffect(() => {
        const container = containerRef.current;
        if (!container) return;
        const resize = () => {
            const width = container.clientWidth;
            const height = container.clientHeight;
            const previous = viewportRef.current;
            if (!width || !height || (previous.width === width && previous.height === height)) return;
            stopPan();
            const camera = cameraRef.current;
            const center = viewCenterFromCamera(camera, { ...previous, scale: camera.scale });
            viewportRef.current = { width, height };
            // 屏幕很大时放大格子，给边缘不完整的块和预加载区留足名额，避免裁剪上限截断整行。
            const scale = Math.max(1, Math.sqrt(width * height / MAX_RENDERED_INSTANCES) / 76);
            applyCamera(cameraFromViewCenter(center, { width, height, scale }), true);
        };
        resize();
        const observer = new ResizeObserver(resize);
        observer.observe(container);
        return () => observer.disconnect();
    }, [applyCamera, stopPan]);

    useLayoutEffect(() => {
        const id = pendingFocus.current;
        if (!id) return;
        pendingFocus.current = null;
        worldRef.current?.querySelector<HTMLButtonElement>(`[data-instance-id="${id}"]`)?.focus({ preventScroll: true });
    }, [tiles]);

    const middle = findNearestInstance(tiles, {
        x: (bounds.left + bounds.right) / 2, y: (bounds.top + bounds.bottom) / 2,
    });
    useLayoutEffect(() => {
        if (document.activeElement === document.body) {
            worldRef.current?.querySelector<HTMLButtonElement>('button[tabindex="0"]')?.focus({ preventScroll: true });
        }
    }, []);

    const navigate = (event: React.KeyboardEvent<HTMLDivElement>) => {
        if (event.metaKey || event.altKey || event.ctrlKey) return;
        const direction = arrows[event.key];
        if (!direction) return;
        event.preventDefault();
        event.stopPropagation();
        const id = event.target instanceof HTMLElement ? event.target.closest<HTMLElement>('[data-instance-id]')?.dataset.instanceId : null;
        const from = tiles.find(tile => tile.instanceId === id);
        const next = from && overlaps(toBounds(from), bounds)
            ? pickAdjacentInstance(from, direction, layout.stepCandidates(from), metrics)
            : middle;
        if (!next) return;
        centre(next);
    };

    const hideName = () => {
        if (labelRef.current) labelRef.current.hidden = true;
    };
    // The name follows the pointer outside the scaled world so it stays readable even on a partly visible tile.
    const showName = (event: React.PointerEvent<HTMLDivElement>) => {
        const label = labelRef.current;
        const tile = event.target instanceof Element ? event.target.closest('[data-contributor]') : null;
        if (!label || !tile || event.buttons || event.pointerType === 'touch') return hideName();
        const name = tile.getAttribute('aria-label');
        if (label.textContent !== name) label.textContent = name;
        const left = event.clientX > window.innerWidth / 2;
        const above = event.clientY > window.innerHeight / 2;
        label.style.transform = `translate(${event.clientX + (left ? -12 : 14)}px, ${event.clientY + (above ? -12 : 18)}px) translate(${left ? '-100%' : '0'}, ${above ? '-100%' : '0'})`;
        label.hidden = false;
    };

    return (
        <div ref={containerRef} tabIndex={-1} className="absolute inset-0 touch-none select-none overflow-clip cursor-grab active:cursor-grabbing"
            onKeyDown={navigate}
            onDragStart={event => event.preventDefault()}
            // 墙的通用手势会排除卡片内的播放按钮。头像本身就是墙面，点按仍走原生按钮的 click。
            onPointerDown={event => {
                hideName();
                pan.onPointerDown({ ...event, target: event.currentTarget });
            }}
            onPointerLeave={hideName}
            onPointerMove={event => {
                showName(event);
                const dragged = pan.didDragRef.current;
                pan.onPointerMove(event);
                // 拖走的头像会被裁掉，让方向键仍能从视口中心继续。
                if (!dragged && pan.didDragRef.current) event.currentTarget.focus({ preventScroll: true });
            }}
            onWheelCapture={event => {
                if (event.currentTarget.contains(document.activeElement)) event.currentTarget.focus({ preventScroll: true });
            }}
            onPointerUp={pan.onPointerUp}
            onPointerCancel={pan.onPointerCancel}
            onLostPointerCapture={event => {
                if (event.target === event.currentTarget) pan.onPointerCancel(event);
            }}
            onClickCapture={pan.onClickCapture}
        >
            <div ref={worldRef} className="absolute inset-0 origin-top-left">
                {tiles.map(({ instanceId, queueIndex, x, y, width, height }) => (
                    <button key={instanceId} type="button" data-contributor={queueIndex} data-instance-id={instanceId}
                        aria-pressed={isLit(queueIndex)} aria-label={nameAt(queueIndex)} data-hint={instanceId === hint || undefined}
                        tabIndex={instanceId === middle?.instanceId ? 0 : -1}
                        onClick={event => {
                            if (isDoublePress(event)) {
                                onProfile(queueIndex);
                                return;
                            }
                            setHint(null);
                            onPick(queueIndex);
                        }}
                        style={{ left: x, top: y, width, height }}
                        className="absolute cursor-pointer overflow-hidden rounded-none border-0 p-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-current"
                    >
                        {renderTile(queueIndex)}
                    </button>
                ))}
            </div>
            <span ref={labelRef} hidden aria-hidden="true" data-testid="contributor-hover-name"
                className="pointer-events-none absolute left-0 top-0 z-10 max-w-[45vw] rounded-lg bg-[#071521ed] px-3 py-1.5 text-sm font-semibold text-white shadow-lg [overflow-wrap:anywhere]" />
        </div>
    );
}
