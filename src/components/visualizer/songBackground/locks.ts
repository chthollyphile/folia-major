// Switching to an unlocked song leaves the picture untouched. Finish any outgoing slider before restoring.
export function createBackgroundLocks<T>(
    saved: Map<string, T>,
    read: () => T,
    apply: (value: T) => void,
    persist: (key: string, value: T | undefined, previous: T | undefined) => void,
    publish: (key: string | null, locked: boolean) => void,
    finishEdits?: () => void,
) {
    let current: string | null = null;
    let applying = false;
    const save = (key: string, value: T | undefined) => {
        const previous = saved.get(key);
        if (value === undefined) saved.delete(key);
        else saved.set(key, value);
        persist(key, value, previous);
    };
    return {
        select(key: string | null) {
            if (current === key) return;
            finishEdits?.();
            current = key;
            const preset = key === null ? undefined : saved.get(key);
            if (preset !== undefined) {
                applying = true;
                try { apply(preset); } finally { applying = false; }
            }
            publish(key, preset !== undefined);
        },
        setLocked(key: string, locked: boolean) {
            if (key !== current || saved.has(key) === locked) return;
            save(key, locked ? read() : undefined);
            publish(key, locked);
        },
        changed() {
            if (current !== null && !applying && saved.has(current)) save(current, read());
        },
    };
}
