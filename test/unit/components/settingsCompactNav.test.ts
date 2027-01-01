// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { Monitor } from 'lucide-react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import SettingsCompactNav from '@/components/modal/settings/navigation/SettingsCompactNav';
import type { SettingsNavGroup } from '@/components/modal/settings/navigation/settingsNavModel';

// test/unit/components/settingsCompactNav.test.ts
// 设置弹窗紧凑档（窄于 768px）的顶栏：菜单按钮 + 搜索框 + 关闭按钮（按这个顺序）；菜单按钮打开的抽屉里是
// 宽屏那个分类列表，只是不带搜索框。哪个宽度用哪一套要浏览器里的媒体查询才看得出来，不在这里测。

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const groups: SettingsNavGroup[] = [
    { id: 'look', label: 'Look', items: [{ id: 'appearance', icon: Monitor, label: 'Appearance' }] },
] as SettingsNavGroup[];

let root: Root | null = null;
let host: HTMLElement | null = null;

const mount = (overrides: Partial<React.ComponentProps<typeof SettingsCompactNav>> = {}) => {
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    const props: React.ComponentProps<typeof SettingsCompactNav> = {
        groups,
        activeId: 'appearance',
        onSelectSection: vi.fn(),
        onSelectHelp: vi.fn(),
        query: '',
        onQueryChange: vi.fn(),
        onSubmitQuery: vi.fn(),
        isDaylight: false,
        onClose: vi.fn(),
        closeLabel: 'Close',
        ...overrides,
    };
    act(() => root!.render(React.createElement(SettingsCompactNav, props)));
    return { host, props };
};

const click = (element: Element | null) => {
    expect(element).not.toBeNull();
    act(() => {
        element!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
};

afterEach(() => {
    act(() => root?.unmount());
    host?.remove();
    root = null;
    host = null;
});

describe('settings navigation in the compact window', () => {
    it('puts the menu button to the left of the search field, and the close button to its right', () => {
        const { host } = mount();
        const menu = host.querySelector('[data-testid="settings-nav-toggle"]')!;
        const search = host.querySelector('input[type="search"]')!;
        const close = host.querySelector('[data-testid="settings-close"]')!;
        expect(menu).not.toBeNull();
        expect(search).not.toBeNull();
        expect(close).not.toBeNull();
        expect(menu.compareDocumentPosition(search) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
        expect(search.compareDocumentPosition(close) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    });

    it('closes the whole settings dialog from the close button on the bar', () => {
        const { host, props } = mount();
        click(host.querySelector('[data-testid="settings-close"]'));
        expect(props.onClose).toHaveBeenCalledTimes(1);
    });

    it('opens the category list in the drawer, without a second search field', () => {
        const { host, props } = mount();
        expect(host.querySelector('[data-testid="settings-nav-drawer"]')).toBeNull();

        click(host.querySelector('[data-testid="settings-nav-toggle"]'));
        const drawer = host.querySelector('[data-testid="settings-nav-drawer"]')!;
        expect(drawer).not.toBeNull();
        expect(drawer.querySelector('input[type="search"]')).toBeNull();
        // 搜索框只有顶栏上的那一个。
        expect(host.querySelectorAll('input[type="search"]')).toHaveLength(1);

        const category = [...drawer.querySelectorAll('nav button')].find(button => button.textContent === 'Appearance');
        click(category ?? null);
        expect(props.onSelectSection).toHaveBeenCalledWith('appearance');
    });
});
