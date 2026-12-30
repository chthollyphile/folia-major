import path from 'path';
import { fileURLToPath } from 'url';
import { normalizePath } from 'vite';
import { BaseSequencer, type TestSpecification } from 'vitest/node';
import { shardTests, testOrder } from './dev/testing/testOrder.ts';
import { defineConfig } from 'vitest/config';
import { commandPinyinPlugin } from './dev/pinyin/commandPinyinPlugin.mjs';
import { traditionalLocalePlugin, VIRTUAL_MODULE_ID as traditionalLocaleId } from './dev/i18n/traditionalLocalePlugin.mjs';
import { webSourcePlugin } from './dev/sources/webSourcePlugin.mjs';
import { icuFoliaDataPlugin } from './dev/icuFolia/icuFoliaDataPlugin.mjs';
import { lyricFallbackPlatformsPlugin } from './dev/build/lyricFallbackPlatforms.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

class FormalSequencer extends BaseSequencer {
    override shard(files: TestSpecification[]) {
        const { root, shard } = this.ctx.config;
        return Promise.resolve(shard ? shardTests(root, files, shard.index, shard.count) : files);
    }

    override async sort(files: TestSpecification[]) {
        // 冷启动没有耗时记录，默认按文件大小会把只有几行的队列模型留到最后。
        const sorted = await super.sort(files);
        const rank = (file: TestSpecification) => testOrder(this.ctx.config.root, file.moduleId).rank;
        return sorted.sort((a, b) => rank(a) - rank(b));
    }
}

// 五份语言表只有数据。Vitest 会把源码映射嵌入每个隔离进程读的模块，合计比表本身大两倍。
// 保留原模块、mock 和失效机制，只在普通测试中略去这些表的映射。
const localeModules = new Set([
    ...['en', 'in', 'vi', 'zh-CN'].map(name => normalizePath(path.resolve(__dirname, 'src/i18n/locales', `${name}.ts`))),
    `\0${traditionalLocaleId}`,
]);
let keepLocaleMaps = true;

export default defineConfig({
    // 命令面板的检索索引在单测里也要读到构建期生成的拼音字典。
    // 繁中 locale 由 zh-CN 在构建期转换生成，同样只以虚拟模块存在。
    // icu-folia 的 jieba 词典和 HMM 表同样以虚拟模块提供，单测走的是和正式构建同一条加载路径。
    // 匿名歌词保底的平台清单（virtual:folia-lyric-fallback-platforms）在单测里带全部平台。
    plugins: [
        commandPinyinPlugin(), traditionalLocalePlugin(), webSourcePlugin(), icuFoliaDataPlugin(), lyricFallbackPlatformsPlugin(),
        {
            name: 'test-locale-data',
            enforce: 'post',
            configureVitest({ vitest }) {
                const { coverage, inspect, inspectBrk, watch, experimental } = vitest.config;
                keepLocaleMaps = Boolean(coverage.enabled || process.env.NODE_V8_COVERAGE || watch
                    || inspect || inspectBrk || process.execArgv.some(arg => arg.startsWith('--inspect'))
                    || process.env.NODE_OPTIONS?.includes('--inspect') || experimental.fsModuleCache);
            },
            transform(code, id) {
                if (keepLocaleMaps || !localeModules.has(id)) return;
                // 代码字节完全相同时 Vite 忽略 transform 返回的 map（繁中虚拟模块就是原生 JS）。
                return { code: `${code}\n`, map: { mappings: '' } };
            },
        },
        {
            name: 'formal-test-order',
            configureVitest({ vitest }) {
                // 等 Vitest 解析完随机顺序等选项，只替换默认排序器。
                const { sequence } = vitest.config;
                if (sequence.sequencer === BaseSequencer) sequence.sequencer = FormalSequencer;
            },
        },
    ],
    // 单测默认按官方构建跑（vite.config 构建期注入的值）；非官方分支由各自的用例显式传入构建环境。
    define: {
        __BUILD_KIND__: JSON.stringify('official'),
        __BUILD_HOST__: JSON.stringify(''),
    },
    resolve: {
        alias: {
            '@': path.resolve(__dirname, './src'),
            // 音源模组共用的纯函数（packages/folium-source-kit），宿主和 sources/ 都从包的入口取。
            '@folia/folium-source-kit': path.resolve(__dirname, './packages/folium-source-kit/src/index.ts'),
            // 宿主的匿名歌词保底（packages/lyric-fallback），只有 src/services/lyricFallback/ 取（D133）。
            '@folia/lyric-fallback': path.resolve(__dirname, './packages/lyric-fallback/src/index.ts'),
        }
    },
    test: {
        environment: 'node',
        // 第二消费者始终参与单测；test.env 与 vi.stubEnv 使用同一入口，可覆写验证关闭/生产边界。
        // 初始选择钉在 grid：现有用例都假设没选过 suite 的人看到网格（开发阶段的初始选择是 bravais）。
        env: {
            VITE_LIBRARY_TUI: 'true',
            VITE_LIBRARY_INITIAL_SUITE: 'grid',
            // 编译缓存会影响 V8 的逐函数覆盖率，采集覆盖率时保留 Node 默认行为。
            ...(!process.env.NODE_V8_COVERAGE && !process.argv.some(arg => arg.startsWith('--coverage')) && {
                NODE_COMPILE_CACHE: process.env.NODE_COMPILE_CACHE ?? path.join(__dirname, 'node_modules/.cache/vitest-node'),
            }),
        },
        // test/formal 是有界穷举模型（状态机、调度、异步交错），见 AGENTS.md 的“形式化检查”。
        include: ['test/unit/**/*.test.ts', 'test/formal/**/*.model.test.ts', 'packages/*/test/**/*.test.mjs'],
        // Node 25 起自带的 localStorage 占位会盖住 jsdom 的那份：jsdom 用例在这里统一补内存实现，node 用例删掉占位。
        // 仓库里的音源模组（sources/<id>/）在每个测试文件开始前经适配层注册；还没有音源时它什么都不做（helpers/builtinSources.ts）。
        setupFiles: ['test/unit/compileCache.ts', 'test/unit/jsdomLocalStorage.ts', 'test/unit/helpers/builtinSources.ts']
    }
});
