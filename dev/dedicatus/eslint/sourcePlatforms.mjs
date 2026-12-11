import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
// dev/dedicatus/eslint/sourcePlatforms.mjs
// 内置平台的 id 和名字，在读 lint 配置时从 sources/*/mod.json 取（D124 用）：加一家平台不用改任何名单。
// id 是模组 id 和它声明的音源 id；名字是 mod.json 里各语言的名字，去掉末尾的通称（“音乐”“Music”……），
// 这样“网易云音乐”也拦得住“网易云”。去掉以后太短（拉丁字母不到 3 个、汉字不到 2 个）的用全名，免得拦住普通的词。
// 受信表（electron/modSystem/builtinSources.cjs）里不随包的行（retired、external）没有目录，只有它们的音源 id 算进来：
// 接管它们的模组仍用这个 id，宿主照样不该点名。

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');

/** 名字末尾的通称：不是哪一家平台自己的词。 */
const GENERIC_TAIL = /\s*(?:音乐|音源|Music Source|Music|Source)$/i;

const escapeRegExp = text => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** 不带 i 标志的“不分大小写”：后面那个“不跟小写字母”的判断要分大小写。 */
const anyCase = text => [...text].map(char => (/[a-z]/i.test(char) ? `[${char.toLowerCase()}${char.toUpperCase()}]` : escapeRegExp(char))).join('');

const distinctivePart = name => {
    const short = name.replace(GENERIC_TAIL, '').trim();
    const longEnough = /^[\x20-\x7e]*$/.test(short) ? short.replace(/[^A-Za-z]/g, '').length >= 3 : short.length >= 2;
    return longEnough ? short : name.trim();
};

/**
 * sources/ 下每个模组的 id、音源 id 和名字。
 * @returns {{ ids: string[], names: string[] }}
 */
export function readSourcePlatforms(root = REPO) {
    const dir = path.join(root, 'sources');
    const ids = new Set();
    const names = new Set();
    for (const entry of fs.existsSync(dir) ? fs.readdirSync(dir, { withFileTypes: true }) : []) {
        const file = path.join(dir, entry.name, 'mod.json');
        if (!entry.isDirectory() || !fs.existsSync(file)) continue;
        const manifest = JSON.parse(fs.readFileSync(file, 'utf8'));
        const namesOf = value => (typeof value === 'string' ? [value] : Object.values(value ?? {}).filter(item => typeof item === 'string'));
        if (typeof manifest.id === 'string') ids.add(manifest.id);
        for (const name of namesOf(manifest.name)) names.add(distinctivePart(name));
        for (const source of Array.isArray(manifest.sources) ? manifest.sources : []) {
            if (typeof source.id === 'string') ids.add(source.id);
            for (const name of namesOf(source.name)) names.add(distinctivePart(name));
        }
    }
    const table = path.join(root, 'electron/modSystem/builtinSources.cjs');
    if (fs.existsSync(table)) {
        const { BUILTIN_SOURCE_TABLE } = createRequire(import.meta.url)(table);
        for (const row of Object.values(BUILTIN_SOURCE_TABLE)) for (const id of row.sources) ids.add(id);
    }
    return { ids: [...ids].sort(), names: [...names].sort() };
}

/**
 * 认出平台 id 或名字的正则源码（给 esquery 的 `/…/` 用，里面不能有 `/`）。id 和名字都不分大小写、前面不挨着字母；
 * 后面不跟小写字母（`netease`、`NETEASE_X`、`neteaseLogin` 都算，`spotifyish` 不算）。汉字的名字出现就算。
 */
export function platformWordPattern({ ids, names }) {
    const latin = [...new Set([...ids, ...names.filter(name => /^[\x20-\x7e]+$/.test(name))].map(word => word.toLowerCase()))]
        .sort((a, b) => b.length - a.length);
    const other = names.filter(name => !/^[\x20-\x7e]+$/.test(name)).sort((a, b) => b.length - a.length);
    const parts = [];
    if (latin.length > 0) parts.push(`(?<![A-Za-z])(?:${latin.map(word => anyCase(word).replace(/ /g, '\\s+')).join('|')})(?![a-z])`);
    if (other.length > 0) parts.push(other.map(word => escapeRegExp(word).replace(/ /g, '\\s*')).join('|'));
    return parts.join('|');
}
