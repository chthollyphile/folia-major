'use strict';

// electron/alphaExport/ffmpegCapabilities.cjs
// Reads what an ffmpeg build can do from its own `-version`, `-encoders` and `-demuxers` output, and
// the table of transparent video formats the export can write with it. Pure text parsing: no process
// is started here, so the rules are unit-tested on captured output (test/unit/electron/alphaExport*).

/**
 * The transparent formats, in the order they are offered. `encoder` must be listed by `-encoders`;
 * `args` follow `-i pipe:0` of a raw BGRA/RGBA stream. The table is the single place that knows
 * which pixel format keeps the alpha plane for each encoder, and which container (`muxer`) carries it:
 * VP9's alpha lives in WebM's BlockAdditional, so the muxer never follows the file name.
 */
const ALPHA_FORMATS = Object.freeze([
    Object.freeze({
        id: 'prores',
        encoder: 'prores_ks',
        extension: 'mov',
        muxer: 'mov',
        // ProRes 4444 carries alpha only in its 4444 profiles, at 10-bit 4:4:4.
        args: Object.freeze(['-c:v', 'prores_ks', '-profile:v', '4444', '-pix_fmt', 'yuva444p10le']),
    }),
    Object.freeze({
        id: 'vp9',
        encoder: 'libvpx-vp9',
        extension: 'webm',
        muxer: 'webm',
        args: Object.freeze(['-c:v', 'libvpx-vp9', '-pix_fmt', 'yuva420p', '-b:v', '0', '-crf', '30', '-row-mt', '1']),
    }),
    Object.freeze({
        id: 'qtrle',
        encoder: 'qtrle',
        extension: 'mov',
        muxer: 'mov',
        // QuickTime Animation: lossless RLE; argb is the one of its pixel formats with alpha.
        args: Object.freeze(['-c:v', 'qtrle', '-pix_fmt', 'argb']),
    }),
]);

const ALPHA_FORMAT_IDS = Object.freeze(ALPHA_FORMATS.map((format) => format.id));

const findAlphaFormat = (id) => ALPHA_FORMATS.find((format) => format.id === id) ?? null;

/**
 * One H.264 variant: a hardware encoder when the machine can run it, else the libx264 software
 * fallback. Hardware encoders are only offered when the probe's test encode succeeded, since a
 * full ffmpeg build lists encoders its machine's GPU/driver cannot use.
 */
const h264VideoVariant = (encoder, hardware, args) => Object.freeze({
    encoder,
    hardware,
    args: Object.freeze(args),
});

const H264_VIDEO_VARIANTS = Object.freeze([
    h264VideoVariant('h264_nvenc', true, [
        '-c:v', 'h264_nvenc', '-preset', 'medium', '-rc', 'vbr', '-cq', '19', '-b:v', '0', '-pix_fmt', 'yuv420p',
    ]),
    h264VideoVariant('h264_qsv', true, [
        '-c:v', 'h264_qsv', '-preset', 'medium', '-global_quality', '18', '-pix_fmt', 'nv12',
    ]),
    h264VideoVariant('h264_amf', true, [
        '-c:v', 'h264_amf', '-quality', 'quality', '-b:v', '12M', '-pix_fmt', 'yuv420p',
    ]),
    h264VideoVariant('h264_videotoolbox', true, [
        '-c:v', 'h264_videotoolbox', '-b:v', '12M', '-pix_fmt', 'yuv420p',
    ]),
    h264VideoVariant('libx264', false, [
        '-c:v', 'libx264', '-preset', 'medium', '-crf', '18', '-pix_fmt', 'yuv420p',
    ]),
]);

/**
 * The opaque formats the direct render export can write. A format needs its audio encoder and at
 * least one video variant in the build: the render always carries the song's sound. `args` of a
 * resolved format follow the raw video input and the audio input and include both encoders.
 */
const OPAQUE_FORMATS = Object.freeze([
    Object.freeze({
        id: 'mp4',
        audioEncoder: 'aac',
        extension: 'mp4',
        muxer: 'mp4',
        audioArgs: Object.freeze(['-c:a', 'aac', '-b:a', '320k']),
        videoVariants: H264_VIDEO_VARIANTS,
    }),
    Object.freeze({
        id: 'webm',
        audioEncoder: 'libopus',
        extension: 'webm',
        muxer: 'webm',
        audioArgs: Object.freeze(['-c:a', 'libopus', '-b:a', '192k']),
        videoVariants: Object.freeze([
            h264VideoVariant('libvpx-vp9', false, [
                '-c:v', 'libvpx-vp9', '-pix_fmt', 'yuv420p', '-b:v', '0', '-crf', '30', '-row-mt', '1',
            ]),
        ]),
    }),
]);

const OPAQUE_FORMAT_IDS = Object.freeze(OPAQUE_FORMATS.map((format) => format.id));

const findOpaqueFormat = (id) => OPAQUE_FORMATS.find((format) => format.id === id) ?? null;

