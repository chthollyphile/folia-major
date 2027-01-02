import { getOriginalCoverUrl, getSizedCoverUrl } from '../../utils/coverUrl';
import type { NativeSmtcCoverSize } from '../../stores/useDesktopSettingsStore';
import type { NativeSmtcArtwork } from './nativeSmtcTypes';

// src/components/systemMediaControls/smtcArtwork.ts
// 交给 Windows SMTC 的封面（#1506）：按选的挡位向图源要够大的图（在线封面按 coverUrl 的规则改尺寸参数，本地封面
// 不带 size 是原图、带 512/1024 是缩略图），在页面里读成字节、比挡位大就缩到挡位，再交给主进程。Chromium 自己的
// SMTC 把封面缩到 150 像素以内（content/browser/media/system_media_controls/system_media_controls_notifier.cc 的
// kDesiredImageSize），这条路是为了绕过它。

/** 读的一方（系统浮窗、Wallpaper Engine 等）都能解的格式（按文件头认）：不用缩时原样交，别的解开重编码。 */
export type SniffedImageType = 'jpeg' | 'png' | 'gif' | 'bmp' | 'webp' | 'avif' | null;
const PASSTHROUGH_TYPES = new Set<SniffedImageType>(['jpeg', 'png', 'gif', 'bmp']);
const MIME_OF: Record<string, string> = { jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif', bmp: 'image/bmp' };
/** 认得、能原样交的格式的 MIME；别的为 null。 */
const passthroughMime = (type: SniffedImageType): string | null => (type !== null && PASSTHROUGH_TYPES.has(type) ? MIME_OF[type] : null);
const JPEG_QUALITY = 0.92;
/** 交给主进程的封面最大字节数（和 electron/systemMediaControls/smtcArtwork.cjs 的 MAX_ARTWORK_BYTES 一致）。 */
export const MAX_SMTC_ARTWORK_BYTES = 16 * 1024 * 1024;
/** 原图档编出来超过 MAX_SMTC_ARTWORK_BYTES 时退回的边长：设置里的默认挡位。 */
export const FALLBACK_SMTC_COVER_SIZE = 1024;

/** 按文件头认图；认不出时为 null（仍交给 createImageBitmap 试着解）。不看 Content-Type：图源常把它写错。 */
export const sniffImageType = (head: Uint8Array): SniffedImageType => {
    if (head.length < 12) return null;
    if (head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) return 'jpeg';
    if (head[0] === 0x89 && head[1] === 0x50 && head[2] === 0x4e && head[3] === 0x47) return 'png';
    if (head[0] === 0x47 && head[1] === 0x49 && head[2] === 0x46 && head[3] === 0x38) return 'gif';
    if (head[0] === 0x42 && head[1] === 0x4d) return 'bmp';
    const text = (from: number, to: number) => String.fromCharCode(...head.subarray(from, to));
    if (text(0, 4) === 'RIFF' && text(8, 12) === 'WEBP') return 'webp';
    if (text(4, 8) === 'ftyp' && /^avi[fs]$/.test(text(8, 12))) return 'avif';
    return null;
};

/** 要缩到的最长边；原图为 null。 */
export const coverSizeLimit = (size: NativeSmtcCoverSize): number | null => (size === 'original' ? null : size);

/** 本地封面（folia-cover:）去掉 size 就是原图；别的地址交给 coverUrl 的规则。 */
const originalCoverUrl = (url: string): string => {
    const original = getOriginalCoverUrl(url);
    try {
        const parsed = new URL(original);
        if (parsed.protocol !== 'folia-cover:' || !parsed.searchParams.has('size')) return original;
        parsed.searchParams.delete('size');
        return parsed.toString();
    } catch {
        return original;
    }
};

/** 这个挡位要向图源要的地址。 */
export const smtcCoverSourceUrl = (url: string, size: NativeSmtcCoverSize): string => (
    size === 'original' ? originalCoverUrl(url) : getSizedCoverUrl(url, size)
);

/**
 * 依次试的地址：每个原址先试按挡位改过的，再试它本身（图源不认尺寸参数、改过的地址打不开时）。
 * songCoverUrl 是曲目自己的封面地址，fallbackUrl 是页面正显示的那张（本地歌和缓存过的封面常常只有它）。
 */
export const smtcCoverCandidates = (songCoverUrl: string, fallbackUrl: string, size: NativeSmtcCoverSize): string[] => {
    const candidates = [songCoverUrl, fallbackUrl]
        .filter(Boolean)
        .flatMap(url => [smtcCoverSourceUrl(url, size), url]);
    return [...new Set(candidates.filter(Boolean))];
};

/** 等比缩进 limit×limit 的尺寸；本来就不大于它时原样。 */
export const fitWithin = (width: number, height: number, limit: number | null): { width: number; height: number } => {
    const longest = Math.max(width, height);
    if (limit === null || longest <= limit) return { width, height };
    const scale = limit / longest;
    return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
};

export type ArtworkEncoder = (blob: Blob, limit: number | null, type: SniffedImageType) => Promise<{ bytes: Uint8Array; mimeType: string } | null>;

/**
 * 页面里整理封面：比挡位大的缩到挡位，读的一方未必解得开的格式重编码；不用缩、格式又认的原样交。缩放交给
 * createImageBitmap 的 resizeWidth / resizeHeight（解码和缩放不占主线程），编码用 bitmaprenderer 的 OffscreenCanvas，
 * 不在主线程画布上画。可能带透明的（PNG、GIF、webp、avif、认不出的）编成 PNG，透明的地方不变黑；JPEG、BMP 编成 JPEG。
 * 原图档编出来超过 MAX_SMTC_ARTWORK_BYTES 时退回按 FALLBACK_SMTC_COVER_SIZE 缩。解不开时为 null（换下一个地址）。
 */
export const encodeArtworkInPage: ArtworkEncoder = async (blob, limit, type) => {
    const originalMime = blob.size <= MAX_SMTC_ARTWORK_BYTES ? passthroughMime(type) : null;
    if (limit === null && originalMime) {
        return { bytes: new Uint8Array(await blob.arrayBuffer()), mimeType: originalMime };
    }
    const source = await createImageBitmap(blob);
    try {
        const encode = async (box: number | null) => {
            const target = fitWithin(source.width, source.height, box);
            const resized = target.width !== source.width || target.height !== source.height;
            if (!resized && originalMime) {
                return { bytes: new Uint8Array(await blob.arrayBuffer()), mimeType: originalMime };
            }
            const bitmap = await createImageBitmap(source, resized
                ? { resizeWidth: target.width, resizeHeight: target.height, resizeQuality: 'high' }
                : {});
            const canvas = new OffscreenCanvas(target.width, target.height);
            const context = canvas.getContext('bitmaprenderer');
            if (!context) {
                bitmap.close();
                return null;
            }
            context.transferFromImageBitmap(bitmap);
            const mimeType = type === 'jpeg' || type === 'bmp' ? 'image/jpeg' : 'image/png';
            const encoded = await canvas.convertToBlob(mimeType === 'image/jpeg' ? { type: mimeType, quality: JPEG_QUALITY } : { type: mimeType });
            return { bytes: new Uint8Array(await encoded.arrayBuffer()), mimeType };
        };
        const first = await encode(limit);
        if (first && first.bytes.byteLength > MAX_SMTC_ARTWORK_BYTES) return await encode(FALLBACK_SMTC_COVER_SIZE);
        return first;
    } finally {
        source.close();
    }
};

/**
 * 依次读候选地址，第一张读得到的按挡位缩好交出去。都读不到（跨域、自定义协议在主进程外打不开）时，第一个
 * http(s) 地址交原址，由主进程下载和缩；也没有时为 null。地址可能带凭据（Navidrome 的 getCoverArt），不进日志。
 */
export const readSmtcArtwork = async (
    candidates: string[],
    size: NativeSmtcCoverSize,
    { fetchImpl = fetch, encode = encodeArtworkInPage }: { fetchImpl?: typeof fetch; encode?: ArtworkEncoder } = {},
): Promise<NativeSmtcArtwork | null> => {
    const limit = coverSizeLimit(size);
    for (const url of candidates) {
        let blob: Blob;
        try {
            const response = await fetchImpl(url);
            if (!response.ok) continue;
            blob = await response.blob();
        } catch (error) {
            console.info('[SMTC] could not read a cover candidate in the page', error instanceof Error ? error.name : typeof error);
            continue;
        }
        if (blob.size === 0) continue;
        try {
            const type = sniffImageType(new Uint8Array(await blob.slice(0, 16).arrayBuffer()));
            const encoded = await encode(blob, limit, type);
            if (encoded && encoded.bytes.byteLength <= MAX_SMTC_ARTWORK_BYTES) return encoded;
        } catch (error) {
            // 解不开（不是图片、格式不支持）：换下一个地址。
            console.info('[SMTC] could not decode a cover candidate in the page', error instanceof Error ? error.name : typeof error);
        }
    }
    const remote = candidates.find(url => /^https?:\/\//i.test(url));
    return remote ? { url: remote, maxSize: limit } : null;
};
