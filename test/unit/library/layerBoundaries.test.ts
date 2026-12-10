import { existsSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { libraryLayerOf } from '../../../dev/mcp/ts-code-map/libraryLayers.mjs';

// test/unit/library/layerBoundaries.test.ts
// src/library 分层里 Dedicatus 查不到的那一小部分。谁能 import 谁（core 不依赖 UI、契约只引用契约、model 是叶子、
// service / state 不碰绑定、suite 之间互不依赖、suite 只经 registry 使用、registry 和账户宿主只认什么、网格视图不直接调
// 数据 service、可注入的 service 不自己装配）都在 Dedicatus 里：dev/dedicatus/rules.mjs 的 D201–D207 和
// dev/dedicatus/importPins.mjs 的 D201、D208–D211。这里只留一类：
// core 每一层都有文件、旧位置不留转发文件（看文件在不在，不读内容）。

const ROOT = path.resolve(__dirname, '../../..');
const listSources = (dir: string): string[] => {
    if (!existsSync(path.join(ROOT, dir))) return [];
    return readdirSync(path.join(ROOT, dir), { withFileTypes: true }).flatMap(entry => {
        const relative = path.posix.join(dir, entry.name);
        if (entry.isDirectory()) return listSources(relative);
        return /\.tsx?$/.test(entry.name) ? [relative] : [];
    });
};

const CORE = 'src/library/core';
const CORE_FILES = listSources(CORE);
const inLayer = (layer: string) => CORE_FILES.filter(file => libraryLayerOf(file) === layer);

describe('library core layout', () => {
    it('finds every core sublayer where the rules expect it', () => {
        for (const layer of ['contract', 'model', 'service', 'state', 'binding']) expect(inLayer(layer).length, layer).toBeGreaterThan(0);
        // 按层分的旧文件夹不再出现：新文件放进它所属功能的文件夹，层写在文件名里。
        expect(['contracts', 'model', 'services', 'state', 'bindings'].filter(dir => existsSync(path.join(ROOT, CORE, dir)))).toEqual([]);
        // 旧位置不留转发文件。
        expect([
            ...listSources('src/utils/libraryUi'),
            ...listSources('src/services/libraryUi'),
            ...listSources('src/hooks/libraryUi'),
        ]).toEqual([]);
        expect(existsSync(path.join(ROOT, 'src/types/libraryUi.ts'))).toBe(false);
        expect(existsSync(path.join(ROOT, 'src/types/libraryCollection.ts'))).toBe(false);
    });

    it('keeps the directory rules and the home orchestration in core, with no copy left in the grid', () => {
        expect(inLayer('model')).toEqual(expect.arrayContaining([
            `${CORE}/directory/directoryBatch.ts`,
            `${CORE}/directory/directorySearch.ts`,
            `${CORE}/directory/directoryVisibility.ts`,
        ]));
        // 旧位置不留转发文件：网格直接用 core 的纯规则（契约旧名 GridMapItem / GridMapBatch* 在 GridMap.tsx 里是别名）。
        expect(listSources('src/library/suites/grid/directory').filter(file => (
            /\/(gridMapBatch|gridMapSearch|gridItemVisibility)\.ts$/.test(file)
        ))).toEqual([]);
        expect(listSources('src/library/suites/grid/home').filter(file => /\/(localGrid3DModel|useNavidromeGridLibrary)\.ts$/.test(file))).toEqual([]);
    });
});
