import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { listFiles } from '../../mcp/ts-code-map/files.mjs';
import { PLACE_KINDS, PLATFORM_NAME_PLACES } from '../platformNamePlaces.mjs';
import { readText } from './sourceText.mjs';
// dev/dedicatus/checks/platformNames.mjs
// D123：平台自己的目录之外点名平台的地方只减不增。一处是一行；每个文件每个平台的行数登记在
// dev/dedicatus/platformNamePlaces.mjs。超过登记的行数、或者没登记的文件点了名，报 D123；登记的比实际多（拿掉了几处
// 没降数字）也报，`npm run dedicatus -- --prune` 会把数字降下来。
//   node dev/dedicatus/checks/platformNames.mjs            按类别的汇总表
//   node dev/dedicatus/checks/platformNames.mjs --files    汇总表，加每个文件现在的行数（登记表的写法）
//
// 数的是行，比的只是数，所以一个平台的规则仍有六种办法进共用代码而不被发现：
//   1. 登记过的文件里拿掉一行点名的、又放进另一行：数字没变；
//   2. 把名字加在已经点名那个平台的行上：一行只算一次；
//   3. 名字是拼出来的，或者拆在几行里；
//   4. 用了 PLATFORM_NAMES 里没有的写法：`xeapi`（网易的密钥名）、163.com 这样的主机名；
//   5. 文件在不读的目录里（ROOTS 之外：mods/、deploy/、dev/），或者是不读的扩展名（.json、.svg、.mts）；
//   6. 别处新建了一个和平台 id 同名的目录：里面的文件算那个平台自己的。

export const LIST_FILE = 'dev/dedicatus/platformNamePlaces.mjs';

export const PLATFORM_NAMES = {
    netease: /netease|网易/i,
    qq: /qq/i,
    kugou: /kugou|酷狗/i,
    bodian: /bodian|波点/i,
    ytm: /ytm|youtube/i,
    spotify: /spotify/i,
    appleMusic: /applemusic|apple music|苹果音乐/i,
    fnmusic: /fnmusic|飞牛/i,
    lxmusic: /lxmusic|洛雪/i,
};

export const COUNTED_PLATFORMS = Object.keys(PLATFORM_NAMES);
/** 任何一个平台的名字：绝大多数文件一个都不提，先拿它整个文件筛一遍，再逐行逐平台数。 */
const ANY_NAME = new RegExp(Object.values(PLATFORM_NAMES).map(pattern => pattern.source).join('|'), 'i');

