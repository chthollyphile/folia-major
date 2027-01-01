// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { SongResult } from '@/types';
import type { LyricMatchSearch } from '@/components/modal/lyric-match/useLyricMatchSearch';

// test/unit/lyrics/lyricMatchWindowScore.test.ts
// The score the lyric match window shows beside a result: the one the results were ranked with, aliases included
// (lyricMatchSources.ts). A row ranked first on an alias does not show the score it had without.

vi.mock('react-i18next', () => ({
    initReactI18next: { type: '3rdParty', init: vi.fn() },
    useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock('@/components/modal/lyric-match/LyricPreviewPanel', () => ({ LyricPreviewPanel: () => null }));

const { LyricMatchWindow } = await import('@/components/modal/lyric-match/LyricMatchWindow');

const marigold = {
    id: 'mari', name: 'マリーゴールド (金盏花)', durationMs: 308_000,
    artists: [{ id: 'aimyon', name: '爱缪' }], album: { id: 1, name: 'マリーゴールド' },
} as unknown as SongResult;

const searchWith = (aliases: LyricMatchSearch['aliases']) => ({
    songInfo: { title: 'マリーゴールド', artist: 'あいみょん', album: 'マリーゴールド', durationMs: 308_000 },
    source: 'qq', setSource: vi.fn(), sources: ['qq'], routes: { qq: 'source' }, query: 'q', setQuery: vi.fn(),
    results: [marigold], aliases, isSearching: false, selectedResult: null, setSelectedResult: vi.fn(), submit: vi.fn(),
}) as unknown as LyricMatchSearch;

describe('the score the lyric match window shows', () => {
    let host: HTMLDivElement;
    let root: Root;
    beforeAll(() => {
        (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    });
    afterEach(() => {
        act(() => root.unmount());
        host.remove();
    });
    const draw = (search: LyricMatchSearch) => {
        host = document.createElement('div');
        document.body.appendChild(host);
        root = createRoot(host);
        act(() => root.render(React.createElement(LyricMatchWindow, {
            search, isDaylight: false, onClose: vi.fn(), savingLabel: 's', onSave: vi.fn(),
            preview: { title: 'マリーゴールド', artist: 'あいみょん', album: 'マリーゴールド' },
        })));
        return host.textContent ?? '';
    };

    it('scores a row with the aliases the results were ranked with', () => {
        expect(draw(searchWith({ artists: new Map([['aimyon', ['あいみょん']]]) }))).toContain('100%');
    });

    it('scores a row as written when the results were ranked without aliases', () => {
        expect(draw(searchWith(undefined))).not.toContain('100%');
    });
});
