// Loads one Monet portrait off-screen, keeping the previous cover until the replacement is usable.

const RETRY_DELAYS_MS = [300, 1000];

type PortraitLoadOptions = {
    createImage?: () => HTMLImageElement;
    schedule?: (callback: () => void, delayMs: number) => () => void;
    onFailure?: () => void;
};

const scheduleRetry = (callback: () => void, delayMs: number) => {
    const timer = window.setTimeout(callback, delayMs);
    return () => window.clearTimeout(timer);
};

/** Delivers at most one result. Cancelling retires both the pending image and any scheduled retry. */
export const loadMonetPortrait = (
    src: string,
    onReady: () => void,
    {
        createImage = () => new Image(),
        schedule = scheduleRetry,
        onFailure = () => console.warn('[MonetPortrait] Cover unavailable, keeping the previous image.'),
    }: PortraitLoadOptions = {},
): (() => void) => {
    let active: HTMLImageElement | undefined;
    let cancelRetry: (() => void) | undefined;

    const detach = (image: HTMLImageElement) => {
        active = undefined;
        image.onload = null;
        image.onerror = null;
    };

    const attempt = (index: number) => {
        const image = createImage();
        active = image;
        const finish = (ready: boolean) => {
            // A decode promise can settle after its error event, even during the next attempt.
            if (active !== image) return;
            detach(image);
            if (ready) {
                onReady();
                return;
            }

            // Re-reading inline bytes or a revoked object URL cannot repair them.
            if (index >= RETRY_DELAYS_MS.length || /^(blob|data):/i.test(src)) {
                onFailure();
                return;
            }
            const cancel = schedule(() => {
                if (cancelRetry !== cancel) return;
                cancelRetry = undefined;
                attempt(index + 1);
            }, RETRY_DELAYS_MS[index]);
            cancelRetry = cancel;
        };

        // A cache hit may have fired load before decode rejects. Conversely a rejected decode
        // can precede a successful load, so keep listening while the request is incomplete.
        let loaded = false;
        let decoding = typeof image.decode === 'function';
        const checkLoadResult = () => {
            decoding = false;
            if (loaded || image.complete) finish(loaded || image.naturalWidth > 0);
        };
        image.onload = () => {
            loaded = true;
            if (!decoding) finish(true);
        };
        image.onerror = () => finish(false);
        image.decoding = 'async';
        image.src = src;
        if (active !== image) return;
        if (decoding) {
            image.decode().then(() => finish(true), checkLoadResult);
        } else {
            checkLoadResult();
        }
    };

    attempt(0);
    return () => {
        cancelRetry?.();
        cancelRetry = undefined;
        if (active) {
            const image = active;
            detach(image);
            image.removeAttribute('src');
        }
    };
};
