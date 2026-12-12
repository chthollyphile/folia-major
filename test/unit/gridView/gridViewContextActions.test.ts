// @builtin-sources
import { describe, expect, it } from 'vitest';
import type { SongResult } from '../../../src/types';
import { resolveGridViewContextTracks } from '../../../src/library/suites/grid/collection/gridViewContextActions';
import { hostQqSong } from '../helpers/qqSource';

// test/unit/gridView/gridViewContextActions.test.ts

// QQ songs; an unavailable one carries the taken-down bit (action.switch bit 27), which QQ's source mod reads.
const buildTrack = (id: number, name: string, unavailable = false): SongResult => hostQqSong({
    id,
    mid: `00${id}TrackMidFixture`,
    title: name,
    singer: [],
    album: { id, mid: '0016l2F430zMux', name: 'Album' },
    interval: 180,
    action: { switch: unavailable ? 141671807 : 7421823 },
});

describe('resolveGridViewContextTracks', () => {
    it('keeps the complete playable collection when no filter is active', () => {
        const allPlayableTracks = [
            buildTrack(1, 'Alpha'),
            buildTrack(2, 'Beta'),
        ];

        expect(resolveGridViewContextTracks(
            [{ rawTrack: allPlayableTracks[0] }],
            allPlayableTracks,
            false
        )).toBe(allPlayableTracks);
    });

    it('uses only visible playable tracks when a filter is active', () => {
        const alpha = buildTrack(1, 'Alpha');
        const unavailable = buildTrack(2, 'Unavailable', true);
        const gamma = buildTrack(3, 'Gamma');

        expect(resolveGridViewContextTracks(
            [
                { rawTrack: gamma },
                { rawTrack: unavailable },
                {},
            ],
            [alpha, gamma],
            true
        )).toEqual([gamma]);
    });

    it('returns an empty action context when the filter has no results', () => {
        expect(resolveGridViewContextTracks([], [buildTrack(1, 'Alpha')], true)).toEqual([]);
    });
});
