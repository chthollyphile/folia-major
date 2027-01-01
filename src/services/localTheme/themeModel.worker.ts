import { createLocalInference, type ModelRequest, type ModelReply } from './inference';
import type * as Fusion from '../../../public/folia-models/Melanin-Fusion-5/foliaTheme.mjs';

// Keep the modules outside the bundler so Fusion's relative URL still names the original binary.
const inference = createLocalInference();

const run = async (request: ModelRequest) => {
    if (request.kind !== 'nano') {
        // The public SDK filename stays stable across releases. Invalidate the old PWA CacheFirst entry.
        const url = new URL('Melanin-Fusion-5/foliaTheme.mjs?v=1.2.0-rc.3', request.root);
        const sdk = await import(/* @vite-ignore */ url.href) as typeof Fusion;
        if (request.kind === 'fusion') return inference.fusion(sdk, request.input);
        try {
            return inference.lyrics(sdk, request.input);
        } catch {
            // Bad input affects just this palette. A failed module import requires a fresh worker.
            return null;
        }
    }
    const url = new URL('Malvi-Nano-6/malvi6.mjs', request.root);
    const sdk = await import(/* @vite-ignore */ url.href) as Parameters<typeof inference.nano>[0];
    return inference.nano(sdk, request.input);
};

self.onmessage = async ({ data }: MessageEvent<ModelRequest>) => {
    // Keep exception details inside the worker. They may quote rejected input.
    const result = await run(data).catch(() => undefined);
    const transfer = result && 'starts' in result
        ? [result.starts.buffer, result.ends.buffer, result.indices.buffer, result.ranks.buffer, ...(result.locked ? [result.locked.buffer] : [])] : [];
    self.postMessage({ id: data.id, result: result ?? null, unavailable: result === undefined } satisfies ModelReply, { transfer });
};
