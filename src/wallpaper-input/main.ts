import type {
    WallpaperTextInputInitRequest,
    WallpaperTextInputOverlayApi,
    WallpaperTextInputStyle,
} from '../types/wallpaperTextInput';

export {};

// src/wallpaper-input/main.ts
// The typing window wallpaper mode opens at a text field (wallpaper-input.html). The window is a
// real top-level Electron window, so it - not the wallpaper window behind the desktop icons - owns
// the keyboard and the IME. It draws the field's text itself on a transparent background: the page
// hides the original field's text while a session is open (useWallpaperTextInput), so what the user
// sees is this window's input sitting exactly on the field. Every change goes back to the page
// through electron/wallpaperTextInputPreload.cjs, and the page mirrors it into the real input.

const INPUT_CLASS = 'wallpaper-input';
const PLACEHOLDER_STYLE_ID = 'wallpaper-input-placeholder';
const FONT_FACE_STYLE_ID = 'wallpaper-input-font-faces';
const FALLBACK_PLACEHOLDER_COLOR = 'rgba(128, 128, 128, 0.8)';

const clamp = (value: number, min: number, max: number): number => Math.min(Math.max(value, min), max);

/** A computed length in CSS pixels, scaled for the page zoom; other units are left alone. */
const scaleCssLength = (value: string, scale: number): string => {
    const match = /^(-?\d+(?:\.\d+)?)px$/.exec(value.trim());
    return match ? `${Number(match[1]) * scale}px` : value;
};

