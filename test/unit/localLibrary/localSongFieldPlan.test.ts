import { describe, expect, it } from 'vitest';
import type { LocalSong } from '@/types';
import type { LocalLibraryAssignment } from '@/types/localLibrary';
import {
    buildLocalSongFieldTargets,
    getLocalSongFieldsToFill,
    resolveLocalSongFieldPlan,
} from '@/utils/localSongFieldPlan';
import { buildImportedMetadataSnapshot } from '@/utils/localSongMetadata';

// test/unit/localLibrary/localSongFieldPlan.test.ts
// Which layer each shown field of a local song comes from: manual > the file's tags > online (switch on) > file name > nothing.

const ALL_ON = { autoMatchTitle: true, autoMatchArtists: true, autoMatchAlbum: true, autoMatchCover: true };
const ALL_OFF = { autoMatchTitle: false, autoMatchArtists: false, autoMatchAlbum: false, autoMatchCover: false };

const online = {
    source: 'qq' as const,
    songId: 'mid',
    title: 'Online Title',
    artists: [{ name: 'Online Artist' }],
    album: { name: 'Online Album' },
    coverUrl: 'https://example.test/cover.jpg',
    matchMode: 'auto' as const,
    matchedAt: 1,
};

const song = (patch: Partial<LocalSong> = {}): LocalSong => ({
    id: 'song',
    fileName: 'Artist - Title.flac',
    filePath: 'Library/Artist - Title.flac',
    title: 'Tag Title',
    titleOrigin: 'import',
    importedMetadata: { title: 'Tag Title', titleSource: 'embedded', artistNames: ['Tag Artist'], artistSource: 'embedded', albumName: 'Tag Album' },
    onlineMetadata: online,
    duration: 1,
    fileSize: 1,
    mimeType: 'audio/flac',
    addedAt: 1,
    ...patch,
});

const fromFileName = (patch: Partial<LocalSong> = {}) => song({
    title: 'Title',
    importedMetadata: { title: 'Title', titleSource: 'filename', artistNames: ['Artist'], artistSource: 'filename' },
    ...patch,
});

const assignment = (patch: Partial<LocalLibraryAssignment> = {}): LocalLibraryAssignment => ({
    songId: 'song', artistEntityIds: [], artistOrigin: 'import', albumOrigin: 'import', updatedAt: 1, ...patch,
});

describe('resolveLocalSongFieldPlan', () => {
    it('never lets an online value over a tag', () => {
        expect(resolveLocalSongFieldPlan(song({ localCoverAssetId: 'sha256:a' }), assignment(), ALL_ON)).toEqual({
            title: 'import', artists: 'import', album: 'import', cover: 'import',
        });
    });

    it('fills values read off the file name and missing ones from the online match', () => {
        expect(resolveLocalSongFieldPlan(fromFileName(), assignment(), ALL_ON)).toEqual({
            title: 'online', artists: 'online', album: 'online', cover: 'online',
        });
    });

    it('keeps the file-name values and gaps when the switches are off', () => {
        expect(resolveLocalSongFieldPlan(fromFileName(), assignment(), ALL_OFF)).toEqual({
            title: 'filename', artists: 'filename', album: 'empty', cover: 'empty',
        });
        expect(resolveLocalSongFieldPlan(fromFileName(), assignment(), { ...ALL_ON, autoMatchAlbum: false }).album).toBe('empty');
    });

    it('keeps manual fields whatever the other layers say', () => {
        const plan = resolveLocalSongFieldPlan(
            fromFileName({ titleOrigin: 'manual-match' }),
            assignment({ artistOrigin: 'split', albumOrigin: 'manual' }),
            ALL_ON,
        );
        expect(plan).toMatchObject({ title: 'manual', artists: 'manual', album: 'manual' });
    });

    it('takes no online value for a song set to its own data, or from a candidate picked by hand', () => {
        expect(resolveLocalSongFieldPlan(fromFileName({ noAutoMatch: true }), assignment(), ALL_ON)).toEqual({
            title: 'filename', artists: 'filename', album: 'empty', cover: 'empty',
        });
        const declined = fromFileName({ onlineMetadata: { ...online, matchMode: 'manual' } });
        expect(resolveLocalSongFieldPlan(declined, assignment(), ALL_ON)).toMatchObject({
            title: 'filename', artists: 'filename', album: 'empty', cover: 'manual',
        });
    });

    it('counts a local cover still being migrated as there', () => {
        expect(resolveLocalSongFieldPlan(fromFileName({ localCoverNeedsAssetMigration: true }), assignment(), ALL_ON).cover).toBe('import');
    });

    it('reads a record scanned before artistSource existed as tagged', () => {
        const legacy = fromFileName({ importedMetadata: { title: 'Title', titleSource: 'filename', artistNames: ['Artist'] } });
        expect(resolveLocalSongFieldPlan(legacy, assignment(), ALL_ON).artists).toBe('import');
        const noArtist = fromFileName({ importedMetadata: { title: 'Title', titleSource: 'filename', artistNames: [] } });
        expect(resolveLocalSongFieldPlan(noArtist, assignment(), ALL_ON).artists).toBe('online');
    });
});

