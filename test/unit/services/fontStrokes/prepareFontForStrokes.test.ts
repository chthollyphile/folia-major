import { describe, expect, it, vi } from 'vitest';
import { prepareFontForStrokes } from '@/services/fontStrokes';

interface FakeFace {
    family: string;
    status: FontFaceLoadStatus;
}

const createFakeFontFaceSet = (initialFaces: FakeFace[] = [], checkResult = true) => {
    const target = new EventTarget();
    const faces = [...initialFaces];
    const check = vi.fn(() => checkResult);
    const load = vi.fn(async () => []);

    const fontSet = Object.assign(target, {
        check,
        load,
        [Symbol.iterator]: function* () {
            yield* faces;
        },
        addLoaded(family: string) {
            faces.push({ family, status: 'loaded' });
            target.dispatchEvent(new Event('loadingdone'));
        },
        emitUnrelatedDone() {
            target.dispatchEvent(new Event('loadingdone'));
        },
    });

    return fontSet as unknown as FontFaceSet & {
        check: ReturnType<typeof vi.fn>;
        load: ReturnType<typeof vi.fn>;
        addLoaded: (family: string) => void;
        emitUnrelatedDone: () => void;
    };
};

describe('prepareFontForStrokes', () => {
    it('waits for an uploaded font to register via loadingdone even when fonts.check returns true', async () => {
        const fonts = createFakeFontFaceSet([], true);
        const stack = '"FoliaUploadedLyricsFont_1_Kai", "Inter", sans-serif';

        const pending = prepareFontForStrokes(stack, 600, ['风'], fonts, 500);
        // Unrelated loadingdone before the uploaded font joins must not resolve early
        fonts.emitUnrelatedDone();
        let settled = false;
        void pending.then(() => { settled = true; });
        await Promise.resolve();
        expect(settled).toBe(false);

        fonts.addLoaded('"foliauploadedlyricsfont_1_kai"');
        expect(await pending).toBe(true);
    });

    it('returns false on timeout when an uploaded font never registers so fallback glyphs are not cached', async () => {
        const fonts = createFakeFontFaceSet([], true);
        const stack = '"FoliaUploadedLyricsFont_2_Missing", "Inter", sans-serif';

        expect(await prepareFontForStrokes(stack, 600, ['云'], fonts, 20)).toBe(false);
        expect(fonts.check).not.toHaveBeenCalled();
    });

    it('returns true immediately when the uploaded font is already loaded in document.fonts', async () => {
        const fonts = createFakeFontFaceSet([{ family: 'FoliaUploadedLyricsFont_3_Ready', status: 'loaded' }], true);
        const stack = '"FoliaUploadedLyricsFont_3_Ready", "Inter", sans-serif';

        expect(await prepareFontForStrokes(stack, 600, ['雨'], fonts, 500)).toBe(true);
        expect(fonts.check).toHaveBeenCalledTimes(1);
        expect(fonts.load).not.toHaveBeenCalled();
    });

    it('keeps existing check/load behavior for non-uploaded font stacks', async () => {
        const fonts = createFakeFontFaceSet([], false);
        fonts.check.mockReturnValueOnce(false).mockReturnValueOnce(true);

        expect(await prepareFontForStrokes('"Inter", sans-serif', 400, ['月'], fonts, 200)).toBe(true);
        expect(fonts.load).toHaveBeenCalledTimes(1);
    });
});