/** Hardware video variants the build lists, deduplicated in table order. */
const listOpaqueHardwareVariants = (encoders) => {
    const encoderSet = encoders instanceof Set ? encoders : new Set(encoders ?? []);
    const seen = new Set();
    const variants = [];
    for (const format of OPAQUE_FORMATS) {
        for (const variant of format.videoVariants) {
            if (!variant.hardware || !encoderSet.has(variant.encoder) || seen.has(variant.encoder)) continue;
            seen.add(variant.encoder);
            variants.push(variant);
        }
    }
    return variants;
};

/**
 * The encoder arguments of one opaque format: `encoderName` picks that video variant (a probed
 * hardware encoder), or the first software variant when it is absent or unknown.
 */
const resolveOpaqueFormat = (id, encoderName = null) => {
    const format = findOpaqueFormat(id);
    if (!format) return null;
    const variant = (encoderName && format.videoVariants.find((candidate) => candidate.encoder === encoderName))
        ?? format.videoVariants.find((candidate) => !candidate.hardware)
        ?? format.videoVariants[0];
    if (!variant) return null;
    return {
        id: format.id,
        extension: format.extension,
        muxer: format.muxer,
        encoder: variant.encoder,
        hardware: variant.hardware,
        args: [...variant.args, ...format.audioArgs],
    };
};

/** `ffmpeg version 7.1-full_build-www.gyan.dev Copyright ...` -> `7.1-full_build-www.gyan.dev`; null when unrecognised. */
const parseFfmpegVersion = (stdout) => {
    const firstLine = String(stdout ?? '').split(/\r?\n/).find((line) => line.trim().length > 0) ?? '';
    const match = /ffmpeg version (\S+)/i.exec(firstLine);
    return match ? match[1] : null;
};

/**
 * Names from a `-encoders` / `-decoders` / `-demuxers` style listing. Rows sit under a `------`
 * rule as `<flags> <name> <description>`; the legend above the rule is skipped. `-demuxers` rows
 * have a short flag column (` D  rawvideo`), `-encoders` a six-letter one (` V....D libvpx-vp9`):
 * the name is the token after the flags either way. Newer builds add a lowercase `d` column for
 * devices (` D d dshow`), skipped too. Comma-joined names (`matroska,webm`) are split.
 */
const parseCodecList = (stdout) => {
    const names = new Set();
    const lines = String(stdout ?? '').split(/\r?\n/);
    const ruleIndex = lines.findIndex((line) => /^\s*-{2,}\s*$/.test(line));
    const body = ruleIndex >= 0 ? lines.slice(ruleIndex + 1) : lines;
    for (const line of body) {
        const match = /^\s*[A-Z.]{1,6}(?:\s+d)?\s+(\S+)/.exec(line);
        if (!match) {
            continue;
        }
        for (const name of match[1].split(',')) {
            if (name) {
                names.add(name);
            }
        }
    }
    return names;
};

/**
 * What a build can export: the transparent and opaque formats whose encoders it has, and whether it
 * reads a raw pixel pipe at all (the audio-only runtime this app ships for transcoding does not, and
 * would die on the first frame). A build is usable for a direct render export only with `rawvideo`
 * and at least one format of either table. `hardwareEncoders` are the hardware video encoders that
 * passed the runtime test encode; without them (or when one fails) the software variant is chosen.
 */
const describeExportCapabilities = ({ encoders, demuxers, hardwareEncoders = [] }) => {
    const encoderSet = encoders instanceof Set ? encoders : new Set(encoders ?? []);
    const demuxerSet = demuxers instanceof Set ? demuxers : new Set(demuxers ?? []);
    const hardwareSet = hardwareEncoders instanceof Set ? hardwareEncoders : new Set(hardwareEncoders ?? []);
    const rawvideo = demuxerSet.has('rawvideo');
    const formats = ALPHA_FORMATS.filter((format) => encoderSet.has(format.encoder)).map((format) => format.id);
    const opaqueFormats = [];
    const opaqueEncoders = {};
    const opaqueSoftwareEncoders = {};
    for (const format of OPAQUE_FORMATS) {
        if (!encoderSet.has(format.audioEncoder)) continue;
        const variant = format.videoVariants.find((candidate) => (
            encoderSet.has(candidate.encoder) && (!candidate.hardware || hardwareSet.has(candidate.encoder))
        ));
        if (!variant) continue;
        opaqueFormats.push(format.id);
        opaqueEncoders[format.id] = variant.encoder;
        const software = format.videoVariants.find((candidate) => !candidate.hardware && encoderSet.has(candidate.encoder));
        if (software) opaqueSoftwareEncoders[format.id] = software.encoder;
    }
    let problem = null;
    if (!rawvideo) {
        problem = 'no-rawvideo';
    } else if (formats.length === 0 && opaqueFormats.length === 0) {
        problem = 'no-alpha-encoder';
    }
    return { rawvideo, formats, opaqueFormats, opaqueEncoders, opaqueSoftwareEncoders, usable: problem === null, problem };
};

module.exports = {
    ALPHA_FORMATS,
    ALPHA_FORMAT_IDS,
    OPAQUE_FORMATS,
    OPAQUE_FORMAT_IDS,
    findAlphaFormat,
    findOpaqueFormat,
    resolveOpaqueFormat,
    listOpaqueHardwareVariants,
    parseFfmpegVersion,
    parseCodecList,
    describeExportCapabilities,
};
