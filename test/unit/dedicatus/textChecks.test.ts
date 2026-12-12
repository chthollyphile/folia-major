import { describe, expect, it } from 'vitest';
import { checkI18nKeys, missingKeysIn, parseLocale } from '../../../dev/dedicatus/checks/i18nKeys.mjs';
import { checkPlatformNames, comparePlatformNames, countFile, countPlatformNames, lowerListText } from '../../../dev/dedicatus/checks/platformNames.mjs';

// test/unit/dedicatus/textChecks.test.ts
// Dedicatus 里按文件文本查的两条：平台目录之外点名平台的行数只减不增（D123），t() 的字面量键都在 zh-CN 里（D448）。
// 文件清单和内容都是这里现写的，不读仓库里的源码。

const reader = (texts: Record<string, string>) => (file: string) => texts[file] ?? null;
const lines = (...parts: string[]) => parts.join('\n');

describe('D123 platform names outside a platform\'s own folder', () => {
    const texts = {
        'src/services/shared.ts': lines(
            "if (provider === 'netease') return legacy;",
            '// QQ and kugou answer differently here',
            'const table = { qq: 1, kugou: 2 };',
            'const plain = 1;',
        ),
        // 平台自己的目录：自己的名字不数，别的平台照数
        'sources/qq/core/qqProvider.ts': lines("const id = 'qq';", '// kugou does the same'),
        'electron/qq/bridge.cjs': "const channel = 'qq-api-request';",
        // 语言文件和文档单独数，不登记
        'src/i18n/locales/en.ts': "export default { netease: 'NetEase' };",
        'sources/qq/README.md': 'QQ and NetEase',
        // 不读的目录和扩展名
        'dev/probe/spotify.ts': "const spotify = 'spotify';",
        'src/assets/spotify.json': '{ "spotify": true }',
        // 碰巧拼出名字的别的东西
        'src/utils/pathData.ts': "const commands = 'MmLlHhVvCcSsQqTtAaZz';",
    };
    const files = Object.keys(texts);
    const read = reader(texts);

    it('counts lines of code and comment lines per platform', () => {
        expect(countFile('src/services/shared.ts', texts['src/services/shared.ts'])).toEqual({
            netease: { code: 1, note: 0 },
            qq: { code: 1, note: 1 },
            kugou: { code: 1, note: 1 },
        });
        const { places, language, documents } = countPlatformNames('', files, read);
        expect([...places.keys()].sort()).toEqual(['sources/qq/core/qqProvider.ts', 'src/services/shared.ts']);
        expect(places.get('sources/qq/core/qqProvider.ts')).toEqual({ kugou: { code: 0, note: 1 } });
        expect([...language.keys()]).toEqual(['src/i18n/locales/en.ts']);
        expect([...documents.keys()]).toEqual(['sources/qq/README.md']);
    });

    it('passes when every file holds exactly what the list says', () => {
        const registry = {
            'src/services/shared.ts': { n: { netease: 1, qq: 2, kugou: 2 }, kind: 'question' as const },
            'sources/qq/core/qqProvider.ts': { n: { kugou: 1 }, kind: 'doc' as const },
        };
        expect(checkPlatformNames('', { files, read, registry })).toEqual([]);
    });

    it('reports a file over its count, a file that is not listed, and a count that should be lowered', () => {
        const registry = {
            'src/services/shared.ts': { n: { netease: 1, qq: 1, kugou: 3 }, kind: 'question' as const },
            'src/services/gone.ts': { n: { spotify: 2 }, kind: 'doc' as const },
        };
        const findings = checkPlatformNames('', { files, read, registry });
        expect(findings.map(finding => [finding.key, finding.file])).toEqual([
            ['D123:sources/qq/core/qqProvider.ts:kugou', 'sources/qq/core/qqProvider.ts'],
            ['D123:src/services/shared.ts:qq', 'src/services/shared.ts'],
            ['D123:src/services/gone.ts:spotify:stale', 'dev/dedicatus/platformNamePlaces.mjs'],
            ['D123:src/services/shared.ts:kugou:stale', 'dev/dedicatus/platformNamePlaces.mjs'],
        ]);
    });

    it('lowers the list to today\'s counts, never raising a number and never adding a file', () => {
        const registry = {
            'src/services/shared.ts': { n: { netease: 1, qq: 1, kugou: 3 }, kind: 'question' as const },
            'src/services/gone.ts': { n: { spotify: 2 }, kind: 'doc' as const },
        };
        const list = lines(
            'export const PLATFORM_NAME_PLACES = {',
            "    'src/services/shared.ts': { n: { netease: 1, qq: 1, kugou: 3 }, kind: 'question', why: 'kept' },",
            "    'src/services/gone.ts': { n: { spotify: 2 }, kind: 'doc' },",
            '};',
        );
        const { places } = countPlatformNames('', files, read);
        expect(lowerListText(list, places, registry)).toBe(lines(
            'export const PLATFORM_NAME_PLACES = {',
            "    'src/services/shared.ts': { n: { netease: 1, qq: 1, kugou: 2 }, kind: 'question', why: 'kept' },",
            '};',
        ));
        // 超过登记的那个（qq）没被抬上去，它还是要报
        expect(comparePlatformNames(places, { 'src/services/shared.ts': { n: { netease: 1, qq: 1, kugou: 2 }, kind: 'question' as const } }).gained)
            .toEqual([
                { file: 'sources/qq/core/qqProvider.ts', platform: 'kugou', counted: 1, listed: 0 },
                { file: 'src/services/shared.ts', platform: 'qq', counted: 2, listed: 1 },
            ]);
    });
});

