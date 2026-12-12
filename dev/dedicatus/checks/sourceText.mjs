import fs from 'node:fs';
import path from 'node:path';
// dev/dedicatus/checks/sourceText.mjs
// 读工作区里的文件文本。几项检查（D123、D448、D114、点名文件的 import 规矩）各自要读一大片 src，命令行入口给它们
// 同一个带缓存的读取函数，一个文件只读一次；单测里各项检查默认直接读盘。

/** 读一个文件（仓库相对路径）；读不到是 null。 */
export const readText = (root, file) => {
    try {
        return fs.readFileSync(path.join(root, file), 'utf8');
    } catch {
        return null;
    }
};

/** 同一个目录下带缓存的读取函数：一次命令行运行里用，不管文件中途有没有变。 */
export function cachedReader(root) {
    const cache = new Map();
    return (file) => {
        if (!cache.has(file)) cache.set(file, readText(root, file));
        return cache.get(file);
    };
}
