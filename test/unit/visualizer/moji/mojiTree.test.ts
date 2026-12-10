import { describe, expect, it } from 'vitest';
import {
    buildMojiTreeRows,
    mojiTreeColumnCenter,
    mojiTreeRowInset,
    MOJI_TREE_GUTTER,
    MOJI_TREE_STEP,
} from '@/components/visualizer/moji/mojiTree';

// test/unit/visualizer/moji/mojiTree.test.ts
// The explorer's tree model: a row's rails follow the ancestors that still have siblings below it,
// its elbow keeps running only when a sibling follows, and the root never draws a rail of its own.

const rows = buildMojiTreeRows('lonelyDecember.ts');
const at = (name: string) => rows.find(row => row.name === name);

describe('buildMojiTreeRows', () => {
    it('walks the workspace depth-first from the root', () => {
        expect(rows[0].name).toBe('src');
        expect(rows[0].depth).toBe(0);
        expect(rows[0].kind).toBe('folder');
        expect(rows[0].expanded).toBe(true);
        expect(rows[0].rails).toEqual([]);
        expect(rows.map(row => row.name)).toContain('verses');
        expect(rows.map(row => row.name)).toContain('lonelyDecember.ts');
    });

    it('gives the root no ancestor chain: its children hang from their own elbow', () => {
        const children = rows.filter(row => row.depth === 1);
        expect(children.map(row => row.name)).toEqual(['verses', 'lib', 'package.json', 'README.md']);
        expect(children.every(row => row.rails.length === 0)).toBe(true);
        expect(children.every(row => row.continues)).toBe(false);
    });

    it('keeps a rail for every ancestor that still has a sibling below', () => {
        const lyric = at('lonelyDecember.ts');
        expect(lyric?.depth).toBe(2);
        expect(lyric?.rails).toEqual([true]);
        // `lib` is followed by package.json and README.md at the root, so its rail runs on.
        expect(at('timing.ts')?.rails).toEqual([true]);
    });

    it('ends the elbow of the last sibling and runs on for the others', () => {
        const verses = at('verses');
        expect(verses?.continues).toBe(true);
        expect(verses?.rails).toEqual([]);
        expect(at('lonelyDecember.ts')?.continues).toBe(true);
        expect(at('verses.test.ts')?.continues).toBe(false);
        expect(rows[rows.length - 1].continues).toBe(false);
    });

    it('marks the song file open and changed, the rest of the project plain', () => {
        const open = rows.filter(row => row.active);
        expect(open.map(row => row.name)).toEqual(['lonelyDecember.ts']);
        expect(open[0].changed).toBe(true);
        expect(open[0].badge?.text).toBe('TS');
        expect(rows.filter(row => row.changed)).toHaveLength(1);
    });

    it('names the file after the title, with a neutral fallback', () => {
        const fallback = buildMojiTreeRows();
        expect(fallback.some(row => row.name === 'moji.ts' && row.active)).toBe(true);
    });
});

describe('guide geometry', () => {
    it('starts the content after the gutter and one column per level', () => {
        expect(mojiTreeRowInset(0)).toBe(`${MOJI_TREE_GUTTER}em`);
        expect(mojiTreeRowInset(2)).toBe(`${MOJI_TREE_GUTTER + 2 * MOJI_TREE_STEP}em`);
    });

    it('puts a column centre half a step into every level', () => {
        expect(mojiTreeColumnCenter(0)).toBe(`${MOJI_TREE_GUTTER + MOJI_TREE_STEP / 2}em`);
        expect(mojiTreeColumnCenter(1)).toBe(`${MOJI_TREE_GUTTER + MOJI_TREE_STEP * 1.5}em`);
    });

    it('aligns a child elbow with its parent\'s twisty column', () => {
        for (const parentDepth of [0, 1]) {
            const twistyCentre = parseFloat(mojiTreeRowInset(parentDepth)) + 0.5;
            const elbowCentre = parseFloat(mojiTreeColumnCenter(parentDepth));
            expect(elbowCentre).toBeCloseTo(twistyCentre, 5);
        }
    });
});
