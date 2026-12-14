import type {
    WallpaperTextInputOpenRequest,
    WallpaperTextInputRect,
    WallpaperTextInputStyle,
} from '../../../types/wallpaperTextInput';

// src/components/app/wallpaper-text-input/wallpaperTextInputDom.ts
// What the app page does for the wallpaper typing window (docs/wallpaper-mode.md, 「交互边界」):
// picking the fields it applies to, measuring one into the request the main process opens the
// window with, hiding the original text while the window draws it, mirroring typed text back into
// the real input, and replaying Enter/Escape as if they had been typed there. Plain DOM helpers,
// no React, so the hook could stay about focus and sessions.

/** Inputs the typing window handles: single-line text fields, not passwords or number pickers. */
const SUPPORTED_INPUT_TYPES = new Set(['text', 'search', 'url', 'tel', 'email']);
const SOURCE_CLASS = 'wallpaper-text-input-source';
const HIDE_STYLE_ID = 'wallpaper-text-input-hide';
const HIDE_STYLE_CSS = `
.${SOURCE_CLASS} {
    color: transparent !important;
    -webkit-text-fill-color: transparent !important;
    caret-color: transparent !important;
    text-shadow: none !important;
}
.${SOURCE_CLASS}::placeholder {
    color: transparent !important;
    -webkit-text-fill-color: transparent !important;
}`;
const FALLBACK_PLACEHOLDER_COLOR = 'rgba(128, 128, 128, 0.8)';
const FALLBACK_TEXT_COLOR = '#000000';
const FALLBACK_FONT_FAMILY = 'system-ui, sans-serif';
/**
 * Values are mirrored in full on every keystroke; past this length the round trip would be slow and
 * the main process would have to truncate it, which would write that truncation back into the field.
 * Such fields are left alone (the old no-typing behaviour) rather than silently cutting the value.
 * Keep in sync with MAX_VALUE_LENGTH in electron/wallpaper/textInputOverlay.cjs.
 */
export const WALLPAPER_TEXT_INPUT_MAX_VALUE_LENGTH = 20000;

export type WallpaperTextInputElement = HTMLInputElement | HTMLTextAreaElement;

/** Whether the typing window applies to this element: a single-line text field or a textarea. */
export const isWallpaperTextInputElement = (target: EventTarget | null): target is WallpaperTextInputElement => {
    if (target instanceof HTMLTextAreaElement) {
        return !target.disabled && !target.readOnly;
    }
    if (target instanceof HTMLInputElement) {
        return SUPPORTED_INPUT_TYPES.has(target.type) && !target.disabled && !target.readOnly;
    }
    return false;
};

/** Hides the text the typing window draws instead; the field's own box, border and placeholder style stay. */
export const markWallpaperTextInputSource = (element: WallpaperTextInputElement): void => {
    ensureHideStyle();
    element.classList.add(SOURCE_CLASS);
};

export const unmarkWallpaperTextInputSource = (element: WallpaperTextInputElement): void => {
    element.classList.remove(SOURCE_CLASS);
};

/**
 * The field's content box, in viewport CSS pixels: padding and border taken out, so the typing
 * window's text starts exactly where the field's own text does. null when the field has no box to
 * cover (hidden, collapsed, in a closed dialog). Measured again while a session is open, because a
 * field can change size on focus (the home search box widens from 224px to 288px).
 */
export const measureWallpaperTextInputRect = (element: WallpaperTextInputElement): WallpaperTextInputRect | null => {
    const rect = element.getBoundingClientRect();
    if (!(rect.width > 0) || !(rect.height > 0)) return null;
    const computed = window.getComputedStyle(element);
    const padding = {
        top: cssPixels(computed.paddingTop),
        right: cssPixels(computed.paddingRight),
        bottom: cssPixels(computed.paddingBottom),
        left: cssPixels(computed.paddingLeft),
    };
    const border = {
        top: cssPixels(computed.borderTopWidth),
        right: cssPixels(computed.borderRightWidth),
        bottom: cssPixels(computed.borderBottomWidth),
        left: cssPixels(computed.borderLeftWidth),
    };
    const clientWidth = element.clientWidth > 0
        ? element.clientWidth
        : rect.width - border.left - border.right;
    const clientHeight = element.clientHeight > 0
        ? element.clientHeight
        : rect.height - border.top - border.bottom;
    const width = clientWidth - padding.left - padding.right;
    const height = clientHeight - padding.top - padding.bottom;
    if (!(width > 0) || !(height > 0)) return null;
    return {
        left: rect.left + (element.clientLeft || border.left) + padding.left,
        top: rect.top + (element.clientTop || border.top) + padding.top,
        width,
        height,
    };
};

