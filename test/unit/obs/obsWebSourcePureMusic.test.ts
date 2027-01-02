import { createElement, type ComponentProps } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import ObsWebSourceApp from '../../../src/components/obs/ObsWebSourceApp';
import { initialWebLyricSourceState } from '../../../src/types/webLyricSource';

// A web lyric source passes on what the player shows, so its "instrumental" notice has to be dropped here.
vi.mock('../../../src/components/visualizer/VisualizerRenderer', () => ({
    default: ({ lines }: { lines: { fullText: string }[] }) => createElement('p', null, `lines:${lines.map(line => line.fullText).join('|')};`),
}));

const shown = (...texts: string[]) => renderToStaticMarkup(
    createElement(ObsWebSourceApp, {
        source: {
            state: {
                ...initialWebLyricSourceState(),
                playerState: 'playing',
                track: { name: 'Nocturne', artist: 'Chopin', coverUrl: null },
                lyrics: { lines: texts.map((fullText, i) => ({ fullText, startTime: i * 4, endTime: i * 4 + 4, words: [] })) },
            },
            getCurrentTimeSec: () => 0,
        },
        appearance: { isDaylight: false, transparent: true } as ComponentProps<typeof ObsWebSourceApp>['appearance'],
    }),
);

describe('OBS web source', () => {
    it('shows an instrumental notice as a song without lyrics, and real lyrics as they are', () => {
        expect(shown('纯音乐，请欣赏')).toContain('lines:;');
        expect(shown('作曲 : Chopin', '此歌曲为没有填词的纯音乐，请您欣赏')).toContain('lines:;');
        expect(shown('沿着海岸线', '一路向北')).toContain('lines:沿着海岸线|一路向北;');
    });
});
