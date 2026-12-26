import React, { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useReducedMotionFor } from '../../hooks/useReducedMotionFor';
import { createQueueLayout } from '../app/lattice/wallLayout';
import { MAX_RENDERED_INSTANCES, overlaps, toBounds, type Bounds } from '../wall/layout';
import { useWallCameraPan, type LatticeCamera } from '../wall/useWallCameraPan';
import { useWallPointerPan } from '../wall/useWallPointerPan';
import { findNearestInstance, pickAdjacentInstance, type WallDirection } from '../wall/wallNavigation';
import { cameraFromViewCenter, formatWorldTransform, getViewWorldBounds, viewCenterFromCamera } from '../wall/wallView';

// 头像复用 Lattice 的无限墙。焦点按墙上的副本定位，点亮状态按贡献者共享。
type Props = {
    count: number;
    renderTile: (index: number) => React.ReactNode;
    onPick: (index: number) => void;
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

export default function ContributorWall({ count, renderTile, onPick, nameAt, isLit }: Props) {
    const containerRef = useRef<HTMLDivElement>(null);
    const worldRef = useRef<HTMLDivElement>(null);
    const cameraRef = useRef<LatticeCamera>({ x: 0, y: 0, scale: 1 });
    const viewportRef = useRef({ width: 0, height: 0 });
    const pendingFocus = useRef<string | null>(null);
    const reducedMotion = useReducedMotionFor('lattice');
    const [bounds, setBounds] = useState<Bounds>({ left: 0, top: 0, right: 0, bottom: 0 });
    const layout = useMemo(() => createQueueLayout(count, metrics), [count]);
    const tiles = useMemo(() => layout.near(bounds, overscan).posters, [bounds, layout]);

    const reserveBounds = useCallback((camera: LatticeCamera) => {
        setBounds(getWorldBounds(camera, viewportRef.current));
    }, []);
    const applyCamera = useCallback((next: LatticeCamera, updateBounds = false) => {
        cameraRef.current = next;
        if (worldRef.current) worldRef.current.style.transform = formatWorldTransform(next.x, next.y, next.scale);
        if (updateBounds) reserveBounds(next);
    }, [reserveBounds]);
    const { panTo, stopPan, animationRef } = useWallCameraPan({
        cameraRef, viewportRef, reducedMotion, applyCamera, reserveBounds,
    });
    const pan = useWallPointerPan({
        cameraRef, viewportRef, containerRef, reducedMotion, applyCamera, animationRef,
        stopPan, bounds, overscan, getWorldBounds,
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
        pendingFocus.current = next.instanceId;
        panTo(next);
    };

    return (
        <div ref={containerRef} tabIndex={-1} className="absolute inset-0 touch-none select-none overflow-clip cursor-grab active:cursor-grabbing"
            onKeyDown={navigate}
            onDragStart={event => event.preventDefault()}
            // 墙的通用手势会排除卡片内的播放按钮。头像本身就是墙面，点按仍走原生按钮的 click。
            onPointerDown={event => pan.onPointerDown({ ...event, target: event.currentTarget })}
            onPointerMove={event => {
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
                        aria-pressed={isLit(queueIndex)} aria-label={nameAt(queueIndex)} title={nameAt(queueIndex)}
                        tabIndex={instanceId === middle?.instanceId ? 0 : -1}
                        onClick={() => onPick(queueIndex)}
                        style={{ left: x, top: y, width, height }}
                        className="absolute cursor-pointer overflow-hidden rounded-none border-0 p-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-current"
                    >
                        {renderTile(queueIndex)}
                    </button>
                ))}
            </div>
        </div>
    );
}
