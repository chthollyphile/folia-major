// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import ContributorsPage from '../../../src/components/contributors/ContributorsPage';
import { openOutsideLink } from '../../../src/utils/system/outsideLink';
import { createQueueLayout } from '../../../src/components/app/lattice/wallLayout';
import { getViewWorldBounds } from '../../../src/components/wall/wallView';
import { contributorFlight } from '../../../src/components/contributors/contributorFlight';

// 在真实 Lattice 布局中区分重复头像，验证双击主页、定位提示和找头像互不干扰。
vi.mock('../../../src/utils/projectContributors', () => ({
    getProjectContributors: () => ['Ada', 'Bo', 'Chen', 'Dan'].map((name, index) => ({
        name,
        login: `test-${index}`,
        url: index === 3 ? 'https://example.org/dan' : `https://github.com/test-${index}`,
        avatar: index === 3 ? 'https://example.org/photo?size=100' : `https://avatars.githubusercontent.com/u/${index + 1}?v=4&size=100`,
    })),
}));
vi.mock('../../../src/utils/system/outsideLink', () => ({ openOutsideLink: vi.fn() }));
vi.mock('../../../src/hooks/useReducedMotionFor', () => ({ useReducedMotionFor: () => true }));
vi.mock('react-i18next', async importOriginal => ({
    ...await importOriginal<Record<string, unknown>>(),
    useTranslation: () => ({ t: (key: string) => key }),
}));

let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
const target = () => host.querySelector<HTMLButtonElement>('[data-testid="contributor-target"]')!;
const copies = (index: string) => [...host.querySelectorAll<HTMLButtonElement>(`button[data-contributor="${index}"]`)];
const hints = () => [...host.querySelectorAll<HTMLButtonElement>('button[data-hint="true"]')];
const dialog = () => document.querySelector<HTMLElement>('[data-folia-sheet="true"] [role="dialog"]');

// 原生双击前两次 click 各自触发一次渲染，不能用单独一个 dblclick 代替。
const click = async (node: HTMLElement, detail: number, type = 'click') => {
    await act(async () => { node.dispatchEvent(new MouseEvent(type, { detail, bubbles: true, cancelable: true })); });
};
const doubleClick = async (node: HTMLElement) => {
    await click(node, 1);
    await click(node, 2);
    await click(node, 2, 'dblclick');
};
const tap = async (node: HTMLElement) => {
    const event = new MouseEvent('click', { detail: 1, bubbles: true, cancelable: true });
    Object.defineProperty(event, 'pointerType', { value: 'touch' });
    await act(async () => { node.dispatchEvent(event); });
};
const search = async (input: HTMLInputElement, query: string) => {
    await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, query);
        input.dispatchEvent(new Event('input', { bubbles: true }));
    });
};

beforeEach(async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('ResizeObserver', class {
        observe() {}
        disconnect() {}
    });
    vi.spyOn(Element.prototype, 'clientWidth', 'get').mockReturnValue(320);
    vi.spyOn(Element.prototype, 'clientHeight', 'get').mockReturnValue(240);
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
    await act(async () => { root.render(React.createElement(ContributorsPage, { onClose: vi.fn() })); });
});

afterEach(async () => {
    await act(async () => { root.unmount(); });
    host.remove();
    vi.restoreAllMocks();
    vi.clearAllMocks();
    vi.unstubAllGlobals();
});

describe('contributor hint camera', () => {
    it('keeps the complete path visible when a far hint would exceed the wall limit with overscan', () => {
        const layout = createQueueLayout(132, { cellSize: 34, gap: 8 });
        const view = { width: 1920, height: 1080, scale: 1 };
        const from = { x: 0, y: 0 };
        const to = { x: 752, y: 479 };
        const flight = contributorFlight(layout, getViewWorldBounds(from, view), getViewWorldBounds(to, view));
        expect(flight).not.toBeNull();
        const ids = new Set(flight?.map(tile => tile.instanceId));
        for (const portion of [0, .25, .5, .75, 1]) {
            const bounds = getViewWorldBounds({ x: to.x * portion, y: to.y * portion }, view);
            expect(layout.near(bounds, 0).posters.every(tile => ids.has(tile.instanceId))).toBe(true);
        }
        expect(contributorFlight(layout, getViewWorldBounds(from, view),
            getViewWorldBounds({ x: 3000, y: 2000 }, view))).toBeNull();
    });
});