// 跑应用的代码所在的目录。测试和开发脚本里是夹具，不数。音源模组（sources/<id>/，目录名就是平台自己的目录）和它们
// 共用的包（packages/）也跑应用。
const ROOTS = /^(src|electron|api|api-ts|worker|sources|packages)\//;
const SOURCE_FILE = /\.(ts|tsx|cjs|mjs|js|css|md)$/;
// 语言文件是写平台文案的地方，文档是讲平台的地方：都可以点名，单独数、不登记。
const LANGUAGE_FILE = /^src\/i18n\/locales\//;
const DOCUMENT = /\.md$/;
// 不读：里面没有我们的平台规则，也不该打开。
const SKIPPED_FILE = /^sources\/ytm\/main\/poToken\.cjs$/;
// 碰巧拼出平台名字的别的东西。
const NOT_A_NAME = /MmLlHhVvCcSsQqTtAaZz|'quanqiu', 'qq'/g;
const COMMENT_LINE = /^\s*(\/\/|\/?\*|\{\/\*)/;

/** 以平台命名的目录是那个平台自己的：sources/qq/、electron/qq/。 */
const isOwnFile = (file, platform) => file.split('/').slice(0, -1).includes(platform);

export const totalOf = count => (count ? count.code + count.note : 0);

/** 一个文件里每个平台被点名的行数（code：代码行，note：注释行）；一个都没提是 null。 */
export function countFile(file, text) {
    if (!ANY_NAME.test(text)) return null;
    const counts = {};
    for (const line of text.split('\n')) {
        if (!ANY_NAME.test(line)) continue;
        const stripped = line.replace(NOT_A_NAME, '');
        for (const platform of COUNTED_PLATFORMS) {
            if (isOwnFile(file, platform) || !PLATFORM_NAMES[platform].test(stripped)) continue;
            const count = counts[platform] ??= { code: 0, note: 0 };
            if (COMMENT_LINE.test(line)) count.note += 1;
            else count.code += 1;
        }
    }
    return Object.keys(counts).length > 0 ? counts : null;
}

/**
 * 数一遍。files 是仓库里的文件清单（默认取 git 认得的文件：跟踪的，加上没被忽略的新文件）。
 * @returns {{ places: Map<string, object>, language: Map<string, object>, documents: Map<string, object> }}
 */
export function countPlatformNames(root, files = listFiles(root), read = file => readText(root, file)) {
    const places = new Map();
    const language = new Map();
    const documents = new Map();
    for (const file of files) {
        if (!ROOTS.test(file) || !SOURCE_FILE.test(file) || SKIPPED_FILE.test(file) || file.includes('/node_modules/')) continue;
        const text = read(file);
        if (text === null) continue;
        const counts = countFile(file, text);
        if (!counts) continue;
        if (LANGUAGE_FILE.test(file)) language.set(file, counts);
        else if (DOCUMENT.test(file)) documents.set(file, counts);
        else places.set(file, counts);
    }
    return { places, language, documents };
}

/** 数出来的和登记的不一样的地方。gained：超过登记的（或没登记）；lowered：登记的比实际多。 */
export function comparePlatformNames(places, registry = PLATFORM_NAME_PLACES) {
    const gained = [];
    const lowered = [];
    for (const file of [...new Set([...places.keys(), ...Object.keys(registry)])].sort()) {
        for (const platform of COUNTED_PLATFORMS) {
            const counted = totalOf(places.get(file)?.[platform]);
            const listed = registry[file]?.n[platform] ?? 0;
            if (counted > listed) gained.push({ file, platform, counted, listed });
            if (counted < listed) lowered.push({ file, platform, counted, listed });
        }
    }
    return { gained, lowered };
}

/**
 * 把登记表的文本改成现在的数字：只降不升，一个平台都不提了的文件整行删掉，没登记的文件不加。
 * 登记表每个文件一行：`    '<路径>': { n: { … }, kind: …`。
 */
export function lowerListText(text, places, registry = PLATFORM_NAME_PLACES) {
    return text.split('\n').flatMap((line) => {
        const entry = /^ {4}'([^']+)': \{ n: \{ [^}]* \}(.*)$/.exec(line);
        const listed = entry && registry[entry[1]]?.n;
        if (!listed) return [line];
        const [, file, rest] = entry;
        const numbers = COUNTED_PLATFORMS.flatMap((platform) => {
            const kept = Math.min(totalOf(places.get(file)?.[platform]), listed[platform] ?? 0);
            return kept > 0 ? [`${platform}: ${kept}`] : [];
        });
        return numbers.length > 0 ? [`    '${file}': { n: { ${numbers.join(', ')} }${rest}`] : [];
    }).join('\n');
}

/**
 * D123。prune 为 true 时先把登记表里偏高的数字降下来（写文件），降下来的就不再报。
 * @param {string} root
 * @param {{ prune?: boolean, registry?: typeof PLATFORM_NAME_PLACES, files?: string[], read?: (file: string) => string | null }} [options]
 */
