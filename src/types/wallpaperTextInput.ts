// src/types/wallpaperTextInput.ts
// Shapes of the wallpaper-mode typing window (docs/wallpaper-mode.md, 「交互边界」): the wallpaper
// window is parented under the desktop and can never take keyboard focus, so the page asks the main
// process for a small focused window at the text field and mirrors what is typed. Three surfaces
// share these shapes: the app page (window.electron.wallpaperTextInput), the typing window's own
// document (window.wallpaperInput), and electron/preload.cjs through src/vite-env.d.ts.

/** A field's content box, in the page's CSS pixels (viewport coordinates). */
export interface WallpaperTextInputRect {
    left: number;
    top: number;
    width: number;
    height: number;
}

export interface WallpaperTextInputStyle {
    fontFamily: string;
    /** CSS pixels in the page; the main process scales it with the page zoom for the typing window. */
    fontSize: number;
    fontWeight: string;
    fontStyle: string;
    lineHeight: string;
    letterSpacing: string;
    wordSpacing: string;
    textAlign: string;
    textTransform: string;
    direction: string;
    textIndent: string;
    color: string;
}

export interface WallpaperTextInputOpenRequest {
    rect: WallpaperTextInputRect;
    value: string;
    selectionStart: number | null;
    selectionEnd: number | null;
    multiline: boolean;
    maxLength: number | null;
    placeholder: string;
    placeholderColor: string;
    /** The field's computed ::placeholder opacity (e.g. a `placeholder:opacity-40` class). */
    placeholderOpacity: number;
    ariaLabel: string;
    /** The @font-face rules of the families the field uses; the typing window is another document. */
    fontFaceCss: string;
    style: WallpaperTextInputStyle;
}

/** The field's content box moved or resized while a session is open (a focus transition, a layout shift). */
export interface WallpaperTextInputRepositionRequest {
    sessionId: number;
    rect: WallpaperTextInputRect;
}

export interface WallpaperTextInputInitRequest {
    sessionId: number;
    /** Page zoom: CSS pixels to DIP, for the font sizes copied into the typing window. */
    scale: number;
    value: string;
    selectionStart: number | null;
    selectionEnd: number | null;
    multiline: boolean;
    maxLength: number | null;
    placeholder: string;
    placeholderColor: string;
    placeholderOpacity: number;
    ariaLabel: string;
    fontFaceCss: string;
    style: WallpaperTextInputStyle;
}

export interface WallpaperTextInputValueEvent {
    sessionId: number;
    kind: 'value';
    value: string;
    selectionStart: number | null;
    selectionEnd: number | null;
}

/** How a typing window ended: Enter, Escape, leaving the window, the page asking, or it never opened. */
export type WallpaperTextInputEndAction = 'submit' | 'dismiss' | 'blur' | 'closed' | 'failed';

export interface WallpaperTextInputActionEvent {
    sessionId: number;
    kind: 'action';
    action: WallpaperTextInputEndAction;
    value: string | null;
}

export type WallpaperTextInputEvent = WallpaperTextInputValueEvent | WallpaperTextInputActionEvent;

export interface WallpaperTextInputOverlayChanged {
    kind: 'changed';
    sessionId: number;
    value: string;
    selectionStart: number | null;
    selectionEnd: number | null;
}

export interface WallpaperTextInputOverlayCommit {
    kind: 'commit';
    sessionId: number;
    action: 'submit' | 'dismiss' | 'blur';
    value: string;
    selectionStart: number | null;
    selectionEnd: number | null;
}

export type WallpaperTextInputOverlayMessage =
    | { kind: 'ready' }
    | WallpaperTextInputOverlayChanged
    | WallpaperTextInputOverlayCommit;

/** What the typing window's own preload exposes as window.wallpaperInput. */
export interface WallpaperTextInputOverlayApi {
    ready: () => void;
    changed: (message: Omit<WallpaperTextInputOverlayChanged, 'kind'>) => void;
    commit: (message: Omit<WallpaperTextInputOverlayCommit, 'kind'>) => void;
    onInit: (callback: (init: WallpaperTextInputInitRequest) => void) => () => void;
}

/** What electron/preload.cjs exposes to the app page as window.electron.wallpaperTextInput. */
export interface WallpaperTextInputApi {
    open: (request: WallpaperTextInputOpenRequest) => Promise<{ sessionId: number } | null>;
    /**
     * Ends one session. The id is what makes a late close safe: the renderer may have moved on to
     * another field (another session) while this one was still opening.
     */
    close: (sessionId: number) => Promise<boolean>;
    /** Moves/resizes the window with the field while a session is open; ignored for another session. */
    reposition: (request: WallpaperTextInputRepositionRequest) => void;
    onEvent: (callback: (event: WallpaperTextInputEvent) => void) => () => void;
}