/** Computed placeholder colours are rgb()/color() strings; never let anything else into the style rule. */
const cssColor = (value: string): string => (
    /^[#a-zA-Z0-9(),.%\s/+-]+$/.test(value) ? value : FALLBACK_PLACEHOLDER_COLOR
);

const startOverlay = (overlayApi: WallpaperTextInputOverlayApi, hostElement: HTMLElement): void => {
    let input: HTMLInputElement | HTMLTextAreaElement | null = null;
    let multiline: boolean | null = null;
    let sessionId = -1;
    let finished = false;
    let composing = false;
    let placeholderStyle: HTMLStyleElement | null = null;
    let fontFaceStyle: HTMLStyleElement | null = null;

    const readSelection = (element: HTMLInputElement | HTMLTextAreaElement) => {
        try {
            return {
                selectionStart: typeof element.selectionStart === 'number' ? element.selectionStart : null,
                selectionEnd: typeof element.selectionEnd === 'number' ? element.selectionEnd : null,
            };
        } catch {
            return { selectionStart: null, selectionEnd: null };
        }
    };

    const emitChanged = (): void => {
        if (!input || finished || sessionId < 0) return;
        const selection = readSelection(input);
        overlayApi.changed({
            sessionId,
            value: input.value,
            selectionStart: selection.selectionStart,
            selectionEnd: selection.selectionEnd,
        });
    };

    const finish = (action: 'submit' | 'dismiss' | 'blur', value: string): void => {
        if (!input || finished || sessionId < 0) return;
        finished = true;
        const selection = readSelection(input);
        overlayApi.commit({
            sessionId,
            action,
            value,
            selectionStart: selection.selectionStart,
            selectionEnd: selection.selectionEnd,
        });
    };

    const handleKeyDown = (event: KeyboardEvent): void => {
        if (!input || finished) return;
        // Enter during an IME composition commits the composition, not the search.
        if (event.key === 'Enter' && !multiline && !composing && !event.isComposing) {
            event.preventDefault();
            finish('submit', input.value);
            return;
        }
        if (event.key === 'Escape') {
            // Esc during an IME composition closes the candidate window, not the search.
            if (composing || event.isComposing) return;
            event.preventDefault();
            finish('dismiss', input.value);
        }
    };

    const handleBlur = (): void => {
        if (input) finish('blur', input.value);
    };

    const createInput = (nextMultiline: boolean): HTMLInputElement | HTMLTextAreaElement => {
        input?.remove();
        const element = nextMultiline ? document.createElement('textarea') : document.createElement('input');
        element.className = INPUT_CLASS;
        element.spellcheck = false;
        element.autocomplete = 'off';
        element.setAttribute('autocapitalize', 'off');
        element.setAttribute('autocorrect', 'off');
        element.addEventListener('input', emitChanged);
        element.addEventListener('select', emitChanged);
        element.addEventListener('keydown', event => handleKeyDown(event as KeyboardEvent));
        element.addEventListener('blur', handleBlur);
        element.addEventListener('compositionstart', () => {
            composing = true;
        });
        element.addEventListener('compositionend', () => {
            composing = false;
            emitChanged();
        });
        hostElement.appendChild(element);
        input = element;
        multiline = nextMultiline;
        return element;
    };

    const ensurePlaceholderStyle = (color: string, opacity: number): void => {
        if (!placeholderStyle) {
            placeholderStyle = document.createElement('style');
            placeholderStyle.id = PLACEHOLDER_STYLE_ID;
            document.head.appendChild(placeholderStyle);
        }
        const safeOpacity = Number.isFinite(opacity) ? Math.min(Math.max(opacity, 0), 1) : 1;
        placeholderStyle.textContent = `.${INPUT_CLASS}::placeholder { color: ${cssColor(color)} !important; opacity: ${safeOpacity}; }`;
    };

    const applyFontFaces = (cssText: string): void => {
        if (!cssText) {
            fontFaceStyle?.remove();
            fontFaceStyle = null;
            return;
        }
        if (!fontFaceStyle) {
            fontFaceStyle = document.createElement('style');
            fontFaceStyle.id = FONT_FACE_STYLE_ID;
            document.head.appendChild(fontFaceStyle);
        }
        fontFaceStyle.textContent = cssText;
    };

    const applyStyle = (element: HTMLInputElement | HTMLTextAreaElement, style: WallpaperTextInputStyle, scale: number): void => {
        element.style.fontFamily = style.fontFamily;
        element.style.fontSize = `${style.fontSize * scale}px`;
        element.style.fontWeight = style.fontWeight;
        element.style.fontStyle = style.fontStyle;
        element.style.lineHeight = scaleCssLength(style.lineHeight, scale);
        element.style.letterSpacing = scaleCssLength(style.letterSpacing, scale);
        element.style.wordSpacing = scaleCssLength(style.wordSpacing, scale);
        element.style.textAlign = style.textAlign;
        element.style.textTransform = style.textTransform;
        element.style.direction = style.direction;
        element.style.textIndent = scaleCssLength(style.textIndent, scale);
        element.style.color = style.color;
        element.style.setProperty('-webkit-text-fill-color', style.color);
        element.style.caretColor = style.color;
    };

    const focusWithSelection = (init: WallpaperTextInputInitRequest): void => {
        if (!input) return;
        input.focus({ preventScroll: true });
        const length = input.value.length;
        const start = typeof init.selectionStart === 'number' ? clamp(init.selectionStart, 0, length) : length;
        const end = typeof init.selectionEnd === 'number' ? clamp(init.selectionEnd, 0, length) : start;
        try {
            input.setSelectionRange(Math.min(start, end), Math.max(start, end));
        } catch {
            // A plain text input always supports a selection; this is only belt and braces.
        }
    };

    overlayApi.onInit(init => {
        sessionId = init.sessionId;
        finished = false;
        composing = false;
        const element = input && multiline === init.multiline ? input : createInput(init.multiline);
        applyStyle(element, init.style, init.scale);
        if (typeof init.maxLength === 'number' && init.maxLength > 0) {
            element.maxLength = init.maxLength;
        } else {
            element.removeAttribute('maxlength');
        }
        element.placeholder = init.placeholder;
        element.setAttribute('aria-label', init.ariaLabel);
        element.value = init.value;
        ensurePlaceholderStyle(init.placeholderColor, init.placeholderOpacity);
        applyFontFaces(init.fontFaceCss);
        focusWithSelection(init);
    });

    // The window must not stay open behind another window: closing the session is what returns the
    // keyboard to whatever the user switched to. blur also fires while the main process is tearing
    // the window down; the session is already gone there and the message is dropped.
    window.addEventListener('blur', () => {
        if (input) finish('blur', input.value);
    });

    // Ctrl+wheel would zoom this page away from the field's size; the window is not a document.
    window.addEventListener('wheel', event => {
        if (event.ctrlKey) event.preventDefault();
    }, { passive: false });

    overlayApi.ready();
};

const overlayApi = window.wallpaperInput;
const overlayHost = document.getElementById('wallpaper-input-host');
if (overlayApi && overlayHost) {
    startOverlay(overlayApi, overlayHost);
} else {
    console.warn('[WallpaperInput] the typing window loaded without its preload bridge');
}
