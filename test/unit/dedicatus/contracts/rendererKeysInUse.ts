import { readdirSync } from 'node:fs';
import path from 'node:path';
import { scanStorageKeys, storageKeysInFiles } from '../../../../dev/dedicatus/storageKeys/scanStorageKeys.mjs';

// test/unit/dedicatus/contracts/rendererKeysInUse.ts
// 渲染进程正在用的存储键，供 D507 和全部设置的覆盖率测试共用：D507 的全仓扫描，加上各 store 文件自己的扫描。
// 后者看得见只在 store 里经 helper 拼出来的键（library_wall_*、reduce_motion_* 等，D501 的快照也管它们）。

const STORE_COMPANION_FILES = [
    // The stores read their persisted visualizer values through this file; several keys are written in it.
    'src/stores/visualizerSettingsPersistence.ts',
    // The equalizer's own key is read and written here, through helpers the store calls.
    'src/utils/audioEqualizer.ts',
];

const walk = (dir: string): string[] => readdirSync(dir, { withFileTypes: true })
    .flatMap(entry => (entry.isDirectory() ? walk(path.join(dir, entry.name)) : [path.join(dir, entry.name)]));

/** Every use*Store.ts under src, and the two files the stores write settings through. */
export const storeFilesOf = (root: string): string[] => [
    ...walk(path.join(root, 'src'))
        .filter(file => /use[A-Za-z]+Store\.ts$/.test(file))
        .map(file => path.relative(root, file).replace(/\\/g, '/')),
    ...STORE_COMPANION_FILES,
];

/** The keys the stores read or write, by the shared scanner. */
export const storeKeysOf = (root: string): Set<string> => {
    const keys = new Set<string>();
    for (const found of storageKeysInFiles(root, storeFilesOf(root)).values()) {
        for (const key of found) keys.add(key);
    }
    return keys;
};

/** Every renderer key in use: the D507 scan's `web:` keys and the stores' own scan, without the prefix. */
export const rendererKeysInUse = (root: string): Set<string> => {
    const keys = storeKeysOf(root);
    for (const key of scanStorageKeys(root)) {
        if (key.startsWith('web:')) keys.add(key.slice('web:'.length));
    }
    return keys;
};
