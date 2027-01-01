'use strict';

const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');

// electron/opaqueExport/audioFileWriter.cjs
// Receives the current song's audio bytes in chunks from the renderer and writes them to a private
// temp file for the opaque direct render: the render reads this file twice (band analysis and the
// final mux), so it has to exist as one file. Only one upload is held at a time; the caller gets an
// opaque session id, never a path, so the renderer cannot point ffmpeg at arbitrary files.

const PART_FILE_PREFIX = 'folia-export-audio-';

const toBuffer = (data) => {
  if (Buffer.isBuffer(data)) return data;
  if (data instanceof ArrayBuffer) return Buffer.from(data);
  if (ArrayBuffer.isView(data)) return Buffer.from(data.buffer, data.byteOffset, data.byteLength);
  return null;
};

function createTempAudioFileWriter({
    tempDir = os.tmpdir(),
    fsp = fs.promises,
    fsSync = fs,
} = {}) {
    let session = null;

    const requireSession = (id) => {
        if (!session || session.id !== id) {
            throw new Error('Video export audio session is not open.');
        }
        return session;
    };

    const discard = async (target) => {
        await target.queue.catch(() => {});
        await target.handle.close().catch(() => {});
        await fsp.unlink(target.filePath).catch(() => {});
    };

    const open = async () => {
        if (session) {
            const stale = session;
            session = null;
            await discard(stale);
        }
        const filePath = path.join(tempDir, `${PART_FILE_PREFIX}${crypto.randomUUID()}.bin`);
        const handle = await fsp.open(filePath, 'w+', 0o600);
        session = {
            id: crypto.randomUUID(),
            filePath,
            handle,
            bytesWritten: 0,
            queue: Promise.resolve(),
        };
        return session.id;
    };

    const append = async (id, data) => {
        const target = requireSession(id);
        const buffer = toBuffer(data);
        if (!buffer) {
            throw new Error('Video export audio chunk must be binary data.');
        }
        let totalAfterChunk = 0;
        target.queue = target.queue.then(async () => {
            let offset = 0;
            while (offset < buffer.length) {
                const { bytesWritten } = await target.handle.write(buffer, offset, buffer.length - offset);
                offset += bytesWritten;
            }
            target.bytesWritten += buffer.length;
            totalAfterChunk = target.bytesWritten;
        });
        await target.queue;
        return totalAfterChunk;
    };

    /** Closes the upload and hands its temp file path to the caller, who owns deleting it. */
    const take = async (id) => {
        const target = requireSession(id);
        session = null;
        try {
            await target.queue;
            await target.handle.close();
        } catch (error) {
            await discard(target);
            throw error;
        }
        return target.filePath;
    };

    const abort = async (id) => {
        if (!session || session.id !== id) {
            return false;
        }
        const target = session;
        session = null;
        await discard(target);
        return true;
    };

    const disposeSync = () => {
        if (!session) return;
        const target = session;
        session = null;
        try {
            fsSync.closeSync(target.handle.fd);
        } catch {
            // The handle may already be closing; the unlink below is what matters.
        }
        try {
            fsSync.unlinkSync(target.filePath);
        } catch {
            // Nothing to clean up.
        }
    };

    return { open, append, take, abort, disposeSync };
}

module.exports = { createTempAudioFileWriter };