export function checkPlatformNames(root, { prune = false, registry = PLATFORM_NAME_PLACES, files, read } = {}) {
    const { places } = countPlatformNames(root, files, read);
    const { gained, lowered } = comparePlatformNames(places, registry);
    let stale = lowered;
    if (prune && lowered.length > 0) {
        const listPath = path.join(root, LIST_FILE);
        const before = fs.readFileSync(listPath, 'utf8');
        const after = lowerListText(before, places, registry);
        if (after !== before) {
            fs.writeFileSync(listPath, after);
            console.error(`[Dedicatus] 已把 ${LIST_FILE} 里 ${lowered.length} 个偏高的数字降到现在的行数。`);
            stale = [];
        }
    }
    return [
        ...gained.map(({ file, platform, counted, listed }) => ({
            code: 'D123',
            file,
            message: listed === 0 && !registry[file]
                ? `平台目录之外的这个文件点名了 ${platform}（${counted} 行），它不在 ${LIST_FILE} 里：一个平台的规则留在那个平台的目录里`
                : `点名 ${platform} 的有 ${counted} 行，登记的是 ${listed} 行：一个平台的规则留在那个平台的目录里（${LIST_FILE} 的数字只减不增）`,
            key: `D123:${file}:${platform}`,
        })),
        ...stale.map(({ file, platform, counted, listed }) => ({
            code: 'D123',
            file: LIST_FILE,
            message: `${file} 点名 ${platform} 的只剩 ${counted} 行，登记的还是 ${listed} 行：把数字降下来（npm run dedicatus -- --prune）`,
            key: `D123:${file}:${platform}:stale`,
        })),
    ];
}

/** 汇总表：每个平台的代码行按文件的类别分、注释行单列；语言文件和文档另数。showFiles 时再按登记表的写法列每个文件。 */
function printTable(root, showFiles) {
    const { places, language, documents } = countPlatformNames(root);
    const kinds = [...Object.keys(PLACE_KINDS), 'unlisted'];
    const zeros = () => Object.fromEntries(COUNTED_PLATFORMS.map(platform => [platform, 0]));
    const rows = kinds.map(kind => ({ kind, code: zeros() }));
    const notes = zeros();
    for (const [file, counts] of places) {
        const kind = PLATFORM_NAME_PLACES[file]?.kind ?? 'unlisted';
        for (const platform of COUNTED_PLATFORMS) {
            rows.find(row => row.kind === kind).code[platform] += counts[platform]?.code ?? 0;
            notes[platform] += counts[platform]?.note ?? 0;
        }
    }
    const cells = values => COUNTED_PLATFORMS.map(platform => String(values[platform]).padStart(11)).join('');
    const sum = of => Object.fromEntries(COUNTED_PLATFORMS.map(platform => [platform, of(platform)]));
    console.log(`${'kind'.padEnd(10)}${COUNTED_PLATFORMS.map(platform => platform.padStart(11)).join('')}`);
    for (const row of rows) console.log(`${row.kind.padEnd(10)}${cells(row.code)}`);
    console.log(`${'comment'.padEnd(10)}${cells(notes)}`);
    console.log(`${'TOTAL'.padEnd(10)}${cells(sum(platform => rows.reduce((total, row) => total + row.code[platform], notes[platform])))}`);
    console.log(`${'files'.padEnd(10)}${cells(sum(platform => [...places.values()].filter(counts => counts[platform]).length))}`);
    for (const [name, counted] of [['language', language], ['documents', documents]]) {
        console.log(`${name.padEnd(10)}${cells(sum(platform => [...counted.values()].reduce((total, counts) => total + totalOf(counts[platform]), 0)))}   (not pinned)`);
    }
    if (!showFiles) return;
    for (const [file, counts] of [...places].sort(([a], [b]) => (a < b ? -1 : 1))) {
        const named = COUNTED_PLATFORMS.filter(platform => counts[platform]);
        const numbers = named.map(platform => `${platform}: ${totalOf(counts[platform])}`).join(', ');
        const listed = PLATFORM_NAME_PLACES[file];
        const why = listed?.why ? `, why: '${listed.why.replace(/'/g, "\\'")}'` : '';
        const commentsOnly = named.every(platform => counts[platform].code === 0) ? '   // comments only' : '';
        console.log(`    '${file}': { n: { ${numbers} }, kind: '${listed?.kind ?? '?'}'${why} },${commentsOnly}`);
    }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    printTable(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..'), process.argv.includes('--files'));
}
