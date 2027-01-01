// A song change permits a late cache write. A subsequent explicit edit of that song revokes it.
export const createThemeGenerationRequests = () => {
    const active = new Map<string, { edited: boolean }>();
    return {
        begin(key: string) {
            if (active.has(key)) return null;
            const request = { edited: false };
            active.set(key, request);
            return {
                canWrite: () => active.get(key) === request && !request.edited,
                finish: () => {
                    if (active.get(key) === request) active.delete(key);
                },
            };
        },
        edited(key: string) {
            const request = active.get(key);
            if (request) request.edited = true;
        },
        busy: () => active.size > 0,
    };
};
