'use strict';

// electron/mainWindowPermission.cjs
// Main-window permission checks for Electron's default session (setPermissionCheckHandler and
// setPermissionRequestHandler). Kept pure here so main.cjs stays thin and every edge case is unit-tested:
// - Rejects subframes (isMainFrame === false) except for `fileSystem` (Electron documents that Chromium
//   always reports isMainFrame: false on fileSystem checks).
// - Validates every supplied origin/URL field (requestingOrigin, requestingUrl, securityOrigin,
//   embeddingOrigin) so no cross-origin or opaque origin ('null', data:, about:blank) can slip through.
// - Treats opaque origins as empty in normalizeOrigin, while still permitting Electron's bare 'file://'
//   origin on the main window or on webContents === null checks when mainWindow itself is on file://.
// - Checks details.mediaTypes (setPermissionRequestHandler) strictly so video or empty mediaTypes cannot
//   pass the audio-only media check.

function normalizeFilePathname(pathname) {
    return /^\/[A-Za-z]:\//.test(pathname) ? `/${pathname[1].toLowerCase()}${pathname.slice(2)}` : pathname;
}

function isSameAppPage(currentUrl, nextUrl) {
    try {
        const current = new URL(currentUrl);
        const next = new URL(nextUrl);
        if (current.protocol === 'file:') {
            return (
                next.protocol === 'file:' &&
                next.host.toLowerCase() === current.host.toLowerCase() &&
                normalizeFilePathname(next.pathname) === normalizeFilePathname(current.pathname)
            );
        }
        return next.origin !== 'null' && next.origin === current.origin;
    } catch {
        return false;
    }
}

function normalizeOrigin(value) {
    if (!value) {
        return '';
    }
    try {
        const origin = new URL(value).origin;
        return origin === 'null' ? '' : origin;
    } catch {
        return '';
    }
}

function isBareFileOrigin(value) {
    return value === 'file://' || value === 'file:///';
}

function isFileUrl(value) {
    try {
        return new URL(value).protocol === 'file:';
    } catch {
        return false;
    }
}

function matchesMainWindowOrigin(value, mainWindowUrl, mainWindowOrigin) {
    if (mainWindowOrigin) {
        return normalizeOrigin(value) === mainWindowOrigin;
    }
    if (!mainWindowUrl || !isFileUrl(mainWindowUrl)) {
        return false;
    }
    if (isBareFileOrigin(value)) {
        return true;
    }
    return isSameAppPage(mainWindowUrl, value);
}

function isFileSystemPermission(permission) {
    return permission === 'fileSystem' || permission === 'filesystem';
}

function isFontAccessPermission(permission) {
    return permission === 'local-fonts';
}

function isClipboardWritePermission(permission) {
    return permission === 'clipboard-sanitized-write';
}

function isSpeakerSelectionPermission(permission) {
    return permission === 'speaker-selection';
}

function isAudioMediaPermission(permission, details) {
    if (permission !== 'media') {
        return false;
    }
    if (Array.isArray(details?.mediaTypes)) {
        return details.mediaTypes.length > 0 && details.mediaTypes.every((type) => type === 'audio');
    }
    const mediaType = details?.mediaType;
    return mediaType === 'audio' || mediaType === 'unknown' || typeof mediaType === 'undefined';
}

function isAllowedMainWindowPermission(permission, details, exportingMainWindow = false) {
    // Electron 43 sends getDisplayMedia through the media gate before the display
    // handler selects the export window. No camera or microphone is requested.
    if (permission === 'media' && Array.isArray(details?.mediaTypes) && details.mediaTypes.length === 0) {
        return exportingMainWindow && details.isMainFrame === true;
    }
    return (
        isFileSystemPermission(permission) ||
        isFontAccessPermission(permission) ||
        isClipboardWritePermission(permission) ||
        isSpeakerSelectionPermission(permission) ||
        isAudioMediaPermission(permission, details) ||
        permission === 'unknown'
    );
}

/**
 * Decides whether a defaultSession permission check/request belongs to the main app page.
 * Handles both document-scoped calls (webContents === mainWindow.webContents) and Chromium's
 * non-document checks where webContents is null (e.g. persistent fileSystem handle checks),
 * while ensuring every supplied origin/URL field agrees with mainWindowUrl.
 */
function isTrustedMainWindowRequest({
    isMainWindowContents,
    webContentsPresent = true,
    permission = '',
    mainWindowUrl,
    requestingOrigin,
    details,
}) {
    // Another live BrowserWindow (e.g. mod exportWindow or perfCheck) must never inherit mainWindow permissions.
    if (!isMainWindowContents && webContentsPresent) {
        return false;
    }

    // Electron documents that Chromium always passes isMainFrame: false for fileSystem checks.
    if (details?.isMainFrame === false && !isFileSystemPermission(permission)) {
        return false;
    }

    const mainWindowOrigin = normalizeOrigin(mainWindowUrl);
    let sawMatchingCandidate = false;

    const requestUrl = details?.requestingUrl;
    if (requestUrl) {
        if (!mainWindowUrl || !isSameAppPage(mainWindowUrl, requestUrl)) {
            return false;
        }
        sawMatchingCandidate = true;
    }

    const originFields = [requestingOrigin, details?.securityOrigin, details?.embeddingOrigin];
    for (const candidate of originFields) {
        if (!candidate) continue;
        if (!matchesMainWindowOrigin(candidate, mainWindowUrl, mainWindowOrigin)) {
            return false;
        }
        sawMatchingCandidate = true;
    }

    if (isMainWindowContents) {
        return true;
    }

    return sawMatchingCandidate;
}

module.exports = {
    isSameAppPage,
    normalizeOrigin,
    isAudioMediaPermission,
    isAllowedMainWindowPermission,
    isTrustedMainWindowRequest,
};
