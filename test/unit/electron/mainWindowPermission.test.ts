import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';

// Unit tests for Electron main-window permission checks: audio-only mediaTypes, opaque file:// origins,
// fileSystem isMainFrame/webContents:null compatibility, securityOrigin/embeddingOrigin validation, and
// Windows drive-letter / UNC host rules in isSameAppPage.

const require = createRequire(import.meta.url);
const {
    isSameAppPage,
    normalizeOrigin,
    isAudioMediaPermission,
    isAllowedMainWindowPermission,
    isTrustedMainWindowRequest,
} = require('../../../electron/mainWindowPermission.cjs') as {
    isSameAppPage: (currentUrl: string, nextUrl: string) => boolean;
    normalizeOrigin: (value: string | undefined) => string;
    isAudioMediaPermission: (permission: string, details?: { mediaType?: string; mediaTypes?: string[] }) => boolean;
    isAllowedMainWindowPermission: (
        permission: string,
        details?: { mediaType?: string; mediaTypes?: string[]; isMainFrame?: boolean },
        exportingMainWindow?: boolean,
    ) => boolean;
    isTrustedMainWindowRequest: (input: {
        isMainWindowContents: boolean;
        webContentsPresent?: boolean;
        permission?: string;
        mainWindowUrl: string;
        requestingOrigin?: string;
        details?: {
            isMainFrame?: boolean;
            requestingUrl?: string;
            securityOrigin?: string;
            embeddingOrigin?: string;
        };
    }) => boolean;
};

