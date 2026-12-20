// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import '@/i18n/config';
import SongCredits from '@/components/panelTab/shell/SongCredits';
import type { SongResult } from '@/types';

// test/unit/localSongEdit/songCreditsPencils.test.ts
// The cover tab's three pencils of a local song each say which line they edit (a screen reader lists them by name),
// and an online song has none.

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const localSong = {
    id: 'a', name: 'Title', artists: [{ id: 0, name: 'Artist' }], album: { id: 0, name: 'Album' }, durationMs: 1,
    isLocal: true, localRef: { songId: 'a' }, sourceRef: { kind: 'local', mediaId: 'a' },
} as SongResult;
const onlineSong = {
    ...localSong, isLocal: undefined, localRef: undefined, sourceRef: { kind: 'online', providerId: 'qq', mediaId: 'a' },
} as unknown as SongResult;

let root: Root | null = null;
let host: HTMLElement | null = null;

const render = (song: SongResult, onEdit?: () => void) => {
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    act(() => root!.render(React.createElement(SongCredits, {
        currentSong: song,
        onAlbumSelect: vi.fn(),
        onSelectArtist: vi.fn(),
        onOpenCurrentLocalAlbum: vi.fn(),
        onOpenCurrentLocalArtist: vi.fn(),
        onOpenCurrentNavidromeAlbum: vi.fn(),
        onOpenCurrentNavidromeArtist: vi.fn(),
        onCopySongInfoSuccess: vi.fn(),
        onEditLocalSongInfo: onEdit,
    })));
    return [...host.querySelectorAll('button[aria-label]')].map(button => button.getAttribute('aria-label'));
};

afterEach(() => {
    act(() => root?.unmount());
    host?.remove();
    root = null;
    host = null;
});

describe('song credits pencils', () => {
    it('names each of the three pencils of a local song after its line', () => {
        const labels = render(localSong, vi.fn());
        expect(labels).toHaveLength(3);
        expect(new Set(labels).size).toBe(3);
    });

    it('has no pencils without an edit', () => {
        expect(render(onlineSong)).toHaveLength(0);
    });
});