describe('contributor wall', () => {
    it('requests 256 and 512 pixel GitHub avatars without rewriting other image providers', () => {
        const github = copies('0')[0].querySelector('img')!;
        expect(github.src).toBe('https://avatars.githubusercontent.com/u/1?v=4&size=256');
        expect(github.srcset).toContain('https://avatars.githubusercontent.com/u/1?v=4&size=512 2x');
        const other = copies('3')[0].querySelector('img')!;
        expect(other.src).toBe('https://example.org/photo?size=100');
        expect(other.srcset).toBe('');
    });

    it('searches the roster by display name and account without losing game progress', async () => {
        const first = target().dataset.index!;
        await click(copies(first)[0], 1);
        const next = target().dataset.index;
        expect(next).not.toBe(first);
        await click(host.querySelector<HTMLButtonElement>('[aria-label="help.contributorList"]')!, 1);
        const input = document.querySelector<HTMLInputElement>('input[type="search"]')!;
        const rows = () => [...document.querySelectorAll('li')];
        expect(rows()).toHaveLength(4);
        expect(rows().every(row => row.querySelector('img') && row.textContent)).toBe(true);
        await search(input, 'Chen');
        expect(rows()).toHaveLength(1);
        expect(rows()[0].textContent).toContain('Chen');
        await search(input, 'test-0');
        expect(rows()).toHaveLength(1);
        expect(rows()[0].textContent).toContain('Ada');
        await search(input, '@TEST-3');
        expect(rows()).toHaveLength(1);
        expect(rows()[0].textContent).toContain('Dan');
        await click(input.closest('[role="dialog"]')!.querySelector<HTMLButtonElement>('[aria-label="ui.close"]')!, 1);
        expect(target().dataset.index).toBe(next);
        expect(copies(first)[0].getAttribute('aria-pressed')).toBe('true');
        expect(openOutsideLink).not.toHaveBeenCalled();
    });

    it('requires confirmation before opening the double-clicked profile, including after a cancellation', async () => {
        const index = target().dataset.index === '0' ? '1' : '0';
        await doubleClick(copies(index)[0]);
        expect(dialog()).not.toBeNull();
        expect(openOutsideLink).not.toHaveBeenCalled();
        await click(dialog()!.querySelector<HTMLButtonElement>('footer button')!, 1);
        expect(dialog()).toBeNull();
        expect(openOutsideLink).not.toHaveBeenCalled();
        await doubleClick(copies(index)[0]);
        expect(dialog()).not.toBeNull();
        expect(openOutsideLink).not.toHaveBeenCalled();
        await click(dialog()!.querySelector<HTMLButtonElement>('footer button[data-autofocus]')!, 1);
        expect(openOutsideLink).toHaveBeenCalledTimes(1);
        expect(openOutsideLink).toHaveBeenCalledWith(`https://github.com/test-${index}`);
    });

    it.each(['double click', 'keyboard activation', 'double tap'])('locates only the nearest copy on %s without solving the target', async trigger => {
        const index = target().dataset.index!;
        const instances = copies(index);
        expect(instances.length).toBeGreaterThan(1);
        // 墙初始取景中心为世界坐标原点，先记下最近距离，避免平移后才取样。
        const distance = ({ style }: HTMLElement) => Math.hypot(
            parseFloat(style.left) + parseFloat(style.width) / 2,
            parseFloat(style.top) + parseFloat(style.height) / 2,
        );
        const nearest = Math.min(...instances.map(distance));
        if (trigger === 'double click') await doubleClick(target());
        else if (trigger === 'double tap') {
            const button = target();
            await tap(button);
            expect(hints()).toHaveLength(0);
            await tap(button);
        } else await click(target(), 0);
        expect(hints()).toHaveLength(1);
        const hint = hints()[0];
        expect(hint.dataset.contributor).toBe(index);
        expect(distance(hint)).toBeCloseTo(nearest);
        expect(target().dataset.index).toBe(index);
        expect(host.querySelector('[data-contributor][aria-pressed="true"]')).toBeNull();
        expect(dialog()).toBeNull();
        await click(hint, 1);
        expect(hints()).toHaveLength(0);
        expect(target().dataset.index).not.toBe(index);
        expect(copies(index).every(tile => tile.getAttribute('aria-pressed') === 'true')).toBe(true);
        expect(openOutsideLink).not.toHaveBeenCalled();
    });
});
