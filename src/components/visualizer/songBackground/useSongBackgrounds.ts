import { useEffect } from 'react';
import { usePlaybackStore, selectDisplaySong } from '../../../stores/usePlaybackStore';
import { useVisualizerSettingsStore } from '../../../stores/useVisualizerSettingsStore';
import { useTypographySettingsStore } from '../../../stores/useTypographySettingsStore';
import { useVisualizerAssetStore } from '../../../stores/useVisualizerAssetStore';
import { useThemeSettingsStore } from '../../../stores/useThemeSettingsStore';
import { getPlaybackSongKey } from '../../../utils/appPlaybackGuards';
import { getStoredVisualizerTunings } from '../tuningRegistry';
import { commonFields, openBackgroundLibrary, type BackgroundPreset } from './library';
import { createBackgroundLocks } from './locks';
import { backgroundLock, readStyleSample, writeStyleSample, subscribeStyleSample } from './control';
import { finishBackgroundEdits, protectLayerImages } from './edits';
import { styleFields, typeFields, assetFields, fieldsChanged, pickFields, restoreImages } from './style';
import type { TemperaTuning } from '../../../types';

// Capture all five studio tabs. Read the displayed track so a crossfade cannot edit the incoming deck.
function connectBackgrounds(library: Awaited<ReturnType<typeof openBackgroundLibrary>>, fail: (error: unknown) => void) {
    const tuningKeys = getStoredVisualizerTunings().map(tuning => tuning.settingsKey);
    const fields = [...commonFields, ...styleFields, ...tuningKeys];
    const capture = (): BackgroundPreset => {
        const values = useVisualizerSettingsStore.getState();
        const all = values as unknown as Record<string, unknown>;
        return {
            common: pickFields(values, commonFields),
            style: {
                options: pickFields(values, styleFields),
                typography: pickFields(useTypographySettingsStore.getState(), typeFields),
                sample: readStyleSample(),
            },
            artwork: pickFields(useVisualizerAssetStore.getState(), assetFields),
            tunings: Object.fromEntries(tuningKeys.map(key => [key, all[key]])),
            cover: useThemeSettingsStore.getState().useCoverColorBg,
            image: useVisualizerAssetStore.getState().storedMonetBackgroundImage,
        };
    };
    const apply = (preset: BackgroundPreset) => {
        // Do not run global preference setters on a track change. The existing image effect owns blob URLs.
        const common = pickFields(preset.common, commonFields);
        // The URL library is shared. Replaying a preset must never discard newer entries or revive deleted sites.
        if (common.urlBackgroundSelectedId && !useVisualizerSettingsStore.getState().urlBackgroundList
            .some(item => item.id === common.urlBackgroundSelectedId)) {
            common.urlBackgroundSelectedId = null;
            if (common.visualizerBackgroundMode === 'url') common.visualizerBackgroundMode = 'common';
        }
        const tunings = Object.fromEntries(tuningKeys.filter(key => preset.tunings[key] != null)
            .map(key => [key, preset.tunings[key]]));
        const current = useVisualizerAssetStore.getState();
        const assets = preset.artwork ? restoreImages(preset.artwork, current) : {};
        if (current.storedMonetBackgroundImage !== preset.image) {
            Object.assign(assets, { storedMonetBackgroundImage: preset.image, monetBackgroundImage: null });
        }
        if (Object.keys(assets).length) useVisualizerAssetStore.setState(assets);
        if (preset.style) {
            writeStyleSample(preset.style.sample);
            useTypographySettingsStore.setState(pickFields(preset.style.typography, typeFields));
        }
        useThemeSettingsStore.setState({ useCoverColorBg: preset.cover });
        const options = preset.style ? pickFields(preset.style.options, styleFields) : {};
        useVisualizerSettingsStore.setState({ ...common, ...tunings, ...options });
    };
    // Transactions use the same object stores, so completion of the last one is a write barrier.
    let pending = Promise.resolve();
    const locks = createBackgroundLocks(library.saved, capture, apply,
        (key, next, previous) => {
            pending = library.write(key, next, previous);
            void pending.catch(fail);
        },
        (key, locked) => backgroundLock.show(key, locked,
            key ? value => locks.setLocked(key, value) : undefined,
            () => !!key && !!library.saved.get(key)?.style),
        finishBackgroundEdits,
    );
    const select = () => {
        const song = selectDisplaySong(usePlaybackStore.getState());
        locks.select(song ? getPlaybackSongKey(song) : null);
    };
    const stops = [
        protectLayerImages(id => {
            for (const preset of library.saved.values()) {
                const tuning = preset.tunings.temperaTuning as TemperaTuning | undefined;
                if (tuning?.layerImages.some(image => image.id === id)) return true;
            }
            return false;
        }, () => pending),
        subscribeStyleSample(locks.changed),
        usePlaybackStore.subscribe((next, prev) => {
            if (selectDisplaySong(next) !== selectDisplaySong(prev)) select();
        }),
        useVisualizerSettingsStore.subscribe((next, prev) => {
            const before = prev as unknown as Record<string, unknown>;
            const after = next as unknown as Record<string, unknown>;
            if (fieldsChanged(fields, after, before)) locks.changed();
        }),
        useTypographySettingsStore.subscribe((next, prev) => {
            if (fieldsChanged(typeFields, next, prev)) locks.changed();
        }),
        useVisualizerAssetStore.subscribe((next, prev) => {
            if (next.storedMonetBackgroundImage !== prev.storedMonetBackgroundImage
                || fieldsChanged(assetFields, next, prev)) locks.changed();
        }),
        useThemeSettingsStore.subscribe((next, prev) => {
            if (next.useCoverColorBg !== prev.useCoverColorBg) locks.changed();
        }),
    ];
    select();
    return () => {
        stops.forEach(stop => stop());
        library.close();
    };
}

export function useSongBackgrounds() {
    const loading = useVisualizerAssetStore(state => state.isLoadingMonetBackgroundImage
        || state.isLoadingMonetPortraitImage || state.isLoadingCappellaCustomEmojiPack || state.isLoadingCappellaCustomAvatarPack);
    useEffect(() => {
        if (loading || !window.electron?.lyricTimeline) return;
        let disposed = false;
        let disconnect: (() => void) | undefined;
        const fail = (error: unknown) => {
            if (disposed) return;
            console.warn('[SongBackground] Local presets unavailable', error);
            disconnect?.();
            backgroundLock.fail();
        };
        void openBackgroundLibrary().then(library => {
            if (disposed) library.close();
            else disconnect = connectBackgrounds(library, fail);
        }).catch(fail);
        return () => {
            disposed = true;
            disconnect?.();
            backgroundLock.show(null, false);
        };
    }, [loading]);
}
