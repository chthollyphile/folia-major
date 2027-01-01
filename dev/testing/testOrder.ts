import path from 'node:path';
// CI 的各台机器独立发现测试文件。只用相对路径分片，不能依赖各自的耗时缓存或发现顺序。

const heavyModels = [
    'localMetadataFillQueuePriority',
    'localMetadataFillQueue',
    'statusMessageStore',
    'localLyricSearchStop',
    'localMetadataCoverLane',
    'localMetadataFillWrites',
    'externalSourcesNotice',
    'lyricFallbackGate',
    'tunePet',
].map(name => `test/formal/${name}.model.test.ts`);

export function testOrder(root: string, file: string) {
    const relative = path.relative(root, file).split(path.sep).join('/');
    const priority = heavyModels.indexOf(relative);
    return { relative, rank: priority < 0 ? heavyModels.length : priority };
}

/** 长模型先逐一分到不同的 runner，剩余文件按路径轮流分配。 */
export function shardTests<T extends { moduleId: string }>(root: string, tests: T[], index: number, count: number): T[] {
    return tests.map(test => ({ test, ...testOrder(root, test.moduleId) }))
        .sort((a, b) => a.rank - b.rank || (a.relative < b.relative ? -1 : a.relative > b.relative ? 1 : 0))
        .filter((_, position) => position % count === index - 1)
        .map(entry => entry.test);
}
