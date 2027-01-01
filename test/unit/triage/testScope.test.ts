import { describe, expect, it } from 'vitest';
import { testScope } from '../../../.github/scripts/triage/lib/testScope.mjs';
import { selectTests } from '../../../dev/testing/selectTests.mjs';
// 测试分拣对同一批改动逐个核对，保留导入图之外的模型和契约检查。

const source = 'src/utils/math.ts';
const helper = 'src/utils/wrapper.ts';
const unit = 'test/unit/utils/math.test.ts';
const other = 'test/unit/utils/other.test.ts';
const pkg = 'packages/example/test/basic.test.mjs';
const registered = 'src/components/fiaEditor/timing.ts';
const files = [source, helper, unit, other, pkg, registered, 'src/unknown.ts'];
const graph = {
    files,
    typeOnly: new Set([`${other}\u0000${helper}`]),
    fileSet: new Set(files),
    reverse: new Map([
        [source, new Set([helper])],
        [helper, new Set([source, unit, pkg, other])],
    ]),
};
const select = (...paths: string[]) => selectTests(paths.map(filename => ({ filename, status: 'modified' })), () => graph, () => false).filters;

describe('test triage', () => {
    it('follows transitive imports across cycles and adds file-based contracts', () => {
        const selected = select(source, helper);
        expect(selected).toEqual(expect.arrayContaining([unit, pkg, 'test/unit/dedicatus/contracts/ipc.test.ts']));
        expect(selected).not.toContain(other);
        expect(new Set(selected).size).toBe(selected?.length);
    });

    it.each([
        ['src/services/onlineMusic/web/example.ts', 'src/services/onlineMusic/web/index.ts'],
        ['src/components/command-palette/commands/example.ts', 'src/components/command-palette/search/commandSearchIndex.ts'],
    ])('follows generated imports from %s even when there is also a direct test', (filename, importer) => {
        const reverse = new Map([[filename, new Set([unit])], [importer, new Set([other])]]);
        const fileSet = new Set([...files, filename, importer]);
        const selected = selectTests([{ filename }], () => ({ ...graph, files: [...fileSet], fileSet, reverse }), () => false);
        expect(selected.filters).toEqual(expect.arrayContaining([unit, other]));
    });

    it('includes tests with dynamic source registration when the setup helper is affected', () => {
        const reverse = new Map([[source, new Set(['test/unit/helpers/builtinSources.ts'])]]);
        const selected = selectTests([{ filename: source }], () => ({ ...graph, reverse }), (file: string) => file === unit);
        expect(selected.filters).toContain(unit);
        expect(selected.filters).not.toContain(other);
    });

    it.each(['src/library/core/example/index.ts', 'src/utils/libraryUi/example.ts'])('checks directory layout for a new tested file %s', filename => {
        const reverse = new Map([[filename, new Set([unit])]]);
        const fileSet = new Set([...files, filename]);
        const selected = selectTests([{ filename, status: 'added' }, { filename: unit, status: 'added' }],
            () => ({ ...graph, files: [...fileSet], fileSet, reverse }), () => false);
        expect(selected.filters).toEqual(expect.arrayContaining([
            unit, 'test/unit/library/suiteEntries.test.ts', 'test/unit/library/layerBoundaries.test.ts',
        ]));
    });

    it('keeps indirect storage scans and generated Folium contract checks', () => {
        const filename = 'src/mods/folium/contract.ts';
        const reverse = new Map([[filename, new Set([unit])]]);
        const fileSet = new Set([...files, filename]);
        const selected = selectTests([{ filename }], () => ({ ...graph, files: [...fileSet], fileSet, reverse }), () => false);
        expect(selected.filters).toEqual(expect.arrayContaining([
            'test/unit/dedicatus/contracts/storageKeys.test.ts',
            'test/unit/settingsTransfer/settingsCatalogCoverage.test.ts',
            'test/unit/mod-system/foliumApiDocs.test.ts',
            'test/unit/mod-system/foliumAuthorTools.test.ts',
        ]));
    });

    it('uses the model registry even without an import edge', () => {
        expect(select(registered)).toContain('test/formal/fiaTiming.model.test.ts');
    });

    it('runs edited tests themselves and skips only known guides', () => {
        expect(select('README.en.md', unit)).toEqual([unit]);
        expect(select('CONTRIBUTING.md')).toEqual([]);
        expect(select(pkg)).toEqual([pkg]);
    });

    it.each(['vitest.config.ts', 'test/unit/helpers/builtinSources.ts', 'package-lock.json', 'src/types.d.ts',
        'src/unknown.ts', 'src/missing.ts', 'electron/main.cjs', 'docs/folium/api.md'])('falls back even in a mixed diff with %s', file => {
        expect(select(source, file)).toBeNull();
    });

    it.each(['removed', 'renamed'])('does not trust the current graph for %s paths', status => {
        expect(testScope([{ filename: source, status }])).toBe('full');
    });
});