describe('D448 literal t() keys', () => {
    const LOCALE = lines(
        '',
        'export default {',
        '  "ui": {',
        '    "play": "播放",',
        '    "songs_one": "{{count}} 首",',
        '    "songs_other": "{{count}} 首",',
        '  },',
        '  "status": { "ready": "好了" },',
        '} as const;',
        '',
    );

    it('reads the locale file, plain JSON with trailing commas or an object literal', () => {
        expect(parseLocale(LOCALE)).toEqual({ ui: { play: '播放', songs_one: '{{count}} 首', songs_other: '{{count}} 首' }, status: { ready: '好了' } });
        expect(parseLocale("export default {\n  ui: { play: '播放' }, // 注释\n};\n")).toEqual({ ui: { play: '播放' } });
        expect(parseLocale('export default nothing;')).toBeNull();
    });

    it('finds the literal keys that have no text, with their lines', () => {
        const locale = parseLocale(LOCALE);
        const source = lines(
            "const a = t('ui.play');",
            "const b = t('ui.songs', { count });",
            "const c = t('ui.missing');",
            "const d = t('ui.later', { defaultValue: 'Later' });",
            "const e = t('status.ready.deeper', {",
            '    count,',
            '});',
            // 不查：运行时拼出来的键、不带点的字面量、别的函数
            'const f = t(`ui.${name}`);',
            "const g = t('ui.' + name);",
            "const h = t('plain');",
            "const i = format('ui.absent');",
        );
        expect(missingKeysIn(source, locale)).toEqual([
            { key: 'ui.missing', line: 3 },
            { key: 'status.ready.deeper', line: 5 },
        ]);
    });

    it('checks the source files under src and leaves the locale files out', () => {
        const texts = {
            'src/i18n/locales/zh-CN.ts': LOCALE,
            'src/i18n/locales/en.ts': "export default { ui: { play: t('ui.notChecked') } };",
            'src/components/Player.tsx': "export const label = () => t('ui.play') + t('ui.gone');",
            'electron/main.cjs': "const label = t('ui.alsoNotChecked');",
        };
        const findings = checkI18nKeys('', { files: Object.keys(texts), read: reader(texts) });
        expect(findings.map(({ key, file, line }) => ({ key, file, line }))).toEqual([
            { key: 'D448:src/components/Player.tsx:ui.gone', file: 'src/components/Player.tsx', line: 1 },
        ]);
    });

    it('says so when the locale cannot be read as an object, instead of passing', () => {
        const texts = { 'src/i18n/locales/zh-CN.ts': 'export default buildLocale();', 'src/a.ts': "t('ui.play');" };
        expect(checkI18nKeys('', { files: Object.keys(texts), read: reader(texts) }).map(finding => finding.key)).toEqual(['D448:locale-unreadable']);
    });
});
