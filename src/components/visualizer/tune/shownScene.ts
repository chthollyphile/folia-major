// The scene on screen, for the quick control's 自动 → next: with 自动 the song picks it and only the runtime knows.
// Several runtimes can be up at once (the player and the style window's preview); the quick control sits on the
// player, so a player's scene wins over a preview's, and among equals the latest one reported.
const shown = new Map<object, { scene: number; preview: boolean }>();

export function reportShownScene(owner: object, scene: number, preview: boolean) {
    shown.delete(owner);
    shown.set(owner, { scene, preview });
}

export function withdrawShownScene(owner: object) {
    shown.delete(owner);
}

export function getShownScene(): number | null {
    let latest: number | null = null;
    let latestPreview: number | null = null;
    for (const { scene, preview } of shown.values()) {
        if (preview) latestPreview = scene;
        else latest = scene;
    }
    return latest ?? latestPreview;
}
