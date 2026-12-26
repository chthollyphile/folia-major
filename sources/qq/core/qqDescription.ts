import type { FoliumSourceCollection } from '@folia/folium';

// 将 QQ 集合简介中的旧版标记转换为宿主显示的纯文本。

const NAMED_ENTITIES: Record<string, string> = {
    nbsp: ' ',
    quot: '"',
    apos: "'",
    lt: '<',
    gt: '>',
    amp: '&',
};

export const normalizeQqDescription = (description: unknown): string => {
    if (typeof description !== 'string') return '';
    const lines = description.replace(/<br\s*\/?>|\r\n/gi, '\n');
    // 一次匹配所有实体，避免把 &amp;lt; 还原的 &lt; 再解成 <。
    const decoded = lines.replace(/&(#[0-9]+|#[xX][0-9a-fA-F]+|nbsp|quot|apos|lt|gt|amp);/g, (entity, key: string) => {
        if (!key.startsWith('#')) return NAMED_ENTITIES[key] ?? entity;
        const hex = key[1] === 'x' || key[1] === 'X';
        const codePoint = Number.parseInt(key.slice(hex ? 2 : 1), hex ? 16 : 10);
        if (codePoint === 0 || codePoint > 0x10ffff || (codePoint >= 0xd800 && codePoint <= 0xdfff)) return entity;
        return String.fromCodePoint(codePoint);
    });
    return decoded
        .replace(/\u00a0/g, ' ')
        .replace(/\r\n/g, '\n')
        .replace(/\n(?:[^\S\n]*\n)+/g, '\n\n')
        .trim();
};

export const withNormalizedQqDescription = (collection: FoliumSourceCollection): FoliumSourceCollection => {
    if (collection.description === undefined) return collection;
    const description = normalizeQqDescription(collection.description);
    return description === collection.description ? collection : { ...collection, description };
};
