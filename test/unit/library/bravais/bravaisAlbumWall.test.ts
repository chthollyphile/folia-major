// @builtin-sources
import { describe, expect, it } from 'vitest';
import type { BravaisItem } from '@/library/suites/bravais/bravaisLayer';
import {
    BRAVAIS_ALBUM_MOSAIC_PX,
    assignAlbumCoverArt,
    findCoverSpots,
    mosaicPlacement,
    shardPlacement,
} from '@/library/suites/bravais/bravaisAlbumWall';

// test/unit/library/bravais/bravaisAlbumWall.test.ts
// 专辑墙的两种画法：全是同一张封面 → 整面墙拼贴；带单曲封面 → 每张封面第一次出现完整画、重复的与没有封面的切成碎片
// （没有封面的切专辑封面）；顺序不动。碎片切在封面上细节最多的地方，切出来的那一块不露出封面以外。

const track = (key: string, coverUrl?: string): BravaisItem => ({ key, kind: 'track', title: key, subtitle: '', badge: '', coverUrl });

describe('album cover art', () => {
    it('makes a mosaic when every track shares the album cover (sizes and query strings aside)', () => {
        const items = assignAlbumCoverArt([track('a', 'c.jpg?param=200y200'), track('b', 'c.jpg'), track('c')], 'c.jpg?param=512y512');
        expect(items.map(item => item.coverArt)).toEqual(Array(3).fill({ mode: 'mosaic', url: 'c.jpg?param=512y512' }));
    });

    it('makes a mosaic when a platform hands the same cover out from different hosts and sizes', () => {
        // QQ 音乐的同一张专辑封面：y.gtimg.cn 与 y.qq.com，各种尺寸。
        const path = '/music/photo_new/T002R300x300M000album-mid.jpg';
        const items = assignAlbumCoverArt(
            [track('a', `https://y.gtimg.cn${path}`), track('b', 'https://y.qq.com/music/photo_new/T002M000album-mid.jpg'), track('c', `https://y.gtimg.cn${path}?max_age=2592000`)],
            'https://y.gtimg.cn/music/photo_new/T002R800x800M000album-mid.jpg',
        );
        expect(items.map(item => item.coverArt?.mode)).toEqual(['mosaic', 'mosaic', 'mosaic']);
    });

    it('keeps the first of each cover, shards the repeats and the coverless, and keeps the order', () => {
        const items = assignAlbumCoverArt(
            [track('a', 'album.jpg'), track('b', 'single.jpg'), track('c', 'album.jpg'), track('d'), track('e', 'single.jpg?x=1')],
            'album.jpg',
        );
        expect(items.map(item => item.key)).toEqual(['a', 'b', 'c', 'd', 'e']);
        expect(items.map(item => item.coverArt?.mode ?? 'full')).toEqual(['full', 'full', 'shard', 'shard', 'shard']);
        expect(items[3]).toMatchObject({ coverUrl: 'album.jpg', coverArt: { url: 'album.jpg' } });
        expect(items[4].coverArt?.url).toBe('single.jpg?x=1');
    });

    it('leaves the wall alone when there is no cover at all', () => {
        const items = [track('a'), track('b')];
        expect(assignAlbumCoverArt(items, undefined)).toBe(items);
    });
});

