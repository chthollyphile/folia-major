import vm from 'node:vm';
import { listFiles } from '../../mcp/ts-code-map/files.mjs';
import { readText } from './sourceText.mjs';
// dev/dedicatus/checks/i18nKeys.mjs
// D448：src/ 里交给 t() 的每个字面量键，在 zh-CN（打进包里的兜底语言）里都有文案。没有的键会原样出现在界面、
// 系统媒体面板或提示里（"ui.unknownArtist"）。运行时拼出来的键（拼接、模板串）和自己给了 defaultValue 的调用不查。

export const LOCALE_FILE = 'src/i18n/locales/zh-CN.ts';
const LOCALES_DIR = 'src/i18n/locales/';
const SOURCE = /^src\/.*\.tsx?$/;
// t('a.b') 或 t('a.b', …)：第一个参数整个是一个字面量，至少带一个点。
const LITERAL_CALL = /\bt\(\s*'([a-zA-Z][\w-]*(?:\.[\w-]+)+)'\s*([,)])/g;

/**
 * 语言文件是 `export default { … } as const;`，里面是一个只有字符串的对象字面量：取出那个对象。读不出来返回 null。
 * 先按 JSON 读（去掉行尾多出来的逗号；字符串里不会有换行，所以“逗号、换行、收尾括号”只会是多余的逗号）；
 * 写法不是 JSON（单引号、不带引号的键、注释）时放进空的沙箱里当表达式求值。
 */
export function parseLocale(text) {
    const start = text.indexOf('{');
    const end = text.lastIndexOf('}');
    if (start < 0 || end < start) return null;
    const body = text.slice(start, end + 1);
    try {
        return JSON.parse(body.replace(/,(\s*\n\s*[}\]])/g, '$1'));
    } catch {
        try {
            const value = vm.runInNewContext(`(${body})`, Object.create(null), { timeout: 2000 });
            return value !== null && typeof value === 'object' ? value : null;
        } catch {
            return null;
        }
    }
}

const lookup = (locale, key) => key.split('.').reduce(
    (node, part) => (node !== null && typeof node === 'object' ? node[part] : undefined),
    locale,
);
// 复数的键存成 key_one / key_other。
const hasText = (locale, key) => lookup(locale, key) !== undefined || lookup(locale, `${key}_other`) !== undefined;

/** 一个文件里语言表没有的字面量键，带行号。 */
export function missingKeysIn(text, locale) {
    if (!text.includes('t(')) return [];
    const missing = [];
    for (const match of text.matchAll(LITERAL_CALL)) {
        const key = match[1];
        if (match[2] === ',' && /^[^)]*defaultValue/.test(text.slice(match.index + match[0].length))) continue;
        if (!hasText(locale, key)) missing.push({ key, line: text.slice(0, match.index).split('\n').length });
    }
    return missing;
}

/** @param {{ files?: string[], read?: (file: string) => string | null }} [options] */
export function checkI18nKeys(root, { files = listFiles(root), read = file => readText(root, file) } = {}) {
    const localeText = read(LOCALE_FILE);
    if (localeText === null) return [];
    const locale = parseLocale(localeText);
    if (!locale) {
        return [{ code: 'D448', file: LOCALE_FILE, message: '读不出这份语言表（要是 `export default { … }`，里面一个对象字面量）：t() 的键这次没法核对', key: 'D448:locale-unreadable' }];
    }
    /** @type {{ code: string, file: string, line?: number, message: string, key: string }[]} */
    const findings = [];
    for (const file of files) {
        if (!SOURCE.test(file) || file.startsWith(LOCALES_DIR)) continue;
        const text = read(file);
        if (text === null) continue;
        for (const { key, line } of missingKeysIn(text, locale)) {
            findings.push({ code: 'D448', file, line, message: `t('${key}') 的键不在 zh-CN 里：每个语言文件一起加上，或者改成已有的键`, key: `D448:${file}:${key}` });
        }
    }
    return findings;
}