describe('getLocalSongFieldsToFill', () => {
    it('lists switched-on fields that are missing or from the file name once stored matches are counted', () => {
        const unmatched = fromFileName({ onlineMetadata: undefined });
        expect(getLocalSongFieldsToFill(unmatched, assignment(), ALL_ON)).toEqual(['title', 'artists', 'album', 'cover']);
        expect(getLocalSongFieldsToFill(unmatched, assignment(), { ...ALL_OFF, autoMatchAlbum: true })).toEqual(['album']);
        expect(getLocalSongFieldsToFill(fromFileName(), assignment(), ALL_ON)).toEqual([]);
        expect(getLocalSongFieldsToFill(song({ onlineMetadata: undefined, localCoverAssetId: 'sha256:a' }), assignment(), ALL_ON)).toEqual([]);
    });

    it('lists nothing for songs that must not be matched automatically', () => {
        const unmatched = { onlineMetadata: undefined };
        expect(getLocalSongFieldsToFill(fromFileName({ ...unmatched, markedPureMusic: true }), assignment(), ALL_ON)).toEqual([]);
        expect(getLocalSongFieldsToFill(fromFileName({ ...unmatched, noAutoMatch: true }), assignment(), ALL_ON)).toEqual([]);
    });
});

describe('buildLocalSongFieldTargets', () => {
    it('writes online values as auto-match and the file\'s own as import, and leaves manual fields out', () => {
        const filled = fromFileName();
        const targets = buildLocalSongFieldTargets(
            filled,
            resolveLocalSongFieldPlan(filled, assignment({ albumOrigin: 'manual' }), ALL_ON),
        );
        expect(targets).toEqual({
            title: { value: 'Online Title', origin: 'auto-match' },
            artists: { names: ['Online Artist'], origin: 'auto-match' },
            useOnlineCover: true,
        });
        const restored = buildLocalSongFieldTargets(filled, resolveLocalSongFieldPlan(filled, assignment(), ALL_OFF), ['title', 'album']);
        expect(restored).toEqual({
            title: { value: 'Title', origin: 'import' },
            album: { name: undefined, origin: 'import' },
        });
    });
});

describe('buildImportedMetadataSnapshot artistSource', () => {
    it('says where the artist came from', () => {
        expect(buildImportedMetadataSnapshot({ fileName: 'a.flac', embeddedArtists: ['Tag'] }).artistSource).toBe('embedded');
        expect(buildImportedMetadataSnapshot({ fileName: 'a.flac', embeddedArtist: 'Tag', fallbackArtist: 'Name' })).toMatchObject({
            artistNames: ['Tag'], artistSource: 'embedded',
        });
        expect(buildImportedMetadataSnapshot({ fileName: 'a.flac', fallbackArtist: 'Name' })).toMatchObject({
            artistNames: ['Name'], artistSource: 'filename',
        });
        expect(buildImportedMetadataSnapshot({ fileName: 'a.flac' })).toMatchObject({ artistNames: [], artistSource: 'none' });
    });
});
