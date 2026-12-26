import type { StoredMonetBackgroundImage } from '../../../types';
import type { VisualizerSettingsState } from '../../../stores/useVisualizerSettingsStore';
import { assetFields, fieldsChanged, type LyricStyle, type StyleImages } from './style';

// Local to this profile. Keep blobs separate so adjusting a slider never rewrites a picture.
export const commonFields = [
    'visualizerBackgroundMode', 'backgroundOpacity', 'disableVisualizerGeometricBackground',
    'disableVisualizerVignette', 'urlBackgroundSelectedId',
] as const;
export type BackgroundPreset = {
    common: Pick<VisualizerSettingsState, typeof commonFields[number]>;
    tunings: Record<string, unknown>;
    cover: boolean;
    image: StoredMonetBackgroundImage | null;
    // Existing records only contain a background. Upgrade on the next deliberate edit.
    style?: LyricStyle;
    artwork?: StyleImages;
};

export async function openBackgroundLibrary() {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const request = indexedDB.open('folia-song-backgrounds', 1);
        request.onupgradeneeded = () => {
            request.result.createObjectStore('presets', { keyPath: 'key' });
            request.result.createObjectStore('images', { keyPath: 'key' });
        };
        request.onerror = () => reject(request.error);
        request.onsuccess = () => resolve(request.result);
    });
    db.onversionchange = () => db.close();
    const stores = ['presets', 'images'];
    const tx = db.transaction(stores);
    const presets = tx.objectStore('presets').getAll();
    const images = tx.objectStore('images').getAll();
    await new Promise<void>((resolve, reject) => {
        tx.oncomplete = () => resolve();
        tx.onabort = () => { db.close(); reject(tx.error); };
    });
    const byKey = new Map<string, Pick<BackgroundPreset, 'image' | 'artwork'>>(images.result.map(row => [row.key, row]));
    const saved = new Map<string, BackgroundPreset>(presets.result.map(({ key, value }) => [
        key, { ...value, image: byKey.get(key)?.image ?? null, artwork: byKey.get(key)?.artwork },
    ]));
    return {
        saved,
        close: () => db.close(),
        // IndexedDB serializes overlapping write transactions in creation order, even across rapid skips.
        write(key: string, next: BackgroundPreset | undefined, previous: BackgroundPreset | undefined) {
            return new Promise<void>((resolve, reject) => {
                const update = db.transaction(stores, 'readwrite');
                update.oncomplete = () => resolve();
                update.onabort = () => reject(update.error);
                try {
                    if (next) {
                        const { image, artwork, ...value } = next;
                        update.objectStore('presets').put({ key, value });
                        if (image !== previous?.image || (artwork && fieldsChanged(assetFields, artwork, previous?.artwork))) {
                            if (image || artwork) update.objectStore('images').put({ key, image, artwork });
                            else update.objectStore('images').delete(key);
                        }
                    } else {
                        for (const store of stores) update.objectStore(store).delete(key);
                    }
                } catch (error) {
                    update.abort();
                    reject(error);
                }
            });
        },
    };
}
