// src/mods/market/readmeMarkdown.ts
// A small Markdown reader for mod README files: headings, paragraphs, lists, quotes, code blocks, rules,
// and inline code, bold, italic, links and images. It makes a tree of plain values that ReadmeView turns
// into React elements; no HTML is ever produced or passed through, so raw HTML in a README shows as text.
// Links keep only https addresses; images are restricted to the market site (`imageOrigin`), the
// signed source commit's raw-file base, or the catalog preview fallback for a relative preview image.

export type ReadmeInline =
    | { type: 'text'; text: string }
    | { type: 'code'; text: string }
    | { type: 'strong'; children: ReadmeInline[] }
    | { type: 'em'; children: ReadmeInline[] }
    | { type: 'link'; href: string; children: ReadmeInline[] }
    | { type: 'image'; src: string; alt: string };

export type ReadmeTableAlign = 'left' | 'center' | 'right' | null;

export type ReadmeBlock =
    | { type: 'heading'; level: 1 | 2 | 3 | 4; children: ReadmeInline[] }
    | { type: 'paragraph'; children: ReadmeInline[] }
    | { type: 'list'; ordered: boolean; items: ReadmeInline[][] }
    | { type: 'quote'; children: ReadmeInline[] }
    | { type: 'code'; text: string }
    | { type: 'table'; align: ReadmeTableAlign[]; header: ReadmeInline[][]; rows: ReadmeInline[][][] }
    | { type: 'rule' };

const MAX_BLOCKS = 600;
const MAX_DEPTH = 4;
// How far a marker looks for its other half. A README is someone else's text and is read on the window's own
// thread: a line of ten thousand unclosed `[` or `` ` `` must not make each of them scan to its end.
const MAX_SPAN = 2048;
// A table is one block, so MAX_BLOCKS alone would not bound its cells. Real README tables are far
// smaller; these caps stop a hostile table from allocating one inline tree per cell on the window thread.
const MAX_TABLE_COLUMNS = 32;
const MAX_TABLE_ROWS = 500;
const MAX_TABLE_CELLS = 4000;

/** `needle` at or after `from`, no further than MAX_SPAN on; -1 when it is not there. */
const findWithin = (text: string, needle: string, from: number): number => {
    const found = text.indexOf(needle, from);
    return found >= 0 && found - from <= MAX_SPAN ? found : -1;
};

const httpsHref = (value: string, base: string | null): string | null => {
    try {
        const url = base ? new URL(value, base) : new URL(value);
        return url.protocol === 'https:' && !url.username && !url.password ? url.href : null;
    } catch {
        return null;
    }
};

type InlineOptions = {
    base: string | null;
    imageOrigin: string | null;
    /** Raw-file base of the mod's repository commit for relative README images. */
    imageBase?: string | null;
    /** The catalog's rendition of the mod's own preview image, the fallback for hosts we have no raw base for. */
    previewImageUrl?: string | null;
};

/**
 * The base a README's relative images are read from: the source repository at the commit this catalog
 * entry was signed for. GitHub is the host whose raw-file form the module can derive; others fall back
 * to the market preview for `preview.*` images.
 */
export const readmeImageBase = (repository: string | null, sourceCommit: string | null): string | null => {
    if (!repository || !sourceCommit || !/^[0-9a-f]{40}$/i.test(sourceCommit)) return null;
    try {
        const repositoryUrl = new URL(repository);
        if (repositoryUrl.protocol !== 'https:' || repositoryUrl.hostname.toLowerCase() !== 'github.com'
            || repositoryUrl.username || repositoryUrl.password) return null;
        const [owner, repo] = repositoryUrl.pathname.replace(/^\/+|\/+$/g, '').split('/');
        if (!owner || !repo) return null;
        return `https://raw.githubusercontent.com/${encodeURIComponent(owner)}/${encodeURIComponent(repo.replace(/\.git$/, ''))}/${sourceCommit.toLowerCase()}/`;
    } catch {
        return null;
    }
};

const isRelativeImagePath = (value: string): boolean => (
    !/^[a-z][a-z\d+.-]*:/i.test(value) && !value.startsWith('/')
);

