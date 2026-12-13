import { describe, expect, it } from 'vitest';
import {
    listLocalLyricSources,
    resolveLocalLyricOrigin,
    resolveShownLocalSongFieldSources,
    type ShownFieldAssignment,
} from '../../../src/components/panelTab/local/localSongSources';
import {
    LOCAL_SONG_FIELD_PLAN_ALL_OFF,
    resolveLocalSongFieldPlan,
    type LocalSongFieldPlan,
} from '../../../src/utils/localSongFieldPlan';
import type { LocalSong } from '../../../src/types';
import type { LocalLibraryAssignmentOrigin } from '../../../src/types/localLibrary';

// test/unit/player-panel/localTabSources.test.ts
// What the local tab says each shown field and the lyrics come from: read off what was written (the title's origin, the
// assignment's origins, the cover switch), in the field plan's words, so a song the plan has written reads back as the
// plan; and the lyric in use named by where it came from.

const ALL_ON = { autoMatchTitle: true, autoMatchArtists: true, autoMatchAlbum: true, autoMatchCover: true };

const song = (patch: Partial<LocalSong> = {}): LocalSong => ({
    id: 's',
    fileName: 's.flac',
    filePath: 'Library/s.flac',
    title: 'Tag Title',
    titleOrigin: 'import',
    importedMetadata: { title: 'Tag Title', titleSource: 'embedded', artistNames: ['Tag Artist'], artistSource: 'embedded', albumName: 'Tag Album' },
    duration: 200000,
    fileSize: 1,
    mimeType: 'audio/flac',
    addedAt: 1,
    ...patch,
});

const strictMatch = {
    onlineMetadata: {
        title: 'Online Title',
        artists: [{ name: 'Online Artist' }],
        album: { name: 'Online Album' },
        coverUrl: 'https://example.test/cover.jpg',
        matchMode: 'strict' as const,
        matchedAt: 1,
    },
} as Partial<LocalSong>;

const assigned = (artistOrigin: LocalLibraryAssignmentOrigin, albumOrigin: LocalLibraryAssignmentOrigin): ShownFieldAssignment => (
    { artistOrigin, albumOrigin }
);

/** The record and assignment as the field plan writes them: each field's origin set to its planned layer. */
const writtenByPlan = (record: LocalSong, plan: LocalSongFieldPlan): { record: LocalSong; assignment: ShownFieldAssignment } => {
    const origin = (source: LocalSongFieldPlan['artists']): LocalLibraryAssignmentOrigin => (
        source === 'online' ? 'auto-match' : source === 'manual' ? 'manual' : 'import'
    );
    return {
        record: {
            ...record,
            titleOrigin: plan.title === 'online' ? 'auto-match' : plan.title === 'manual' ? 'manual-match' : 'import',
            useOnlineCover: plan.cover === 'online',
        },
        assignment: { artistOrigin: origin(plan.artists), albumOrigin: origin(plan.album) },
    };
};

