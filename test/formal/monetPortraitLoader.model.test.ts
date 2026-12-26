import { expect, it } from 'vitest';
import { loadMonetPortrait } from '@/components/visualizer/monet/monetPortraitLoader';
import { explore, type FormalAction } from './explorer';

// 穷举一次网络封面的加载、解码、重试与切歌取消，包含旧图片和已取消计时器的迟到回调。

const MAX_ATTEMPTS = 3;

class Portrait {
    complete = false;
    naturalWidth = 0;
    onload: (() => void) | null = null;
    onerror: (() => void) | null = null;
    network: 'pending' | 'loaded' | 'failed' = 'pending';
    decoded: 'pending' | 'ok' | 'rejected' = 'pending';
    respond!: (ok: boolean) => void;
    settle!: (ok: boolean) => void;
    removeAttribute() {}

    // 已经排入队列的事件，摘掉监听后也让它跑一遍。
    decode() {
        const { onload, onerror } = this;
        this.respond = ok => {
            this.complete = true;
            this.naturalWidth = ok ? 64 : 0;
            this.network = ok ? 'loaded' : 'failed';
            (ok ? onload : onerror)?.();
        };
        return new Promise<void>((resolve, reject) => {
            this.settle = ok => {
                this.decoded = ok ? 'ok' : 'rejected';
                if (ok) resolve();
                else reject(new Error('decode failed'));
            };
        });
    }
}

const setup = () => {
    const images: Portrait[] = [];
    const timers: { run: () => void; cancelled: boolean }[] = [];
    const results: string[] = [];
    const cancel = loadMonetPortrait('https://example.com/cover.jpg', () => results.push('ready'), {
        createImage: () => {
            const image = new Portrait();
            images.push(image);
            return image as unknown as HTMLImageElement;
        },
        schedule: run => {
            const timer = { run, cancelled: false };
            timers.push(timer);
            return () => { timer.cancelled = true; };
        },
        onFailure: () => results.push('failed'),
    });
    return { images, timers, results, cancel, cancelled: false };
};

type System = ReturnType<typeof setup>;

const observe = (s: System) => ({
    images: s.images.map(image => ({
        network: image.network,
        decoded: image.decoded,
        listening: !!(image.onload || image.onerror),
    })),
    timers: s.timers.map(timer => !timer.cancelled),
    result: s.results.join(','),
    cancelled: s.cancelled,
});

const actions = (s: System) => {
    const choices: FormalAction<System>[] = [];
    if (!s.cancelled) choices.push({ label: 'cancel', run: () => { s.cancelled = true; s.cancel(); } });
    if (s.timers.length) choices.push({ label: 'retry', run: () => s.timers.shift()!.run() });
    s.images.forEach((image, index) => {
        if (image.network === 'pending') {
            choices.push({ label: `load-${index}`, run: () => image.respond(true) });
            if (image.decoded !== 'ok') choices.push({ label: `error-${index}`, run: () => image.respond(false) });
        }
        if (image.decoded === 'pending') {
            choices.push({ label: `decode-${index}`, run: () => image.settle(true) });
            choices.push({ label: `reject-${index}`, run: () => image.settle(false) });
        }
    });
    return choices;
};

const outcome = ({ images, cancelled, result }: ReturnType<typeof observe>) => {
    if (cancelled) return null;
    const { network, decoded } = images.at(-1)!;
    if (network === 'failed') {
        const expected = images.length === MAX_ATTEMPTS ? 'failed' : '';
        return result === expected ? null : '重试未耗尽就回报，或耗尽后未准确报一次失败';
    }
    const usable = decoded === 'ok' || (decoded === 'rejected' && network === 'loaded');
    return result === (usable ? 'ready' : '') ? null : '交付结果与图片可用性不符';
};

/** 让后续网络请求都成功或都失败，放完旧事件与重试，不依赖真实时钟。 */
const drain = (ok: boolean) => ({
    drive: async (s: System) => {
        for (let i = 0; i < MAX_ATTEMPTS && i < s.images.length; i += 1) {
            const image = s.images[i];
            if (image.network === 'pending') image.respond(ok || image.decoded === 'ok');
            if (image.decoded === 'pending') image.settle(ok);
            await Promise.resolve();
            s.timers.shift()?.run();
        }
    },
    holds: (o: ReturnType<typeof observe>) => {
        if (o.timers.length || o.images.some(image => image.listening)) return '仍有重试或图片监听';
        if (!o.cancelled && !o.result) return '请求全部结束后仍无结果';
        return outcome(o);
    },
});

it('explores Monet portrait responses, retries and cancellation in every order', async () => {
    const result = await explore({
        name: 'monetPortraitLoader',
        setup, observe, actions,
        invariants: {
            '只交付可用的封面，成败只回报一次': outcome,
            '网络失败最多重试两次，重试和图片请求不重叠': ({ images, result, timers, cancelled }) => {
                if (images.length > MAX_ATTEMPTS) return '重试超过两次';
                const waiting = !cancelled && !result && images.at(-1)!.network === 'failed';
                if (timers.filter(Boolean).length !== Number(waiting)) return '重试计时器数目不符';
                const busy = !cancelled && !result && !waiting;
                return images.some((image, i) => image.listening !== (busy && i === images.length - 1))
                    ? '旧监听未释放或当前图片无人接收' : null;
            },
        },
        transitions: {
            '取消后不再交付或请求': (before, _label, after) => after.cancelled
                && (before.result !== after.result || before.images.length !== after.images.length) ? '切歌后旧加载仍在工作' : null,
            '只有重试计时器能发起新请求': (before, label, after) => label !== 'retry' && before.images.length !== after.images.length
                ? '没有等待退避' : null,
        },
        eventually: {
            '此后都成功，最终不再等待': drain(true),
            '此后都失败，最终不再等待': drain(false),
        },
        maxDepth: MAX_ATTEMPTS * 3 + 1,
    });
    expect(result.exhausted).toBe(true);
});
