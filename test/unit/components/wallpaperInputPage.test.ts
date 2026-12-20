// @vitest-environment jsdom
import { beforeAll, describe, expect, it, vi } from 'vitest';
import type { WallpaperTextInputInitRequest, WallpaperTextInputOverlayApi } from '@/types/wallpaperTextInput';

// test/unit/components/wallpaperInputPage.test.ts
// The typing window's own document (src/wallpaper-input/main.ts): an Escape that cancels an IME
// composition must not end the session or replay Escape into the page. The page is a plain module
// entry, not a React component, so it is imported dynamically after its host and bridge exist.

beforeAll(() => {
    (globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});

const initRequest = (): WallpaperTextInputInitRequest => ({
    sessionId: 5,
    scale: 1,
    value: 'hello',
    selectionStart: 1,
    selectionEnd: 1,
    multiline: false,
    maxLength: null,
    placeholder: 'Search',
    placeholderColor: 'rgb(1, 2, 3)',
    placeholderOpacity: 0.4,
    ariaLabel: 'Search',
    fontFaceCss: '',
    style: {
        fontFamily: 'Arial, sans-serif',
        fontSize: 16,
        fontWeight: '400',
        fontStyle: 'normal',
        lineHeight: 'normal',
        letterSpacing: 'normal',
        wordSpacing: 'normal',
        textAlign: 'start',
        textTransform: 'none',
        direction: 'ltr',
        textIndent: '0px',
        color: 'rgb(9, 9, 9)',
    },
});

describe('the typing window page', () => {
    it('does not end the session for an Escape that cancels an IME composition', async () => {
        document.body.innerHTML = '<div id="wallpaper-input-host"></div>';
        let initialise: ((init: WallpaperTextInputInitRequest) => void) | null = null;
        const commits: Array<{ action: string; value: string }> = [];
        const bridge: WallpaperTextInputOverlayApi = {
            ready: vi.fn(),
            changed: vi.fn(),
            commit: message => commits.push({ action: message.action, value: message.value }),
            onInit: (callback) => {
                initialise = callback;
                return () => {};
            },
        };
        (window as unknown as { wallpaperInput: WallpaperTextInputOverlayApi }).wallpaperInput = bridge;
        await import('@/wallpaper-input/main');
        expect(initialise).not.toBeNull();
        (initialise as unknown as (init: WallpaperTextInputInitRequest) => void)(initRequest());

        const input = document.querySelector<HTMLInputElement>('.wallpaper-input');
        expect(input).not.toBeNull();
        input?.dispatchEvent(new Event('compositionstart', { bubbles: true }));
        input?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
        expect(commits).toHaveLength(0);

        input?.dispatchEvent(new Event('compositionend', { bubbles: true }));
        input?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
        expect(commits).toEqual([{ action: 'dismiss', value: 'hello' }]);
    });
});
