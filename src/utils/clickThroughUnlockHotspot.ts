// src/utils/clickThroughUnlockHotspot.ts
// Geometry of the hover hotspot that temporarily lifts `setIgnoreMouseEvents` while click-through is
// on, so the unlock button (AppShell) stays clickable. The main process polls the cursor against the
// same rectangle (`MAIN_WINDOW_CLICK_THROUGH_UNLOCK_HOTSPOT` in electron/mainWindowClickThrough.cjs), so the two
// constants must stay identical.
//
// The unlock button sits at `right-[180px]` normally and at `right-[224px]` while the titlebar shows
// the fullscreen button (AppShell). It is 28px wide (`w-7`). The hotspot has to cover both spots,
// otherwise the button is revealed beside the hotspot and moving onto it drops the unlock again.
// The keep-on-top button (ClickThroughPinButton, 28px at `right-[214px]` / `right-[258px]`) and the
// media buttons left of it (ClickThroughMediaControls, #471) come up with it, so the hotspot reaches
// over them as well: an 86px group at `right-[248px]`, or `right-[292px]` with fullscreen.
// It only grows leftward: its right edge stays 176px in, clear of the caption buttons (about 138px
// on Windows) of a maximized window underneath, which would otherwise land on these buttons.

export const CLICK_THROUGH_UNLOCK_HOTSPOT = {
    width: 206,
    height: 40,
    rightInset: 176,
    topInset: 4,
} as const;

// Right-edge offsets (px from the window's right edge) of the unlock button in AppShell.
export const CLICK_THROUGH_UNLOCK_BUTTON_RIGHT_OFFSET = 180;
export const CLICK_THROUGH_UNLOCK_BUTTON_RIGHT_OFFSET_WITH_FULLSCREEN_BUTTON = 224;
export const CLICK_THROUGH_UNLOCK_BUTTON_WIDTH = 28;

// Right-edge offsets of the keep-on-top button beside the unlock button in AppShell; same size as the lock.
export const CLICK_THROUGH_PIN_BUTTON_RIGHT_OFFSET = 214;
export const CLICK_THROUGH_PIN_BUTTON_RIGHT_OFFSET_WITH_FULLSCREEN_BUTTON = 258;
export const CLICK_THROUGH_PIN_BUTTON_WIDTH = 28;

// Right-edge offsets and width of the media button group left of the keep-on-top button in AppShell.
// Where the window cannot be kept on top (native Wayland) the pin is left out and the group moves
// up to the lock's offsets + 34px; the hotspot stays sized for the wider row.
export const CLICK_THROUGH_MEDIA_CONTROLS_RIGHT_OFFSET = 248;
export const CLICK_THROUGH_MEDIA_CONTROLS_RIGHT_OFFSET_WITH_FULLSCREEN_BUTTON = 292;
export const CLICK_THROUGH_MEDIA_CONTROLS_WIDTH = 86;

// One window button is 44px wide (`w-11` in WindowControls).
export const WINDOW_CONTROL_BUTTON_WIDTH = 44;
// Room left for the macOS traffic lights when the drawn buttons share the left edge with them, in
// window pixels: the traffic lights are native and do not follow the page zoom (界面缩放).
export const NATIVE_TRAFFIC_LIGHTS_RESERVED_WIDTH = 76;

/** The traffic lights' room in CSS pixels at a page zoom of `zoom`. */
export const nativeTrafficLightsReservedWidth = (zoom = 1): number => NATIVE_TRAFFIC_LIGHTS_RESERVED_WIDTH / (zoom > 0 ? zoom : 1);
// The lock starts 4px past the window buttons; the pin and the media group each end 6px before the
// button to their right.
export const CLICK_THROUGH_UNLOCK_BUTTON_GAP = 4;
export const CLICK_THROUGH_MEDIA_CONTROLS_GAP = 6;

// How far the window buttons reach in from their edge. With the macOS traffic lights the drawn
// minimize / maximize / close are gone: only remote control and fullscreen are left, and on the
// left they start after the traffic lights. The main process shifts its hotspot by the same
// amounts (`resolveUnlockHotspot` in electron/mainWindowClickThrough.cjs).
export const resolveWindowControlsExtent = ({ hasFullscreenButton, nativeTrafficLights, side, zoom = 1 }: {
    hasFullscreenButton: boolean;
    nativeTrafficLights: boolean;
    side: 'left' | 'right';
    /** The page zoom (界面缩放): the traffic lights' room is fixed in window pixels. */
    zoom?: number;
}): number => {
    const optional = hasFullscreenButton ? 1 : 0;
    if (!nativeTrafficLights) return (4 + optional) * WINDOW_CONTROL_BUTTON_WIDTH;
    return (side === 'left' ? nativeTrafficLightsReservedWidth(zoom) : 0) + (1 + optional) * WINDOW_CONTROL_BUTTON_WIDTH;
};

// With the window buttons on the left (`titlebarSide`) the row is mirrored: the same offsets count
// from the left edge, and the hotspot covers 176px to 382px in from the left.
//
// Whether a viewport point lies inside the unlock hotspot of a window `viewportWidth` px wide.
// With the window buttons on the left the whole row is mirrored, so the point is mirrored too.
export const isWithinClickThroughUnlockHotspot = (
    clientX: number,
    clientY: number,
    viewportWidth: number,
    side: 'left' | 'right' = 'right',
): boolean => {
    if (side === 'left') clientX = viewportWidth - clientX;
    const right = viewportWidth - CLICK_THROUGH_UNLOCK_HOTSPOT.rightInset;
    const left = right - CLICK_THROUGH_UNLOCK_HOTSPOT.width;
    const top = CLICK_THROUGH_UNLOCK_HOTSPOT.topInset;
    const bottom = top + CLICK_THROUGH_UNLOCK_HOTSPOT.height;
    return clientX >= left && clientX <= right && clientY >= top && clientY <= bottom;
};
