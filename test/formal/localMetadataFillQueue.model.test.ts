import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { explore } from './explorer';
import { fillQueueModel, PLAIN } from './localMetadataFillQueueModel';

// test/formal/localMetadataFillQueue.model.test.ts
// 本地歌元数据后台补缺的队列（src/services/localMetadataFillQueue.ts）的模型，不插队的那一遍。模型本身和要保证的性质在
// localMetadataFillQueueModel.ts；插队的那一遍在 localMetadataFillQueuePriority.model.test.ts，两个文件由 vitest 并行跑。

describe('formal: local metadata fill queue', () => {
    beforeAll(() => {
        vi.spyOn(console, 'warn').mockImplementation(() => {});
    });
    afterAll(() => {
        vi.restoreAllMocks();
    });

    // 耗时见 dev/dedicatus/formalModels.mjs；CI 上留足余量。
    it('runs each song once at a time, stops on cancel or disable, retries failures a bounded number of times, pauses on a run of failures, and settles', async () => {
        const result = await explore(fillQueueModel(PLAIN));
        console.info(`[formal] ${result.states} states, ${result.transitions} transitions`);
        expect(result.exhausted).toBe(true);
    }, 1_200_000);
});
