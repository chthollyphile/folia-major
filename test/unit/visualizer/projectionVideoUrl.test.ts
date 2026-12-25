import { expect, it } from 'vitest';
import { projectionVideoUrl } from '@/components/visualizer/videoLayer/projectionVideoUrl';

// The same address must pass both the player and the audience window, in dev and packaged builds.
const dev = new URL('http://localhost:3000/');
const packaged = new URL('file:///app/index.html');
const id = '5c8a10fc-05d1-4e35-bd57-df2d372fc48f';

it('preserves ordinary network video URLs and normalizes their paths', () => {
    expect(projectionVideoUrl('https://example.org/a b.webm?quality=1', packaged)).toBe('https://example.org/a%20b.webm?quality=1');
    expect(projectionVideoUrl('HTTP://example.org/clip.mp4', dev)).toBe('http://example.org/clip.mp4');
});

it('rejects credentials, malformed URLs and unsupported protocols', () => {
    for (const input of [null, '', 'https://', 'https://a@example.org/x', 'http://:b@example.org/x',
        'https://a:b@example.org/x', 'file:///clip.mp4', 'data:video/mp4,', 'ftp://example.org/movie']) {
        expect(projectionVideoUrl(input, packaged)).toBe('');
    }
});

it('accepts only same-origin object URLs in the development player', () => {
    const local = 'blob:' + dev.origin + '/' + id;
    expect(projectionVideoUrl(local, dev)).toBe(local);
    for (const input of ['blob:http://localhost:3001/' + id, 'blob:null/' + id, 'blob:file:///' + id,
        'blob:' + dev.origin + '/extra/' + id, 'blob:' + dev.origin + '/invalid']) {
        expect(projectionVideoUrl(input, dev)).toBe('');
    }
});

it('handles both Chromium file object URL forms only on packaged pages', () => {
    for (const origin of ['null', 'file://']) {
        const local = 'blob:' + origin + '/' + id;
        expect(projectionVideoUrl(local, packaged)).toBe(local);
        expect(projectionVideoUrl(local, { protocol: 'file:', origin: 'file://' })).toBe(local);
    }
    expect(projectionVideoUrl('blob:null/' + id, new URL('about:blank'))).toBe('');
    expect(projectionVideoUrl('blob:' + dev.origin + '/' + id, packaged)).toBe('');
});
