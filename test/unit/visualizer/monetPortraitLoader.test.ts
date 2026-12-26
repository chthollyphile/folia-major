import { describe, expect, it, vi } from 'vitest';
import { loadMonetPortrait } from '@/components/visualizer/monet/monetPortraitLoader';

// 莫奈切歌时遇到缓存、失效地址和浏览器解码失败的处理。

const portrait = (overrides: Partial<HTMLImageElement> = {}) => ({
    complete: false,
    naturalWidth: 0,
    removeAttribute: vi.fn(),
    ...overrides,
} as HTMLImageElement);

const rejectedDecode = () => Promise.reject(new Error('decode failed'));

describe('Monet portrait loading', () => {
    it('only delivers the last request after skipping A → B → A, even when the first A decodes late', async () => {
        const delivered: string[] = [];
        const start = (image: HTMLImageElement, src: string, id: string) => loadMonetPortrait(
            src, () => delivered.push(id), { createImage: () => image },
        );
        const first = portrait({ decode: () => Promise.resolve() });
        const skipped = portrait({ decode: rejectedDecode });
        const latest = portrait({ decode: rejectedDecode });
        start(first, 'a.jpg', 'first')();
        start(skipped, 'b.jpg', 'skipped')();
        start(latest, 'a.jpg', 'latest');
        await Promise.resolve();
        expect(delivered).toEqual([]);
        latest.onload?.(new Event('load'));
        expect(delivered).toEqual(['latest']);
        expect(first.removeAttribute).toHaveBeenCalledWith('src');
        expect(skipped.removeAttribute).toHaveBeenCalledWith('src');
    });

    it.each([
        { state: 'unavailable', decode: undefined },
        { state: 'rejected', decode: rejectedDecode },
    ])('uses a complete cached image when decode is $state', async ({ decode }) => {
        const image = portrait({ complete: true, naturalWidth: 64, decode });
        const ready = vi.fn();
        loadMonetPortrait('cached.jpg', ready, { createImage: () => image });
        await Promise.resolve();
        expect(ready).toHaveBeenCalledOnce();
    });

    it('catches an immediate load while assigning src without decode support', () => {
        const image = portrait();
        Object.defineProperty(image, 'src', { set: () => image.onload?.(new Event('load')) });
        const ready = vi.fn();
        loadMonetPortrait('fast.jpg', ready, { createImage: () => image });
        expect(ready).toHaveBeenCalledOnce();
    });

    it('backs off twice for a broken network image, then reports the failure once', async () => {
        const ready = vi.fn();
        const onFailure = vi.fn();
        const queue: { run: () => void; delay: number }[] = [];
        const createImage = vi.fn(() => portrait({ complete: true, naturalWidth: 0, decode: rejectedDecode }));
        loadMonetPortrait('https://example.com/broken.jpg', ready, {
            createImage, onFailure,
            schedule: (run, delay) => {
                queue.push({ run, delay });
                return () => {};
            },
        });
        for (const delay of [300, 1000]) {
            await Promise.resolve();
            expect(onFailure).not.toHaveBeenCalled();
            expect(queue.map(timer => timer.delay)).toEqual([delay]);
            queue.shift()!.run();
        }
        await Promise.resolve();
        expect(queue).toHaveLength(0);
        expect(createImage).toHaveBeenCalledTimes(3);
        expect(onFailure).toHaveBeenCalledOnce();
        expect(ready).not.toHaveBeenCalled();
    });

    it.each(['blob:https://example.com/revoked', 'data:image/png;base64,AA=='])('does not retry %s', src => {
        const image = portrait();
        const schedule = vi.fn(() => () => {});
        const onFailure = vi.fn();
        const ready = vi.fn();
        loadMonetPortrait(src, ready, { createImage: () => image, schedule, onFailure });
        image.onerror?.(new Event('error'));
        expect(schedule).not.toHaveBeenCalled();
        expect(onFailure).toHaveBeenCalledOnce();
        expect(ready).not.toHaveBeenCalled();
    });
});
