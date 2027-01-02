import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { explore } from './explorer';
import { fillQueueModel, WITH_PRIORITY } from './localMetadataFillQueueModel';

// test/formal/localMetadataFillQueuePriority.model.test.ts
// 本地歌元数据后台补缺的队列（src/services/localMetadataFillQueue.ts）的模型，插队的那一遍。模型本身和要保证的性质在
// localMetadataFillQueueModel.ts；不插队的那一遍在 localMetadataFillQueue.model.test.ts，两个文件由 vitest 并行跑。

describe('formal: local metadata fill queue, songs put at the front', () => {
    beforeAll(() => {
        vi.spyOn(console, 'warn').mockImplementation(() => {});
    });
    afterAll(() => {
        vi.restoreAllMocks();
    });

    // 耗时见 dev/dedicatus/formalModels.mjs；CI 上留足余量。
    it('puts prioritized songs first without starving them, and keeps the rest of the rules', async () => {
        const result = await explore(fillQueueModel(WITH_PRIORITY));
        console.info(`[formal] ${result.states} states, ${result.transitions} transitions`);
        expect(result.exhausted).toBe(true);
        // 动作重放优化前已穷尽的规模。缺少分支也可能提前穷尽。
        expect(result.states).toBeGreaterThanOrEqual(156_304);
        expect(result.transitions).toBeGreaterThanOrEqual(2_030_786);
    }, 1_200_000);
});
