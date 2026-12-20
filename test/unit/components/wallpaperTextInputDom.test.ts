// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
    applyWallpaperTextInputValue,
    buildWallpaperTextInputRequest,
    collectFontFaceCss,
    dismissWallpaperTextInput,
    isWallpaperTextInputElement,
    markWallpaperTextInputSource,
    measureWallpaperTextInputRect,
    rewriteCssUrls,
    submitWallpaperTextInput,
    unmarkWallpaperTextInputSource,
    type WallpaperTextInputElement,
} from '@/components/app/wallpaper-text-input/wallpaperTextInputDom';

// test/unit/components/wallpaperTextInputDom.test.ts
// The page's side of the wallpaper typing window: which elements qualify, the content box the
// window is placed on, hiding the original text while it draws the same text, and pushing changes
// back into the real input the way React's onChange expects. jsdom has no layout, so the measured
// boxes are stubbed on the element.

beforeEach(() => {
    document.body.replaceChildren();
    document.getElementById('wallpaper-text-input-hide')?.remove();
});

function rect(left: number, top: number, width: number, height: number): DOMRect {
    return {
        left,
        top,
        width,
        height,
        right: left + width,
        bottom: top + height,
        x: left,
        y: top,
        toJSON: () => ({}),
    } as DOMRect;
}

function makeInput(value = 'abc'): WallpaperTextInputElement {
    const input = document.createElement('input');
    input.type = 'search';
    input.value = value;
    input.style.paddingTop = '4px';
    input.style.paddingRight = '6px';
    input.style.paddingBottom = '4px';
    input.style.paddingLeft = '6px';
    input.style.fontSize = '18px';
    input.style.color = 'rgb(1, 2, 3)';
    input.style.fontFamily = '"Test Sans", sans-serif';
    input.getBoundingClientRect = () => rect(10, 20, 200, 40);
    Object.defineProperty(input, 'clientWidth', { value: 190 });
    Object.defineProperty(input, 'clientHeight', { value: 36 });
    Object.defineProperty(input, 'clientLeft', { value: 1 });
    Object.defineProperty(input, 'clientTop', { value: 1 });
    document.body.appendChild(input);
    return input;
}

describe('which fields the wallpaper typing window takes', () => {
    it('takes text fields and textareas, but not disabled, read-only or non-text inputs', () => {
        expect(isWallpaperTextInputElement(makeInput())).toBe(true);
        expect(isWallpaperTextInputElement(document.createElement('textarea'))).toBe(true);
        expect(isWallpaperTextInputElement(document.createElement('div'))).toBe(false);

        for (const type of ['password', 'number', 'checkbox']) {
            const input = document.createElement('input');
            input.type = type;
            expect(isWallpaperTextInputElement(input)).toBe(false);
        }

        const disabled = makeInput();
        disabled.disabled = true;
        expect(isWallpaperTextInputElement(disabled)).toBe(false);
        const readOnly = makeInput();
        readOnly.readOnly = true;
        expect(isWallpaperTextInputElement(readOnly)).toBe(false);
    });
});

describe('measuring a field into a typing-window request', () => {
    it('uses the content box, so the copied text starts where the field text does', () => {
        const input = makeInput('hello');
        input.setSelectionRange(1, 3);
        const request = buildWallpaperTextInputRequest(input);

        expect(request).not.toBeNull();
        expect(request?.rect).toEqual({ left: 17, top: 25, width: 178, height: 28 });
        expect(measureWallpaperTextInputRect(input)).toEqual(request?.rect);
        expect(request?.value).toBe('hello');
        expect(request?.selectionStart).toBe(1);
        expect(request?.selectionEnd).toBe(3);
        expect(request?.multiline).toBe(false);
        expect(request?.maxLength).toBeNull();
        expect(request?.placeholderOpacity).toBe(1);
        expect(request?.style.fontSize).toBe(18);
        expect(request?.style.color).toBe('rgb(1, 2, 3)');
        expect(request?.style.fontFamily).toBe('"Test Sans", sans-serif');
    });

    it('refuses a value too long to mirror back on every keystroke', () => {
        const input = makeInput('x'.repeat(20001));
        expect(buildWallpaperTextInputRequest(input)).toBeNull();
        expect(measureWallpaperTextInputRect(input)).not.toBeNull();
    });

    it('reads maxlength as an optional limit, not the default the property reports', () => {
        const input = makeInput();
        input.setAttribute('maxlength', '12');
        expect(buildWallpaperTextInputRequest(input)?.maxLength).toBe(12);
        input.removeAttribute('maxlength');
        expect(buildWallpaperTextInputRequest(input)?.maxLength).toBeNull();
    });

    it('refuses a field with no box to cover', () => {
        const input = makeInput();
        input.getBoundingClientRect = () => rect(0, 0, 0, 0);
        expect(buildWallpaperTextInputRequest(input)).toBeNull();
    });
});

