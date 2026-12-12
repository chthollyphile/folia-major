import { describe, expect, it, vi } from 'vitest';
import { PlayerState, type Theme } from '@/types';
import { buildHomeModel } from '@/components/app/home/buildHomeModel';
import type { LibraryAccountController } from '@/library/core/account/account.contract';

// test/unit/navigation/homeStageEntry.test.ts

const theme: Theme = {
    name: 'Test',
    backgroundColor: '#000',
    primaryColor: '#fff',
    secondaryColor: '#999',
    accentColor: '#fff',
    fontStyle: 'sans',
    animationIntensity: 'normal',
};

const createBaseParams = () => {
    const openStagePlayer = vi.fn().mockResolvedValue(undefined);

    return {
        account: {} as LibraryAccountController,
        playSong: vi.fn(),
        navigateToPlayer: vi.fn(),
        navigateToLattice: vi.fn(),
        togglePlayback: vi.fn(),
        enterPlaybackView: vi.fn(),
        refreshOnlineProviderPlaylists: vi.fn().mockResolvedValue(undefined),
        user: null,
        playlists: [],
        cloudPlaylist: undefined,
        currentSong: null,
        playerState: PlayerState.PAUSED,
        handlePlaylistSelect: vi.fn(),
        handleAlbumSelect: vi.fn(),
        handleArtistSelect: vi.fn(),
        focusedPlaylistIndex: 0,
        setFocusedPlaylistIndex: vi.fn(),
        focusedFavoriteAlbumIndex: 0,
        setFocusedFavoriteAlbumIndex: vi.fn(),
        focusedRadioIndex: 0,
        setFocusedRadioIndex: vi.fn(),
        openSettings: vi.fn(),
        navigateToSearch: vi.fn(),
        openLocalAlbumByName: vi.fn(),
        openLocalArtistByName: vi.fn(),
        localSongs: [],
        localLibraryCatalog: {
            entities: [],
            assignments: [],
            ready: true,
            failed: false,
            reload: vi.fn().mockResolvedValue(undefined),
        },
        localPlaylists: [],
        onRefreshLocalSongs: vi.fn(),
        onRefreshLocalPlaylists: vi.fn(),
        onPlayLocalSong: vi.fn(),
        onAddLocalSongToQueue: vi.fn(),
        localMusicState: 'idle' as any,
        setLocalMusicState: vi.fn(),
        onMatchSong: vi.fn(),
        onPlayNavidromeSong: vi.fn(),
        onAddNavidromeSongsToQueue: vi.fn(),
        onMatchNavidromeSong: vi.fn(),
        navidromeFocusedAlbumIndex: 0,
        setNavidromeFocusedAlbumIndex: vi.fn(),
        stageSource: 'stage-api' as const,
        activePlaybackContext: 'stage' as const,
        openStagePlayer,
        stageStatus: null,
        setStageStatus: vi.fn(),
        leaveStagePlayback: vi.fn(),
        clearStagePlaybackSession: vi.fn(),
        clearPersistedStagePlaybackCache: vi.fn().mockResolvedValue(undefined),
        loadStageSessionIntoPlayback: vi.fn().mockResolvedValue(undefined),
        theme,
        navidromeEnabled: false,
        playAll: vi.fn(),
        shufflePlayAll: vi.fn(),
        addAllToQueue: vi.fn(),
        addSongToQueue: vi.fn(),
        onOpenCollection: vi.fn(),
        onPushCollection: vi.fn(),
        onPopCollectionTo: vi.fn(),
        onBackCollection: vi.fn(),
    };
};

describe('home stage entry wiring', () => {
    it('exposes stage entry props through the Home view model', async () => {
        const params = createBaseParams();
        const model = buildHomeModel(params);

        expect(model.surfaceProps.stageEnabled).toBe(true);
        expect(model.surfaceProps.stageIsActive).toBe(true);

        await model.surfaceProps.onOpenStagePlayer?.();
        expect(params.openStagePlayer).toHaveBeenCalledTimes(1);
    });

    it('disables the stage entry when no stage source is available', () => {
        const params = createBaseParams();
        const model = buildHomeModel({
            ...params,
            stageSource: undefined,
            activePlaybackContext: 'main',
        });

        expect(model.surfaceProps.stageEnabled).toBe(false);
        expect(model.surfaceProps.stageIsActive).toBe(false);
    });
});
