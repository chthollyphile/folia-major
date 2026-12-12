import { existsSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

// test/unit/library/suiteEntries.test.ts
// suite 目录的形状：每个 suite 文件夹都有 entry.ts（registry 用 eager glob 发现它们），src/library 里没有会把一套 suite
// 侧着拉进来的 barrel 文件。entry.ts 能静态 import 什么、stage 必须是 React.lazy，由 Dedicatus D309 查
// （dev/dedicatus/checks/suiteEntries.mjs，默认 suite 的清单在 dev/dedicatus/suiteEntries.mjs；它的单测在
// test/unit/dedicatus/suiteEntries.test.ts）。开发验证 TUI 启用/关闭与真实 registry 回退的行为矩阵在 tuiAvailability.test.ts。

const ROOT = path.resolve(__dirname, '../../..');
const SUITES_DIR = 'src/library/suites';

const suiteIds = readdirSync(path.join(ROOT, SUITES_DIR), { withFileTypes: true })
    .filter(entry => entry.isDirectory())
    .map(entry => entry.name);
const entryOf = (suiteId: string) => `${SUITES_DIR}/${suiteId}/entry.ts`;

describe('library suite entries', () => {
    it('every suite folder has an entry', () => {
        expect(suiteIds).toEqual(expect.arrayContaining(['grid', 'tui']));
        for (const suiteId of suiteIds) expect(existsSync(path.join(ROOT, entryOf(suiteId)))).toBe(true);
    });

    it('has no barrel files that would pull a suite in sideways', () => {
        const barrels = readdirSync(path.join(ROOT, 'src/library'), { recursive: true, withFileTypes: true })
            .filter(entry => entry.isFile() && /^index\.tsx?$/.test(entry.name));
        expect(barrels).toEqual([]);
    });
});