// #1507：本地专辑上自己没封面的歌由专辑借了封面（albumCoverLent），墙上把它们当没封面的歌，画专辑借出的那张——设了
// 自定义专辑封面就是它；自带封面的歌照旧画自己的。宿主交来的 albumCoverUrl 就是借出的那张（resolveLocalCollectionTrackCover）。
describe('album cover art with covers lent by a local album', () => {
    const lent = (key: string, coverUrl: string): BravaisItem => ({ ...track(key, coverUrl), albumCoverLent: true });
    const LOCAL = { lendsToCoverless: true };

    it('draws the songs without a cover from the custom album cover, and the songs with one from their own', () => {
        const items = assignAlbumCoverArt(
            [track('a', 'own.jpg'), lent('b', 'blob:custom'), track('c', 'own.jpg'), lent('d', 'blob:custom')],
            'blob:custom',
            LOCAL,
        );
        expect(items.map(item => item.coverArt?.mode ?? 'full')).toEqual(['full', 'shard', 'shard', 'shard']);
        expect(items[0].coverUrl).toBe('own.jpg');
        expect(items[2].coverArt?.url).toBe('own.jpg');
        expect(items[1]).toMatchObject({ coverUrl: 'blob:custom', coverArt: { mode: 'shard', url: 'blob:custom' } });
        expect(items[3].coverArt?.url).toBe('blob:custom');
    });

    it('goes back to the automatic cover once the custom one is cleared', () => {
        const items = assignAlbumCoverArt(
            [track('a', 'own.jpg?size=512'), lent('b', 'own.jpg?size=512'), track('c', 'own.jpg')],
            'own.jpg?size=512',
            LOCAL,
        );
        expect(items.map(item => item.coverArt)).toEqual(Array(3).fill({ mode: 'mosaic', url: 'own.jpg?size=512' }));
    });

    it('makes a mosaic of the custom cover when no song of the album has a cover of its own', () => {
        const items = assignAlbumCoverArt([lent('a', 'blob:custom'), lent('b', 'blob:custom')], 'blob:custom', LOCAL);
        expect(items.map(item => item.coverArt)).toEqual(Array(2).fill({ mode: 'mosaic', url: 'blob:custom' }));
    });

    it('keeps the songs that all have the same cover of their own a mosaic of it, whatever the album\'s custom cover', () => {
        const items = assignAlbumCoverArt([track('a', 'own.jpg'), track('b', 'own.jpg')], 'blob:custom', LOCAL);
        expect(items.map(item => item.coverArt)).toEqual(Array(2).fill({ mode: 'mosaic', url: 'own.jpg' }));
    });

    it('takes the cover lent to the songs where the host gives none', () => {
        const items = assignAlbumCoverArt([track('a', 'own.jpg'), lent('b', 'blob:custom')], undefined, LOCAL);
        expect(items[1]).toMatchObject({ coverUrl: 'blob:custom', coverArt: { mode: 'shard', url: 'blob:custom' } });
        expect(items[0].coverArt).toBeUndefined();
    });
    it('keeps an online or Navidrome album whose tracks all share another cover than the album\'s in shards, as before', () => {
        const items = assignAlbumCoverArt([track('a', 'a.jpg'), track('b', 'a.jpg')], 'b.jpg');
        expect(items.map(item => item.coverArt?.mode ?? 'full')).toEqual(['full', 'shard']);
        expect(items[1].coverArt?.url).toBe('a.jpg');
    });
});

describe('cover spots', () => {
    const side = 50;
    const pixels = (paint: (x: number, y: number) => number) => {
        const data = new Uint8ClampedArray(side * side * 4);
        for (let y = 0; y < side; y += 1) for (let x = 0; x < side; x += 1) {
            const value = paint(x, y);
            data.set([value, value, value, 255], (y * side + x) * 4);
        }
        return data;
    };

    it('finds the busy corner of an otherwise flat cover', () => {
        const spots = findCoverSpots(pixels((x, y) => (x > 34 && y > 34 && (x + y) % 2 === 0 ? 255 : 30)), side);
        expect(spots[0].x).toBeGreaterThan(0.6);
        expect(spots[0].y).toBeGreaterThan(0.6);
    });

    it('falls back to the middle for a flat cover', () => {
        expect(findCoverSpots(pixels(() => 120), side)[0]).toEqual({ x: 0.5, y: 0.5 });
    });
});

describe('placements', () => {
    it('cuts the mosaic per block: one cover covering each block, centred', () => {
        // 块 12 × 8 格、格距 136：磁贴范围 1624 × 1080，封面边长 1624，上下各裁 272。
        expect(BRAVAIS_ALBUM_MOSAIC_PX).toBe(1624);
        expect(mosaicPlacement({ x: 0, y: 0 }, { column: 0, row: 0 })).toEqual({ size: 1624, x: 0, y: -272 });
        // 同一块里的另一格：偏移只差它在块里的位置。
        expect(mosaicPlacement({ x: 272, y: 408 }, { column: 0, row: 0 })).toEqual({ size: 1624, x: -272, y: -680 });
        // 别的块（含负的块坐标）：从那个块的左上角重新铺一张。
        expect(mosaicPlacement({ x: 1632 + 136, y: -1088 }, { column: 1, row: -1 })).toEqual({ size: 1624, x: -136, y: -272 });
    });

    it('zooms a shard into the cover without showing past its edge', () => {
        const rect = { width: 300, height: 200 };
        for (const seed of ['a', 'b', 'c', 'd']) {
            const placement = shardPlacement([{ x: 0.95, y: 0.05 }, { x: 0.1, y: 0.9 }], seed, rect);
            expect(placement).toEqual(shardPlacement([{ x: 0.95, y: 0.05 }, { x: 0.1, y: 0.9 }], seed, rect));
            expect(placement.size).toBeGreaterThanOrEqual(600);
            expect(placement.x).toBeLessThanOrEqual(0);
            expect(placement.y).toBeLessThanOrEqual(0);
            expect(placement.x + placement.size).toBeGreaterThanOrEqual(rect.width);
            expect(placement.y + placement.size).toBeGreaterThanOrEqual(rect.height);
        }
    });
});