describe('hiding the field text while the window draws it', () => {
    it('adds and removes the class and installs its rule once', () => {
        const input = makeInput();
        const other = makeInput();
        markWallpaperTextInputSource(input);
        markWallpaperTextInputSource(other);
        expect(input.classList.contains('wallpaper-text-input-source')).toBe(true);
        expect(document.querySelectorAll('#wallpaper-text-input-hide')).toHaveLength(1);

        unmarkWallpaperTextInputSource(input);
        expect(input.classList.contains('wallpaper-text-input-source')).toBe(false);
        expect(other.classList.contains('wallpaper-text-input-source')).toBe(true);
    });
});

describe('mirroring typing back into the real input', () => {
    it('sets the value through the native setter and fires one input event', () => {
        const input = makeInput('');
        const onInput = vi.fn();
        input.addEventListener('input', onInput);

        applyWallpaperTextInputValue(input, 'hello', 1, 3);

        expect(input.value).toBe('hello');
        expect(onInput).toHaveBeenCalledTimes(1);
        expect(input.selectionStart).toBe(1);
        expect(input.selectionEnd).toBe(3);
    });

    it('does not fire another input event when only the selection moved', () => {
        const input = makeInput('hello');
        const onInput = vi.fn();
        input.addEventListener('input', onInput);

        applyWallpaperTextInputValue(input, 'hello', 2, 4);

        expect(onInput).not.toHaveBeenCalled();
        expect(input.selectionStart).toBe(2);
        expect(input.selectionEnd).toBe(4);
    });
});

describe('replaying Enter and Escape', () => {
    it('submits the field form', () => {
        const form = document.createElement('form');
        const input = makeInput();
        form.appendChild(input);
        document.body.appendChild(form);
        const onSubmit = vi.fn((event: Event) => event.preventDefault());
        form.addEventListener('submit', onSubmit);

        submitWallpaperTextInput(input);

        expect(onSubmit).toHaveBeenCalledTimes(1);
    });

    it('replays Enter where there is no form, and Escape always', () => {
        const input = makeInput();
        const onKeyDown = vi.fn();
        input.addEventListener('keydown', onKeyDown);

        submitWallpaperTextInput(input);
        dismissWallpaperTextInput(input);

        expect(onKeyDown).toHaveBeenCalledTimes(2);
        expect(onKeyDown.mock.calls[0][0]).toMatchObject({ key: 'Enter', keyCode: 13 });
        expect(onKeyDown.mock.calls[1][0]).toMatchObject({ key: 'Escape', keyCode: 27 });
    });
});

describe('font faces for the typing window', () => {
    it('resolves relative font URLs against the stylesheet they came from', () => {
        expect(rewriteCssUrls('src: url(fonts/a.woff2)', 'https://example.com/css/site.css'))
            .toBe('src: url("https://example.com/css/fonts/a.woff2")');
        expect(rewriteCssUrls('src: url("data:font/woff2;base64,AA")', 'https://example.com/'))
            .toBe('src: url("data:font/woff2;base64,AA")');
    });

    it('collects only the @font-face rules of the families in use', () => {
        const rule = {
            type: CSSRule.FONT_FACE_RULE,
            style: { getPropertyValue: () => '"Test Sans"' },
            cssText: '@font-face { font-family: "Test Sans"; src: url(fonts/test.woff2) }',
            parentStyleSheet: { href: 'https://example.com/css/site.css' },
        };
        const sheets = [{ cssRules: [rule] }] as unknown as StyleSheetList;

        const css = collectFontFaceCss('"Test Sans", sans-serif', sheets);

        expect(css).toContain('url("https://example.com/css/fonts/test.woff2")');
        expect(collectFontFaceCss('system-ui, sans-serif', sheets)).toBe('');
    });
});
