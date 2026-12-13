// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LocalSong } from '@/types';

// test/unit/settings/anonymousSourceTag.test.ts
// The 「匿名」 mark on a source the anonymous lyric fallback answers for: when it is there (anonymousSource.ts), what
// the tag draws (AnonymousSourceTag.tsx), and that the local song metadata match dialog marks its platform buttons by
// the metadata routes. The lyric match window's tabs: test/unit/lyrics/lyricMatchSearch.test.ts.

const env = vi.hoisted(() => ({
    ready: ['netease', 'qq', 'kugou'] as string[],
    routes: { netease: 'fallback', qq: 'source', kugou: 'fallback' } as Record<string, 'source' | 'fallback'>,
}));

vi.mock('@/hooks/useCrossSourceParticipants', () => ({
    useCrossSourceParticipants: () => ({ ready: env.ready, skipped: {}, routes: env.routes, standIns: {} }),
}));
vi.mock('@/services/localSongShownMetadata', () => ({ loadLocalSongShownMetadata: () => new Promise(() => undefined) }));
vi.mock('@/services/localSongMetadataMatchService', () => ({
    applyOnlineMetadataCandidate: vi.fn(),
    useImportedSnapshotForLocalSong: vi.fn(),
}));
vi.mock('@/services/localSongMatchSelectionService', () => ({ setLocalSongPureMusicMark: vi.fn() }));
vi.mock('@/services/onlineMetadataSearchService', () => ({
    buildLocalSongMetadataSearchQuery: () => 'Title Artist',
    buildLocalSongMetadataSearchTarget: () => ({ title: 'Title', artist: 'Artist', album: '', durationMs: 0 }),
    searchOnlineMetadata: () => new Promise(() => undefined),
}));

const i18n = (await import('@/i18n/config')).default;
const { isLyricSourceAnonymous } = await import('@/components/shared/anonymousSource');
const { AnonymousSourceTag } = await import('@/components/shared/AnonymousSourceTag');
const { LocalSongMetadataMatchDialog } = await import('@/components/modal/LocalSongMetadataMatchDialog');

beforeAll(() => {
    (globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});

describe('when a source is anonymous', () => {
    it('is so only while the fallback answers for it', () => {
        const routes = Object.assign(Object.create(null) as Record<string, 'source' | 'fallback'>, { a: 'fallback', b: 'source' });
        expect(isLyricSourceAnonymous(routes, 'a')).toBe(true);
        expect(isLyricSourceAnonymous(routes, 'b')).toBe(false);
        expect(isLyricSourceAnonymous(routes, 'c')).toBe(false);
    });
});

describe('the 匿名 tag', () => {
    let host: HTMLElement;
    let root: Root;
    beforeEach(() => {
        host = document.createElement('div');
        document.body.appendChild(host);
        root = createRoot(host);
    });
    afterEach(async () => {
        await act(async () => root.unmount());
        host.remove();
    });

    const marked = () => [...host.querySelectorAll('[data-anonymous-source]')].map(node => node.getAttribute('data-anonymous-source'));

    it('draws the tag, reachable by the keyboard, only for a source the fallback answers', async () => {
        await act(async () => {
            root.render(React.createElement(React.Fragment, null,
                React.createElement(AnonymousSourceTag, { routes: env.routes, sourceId: 'netease', className: 'x' }),
                React.createElement(AnonymousSourceTag, { routes: env.routes, sourceId: 'qq', className: 'x' }),
                React.createElement(AnonymousSourceTag, { routes: env.routes, sourceId: 'missing', className: 'x' }),
            ));
        });
        expect(marked()).toEqual(['netease']);
        const tag = host.querySelector('[data-anonymous-source]');
        expect(tag?.getAttribute('tabindex')).toBe('0');
        // A screen reader hears what it means, not the bare word.
        expect(tag?.getAttribute('aria-label')).toBe('options.lyricSourceAnonymous：options.lyricSourceAnonymousTip'.replace(/options\.\w+/g, key => i18n.t(key)));
    });

    it('gives its tooltip the light or dark of the window it is in', async () => {
        const tipColour = async (isDaylight: boolean) => {
            await act(async () => {
                root.render(React.createElement(AnonymousSourceTag, { routes: env.routes, sourceId: 'netease', className: 'x', isDaylight }));
            });
            await act(async () => (host.querySelector('[data-anonymous-source]') as HTMLElement).focus());
            const colour = (document.body.querySelector('[role="tooltip"]') as HTMLElement | null)?.style.backgroundColor;
            await act(async () => (host.querySelector('[data-anonymous-source]') as HTMLElement).blur());
            return colour;
        };
        expect(await tipColour(true)).toBe('rgb(38, 38, 43)');
        expect(await tipColour(false)).toBe('rgb(236, 236, 238)');
    });

    it('marks the local song metadata match dialog\'s platform buttons by the metadata routes', async () => {
        const song = {
            id: 'local-1',
            fileName: 'a.flac',
            title: 'Title',
            importedMetadata: { title: 'Title', artistNames: ['Artist'], albumName: '' },
        } as unknown as LocalSong;
        await act(async () => {
            root.render(React.createElement(LocalSongMetadataMatchDialog, {
                song,
                isDaylight: false,
                onClose: () => undefined,
                onChanged: async () => undefined,
            }));
        });
        expect(marked()).toEqual(['netease', 'kugou']);

        env.routes = { netease: 'source', qq: 'source', kugou: 'source' };
        await act(async () => {
            root.render(React.createElement(LocalSongMetadataMatchDialog, {
                song,
                isDaylight: true,
                onClose: () => undefined,
                onChanged: async () => undefined,
            }));
        });
        expect(marked()).toEqual([]);
    });
});
