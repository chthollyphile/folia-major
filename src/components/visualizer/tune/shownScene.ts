// The scene on screen, for the quick control's 自动 → next: with 自动 the song picks it and only the runtime knows.
// Several runtimes can be up at once (the player and the style window's preview); the latest one counts.
const shown = new Map<object, number>();
const listeners = new Set<() => void>();

export function reportShownScene(owner: object, scene: number) {
    if (shown.get(owner) === scene) return;
    shown.set(owner, scene);
    listeners.forEach(listener => listener());
}

export function withdrawShownScene(owner: object) {
    if (shown.delete(owner)) listeners.forEach(listener => listener());
}

export function subscribeShownScene(listener: () => void) {
    listeners.add(listener);
    return () => {
        listeners.delete(listener);
    };
}

export function getShownScene(): number | null {
    let latest: number | null = null;
    shown.forEach(scene => {
        latest = scene;
    });
    return latest;
}