const relativeImageFallback = (value: string, options: InlineOptions): string | null => {
    if (options.imageBase) return httpsHref(value, options.imageBase);
    // A site without a derivable source base still has one image: its own preview.
    if (options.previewImageUrl && /^preview\.[a-z0-9]+$/i.test(value.replace(/^\.\//, ''))) return options.previewImageUrl;
    return null;
};

const isAllowedImageHref = (href: string, options: InlineOptions): boolean => (
    Boolean(options.imageOrigin && href.startsWith(`${options.imageOrigin}/`))
    || Boolean(options.imageBase && href.startsWith(options.imageBase))
    || Boolean(options.previewImageUrl && href === options.previewImageUrl)
);

/** The closing bracket that matches the `[` at `start`, or -1. */
const closingBracket = (text: string, start: number): number => {
    let depth = 0;
    const last = Math.min(text.length, start + MAX_SPAN);
    for (let index = start; index < last; index += 1) {
        const char = text[index];
        if (char === '\\') { index += 1; continue; }
        if (char === '[') depth += 1;
        else if (char === ']') {
            depth -= 1;
            if (depth === 0) return index;
        }
    }
    return -1;
};

export const parseReadmeInline = (text: string, options: InlineOptions, depth = 0): ReadmeInline[] => {
    const out: ReadmeInline[] = [];
    let buffer = '';
    const flush = () => {
        if (buffer) out.push({ type: 'text', text: buffer });
        buffer = '';
    };
    let index = 0;
    while (index < text.length) {
        const char = text[index];
        if (char === '\\' && index + 1 < text.length && /[\\`*_[\]()#!>\-|]/.test(text[index + 1])) {
            buffer += text[index + 1];
            index += 2;
            continue;
        }
        if (char === '`') {
            const end = findWithin(text, '`', index + 1);
            if (end > index) {
                flush();
                out.push({ type: 'code', text: text.slice(index + 1, end) });
                index = end + 1;
                continue;
            }
        }
        if (depth < MAX_DEPTH && (char === '*' || char === '_')) {
            const double = text[index + 1] === char;
            const marker = double ? char + char : char;
            const end = findWithin(text, marker, index + marker.length);
            // `snake_case` words keep their underscores: an `_` emphasis must start a word.
            const startsWord = char === '*' || index === 0 || /\s|[([]/.test(text[index - 1]);
            if (startsWord && end > index + marker.length && text[index + marker.length] !== ' ') {
                flush();
                const children = parseReadmeInline(text.slice(index + marker.length, end), options, depth + 1);
                out.push(double ? { type: 'strong', children } : { type: 'em', children });
                index = end + marker.length;
                continue;
            }
        }
        const isImage = char === '!' && text[index + 1] === '[';
        if (char === '[' || isImage) {
            const open = isImage ? index + 1 : index;
            const close = closingBracket(text, open);
            if (close > open && text[close + 1] === '(') {
                const end = findWithin(text, ')', close + 2);
                if (end > close) {
                    const label = text.slice(open + 1, close);
                    const target = text.slice(close + 2, end).trim().split(/\s+/)[0] ?? '';
                    const href = httpsHref(target, options.base);
                    const imageHref = isImage
                        ? (isRelativeImagePath(target) ? relativeImageFallback(target, options) ?? href : href)
                        : null;
                    flush();
                    if (isImage) {
                        const allowed = Boolean(imageHref) && isAllowedImageHref(imageHref as string, options);
                        if (allowed) out.push({ type: 'image', src: imageHref as string, alt: label });
                        else if (href) out.push({ type: 'link', href, children: [{ type: 'text', text: label || href }] });
                        else if (label) out.push({ type: 'text', text: label });
                    } else if (href && depth < MAX_DEPTH) {
                        out.push({ type: 'link', href, children: parseReadmeInline(label, options, depth + 1) });
                    } else if (depth < MAX_DEPTH) {
                        out.push(...parseReadmeInline(label, options, depth + 1));
                    } else {
                        // Nested deeper than links are read: the rest is plain text, so no README can recurse without end.
                        out.push({ type: 'text', text: label });
                    }
                    index = end + 1;
                    continue;
                }
            }
        }
        if (char === '<') {
            const end = findWithin(text, '>', index + 1);
            const inner = end > index ? text.slice(index + 1, end) : '';
            const href = /^https:\/\/\S+$/.test(inner) ? httpsHref(inner, null) : null;
            if (href) {
                flush();
                out.push({ type: 'link', href, children: [{ type: 'text', text: inner }] });
                index = end + 1;
                continue;
            }
        }
        buffer += char;
        index += 1;
    }
    flush();
    return out;
};

const TABLE_DIVIDER = /^\s*:?-+:?\s*$/;

/** Split one GFM table row on unescaped pipes outside code spans; outer pipes are optional. */
const splitTableRow = (line: string, maxCells = Number.POSITIVE_INFINITY): string[] => {
    let text = line.trim();
    if (text.startsWith('|')) text = text.slice(1);
    if (text.endsWith('|') && !text.endsWith('\\|')) text = text.slice(0, -1);
    const cells: string[] = [];
    let cell = '';
    let inCode = false;
    for (let index = 0; index < text.length; index += 1) {
        const char = text[index];
        if (char === '\\' && text[index + 1] === '|') {
            cell += '|';
            index += 1;
            continue;
        }
        if (char === '`') inCode = !inCode;
        if (char === '|' && !inCode) {
            cells.push(cell.trim());
            cell = '';
            if (cells.length >= maxCells) return cells;
        } else {
            cell += char;
        }
    }
    cells.push(cell.trim());
    return cells.length > maxCells ? cells.slice(0, maxCells) : cells;
};

const tableAlignments = (line: string): ReadmeTableAlign[] | null => {
    if (!line.includes('|')) return null;
    const cells = splitTableRow(line, MAX_TABLE_COLUMNS + 1);
    if (cells.length === 0 || cells.length > MAX_TABLE_COLUMNS) return null;
    const alignments: ReadmeTableAlign[] = [];
    for (const cell of cells) {
        if (!TABLE_DIVIDER.test(cell)) return null;
        const left = cell.startsWith(':');
        const right = cell.endsWith(':');
        alignments.push(left && right ? 'center' : left ? 'left' : right ? 'right' : null);
    }
    return alignments;
};

const LIST_ITEM = /^\s{0,3}([-*+]|\d{1,9}[.)])\s+(.*)$/;
const HEADING = /^\s{0,3}(#{1,6})\s+(.*?)\s*#*\s*$/;
const RULE = /^\s{0,3}([-*_])(\s*\1){2,}\s*$/;
const FENCE = /^\s{0,3}(```|~~~)/;

/*
 * Reads a README. `base` is the README's own address, for relative links; `imageOrigin` the market site, the
 * only place images are loaded from. The first heading 1 is kept (the view shows it under its own title).
 */
export const parseReadme = (source: string, { base = null, imageOrigin = null, imageBase = null, previewImageUrl = null }: { base?: string | null; imageOrigin?: string | null; imageBase?: string | null; previewImageUrl?: string | null } = {}): ReadmeBlock[] => {
    const options: InlineOptions = { base, imageOrigin, imageBase, previewImageUrl };
    const inline = (text: string) => parseReadmeInline(text, options);
    const lines = source.replace(/\r\n?/g, '\n').split('\n');
    const blocks: ReadmeBlock[] = [];
    let paragraph: string[] = [];
    let list: { ordered: boolean; items: string[] } | null = null;
    let quote: string[] = [];

    const flushParagraph = () => {
        if (paragraph.length > 0) blocks.push({ type: 'paragraph', children: inline(paragraph.join(' ')) });
        paragraph = [];
    };
    const flushList = () => {
        if (list) blocks.push({ type: 'list', ordered: list.ordered, items: list.items.map(inline) });
        list = null;
    };
    const flushQuote = () => {
        if (quote.length > 0) blocks.push({ type: 'quote', children: inline(quote.join(' ')) });
        quote = [];
    };
    const flushAll = () => { flushParagraph(); flushList(); flushQuote(); };

    for (let index = 0; index < lines.length && blocks.length < MAX_BLOCKS; index += 1) {
        const line = lines[index];
        const fence = FENCE.exec(line);
        if (fence) {
            flushAll();
            const code: string[] = [];
            index += 1;
            while (index < lines.length && !lines[index].trimStart().startsWith(fence[1])) {
                code.push(lines[index]);
                index += 1;
            }
            blocks.push({ type: 'code', text: code.join('\n') });
            continue;
        }
        if (line.trim() === '') {
            flushAll();
            continue;
        }
        const tableAlign = index + 1 < lines.length ? tableAlignments(lines[index + 1]) : null;
        const tableHeader = tableAlign && line.includes('|') ? splitTableRow(line, tableAlign.length + 1) : null;
        if (tableAlign && tableHeader && tableHeader.length === tableAlign.length) {
            flushAll();
            const header = tableHeader.map(inline);
            const rows: ReadmeInline[][][] = [];
            const maxRows = Math.min(MAX_TABLE_ROWS, Math.floor(MAX_TABLE_CELLS / tableAlign.length));
            index += 2;
            while (index < lines.length && rows.length < maxRows) {
                const rowLine = lines[index];
                if (rowLine.trim() === '') break;
                // GFM breaks a table at the start of another block-level structure; a plain line
                // without pipes is still a (one-cell) row, not a paragraph.
                if (FENCE.test(rowLine) || HEADING.test(rowLine) || RULE.test(rowLine)
                    || /^\s{0,3}>/.test(rowLine) || LIST_ITEM.test(rowLine)) break;
                const cells = splitTableRow(rowLine, tableAlign.length);
                rows.push(header.map((_, column) => inline(cells[column] ?? '')));
                index += 1;
            }
            blocks.push({ type: 'table', align: tableAlign, header, rows });
            index -= 1;
            continue;
        }
        const heading = HEADING.exec(line);
        if (heading) {
            flushAll();
            blocks.push({ type: 'heading', level: Math.min(4, heading[1].length) as 1 | 2 | 3 | 4, children: inline(heading[2]) });
            continue;
        }
        if (RULE.test(line)) {
            flushAll();
            blocks.push({ type: 'rule' });
            continue;
        }
        if (/^\s{0,3}>/.test(line)) {
            flushParagraph();
            flushList();
            quote.push(line.replace(/^\s{0,3}>\s?/, ''));
            continue;
        }
        const item = LIST_ITEM.exec(line);
        if (item) {
            flushParagraph();
            flushQuote();
            const ordered = /\d/.test(item[1]);
            if (!list || list.ordered !== ordered) {
                flushList();
                list = { ordered, items: [] };
            }
            list.items.push(item[2]);
            continue;
        }
        // An indented line under a list item goes on with that item.
        if (list && /^\s{2,}\S/.test(line)) {
            list.items[list.items.length - 1] += ` ${line.trim()}`;
            continue;
        }
        flushList();
        flushQuote();
        paragraph.push(line.trim());
    }
    flushAll();
    return blocks;
};