describe('where the local tab says the shown fields come from', () => {
    it('names a tagged file\'s fields as the file\'s', () => {
        expect(resolveShownLocalSongFieldSources(song({ localCoverAssetId: 'c' }), assigned('import', 'import'))).toEqual({
            title: 'import', artists: 'import', album: 'import', cover: 'import',
        });
    });

    it('names what the file lacks: a title and artists read off the file name, no album, no cover', () => {
        const untagged = song({
            importedMetadata: { title: 's', titleSource: 'filename', artistNames: ['Name Artist'], artistSource: 'filename' },
        });
        expect(resolveShownLocalSongFieldSources(untagged, assigned('import', 'import'))).toEqual({
            title: 'filename', artists: 'filename', album: 'empty', cover: 'empty',
        });
    });

    it('names what automatic matching filled as online', () => {
        const filled = song({ ...strictMatch, titleOrigin: 'auto-match', useOnlineCover: true });
        expect(resolveShownLocalSongFieldSources(filled, assigned('auto-match', 'auto-match'))).toEqual({
            title: 'online', artists: 'online', album: 'online', cover: 'online',
        });
    });

    it('names what was picked in the match window or edited by hand as manual', () => {
        const picked = song({
            ...strictMatch,
            onlineMetadata: { ...strictMatch.onlineMetadata!, matchMode: 'manual' },
            titleOrigin: 'manual-match',
            useOnlineCover: true,
        });
        expect(resolveShownLocalSongFieldSources(picked, assigned('manual-match', 'manual'))).toEqual({
            title: 'manual', artists: 'manual', album: 'manual', cover: 'manual',
        });
        // Keeping the file's own cover in the match window is a choice too: it is not filled online afterwards.
        const keptOwnCover = song({ ...picked, useOnlineCover: false, localCoverAssetId: 'c' });
        expect(resolveShownLocalSongFieldSources(keptOwnCover, assigned('split', 'manual')).cover).toBe('manual');
    });

    it('names the file\'s cover as the file\'s once the match window was told not to use online data', () => {
        // "Don't use online data" keeps matchMode 'manual' but sets the song to its own tags (noAutoMatch).
        const fileOnly = song({
            ...strictMatch,
            onlineMetadata: { ...strictMatch.onlineMetadata!, matchMode: 'manual' },
            titleOrigin: 'import',
            useOnlineCover: false,
            noAutoMatch: true,
            localCoverAssetId: 'c',
        });
        expect(resolveShownLocalSongFieldSources(fileOnly, assigned('import', 'import'))).toEqual({
            title: 'import', artists: 'import', album: 'import', cover: 'import',
        });
    });

    it('names an online value still shown from an older loose match as online, though the plan would not fill it again', () => {
        const loose = song({
            ...strictMatch,
            onlineMetadata: { ...strictMatch.onlineMetadata!, matchMode: 'auto' },
            titleOrigin: 'auto-match',
            importedMetadata: { title: 's', titleSource: 'filename', artistNames: [], artistSource: 'none' },
        });
        expect(resolveShownLocalSongFieldSources(loose, assigned('auto-match', 'import')).title).toBe('online');
        expect(resolveLocalSongFieldPlan(loose, assigned('auto-match', 'import'), ALL_ON).title).toBe('filename');
    });

    it('names the file\'s artists and album while the song has no assignment, as the library shows them', () => {
        expect(resolveShownLocalSongFieldSources(song(), undefined)).toEqual({
            title: 'import', artists: 'import', album: 'import', cover: 'empty',
        });
    });

    it('reads a switched-on online cover without an online picture as the file\'s, as the player shows it', () => {
        expect(resolveShownLocalSongFieldSources(song({ useOnlineCover: true, localCoverAssetId: 'c' }), undefined).cover).toBe('import');
    });

    it('reads back what the field plan wrote, layer for layer', () => {
        const records: LocalSong[] = [
            song({ localCoverAssetId: 'c' }),
            song({ ...strictMatch, importedMetadata: { title: 's', titleSource: 'filename', artistNames: [], artistSource: 'none' } }),
            song({ ...strictMatch, importedMetadata: { title: 's', titleSource: 'filename', artistNames: ['N'], artistSource: 'filename' } }),
            song({ importedMetadata: { title: 's', titleSource: 'filename', artistNames: ['N'], artistSource: 'filename' } }),
            song({ ...strictMatch, localCoverAssetId: 'c' }),
        ];
        for (const record of records) {
            for (const settings of [ALL_ON, LOCAL_SONG_FIELD_PLAN_ALL_OFF]) {
                const plan = resolveLocalSongFieldPlan(record, undefined, settings);
                const written = writtenByPlan(record, plan);
                expect(resolveShownLocalSongFieldSources(written.record, written.assignment)).toEqual(plan);
            }
        }
    });
});

