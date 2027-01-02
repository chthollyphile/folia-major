// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import ContributorsPage from '../../../src/components/contributors/ContributorsPage';

// 用实际页面完成一轮，按页面给出的随机目标点击，不预设出题顺序。
vi.mock('../../../src/utils/projectContributors', () => ({
    getProjectContributors: () => ['Alex', 'Alex', 'Lin'].map((name, index) => ({
        name,
        url: `https://example.org/user/${index}`,
        avatar: `https://example.org/avatar/${index}`,
    })),
}));
vi.mock('react-i18next', async importOriginal => ({
    ...await importOriginal<Record<string, unknown>>(),
    useTranslation: () => ({ t: (key: string) => key }),
}));

// jsdom 没有真实视口，直接呈现 Lattice Wall 的每个逻辑格，保留页面传入的点击与点亮逻辑。
type WallProps = {
    count: number;
    renderTile: (index: number) => React.ReactNode;
    onPick: (index: number) => void;
    nameAt: (index: number) => string;
    isLit: (index: number) => boolean;
};
vi.mock('../../../src/components/contributors/ContributorWall', () => ({
    default: ({ count, renderTile, onPick, nameAt, isLit }: WallProps) =>
        Array.from({ length: count }, (_, index) => React.createElement('button', {
            key: index,
            type: 'button',
            'data-contributor': index,
            'aria-label': nameAt(index),
            'aria-pressed': isLit(index),
            onClick: () => onPick(index),
        }, renderTile(index))),
}));

let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
const target = () => host.querySelector<HTMLElement>('[data-testid="contributor-target"]')?.dataset.index;
const tile = (index: string) => host.querySelector<HTMLButtonElement>(`button[data-contributor="${index}"]`)!;
const lit = () => host.querySelectorAll('button[data-contributor][aria-pressed="true"]').length;
const click = async (button: HTMLButtonElement) => {
    await act(async () => { button.click(); });
};

beforeEach(async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
    await act(async () => { root.render(React.createElement(ContributorsPage, { onClose: vi.fn() })); });
});

afterEach(async () => {
    await act(async () => { root.unmount(); });
    host.remove();
    vi.unstubAllGlobals();
});

describe('contributors page', () => {
    it('only advances for the current target and ignores an already lit avatar', async () => {
        const first = target()!;
        const wrong = first === '0' ? '1' : '0';
        await click(tile(wrong));
        expect(lit()).toBe(0);
        expect(target()).toBe(first);
        await click(tile(first));
        expect(tile(first).getAttribute('aria-pressed')).toBe('true');
        const second = target();
        expect(second).not.toBe(first);
        await click(tile(first));
        expect(target()).toBe(second);
        expect(lit()).toBe(1);
    });

    it('lights every contributor once, including namesakes, and resets the board for replay', async () => {
        for (let step = 0; step < 3; step++) {
            const current = target()!;
            expect(tile(current).getAttribute('aria-pressed')).toBe('false');
            await click(tile(current));
            expect(lit()).toBe(step + 1);
        }
        for (const [id, name] of [['2', 'Lin'], ['0', 'Alex']]) {
            await click(tile(id));
            expect(host.querySelector('[role="status"] button')?.textContent).toBe(name);
            expect(lit()).toBe(3);
        }
        await click(host.querySelector<HTMLButtonElement>('[data-testid="contributor-replay"]')!);
        expect(lit()).toBe(0);
        await click(tile(target()!));
        expect(lit()).toBe(1);
    });
});