/**
 * The request the main process opens the typing window with: the content box above, the value and
 * selection, and the computed type properties the window must redraw it with. null when there is no
 * box, or the value is too long to mirror on every keystroke (see WALLPAPER_TEXT_INPUT_MAX_VALUE_LENGTH).
 */
export const buildWallpaperTextInputRequest = (element: WallpaperTextInputElement): WallpaperTextInputOpenRequest | null => {
    if (element.value.length > WALLPAPER_TEXT_INPUT_MAX_VALUE_LENGTH) return null;
    const rect = measureWallpaperTextInputRect(element);
    if (!rect) return null;
    const computed = window.getComputedStyle(element);
    const selection = readSelection(element);
    const maxLengthAttribute = element.getAttribute('maxlength');
    const maxLength = maxLengthAttribute === null ? Number.NaN : Number.parseInt(maxLengthAttribute, 10);
    const placeholder = readPlaceholderStyle(element);
    return {
        rect,
        value: element.value,
        selectionStart: selection.selectionStart,
        selectionEnd: selection.selectionEnd,
        multiline: element instanceof HTMLTextAreaElement,
        maxLength: Number.isFinite(maxLength) && maxLength > 0 ? maxLength : null,
        placeholder: element.getAttribute('placeholder') ?? '',
        placeholderColor: placeholder.color,
        placeholderOpacity: placeholder.opacity,
        ariaLabel: element.getAttribute('aria-label') ?? element.getAttribute('placeholder') ?? '',
        fontFaceCss: collectFontFaceCss(computed.fontFamily),
        style: readTextStyle(computed),
    };
};

/**
 * Writes one change from the typing window into the real input: the native value setter (not the
 * element's own property, so React's value tracker sees the change) and an input event, which is
 * what a controlled field's onChange listens for. The selection follows the typing window's caret.
 */
export const applyWallpaperTextInputValue = (
    element: WallpaperTextInputElement,
    value: string,
    selectionStart: number | null,
    selectionEnd: number | null,
): void => {
    if (element.value !== value) {
        const prototype = element instanceof HTMLTextAreaElement
            ? HTMLTextAreaElement.prototype
            : HTMLInputElement.prototype;
        const descriptor = Object.getOwnPropertyDescriptor(prototype, 'value');
        if (descriptor?.set) {
            descriptor.set.call(element, value);
        } else {
            element.value = value;
        }
        element.dispatchEvent(createInputEvent());
    }
    const start = typeof selectionStart === 'number' ? selectionStart : value.length;
    const end = typeof selectionEnd === 'number' ? selectionEnd : start;
    try {
        element.setSelectionRange(Math.min(start, end), Math.max(start, end));
    } catch {
        // Some input types do not expose a selection; the text still arrived.
    }
};

/** Enter in the typing window: submit the field's form, or replay Enter for its own key handler. */
export const submitWallpaperTextInput = (element: WallpaperTextInputElement): void => {
    const form = element.form;
    if (form) {
        if (typeof form.requestSubmit === 'function') {
            form.requestSubmit();
            return;
        }
        form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
        return;
    }
    dispatchEnterLikeKey(element, 'Enter', 13);
};

/** Escape in the typing window: replay it so the page's own Escape handlers (closing a search, a dialog) run. */
export const dismissWallpaperTextInput = (element: WallpaperTextInputElement): void => {
    dispatchEnterLikeKey(element, 'Escape', 27);
};

/**
 * The @font-face rules of the families the field uses. The typing window is a separate document, so
 * the app's uploaded/theme fonts do not reach it otherwise; relative font URLs are made absolute
 * against the stylesheet they came from. Empty when the families are all system fonts.
 */
