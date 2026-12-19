'use strict';

// electron/systemMediaControls/smtcArtwork.cjs
// 交给 Windows SMTC 的封面在主进程这一侧的处理（#1506）：校验页面交来的字节、页面读不到时自己下载 http(s) 原址，
// 再按挡位缩好。和 MPRIS 的（electron/hifi/mpris/mprisIpc.cjs）分开：SMTC 不看 Content-Type，按文件头认图，
// 读的一方（系统浮窗、Wallpaper Engine）只保证认 JPEG、PNG、BMP、GIF，别的格式解开重编码，解不开就不交。
// 地址可能带凭据（Navidrome 的 getCoverArt），不写进日志。

/** 交给 SMTC 的封面最大字节数；原图档超过它时退回按 FALLBACK_COVER_SIZE 缩。 */
const MAX_ARTWORK_BYTES = 16 * 1024 * 1024;
/** 原图太大（超过 MAX_ARTWORK_BYTES）时退回的边长：设置里的默认挡位。 */
const FALLBACK_COVER_SIZE = 1024;
/** 下载原址时最多读这么多：比 MAX_ARTWORK_BYTES 大，原图太大的还能缩到 FALLBACK_COVER_SIZE 交出去。 */
const MAX_DOWNLOAD_BYTES = 48 * 1024 * 1024;
const MAX_URL_CHARS = 8192;
const ARTWORK_FETCH_TIMEOUT_MS = 10000;
const JPEG_QUALITY = 90;

/** 按文件头认图：'jpeg' | 'png' | 'gif' | 'bmp' | 'webp' | null。 */
const sniffImageType = (bytes) => {
    if (!bytes || bytes.length < 12) return null;
    if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'jpeg';
    if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return 'png';
    if (bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x38) return 'gif';
    if (bytes[0] === 0x42 && bytes[1] === 0x4d) return 'bmp';
    const text = (from, to) => String.fromCharCode(...bytes.subarray(from, to));
    if (text(0, 4) === 'RIFF' && text(8, 12) === 'WEBP') return 'webp';
    return null;
};

/** 读的一方都认、可以原样交的格式。 */
const PASSTHROUGH_TYPES = new Set(['jpeg', 'png', 'gif', 'bmp']);

const isHttpUrl = (value) => {
    if (typeof value !== 'string' || value === '' || value.length > MAX_URL_CHARS) return false;
    try {
        const parsed = new URL(value);
        return parsed.protocol === 'http:' || parsed.protocol === 'https:';
    } catch {
        return false;
    }
};

/** 挡位：页面设置里的 300 / 512 / 1024，原图为 null。 */
const COVER_SIZES = Object.freeze([300, 512, 1024]);

/**
 * 页面交来的封面：{ bytes }（页面读好、缩好的，必须是 JPEG / PNG / GIF / BMP，按文件头认，不看 mimeType）或
 * { url, maxSize }（页面读不到时的 http(s) 原址和要缩到的边长，null 是原图）。别的都是 null。
 */
const validateSmtcArtwork = (value) => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    if (value.bytes instanceof Uint8Array) {
        if (value.bytes.byteLength === 0 || value.bytes.byteLength > MAX_ARTWORK_BYTES) return null;
        const bytes = Buffer.from(value.bytes.buffer, value.bytes.byteOffset, value.bytes.byteLength);
        return PASSTHROUGH_TYPES.has(sniffImageType(bytes)) ? { bytes } : null;
    }
    if (isHttpUrl(value.url)) return { url: value.url, maxSize: COVER_SIZES.includes(value.maxSize) ? value.maxSize : null };
    return null;
};

/**
 * 下载 http(s) 原址的封面（fetchImpl 用仓库的 safeNetFetch：走系统代理、认模组声明的证书例外）。边读边数字节，
 * 超过 MAX_DOWNLOAD_BYTES 就放弃（没有 Content-Length 的也一样）。失败、超时、太大、被 signal 中止（有了更新的
 * 封面请求）都答 null；地址不写进日志。
 */
const downloadSmtcArtwork = async (url, fetchImpl, signal) => {
    const timeout = AbortSignal.timeout(ARTWORK_FETCH_TIMEOUT_MS);
    try {
        const response = await fetchImpl(url, { signal: signal ? AbortSignal.any([signal, timeout]) : timeout });
        if (!response.ok || !response.body) return null;
        const declared = Number(response.headers.get('content-length'));
        if (Number.isFinite(declared) && declared > MAX_DOWNLOAD_BYTES) {
            await response.body.cancel().catch(() => {});
            return null;
        }
        const chunks = [];
        let total = 0;
        const reader = response.body.getReader();
        for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            if (signal?.aborted) {
                await reader.cancel().catch(() => {});
                return null;
            }
            total += value.byteLength;
            if (total > MAX_DOWNLOAD_BYTES) {
                await reader.cancel().catch(() => {});
                console.info('[SMTC] the downloaded cover is larger than the limit; left out');
                return null;
            }
            chunks.push(value);
        }
        return total > 0 ? Buffer.concat(chunks, total) : null;
    } catch (error) {
        if (signal?.aborted) return null;
        console.info('[SMTC] could not download the cover', error instanceof Error ? error.name : typeof error);
        return null;
    }
};

/**
 * 主进程里把一张图整理成交给 SMTC 的字节：按 maxSize 缩（null 是原图），可能带透明的编成 PNG（透明的地方不变黑），
 * JPEG、BMP 编成 JPEG；不用缩、格式又认的原样交。原图超过 MAX_ARTWORK_BYTES 时退回按 FALLBACK_COVER_SIZE 缩。
 * nativeImage 解不开（webp 等）就答 null、记一行，不把认不得的大图原样交出去。
 */
const createNativeImageNormalizer = nativeImage => (bytes, maxSize) => {
    const type = sniffImageType(bytes);
    const fits = maxSize === null || maxSize === undefined;
    if (fits && PASSTHROUGH_TYPES.has(type) && bytes.length <= MAX_ARTWORK_BYTES) {
        // 原图档：认得的格式不解开，省一次解码；但尺寸太大时还是要缩。
        return bytes;
    }
    const image = nativeImage.createFromBuffer(bytes);
    if (image.isEmpty()) {
        console.info('[SMTC] could not decode the cover in the main process; left out', { type });
        return null;
    }
    // 可能带透明的（PNG、GIF、webp、认不出的）编成 PNG，透明的地方不变黑；JPEG、BMP 编成 JPEG。
    const encode = picture => (type === 'jpeg' || type === 'bmp' ? picture.toJPEG(JPEG_QUALITY) : picture.toPNG());
    const resizeTo = (limit) => {
        const { width, height } = image.getSize();
        const longest = Math.max(width, height);
        if (longest <= limit) return null;
        const scale = limit / longest;
        return image.resize({ width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)), quality: 'best' });
    };
    if (!fits) {
        const resized = resizeTo(maxSize);
        if (!resized) return PASSTHROUGH_TYPES.has(type) ? bytes : encode(image);
        return encode(resized);
    }
    // 原图档：格式不认（要重编码）或太大。
    const whole = encode(image);
    if (whole.length <= MAX_ARTWORK_BYTES) return whole;
    const smaller = resizeTo(FALLBACK_COVER_SIZE);
    return smaller ? encode(smaller) : null;
};

module.exports = {
    MAX_ARTWORK_BYTES,
    MAX_DOWNLOAD_BYTES,
    FALLBACK_COVER_SIZE,
    COVER_SIZES,
    sniffImageType,
    validateSmtcArtwork,
    downloadSmtcArtwork,
    createNativeImageNormalizer,
};