describe('main window permission guard', () => {
    it('matches same-page file URLs case-insensitively on Windows drive letters and rejects UNC hosts', () => {
        expect(isSameAppPage('file:///C:/app/dist/index.html', 'file:///c:/app/dist/index.html?skipStartup')).toBe(true);
        expect(isSameAppPage('file:///C:/app/dist/index.html', 'file://evil-host/C:/app/dist/index.html')).toBe(false);
        expect(isSameAppPage('file:///C:/app/dist/index.html', 'file:///C:/app/dist/other.html')).toBe(false);
        expect(isSameAppPage('http://localhost:3000/', 'http://localhost:3000/?mockSong')).toBe(true);
        expect(isSameAppPage('http://localhost:3000/', 'https://evil.example/')).toBe(false);
    });

    it('treats opaque origins such as file:// and data: as empty in normalizeOrigin', () => {
        expect(normalizeOrigin('http://localhost:3000/index.html')).toBe('http://localhost:3000');
        expect(normalizeOrigin('file:///C:/app/dist/index.html')).toBe('');
        expect(normalizeOrigin('data:text/html,hello')).toBe('');
        expect(normalizeOrigin('null')).toBe('');
        expect(normalizeOrigin('')).toBe('');
    });

    it('rejects video, mixed audio+video, and empty mediaTypes in setPermissionRequestHandler details', () => {
        expect(isAudioMediaPermission('media', { mediaTypes: ['audio'] })).toBe(true);
        expect(isAudioMediaPermission('media', { mediaTypes: ['video'] })).toBe(false);
        expect(isAudioMediaPermission('media', { mediaTypes: ['audio', 'video'] })).toBe(false);
        expect(isAudioMediaPermission('media', { mediaTypes: [] })).toBe(false);
        expect(isAllowedMainWindowPermission('media', { mediaTypes: ['video'] })).toBe(false);
    });

    it('admits the display capture request only for the main frame during export, without granting camera access', () => {
        const capture = { mediaTypes: [], isMainFrame: true };
        expect(isAllowedMainWindowPermission('media', capture)).toBe(false);
        expect(isAllowedMainWindowPermission('media', capture, true)).toBe(true);
        expect(isAllowedMainWindowPermission('media', { mediaTypes: [] }, true)).toBe(false);
        expect(isAllowedMainWindowPermission('media', { ...capture, isMainFrame: false }, true)).toBe(false);
        for (const mediaTypes of [['video'], ['audio', 'video']]) {
            expect(isAllowedMainWindowPermission('media', { ...capture, mediaTypes }, true)).toBe(false);
        }
    });

    it('keeps existing mediaType behavior for setPermissionCheckHandler details', () => {
        expect(isAudioMediaPermission('media', { mediaType: 'audio' })).toBe(true);
        expect(isAudioMediaPermission('media', { mediaType: 'unknown' })).toBe(true);
        expect(isAudioMediaPermission('media', {})).toBe(true);
        expect(isAudioMediaPermission('media', { mediaType: 'video' })).toBe(false);
        expect(isAllowedMainWindowPermission('fileSystem')).toBe(true);
        expect(isAllowedMainWindowPermission('local-fonts')).toBe(true);
        expect(isAllowedMainWindowPermission('clipboard-sanitized-write')).toBe(true);
        expect(isAllowedMainWindowPermission('speaker-selection')).toBe(true);
        expect(isAllowedMainWindowPermission('geolocation')).toBe(false);
    });

    it('allows Chromium fileSystem checks with isMainFrame: false and webContents: null on dev and packaged file://', () => {
        expect(isTrustedMainWindowRequest({
            isMainWindowContents: true,
            permission: 'fileSystem',
            mainWindowUrl: 'http://localhost:3000/',
            requestingOrigin: 'http://localhost:3000',
            details: { isMainFrame: false },
        })).toBe(true);

        expect(isTrustedMainWindowRequest({
            isMainWindowContents: false,
            webContentsPresent: false,
            permission: 'fileSystem',
            mainWindowUrl: 'file:///C:/app/dist/index.html',
            requestingOrigin: 'file://',
            details: { isMainFrame: false },
        })).toBe(true);

        // Non-fileSystem subframes are still rejected
        expect(isTrustedMainWindowRequest({
            isMainWindowContents: true,
            permission: 'media',
            mainWindowUrl: 'http://localhost:3000/',
            requestingOrigin: 'http://localhost:3000',
            details: { isMainFrame: false, requestingUrl: 'http://localhost:3000/' },
        })).toBe(false);
    });

    it('rejects cross-origin securityOrigin/embeddingOrigin and opaque requestingOrigin even on mainWindow', () => {
        const devUrl = 'http://localhost:3000/';
        const fileUrl = 'file:///C:/app/dist/index.html';

        expect(isTrustedMainWindowRequest({
            isMainWindowContents: true,
            permission: 'media',
            mainWindowUrl: devUrl,
            requestingOrigin: '',
            details: { isMainFrame: true, securityOrigin: 'https://third-party.example' },
        })).toBe(false);

        expect(isTrustedMainWindowRequest({
            isMainWindowContents: true,
            permission: 'media',
            mainWindowUrl: devUrl,
            requestingOrigin: 'http://localhost:3000',
            details: { isMainFrame: true, embeddingOrigin: 'https://third-party.example' },
        })).toBe(false);

        expect(isTrustedMainWindowRequest({
            isMainWindowContents: true,
            permission: 'media',
            mainWindowUrl: devUrl,
            requestingOrigin: 'data:text/html,evil',
            details: { isMainFrame: true },
        })).toBe(false);

        expect(isTrustedMainWindowRequest({
            isMainWindowContents: true,
            permission: 'media',
            mainWindowUrl: fileUrl,
            requestingOrigin: 'null',
            details: { isMainFrame: true },
        })).toBe(false);

        expect(isTrustedMainWindowRequest({
            isMainWindowContents: true,
            permission: 'media',
            mainWindowUrl: fileUrl,
            requestingOrigin: 'file://',
            details: { isMainFrame: true, requestingUrl: 'file:///C:/app/dist/index.html?skipStartup' },
        })).toBe(true);
    });

    it('rejects conflicting origin/URL pairs on non-document checks and rejects other live windows', () => {
        const fileUrl = 'file:///C:/app/dist/index.html';

        // Non-document checks (webContentsPresent: false) with conflicting requestingOrigin vs requestingUrl
        expect(isTrustedMainWindowRequest({
            isMainWindowContents: false,
            webContentsPresent: false,
            permission: 'media',
            mainWindowUrl: 'http://localhost:3000/',
            requestingOrigin: 'http://localhost:3000',
            details: { isMainFrame: true, requestingUrl: 'https://third-party.example/embed' },
        })).toBe(false);

        expect(isTrustedMainWindowRequest({
            isMainWindowContents: false,
            webContentsPresent: false,
            permission: 'media',
            mainWindowUrl: 'http://localhost:3000/',
            requestingOrigin: 'https://third-party.example',
            details: { isMainFrame: true, requestingUrl: 'http://localhost:3000/' },
        })).toBe(false);

        // Other live BrowserWindows (e.g. mod exportWindow on dev origin, or remote/perfCheck on file://) are rejected
        expect(isTrustedMainWindowRequest({
            isMainWindowContents: false,
            webContentsPresent: true,
            permission: 'media',
            mainWindowUrl: 'http://localhost:3000/',
            requestingOrigin: 'http://localhost:3000',
            details: { isMainFrame: true, requestingUrl: 'http://localhost:3000/mod-export.html' },
        })).toBe(false);

        expect(isTrustedMainWindowRequest({
            isMainWindowContents: false,
            webContentsPresent: true,
            permission: 'fileSystem',
            mainWindowUrl: fileUrl,
            requestingOrigin: 'file://',
            details: { isMainFrame: false },
        })).toBe(false);

        expect(isTrustedMainWindowRequest({
            isMainWindowContents: false,
            webContentsPresent: true,
            permission: 'media',
            mainWindowUrl: fileUrl,
            requestingOrigin: 'file:///C:/app/dist/index.html?remote=1',
            details: { isMainFrame: true, requestingUrl: 'file:///C:/app/dist/index.html?remote=1' },
        })).toBe(false);

        // Different file:// page or data: URL is rejected even when webContents is null
        expect(isTrustedMainWindowRequest({
            isMainWindowContents: false,
            webContentsPresent: false,
            permission: 'fileSystem',
            mainWindowUrl: fileUrl,
            requestingOrigin: 'file://',
            details: { isMainFrame: false, requestingUrl: 'file:///C:/other/page.html' },
        })).toBe(false);

        expect(isTrustedMainWindowRequest({
            isMainWindowContents: false,
            webContentsPresent: false,
            permission: 'fileSystem',
            mainWindowUrl: fileUrl,
            requestingOrigin: 'data:text/html,evil',
            details: { isMainFrame: false },
        })).toBe(false);
    });
});