describe('where the local tab says the lyrics come from', () => {
    const lines = { lines: [{ startTime: 0, endTime: 1, fullText: 'la', words: [] }] } as unknown as LocalSong['matchedLyrics'];

    it('lists the sources the song has, local first', () => {
        expect(listLocalLyricSources(song())).toEqual([]);
        expect(listLocalLyricSources(song({ hasLocalLyrics: true, hasEmbeddedLyrics: true, matchedLyrics: lines }))).toEqual(['local', 'embedded', 'online']);
        // A match without lines (found to be instrumental) is not a source to pick.
        expect(listLocalLyricSources(song({ matchedLyrics: { lines: [] } as unknown as LocalSong['matchedLyrics'] }))).toEqual([]);
    });

    it('tells a lyric file beside the song from one imported in the panel', () => {
        expect(resolveLocalLyricOrigin(song({ hasLocalLyrics: true, localLyricsOrigin: 'sidecar' }), 'local', 'local')).toBe('file');
        expect(resolveLocalLyricOrigin(song({ hasLocalLyrics: true, localLyricsOrigin: 'upload' }), 'local', 'local')).toBe('upload');
        expect(resolveLocalLyricOrigin(song({ hasEmbeddedLyrics: true }), 'embedded', 'local')).toBe('embedded');
    });

    it('tells an online lyric matched automatically from one picked by hand', () => {
        expect(resolveLocalLyricOrigin(song({ matchedLyrics: lines }), 'online', 'local')).toBe('online');
        expect(resolveLocalLyricOrigin(song({ matchedLyrics: lines, hasManualLyricSelection: true }), 'online', 'local')).toBe('manual');
    });

    it('names the source in use of several, and the one the player will take before it has loaded', () => {
        const several = song({ hasLocalLyrics: true, hasEmbeddedLyrics: true });
        expect(resolveLocalLyricOrigin(several, 'embedded', 'local')).toBe('embedded');
        // Nothing loaded and no content to load: the player shows none.
        expect(resolveLocalLyricOrigin(several, null, 'local')).toBe('none');
        expect(resolveLocalLyricOrigin(song({ hasEmbeddedLyrics: true, embeddedLyricsContent: 'la' }), null, 'local')).toBe('embedded');
    });

    it('names no source when the one the song is set to is gone, without guessing another', () => {
        // Set to its embedded lyric, which a rescan found missing: the player shows none (selectLocalSongLyricsSource).
        const setToMissing = song({ lyricsSource: 'embedded', hasLocalLyrics: true, localLyricsContent: '[00:01]la' });
        expect(resolveLocalLyricOrigin(setToMissing, null, 'local')).toBe('none');
        // Before the player has loaded: the source its own choice will take, by the configured priority.
        const both = song({
            hasLocalLyrics: true, localLyricsContent: '[00:01]la', localLyricsOrigin: 'sidecar', matchedLyrics: lines,
        });
        expect(resolveLocalLyricOrigin(both, null, 'local')).toBe('file');
        expect(resolveLocalLyricOrigin(both, null, 'online')).toBe('online');
    });

    it('names an instrumental song as such, also when it has a lyric file the mark keeps off screen', () => {
        // The mark pins the source to online with no lines (selectLocalSongLyricsSource).
        expect(resolveLocalLyricOrigin(song({ markedPureMusic: true, matchedIsPureMusic: true, hasLocalLyrics: true }), 'online', 'local')).toBe('pure-music');
        expect(resolveLocalLyricOrigin(song({ markedPureMusic: true }), null, 'local')).toBe('pure-music');
        expect(resolveLocalLyricOrigin(song({ matchedIsPureMusic: true }), 'online', 'local')).toBe('pure-music');
        expect(resolveLocalLyricOrigin(song(), null, 'local')).toBe('none');
    });

    it('names lyrics a mod supplied after the load ended with none as the mod\'s, whatever the player loaded', () => {
        expect(resolveLocalLyricOrigin(song(), null, 'local', true)).toBe('mod');
        // Found to be instrumental online, and a mod has lyrics for it all the same.
        expect(resolveLocalLyricOrigin(song({ matchedIsPureMusic: true }), 'online', 'local', true)).toBe('mod');
    });

    it('names a song with no lyrics whose automatic search stopped after misses in a row, and only such a song', () => {
        expect(resolveLocalLyricOrigin(song(), null, 'local', false, true)).toBe('stopped');
        expect(resolveLocalLyricOrigin(song(), 'online', 'local', false, true)).toBe('stopped');
        // Lyrics of its own, an instrumental mark or a mod's lyrics are what the row names, stopped or not.
        expect(resolveLocalLyricOrigin(song({ hasEmbeddedLyrics: true }), 'embedded', 'local', false, true)).toBe('embedded');
        expect(resolveLocalLyricOrigin(song({ markedPureMusic: true }), null, 'local', false, true)).toBe('pure-music');
        expect(resolveLocalLyricOrigin(song(), null, 'local', true, true)).toBe('mod');
        expect(resolveLocalLyricOrigin(song(), null, 'local', false, false)).toBe('none');
    });
});
