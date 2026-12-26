// Both windows can read the player's object URLs. Packaged Chromium can report either file: or null.
export function projectionVideoUrl(value: string | null, page: Pick<Location, 'origin' | 'protocol'> = window.location) {
    if (!value) return '';
    if (/^https?:\/\//i.test(value) && URL.canParse(value)) {
        const url = new URL(value);
        return url.username || url.password ? '' : url.href;
    }
    if (!value.startsWith('blob:')) return '';
    const separator = value.lastIndexOf('/');
    const origin = value.slice(5, separator);
    const local = page.protocol === 'file:' && (origin === 'null' || origin === 'file://');
    if (!local && (page.origin === 'null' || origin !== page.origin)) return '';
    return /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(value.slice(separator + 1)) ? value : '';
}
