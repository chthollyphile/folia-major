import type { VisualizerSettingsState } from '../../../stores/useVisualizerSettingsStore';
import type { TypographySettingsState } from '../../../stores/useTypographySettingsStore';
import type { VisualizerAssetState } from '../../../stores/useVisualizerAssetStore';

// Only the lyric studio's controls travel with a song. Never assign arbitrary persisted keys to a store.
export const styleFields = [
    'visualizerMode', 'visualizerOpacity', 'randomVisualizerModePerSong', 'randomVisualizerModes', 'smartBeat',
] as const satisfies readonly (keyof VisualizerSettingsState)[];
export const typeFields = [
    'lyricsFontStyle', 'lyricsFontScale', 'lyricsFontWeight', 'lyricsCustomFont', 'lyricsFontFallbackFamilies',
    'hidePlayerTranslationSubtitle', 'showSubtitleTranslation', 'subtitleContentMode', 'subtitleOverlayLayout',
    'subtitleOverlayOpacity', 'subtitleOverlayBackground', 'subtitleUpcomingLyricsBlur', 'showHarmonySubtitle',
    'harmonySubtitleBackground', 'subtitleFontInheritsLyrics', 'subtitleFontScale', 'subtitleFontStyle',
    'subtitleFontWeight', 'subtitleFontFamily', 'subtitleFontFallbackFamilies',
] as const satisfies readonly (keyof TypographySettingsState)[];
export const assetFields = [
    'storedMonetPortraitImage', 'storedCappellaEmojiPack', 'storedCappellaAvatarPack',
] as const satisfies readonly (keyof VisualizerAssetState)[];
export type StyleImages = Pick<VisualizerAssetState, typeof assetFields[number]>;
export type LyricStyle = {
    options: Pick<VisualizerSettingsState, typeof styleFields[number]>;
    typography: Pick<TypographySettingsState, typeof typeFields[number]>;
    sample: 'default' | 'reserved';
};

export function pickFields<T extends object, K extends keyof T>(values: T, keys: readonly K[]): Pick<T, K> {
    return Object.fromEntries(keys.filter(key => Object.hasOwn(values, key)).map(key => [key, values[key]])) as Pick<T, K>;
}

export function fieldsChanged<T extends object>(keys: readonly (keyof T)[], next: T, previous?: T) {
    return !previous || keys.some(key => previous[key] !== next[key]);
}

export function restoreImages(images: StyleImages, active: StyleImages): Partial<VisualizerAssetState> {
    const patch: Partial<VisualizerAssetState> = {};
    if (active.storedMonetPortraitImage !== images.storedMonetPortraitImage) {
        patch.storedMonetPortraitImage = images.storedMonetPortraitImage;
        patch.monetPortraitImage = null;
    }
    if (active.storedCappellaEmojiPack !== images.storedCappellaEmojiPack) {
        patch.storedCappellaEmojiPack = images.storedCappellaEmojiPack;
        patch.cappellaCustomEmojiImages = [];
    }
    if (active.storedCappellaAvatarPack !== images.storedCappellaAvatarPack) {
        patch.storedCappellaAvatarPack = images.storedCappellaAvatarPack;
        patch.cappellaCustomAvatarImages = [];
    }
    return patch;
}