export const collectFontFaceCss = (
    fontFamily: string,
    styleSheets: StyleSheetList = document.styleSheets,
): string => {
    const families = new Set(
        fontFamily
            .split(',')
            .map(part => part.trim().replace(/^["']|["']$/g, '').toLowerCase())
            .filter(Boolean),
    );
    if (families.size === 0) return '';
    const collected: string[] = [];
    const seen = new Set<string>();
    const visit = (rules: CSSRuleList | undefined): void => {
        if (!rules) return;
        for (const rule of Array.from(rules)) {
            // `rule.type` is deprecated; the rule's own text names the at-rule unambiguously.
            if (/^@font-face\b/i.test(rule.cssText.trim())) {
                const declaration = (rule as CSSFontFaceRule).style;
                const family = declaration
                    .getPropertyValue('font-family')
                    .replace(/^["']|["']$/g, '')
                    .trim()
                    .toLowerCase();
                if (!family || !families.has(family)) continue;
                const base = (rule as CSSFontFaceRule).parentStyleSheet?.href ?? document.baseURI;
                const text = rewriteCssUrls(rule.cssText, base);
                if (!seen.has(text)) {
                    seen.add(text);
                    collected.push(text);
                }
                continue;
            }
            // @media / @layer / @supports hold the same rules one level down.
            visit((rule as CSSGroupingRule).cssRules);
        }
    };
    for (const sheet of Array.from(styleSheets)) {
        let rules: CSSRuleList;
        try {
            rules = sheet.cssRules;
        } catch {
            // A cross-origin stylesheet; its fonts cannot be read either.
            continue;
        }
        visit(rules);
    }
    return collected.join('\n');
};

/** Resolves the relative url(...) values in a serialized CSS rule against the sheet that holds it. */
export const rewriteCssUrls = (cssText: string, baseUrl: string): string => (
    cssText.replace(/url\(\s*(['"]?)([^'")]+)\1\s*\)/g, (match, _quote: string, url: string) => {
        if (/^(?:data:|blob:|https?:|file:)/i.test(url)) return match;
        try {
            return `url("${new URL(url, baseUrl).href}")`;
        } catch {
            return match;
        }
    })
);

const ensureHideStyle = (): void => {
    if (document.getElementById(HIDE_STYLE_ID)) return;
    const style = document.createElement('style');
    style.id = HIDE_STYLE_ID;
    style.textContent = HIDE_STYLE_CSS;
    document.head.appendChild(style);
};

const readSelection = (element: WallpaperTextInputElement): { selectionStart: number | null; selectionEnd: number | null } => {
    try {
        return {
            selectionStart: typeof element.selectionStart === 'number' ? element.selectionStart : null,
            selectionEnd: typeof element.selectionEnd === 'number' ? element.selectionEnd : null,
        };
    } catch {
        return { selectionStart: null, selectionEnd: null };
    }
};

const readPlaceholderStyle = (element: WallpaperTextInputElement): { color: string; opacity: number } => {
    const fallback = { color: FALLBACK_PLACEHOLDER_COLOR, opacity: 1 };
    // No placeholder, no rule for it: the typing window draws none either.
    if (!element.getAttribute('placeholder')) return fallback;
    try {
        const style = window.getComputedStyle(element, '::placeholder');
        const opacity = Number.parseFloat(style.opacity);
        return {
            color: style.color || fallback.color,
            // A field that dims its placeholder (placeholder:opacity-40) must keep that dimming.
            opacity: Number.isFinite(opacity) ? Math.min(Math.max(opacity, 0), 1) : 1,
        };
    } catch {
        return fallback;
    }
};

const readTextStyle = (computed: CSSStyleDeclaration): WallpaperTextInputStyle => ({
    fontFamily: computed.fontFamily || FALLBACK_FONT_FAMILY,
    fontSize: cssPixels(computed.fontSize) || 16,
    fontWeight: computed.fontWeight || '400',
    fontStyle: computed.fontStyle || 'normal',
    lineHeight: computed.lineHeight || 'normal',
    letterSpacing: computed.letterSpacing || 'normal',
    wordSpacing: computed.wordSpacing || 'normal',
    textAlign: computed.textAlign || 'start',
    textTransform: computed.textTransform || 'none',
    direction: computed.direction || 'ltr',
    textIndent: computed.textIndent || '0px',
    color: computed.color || FALLBACK_TEXT_COLOR,
});

const cssPixels = (value: string): number => {
    const parsed = Number.parseFloat(value);
    return Number.isFinite(parsed) ? parsed : 0;
};

const createInputEvent = (): Event => (
    typeof InputEvent === 'function'
        ? new InputEvent('input', { bubbles: true, inputType: 'insertText' })
        : new Event('input', { bubbles: true })
);

const dispatchEnterLikeKey = (element: WallpaperTextInputElement, key: 'Enter' | 'Escape', keyCode: number): void => {
    element.dispatchEvent(new KeyboardEvent('keydown', {
        key,
        code: key,
        keyCode,
        which: keyCode,
        bubbles: true,
        cancelable: true,
    }));
};
