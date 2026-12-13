import { describe, expect, it } from 'vitest';
import { FULL_RUN_FILES, selectChangedModels } from '../../../dev/formal/selectChangedModels.mjs';

// test/unit/formal/selectChangedModels.test.ts
// `npm run test:formal:changed` 怎么挑模型：沿模块图（只算值导入）找到改动的文件、登记表补上图里看不到的依赖、共用部分改了全跑。

const LYRIC = 'test/formal/lyricPrematch.model.test.ts';
const STATUS = 'test/formal/statusMessageStore.model.test.ts';
const NOTICE = 'test/formal/externalSourcesNotice.model.test.ts';
const HANDOFF = 'test/formal/windowPlaybackHandoff.model.test.ts';
const MODELS = [NOTICE, LYRIC, STATUS, HANDOFF];

const REGISTRY = [
    { module: 'src/services/lyricPrematch.ts', model: LYRIC },
    { module: 'src/stores/useStatusMessageStore.ts', model: STATUS },
    { module: 'src/components/external-sources/externalSourcesNotice.ts', model: NOTICE },
    // 模型经 createRequire 载入，模块图里没有这条边。
    { module: 'electron/windowPlaybackHandoff.cjs', model: HANDOFF },
];

const FORWARD = new Map<string, Set<string>>([
    [LYRIC, new Set(['test/formal/explorer.ts', 'src/services/lyricPrematch.ts', 'src/types/index.ts'])],
    ['src/services/lyricPrematch.ts', new Set(['src/services/localLyricsMatch.ts'])],
    ['src/services/localLyricsMatch.ts', new Set(['src/utils/lyrics/normalize.ts'])],
    [STATUS, new Set(['test/formal/explorer.ts', 'src/stores/useStatusMessageStore.ts'])],
    // 这个模型 vi.mock 掉了状态卡 store，导入仍在图里，但模型并不依赖它的实现。
    [NOTICE, new Set(['test/formal/explorer.ts', 'src/components/external-sources/externalSourcesNotice.ts', 'src/stores/useStatusMessageStore.ts'])],
    [HANDOFF, new Set(['test/formal/explorer.ts'])],
]);
const TYPE_ONLY = new Set([`${LYRIC}\0src/types/index.ts`]);

const select = (changed: string[]) => selectChangedModels({
    changed,
    models: MODELS,
    registry: REGISTRY,
    forward: FORWARD,
    isTypeOnly: (from: string, to: string) => TYPE_ONLY.has(`${from}\0${to}`),
});
const picked = (changed: string[]) => select(changed).selected.map(entry => entry.model);

describe('selectChangedModels', () => {
    it('改动的文件经导入链被模型用到就选中，原因写出整条链', () => {
        const result = select(['src/services/localLyricsMatch.ts']);
        expect(result.all).toBeNull();
        expect(result.selected).toEqual([{
            model: LYRIC,
            reasons: [`导入了改动的文件：${LYRIC} → src/services/lyricPrematch.ts → src/services/localLyricsMatch.ts`],
        }]);
        expect(picked(['src/utils/lyrics/normalize.ts'])).toEqual([LYRIC]);
    });

    it('登记的模块改了，对应模型按登记表选中；同时导入它的别的模型也选中', () => {
        const result = select(['src/stores/useStatusMessageStore.ts']);
        expect(result.selected.map(entry => entry.model)).toEqual([NOTICE, STATUS]);
        expect(result.selected[1].reasons).toEqual(['登记的模块 src/stores/useStatusMessageStore.ts 改了']);
    });

    it('模块图看不到的依赖由登记表补上', () => {
        expect(select(['electron/windowPlaybackHandoff.cjs']).selected).toEqual([
            { model: HANDOFF, reasons: ['登记的模块 electron/windowPlaybackHandoff.cjs 改了'] },
        ]);
    });

    it('模型文件本身改了只选它', () => {
        expect(select([STATUS]).selected).toEqual([{ model: STATUS, reasons: ['模型本身改了'] }]);
    });

    it('只经 import type 连着的文件不算', () => {
        expect(picked(['src/types/index.ts'])).toEqual([]);
    });

    it('和任何模型都无关的改动一个都不选，也不全跑', () => {
        for (const changed of [['src/i18n/locales/en.json'], ['src/index.css'], []]) {
            expect(select(changed)).toEqual({ all: null, selected: [] });
        }
    });

    it('test/formal 下的共用文件改了全跑', () => {
        expect(select(['test/formal/explorer.ts']).all).toContain('test/formal/explorer.ts');
        expect(select(['test/formal/localMetadataFillQueueModel.ts']).all).not.toBeNull();
    });

    it('vitest 配置、setupFiles、package.json、package-lock.json 改了全跑', () => {
        for (const file of FULL_RUN_FILES) {
            expect(select(['src/index.css', file]).all).toContain(file);
        }
        expect(FULL_RUN_FILES).toEqual(expect.arrayContaining(['vitest.config.ts', 'package.json', 'package-lock.json']));
    });

    it('多个文件改动时原因逐条列出，模型按给定顺序', () => {
        const result = select(['src/services/lyricPrematch.ts', 'src/services/localLyricsMatch.ts', 'src/stores/useStatusMessageStore.ts']);
        expect(result.selected.map(entry => entry.model)).toEqual([NOTICE, LYRIC, STATUS]);
        expect(result.selected[1].reasons).toEqual([
            '登记的模块 src/services/lyricPrematch.ts 改了',
            `导入了改动的文件：${LYRIC} → src/services/lyricPrematch.ts → src/services/localLyricsMatch.ts`,
        ]);
    });
});
