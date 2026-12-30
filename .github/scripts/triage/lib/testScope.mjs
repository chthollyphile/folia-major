// Bot 只看文件名预判范围，具体的依赖分析留给只读 pull_request 任务。
export const isTestFile = file => /^(?:test\/unit\/.+\.test\.ts|test\/formal\/.+\.model\.test\.ts|packages\/[^/]+\/test\/.+\.test\.mjs)$/.test(file);

export const isGuide = file => /^(?:README|CONTRIBUTING)(?:\.en)?\.md$/.test(file);

/** 只对能从静态导入图追到的改动缩小范围。删除和改名会让旧的入边消失。 */
export function testScope(files) {
    if (!files.length) return 'full';
    for (const { filename, status } of files) {
        if (status === 'removed' || status === 'renamed') return 'full';
        if (isGuide(filename) || isTestFile(filename)) continue;
        if (filename === 'src/App.tsx' || !/^src\/.+\.tsx?$/.test(filename) || filename.endsWith('.d.ts')) return 'full';
    }
    return files.every(file => isGuide(file.filename)) ? 'guides' : 'related';
}
