import { expect, it } from 'vitest';
import { beforeBackgroundChange, finishBackgroundEdits, protectLayerImages, releaseLayerImage } from '@/components/visualizer/songBackground/edits';
import { createBackgroundLocks } from '@/components/visualizer/songBackground/locks';
import { fieldsChanged, pickFields, restoreImages, styleFields, typeFields, type StyleImages } from '@/components/visualizer/songBackground/style';

// Simulate a held slider spanning a switch between two locked songs.
it('finishes the outgoing draft before selecting the next lock', () => {
    const saved = new Map([['A', 'blue'], ['B', 'green']]);
    let picture = 'default';
    const writes: string[] = [];
    const locks = createBackgroundLocks(saved, () => picture, next => { picture = next; },
        key => writes.push(key), () => {}, finishBackgroundEdits);
    locks.select('A');
    const release = beforeBackgroundChange(() => {
        picture = 'red';
        locks.changed();
    });
    try {
        locks.select('A');
        expect(writes).toEqual([]);
        locks.select('B');
        expect(writes).toEqual(['A']);
        expect(picture).toBe('green');
    } finally {
        release();
    }
    locks.select('A');
    expect(picture).toBe('red');
    expect(writes).toEqual(['A']);
});

it('keeps the last unlocked picture and restores an independently saved image after reopening', () => {
    const first = new Blob(['blue']);
    const second = new Blob(['green']);
    const saved = new Map([['A', { image: first, opacity: 0.3 }]]);
    let picture = { image: second, opacity: 0.75 };
    const locks = createBackgroundLocks(saved, () => picture, next => { picture = next; }, () => {}, () => {});
    locks.select('B');
    expect(picture.image).toBe(second);
    locks.select('A');
    expect(picture.image).toBe(first);
    locks.setLocked('A', false);
    locks.select('B');
    expect(picture.image).toBe(first);
    expect(picture.opacity).toBe(0.3);
});

it('selects only lyric studio preferences and tolerates missing keys from old presets', () => {
    const values = { visualizerMode: 'hanabi', visualizerOpacity: 0.95, volume: 0.5, handleReset: true };
    const result = pickFields<Record<string, unknown>, typeof styleFields[number]>(values, styleFields);
    expect(result).toEqual({ visualizerMode: 'hanabi', visualizerOpacity: 0.95 });
    const typography = { lyricsFontStyle: 'serif', subtitleFontScale: 1.4, subtitleOverlayBackground: false };
    const before: Record<string, unknown> = { ...typography, theme: 'blue' };
    expect(pickFields(before, typeFields)).toEqual(typography);
    expect(fieldsChanged(typeFields, { ...before, theme: 'green' }, before)).toBe(false);
    expect(fieldsChanged(typeFields, { ...before, subtitleFontScale: 0.85 }, before)).toBe(true);
});

it('invalidates only the loaded artwork that differs between the two presets', () => {
    const art: StyleImages = { storedMonetPortraitImage: null, storedCappellaAvatarPack: [], storedCappellaEmojiPack: [] };
    expect(restoreImages(art, art)).toEqual({});
    expect(restoreImages({ ...art, storedCappellaAvatarPack: [] }, art)).toEqual({
        storedCappellaAvatarPack: [], cappellaCustomAvatarImages: [],
    });
});

it('keeps shared layer files and waits for the song transaction before deleting a released file', async () => {
    const removed: string[] = [];
    const remove = async (id: string) => { removed.push(id); };
    let commit!: () => void;
    const pending = new Promise<void>(resolve => { commit = resolve; });
    const release = protectLayerImages(id => id === 'shared', () => pending);
    try {
        const work = ['shared', 'unused'].map(id => releaseLayerImage(id, remove));
        expect(removed).toEqual([]);
        commit();
        await Promise.all(work);
        expect(removed).toEqual(['unused']);
    } finally {
        release();
    }
});

it('keeps the old layer file if committing a new style fails', async () => {
    let removed = false;
    const release = protectLayerImages(() => false, async () => { throw new Error('quota'); });
    try {
        await releaseLayerImage('old', async () => { removed = true; }).catch(() => undefined);
        expect(removed).toBe(false);
    } finally {
        release();
    }
});
