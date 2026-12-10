import { MOJI_SURFACE, MOJI_SYNTAX } from './mojiPalette';

// src/components/visualizer/moji/mojiTree.ts
// The explorer's tree: the song's own little project, flattened into rows that each know where they
// sit. A row carries one flag per ancestor level - does that ancestor still have a sibling below, so
// its rail has to keep running - and whether the row itself is followed by a sibling, which decides
// if its elbow ends in the row or runs on past it. That is the whole geometry; the chrome just
// paints rails and elbows where these flags say.

/** The letter-badge an editor puts in front of a file, in its language's colour. */
export interface MojiBadge {
    text: string;
    background: string;
    color: string;
}

export interface MojiTreeRow {
    key: string;
    name: string;
    /** The root is 0; its children 1, theirs 2. */
    depth: number;
    kind: 'folder' | 'file';
    /** One flag per ancestor between the root and this row's parent, level 0 first. */
    rails: readonly boolean[];
    /** Whether a sibling follows this row, so its elbow keeps running down. */
    continues: boolean;
    expanded: boolean;
    active: boolean;
    changed: boolean;
    badge?: MojiBadge;
}

interface MojiTreeNode {
    name: string;
    children?: readonly MojiTreeNode[];
    badge?: MojiBadge;
    active?: boolean;
    changed?: boolean;
}

/** Where the tree's columns start, and how wide one level is, in the explorer's own em. */
export const MOJI_TREE_GUTTER = 0.3;
export const MOJI_TREE_STEP = 1;

/** The centre of a guide column, measured from the explorer row's left edge. */
export const mojiTreeColumnCenter = (level: number): string => (
    `${MOJI_TREE_GUTTER + (level + 0.5) * MOJI_TREE_STEP}em`
);

/** Where a row's content starts: the gutter plus one column for every level above the root. */
export const mojiTreeRowInset = (depth: number): string => (
    `${MOJI_TREE_GUTTER + depth * MOJI_TREE_STEP}em`
);

const BADGE = {
    typescript: { text: 'TS', background: '#3178C6', color: '#FFFFFF' },
    declaration: { text: 'TS', background: MOJI_SYNTAX.property, color: '#06121A' },
    json: { text: '{}', background: MOJI_SURFACE.warn, color: '#1C1408' },
    markdown: { text: 'M↓', background: MOJI_SURFACE.info, color: '#041019' },
    test: { text: 'TS', background: '#9D174D', color: '#FCE7F3' },
} satisfies Record<string, MojiBadge>;

const mojiWorkspace = (fileName: string): MojiTreeNode => ({
    name: 'src',
    children: [
        {
            name: 'verses',
            children: [
                { name: fileName, badge: BADGE.typescript, active: true, changed: true },
                { name: 'lyrics.d.ts', badge: BADGE.declaration },
                { name: 'verses.test.ts', badge: BADGE.test },
            ],
        },
        {
            name: 'lib',
            children: [
                { name: 'timing.ts', badge: BADGE.typescript },
            ],
        },
        { name: 'package.json', badge: BADGE.json },
        { name: 'README.md', badge: BADGE.markdown },
    ],
});

/**
 * Walks the workspace depth-first, handing every row the facts it needs to be drawn: its depth, the
 * rails its ancestors keep, and whether its own elbow runs on. The root is not part of the ancestor
 * chain - a row hanging from it starts its own elbow instead of drawing a rail for a folder that is
 * the whole workspace.
 */
export function buildMojiTreeRows(fileName?: string | null): MojiTreeRow[] {
    const rows: MojiTreeRow[] = [];

    const visit = (
        node: MojiTreeNode,
        key: string,
        depth: number,
        rails: readonly boolean[],
        continues: boolean,
    ): void => {
        rows.push({
            key,
            name: node.name,
            depth,
            kind: node.children ? 'folder' : 'file',
            rails,
            continues,
            expanded: Boolean(node.children),
            active: Boolean(node.active),
            changed: Boolean(node.changed),
            badge: node.badge,
        });
        const children = node.children;
        if (!children) {
            return;
        }
        children.forEach((child, index) => {
            visit(
                child,
                `${key}/${child.name}`,
                depth + 1,
                depth === 0 ? [] : [...rails, continues],
                index < children.length - 1,
            );
        });
    };

    visit(mojiWorkspace(fileName ?? 'moji.ts'), 'src', 0, [], false);
    return rows;
}
