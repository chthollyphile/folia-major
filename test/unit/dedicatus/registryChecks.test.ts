import { describe, expect, it } from 'vitest';
import { edgeKey } from '../../../dev/mcp/ts-code-map/graph/modules.mjs';
import { checkBoundaries } from '../../../dev/dedicatus/checks/boundaries.mjs';
import { checkClosures, runtimeClosure } from '../../../dev/dedicatus/checks/closures.mjs';
import { checkImportPins } from '../../../dev/dedicatus/checks/importPins.mjs';
import { checkStoreCoupling, storesBehindTunings } from '../../../dev/dedicatus/checks/storeCoupling.mjs';
import { checkSuiteEntries, isLazyStageValue, stageValues } from '../../../dev/dedicatus/checks/suiteEntries.mjs';
import { IMPORT_PINS } from '../../../dev/dedicatus/importPins.mjs';

// test/unit/dedicatus/registryChecks.test.ts
// Dedicatus 里从架构单测搬过来的检查，每条都故意违反一次、再给一个不该报的写法：
// 边界规则新加的几条（D113 歌词解析、D115 失败分类、D110 的平台登记表和 import type、D105 / D2xx 连 import type），
// 入口闭包（D114）、点名文件的 import 规矩（D201 的包、D208–D211）、suite 入口（D309）、store 之间的依赖（D313）。
// 图和文件内容都是这里现写的，不读仓库里的源码。

type EdgeKind = 'type' | 'dynamic' | 'glob';
type Edge = [from: string, to: string, kind?: EdgeKind];

/** 一张现写的模块图：只有这些边和这些文件。uiSeeds 是值导入了 react 的文件。 */
const graphOf = (edges: Edge[], { files = [], uiSeeds = [] }: { files?: string[]; uiSeeds?: string[] } = {}) => {
    const forward = new Map<string, Set<string>>();
    const reverse = new Map<string, Set<string>>();
    const typeOnly = new Set<string>();
    const dynamic = new Set<string>();
    const globEdges = new Set<string>();
    const all = new Set(files);
    for (const [from, to, kind] of edges) {
        all.add(from).add(to);
        if (!forward.has(from)) forward.set(from, new Set());
        forward.get(from)?.add(to);
        if (!reverse.has(to)) reverse.set(to, new Set());
        reverse.get(to)?.add(from);
        if (kind === 'type') typeOnly.add(edgeKey(from, to));
        if (kind === 'dynamic') dynamic.add(edgeKey(from, to));
        if (kind === 'glob') globEdges.add(edgeKey(from, to));
    }
    const sorted = [...all].sort();
    return { files: sorted, fileSet: new Set(sorted), forward, reverse, typeOnly, dynamic, globEdges, uiSeeds: new Set(uiSeeds), unresolved: 0 };
};

/** 现写的文件内容；没写的文件读出来是空的。 */
const reader = (texts: Record<string, string>) => (file: string) => texts[file] ?? '';
const keysOf = (findings: { key: string }[]) => findings.map(finding => finding.key).sort();

describe('boundary rules moved from the architecture tests', () => {
    const OMNI = 'src/services/onlineMusic/omni.ts';
    const FAILURE = 'src/services/onlineMusic/failure';

    it('D113: nothing in src imports the legacy lyric parser wrappers, and the match orchestration does not import omni', () => {
        const findings = checkBoundaries(graphOf([
            ['src/components/LyricBox.tsx', 'src/utils/lrcParser.ts'],
            ['src/services/prefetchService.ts', 'src/utils/yrcParser.ts', 'type'],
            ['src/utils/lyrics/lyricMatchSources.ts', OMNI],
            // 不报：两个包装互相引用、解析经 parserCore、别的歌词文件用 omni、src 以外的脚本
            ['src/utils/yrcParser.ts', 'src/utils/lrcParser.ts'],
            ['src/utils/lrcParser.ts', 'src/utils/lyrics/parserCore.ts'],
            ['src/utils/lyrics/lyricSources.ts', OMNI],
            ['dev/probe/lyrics.ts', 'src/utils/lrcParser.ts'],
        ]));
        expect(keysOf(findings)).toEqual([
            'D113:src/components/LyricBox.tsx->src/utils/lrcParser.ts',
            'D113:src/services/prefetchService.ts->src/utils/yrcParser.ts',
            `D113:src/utils/lyrics/lyricMatchSources.ts->${OMNI}`,
        ]);
    });

    it('D115: the failure folder imports no other service and no platform, by value or by type', () => {
        const findings = checkBoundaries(graphOf([
            [`${FAILURE}/onlineFailureCase.ts`, 'src/services/db.ts'],
            [`${FAILURE}/onlineFailureCase.ts`, 'src/services/onlineMusic/account/accountRead.ts'],
            [`${FAILURE}/onlineFailureTexts.ts`, 'sources/qq/core/qqErrors.ts', 'type'],
            // 不报：onlineMusic 根上的共用文件、目录内部、契约和工具
            [`${FAILURE}/onlineFailureTexts.ts`, OMNI],
            [`${FAILURE}/onlineFailureTexts.ts`, `${FAILURE}/onlineFailureCase.ts`],
            [`${FAILURE}/onlineFailureCase.ts`, 'src/types/onlineMusic.ts'],
            [`${FAILURE}/onlineFailureCase.ts`, 'src/utils/errorText.ts'],
        ]));
        expect(keysOf(findings)).toEqual([
            `D115:${FAILURE}/onlineFailureCase.ts->src/services/db.ts`,
            `D115:${FAILURE}/onlineFailureCase.ts->src/services/onlineMusic/account/accountRead.ts`,
            `D115:${FAILURE}/onlineFailureTexts.ts->sources/qq/core/qqErrors.ts`,
        ]);
    });

    it('D110: the UI and state layers do not import the provider registry, nor a platform even as a type', () => {
        const findings = checkBoundaries(graphOf([
            ['src/hooks/usePlatforms.ts', 'src/services/onlineMusic/providerRegistry.ts'],
            ['src/components/SongRow.tsx', 'sources/qq/core/qqTypes.ts', 'type'],
            // 不报：service 用登记表，界面用 omni
            ['src/services/onlinePlayback.ts', 'src/services/onlineMusic/providerRegistry.ts'],
            ['src/components/SongRow.tsx', OMNI],
        ]));
        expect(keysOf(findings)).toEqual([
            'D110:src/components/SongRow.tsx->sources/qq/core/qqTypes.ts',
            'D110:src/hooks/usePlatforms.ts->src/services/onlineMusic/providerRegistry.ts',
        ]);
    });

    it('D105, D201, D207: a type import binds the layers as well', () => {
        const SUITE_VIEW = 'src/library/suites/grid/GridView.tsx';
        const findings = checkBoundaries(graphOf([
            ['src/components/wall/wallCamera.ts', 'src/library/core/collection/collection.contract.ts', 'type'],
            ['src/library/core/home/homeSources.ts', SUITE_VIEW, 'type'],
            ['src/components/app/Home.tsx', SUITE_VIEW, 'type'],
            // 不报：registry 引用 suite，wall 引用契约层
            ['src/library/registry.ts', SUITE_VIEW, 'type'],
            ['src/components/wall/wallCamera.ts', 'src/types/wall.ts', 'type'],
        ], { uiSeeds: [SUITE_VIEW] }));
        expect(keysOf(findings)).toEqual([
            'D105:src/components/wall/wallCamera.ts->src/library/core/collection/collection.contract.ts',
            `D201:src/library/core/home/homeSources.ts->${SUITE_VIEW}`,
            `D207:src/components/app/Home.tsx->${SUITE_VIEW}`,
        ]);
    });
});

describe('D114 runtime closures of registered entries', () => {
    const ENTRY = 'src/mods/folium/api.ts';
    const graph = graphOf([
        [ENTRY, 'src/mods/folium/omni/service.ts'],
        [ENTRY, 'src/mods/folium/stage.ts', 'dynamic'],
        ['src/mods/folium/stage.ts', 'src/stores/useAudioSettingsStore.tsx'],
        [ENTRY, 'src/mods/folium/contract.ts', 'type'],
        ['src/mods/folium/contract.ts', 'src/mods/runtime/hostBridge.ts'],
        [ENTRY, 'src/components/visualizer/registry.tsx'],
        ['src/components/visualizer/registry.tsx', 'src/components/visualizer/machi/entry.tsx', 'glob'],
        ['src/components/visualizer/machi/entry.tsx', 'src/mods/runtime/omni/read.ts', 'dynamic'],
    ]);
    const STORE = /^src\/stores\//;
    const HOST = /^src\/mods\/runtime\//;

    it('walks static value imports only, or dynamic imports too, and can leave glob edges out', () => {
        expect([...runtimeClosure(graph, ENTRY, false)].sort()).toEqual([
            'src/components/visualizer/machi/entry.tsx', 'src/components/visualizer/registry.tsx', ENTRY, 'src/mods/folium/omni/service.ts',
        ]);
        expect(runtimeClosure(graph, ENTRY, true).has('src/stores/useAudioSettingsStore.tsx')).toBe(true);
        expect(runtimeClosure(graph, ENTRY, true).has('src/mods/runtime/omni/read.ts')).toBe(true);
        expect(runtimeClosure(graph, ENTRY, true, false).has('src/mods/runtime/omni/read.ts')).toBe(false);
        // import type 不走
        expect(runtimeClosure(graph, ENTRY, true).has('src/mods/runtime/hostBridge.ts')).toBe(false);
    });

    it('reports a forbidden file only in the closure the rule names', () => {
        const rules = [
            { entry: ENTRY, dynamic: false, forbidden: [STORE, HOST], contains: ['src/mods/folium/omni/service.ts'], why: 'loaded' },
            { entry: ENTRY, dynamic: true, forbidden: [STORE], why: 'reachable' },
            { entry: ENTRY, dynamic: true, globs: false, forbidden: [HOST], why: 'reachable without globs' },
        ];
        expect(keysOf(checkClosures('', graph, { rules, read: reader({}) }))).toEqual([
            `D114:${ENTRY}->src/stores/useAudioSettingsStore.tsx:reachable`,
        ]);
    });

    it('reports a closure that silently got smaller: missing entry, lost file, unresolved specifier', () => {
        const rules = [
            { entry: 'src/mods/folium/gone.ts', dynamic: false, forbidden: [STORE], why: 'gone' },
            { entry: ENTRY, dynamic: false, forbidden: [STORE], contains: ['src/mods/folium/equalizer/service.ts'], why: 'lost' },
        ];
        const read = reader({
            [ENTRY]: "import { a } from './omni/service';\nimport { b } from './missing/module';\nimport type { C } from './alsoMissing';\nimport d from 'zustand';\n",
        });
        expect(keysOf(checkClosures('', graph, { rules, read }))).toEqual([
            `D114:${ENTRY}:lost:src/mods/folium/equalizer/service.ts:loaded`,
            `D114:${ENTRY}:unresolved:./missing/module`,
            'D114:src/mods/folium/gone.ts:missing',
        ]);
    });

    it('lets only the registered files of a closure import a package', () => {
        const rules = [{
            entry: ENTRY, dynamic: true, forbidden: [], why: 'stores',
            packages: [{ match: /^zustand(?:\/|$)/, only: ['src/mods/folium/omni/service.ts', 'src/mods/folium/stage.ts'] }],
        }];
        const read = reader({
            [ENTRY]: "import { create } from 'zustand';\n",
            'src/mods/folium/omni/service.ts': "import { create } from 'zustand';\n",
            'src/mods/folium/stage.ts': "import type { StoreApi } from 'zustand';\n",
        });
        expect(keysOf(checkClosures('', graph, { rules, read }))).toEqual([
            `D114:${ENTRY}->${ENTRY}:package:^zustand(?:\\/|$)`,
            `D114:${ENTRY}:stale-package:src/mods/folium/stage.ts:^zustand(?:\\/|$)`,
        ]);
    });
});

describe('import pins on named files', () => {
    const REGISTRY = 'src/library/registry.ts';
    const HOST = 'src/library/app/LibraryAccountHost.tsx';

    it('reports a forbidden target, a missing required import and a registered file that is gone', () => {
        const pins = [
            { code: 'D208', files: [REGISTRY], scope: 'all' as const, forbidden: (target: string) => target !== 'react', why: 'registry' },
            { code: 'D209', files: [HOST], scope: 'all' as const, forbidden: (target: string) => target.startsWith('src/components/'), requires: ['src/library/registry'], why: 'host' },
            { code: 'D211', files: ['src/library/core/a/gone.service.ts'], scope: 'value' as const, forbidden: () => true, why: 'gone' },
            { code: 'D210', files: (file: string) => file.startsWith('src/library/suites/grid/artist/'), present: ['src/library/suites/grid/artist/ArtistGridView.tsx'], scope: 'all' as const, forbidden: () => false, why: 'artist' },
        ];
        const read = reader({
            [REGISTRY]: "import type React from 'react';\nimport { create } from 'zustand';\nexport const load = () => import('./core/suite/suiteRules');\n",
            [HOST]: "import { Dialog } from '@/components/shared/Dialog';\nimport logo from '../../assets/logo.svg';\n",
        });
        expect(keysOf(checkImportPins('', graphOf([], { files: [REGISTRY, HOST] }), { pins, read }))).toEqual([
            `D208:${REGISTRY}->src/library/core/suite/suiteRules`,
            `D208:${REGISTRY}->zustand`,
            `D209:${HOST}->src/components/shared/Dialog`,
            `D209:${HOST}:requires:src/library/registry`,
            'D210:src/library/suites/grid/artist/ArtistGridView.tsx:missing',
            'D211:src/library/core/a/gone.service.ts:missing',
        ]);
    });

    it('applies the registered pins: packages in headless core, the registry, the account host, injectable services', () => {
        const MODEL = 'src/library/core/home/homeSources.ts';
        const TYPED_MODEL = 'src/library/core/home/homeCards.ts';
        const BINDING = 'src/library/core/collection/mutations/useCollectionMutations.ts';
        const ACCOUNT = 'src/library/core/account/providerLoginSession.service.ts';
        const read = reader({
            [MODEL]: "import { useMemo } from 'react';\n",
            // 不报：只有类型
            [TYPED_MODEL]: "import type { ReactNode } from 'react';\n",
            [BINDING]: "import { useState } from 'react';\nimport { motion } from 'framer-motion';\n",
            [REGISTRY]: "import type React from 'react';\nimport type { Manifest } from './core/suite/suite.contract';\nimport { pick } from './core/suite/suiteRules';\nimport { omni } from '@/services/onlineMusic/omni';\n",
            [HOST]: "import { resolveSurface } from '../registry';\nimport icon from '@/assets/provider.svg';\n",
            [ACCOUNT]: "import type { Port } from './account.contract';\nimport { useAccountStore } from './useAccountStore';\nimport type { Omni } from '../../../services/onlineMusic/omni';\n",
        });
        const graph = graphOf([], { files: [MODEL, TYPED_MODEL, BINDING, REGISTRY, HOST, ACCOUNT] });
        const findings = checkImportPins('', graph, { read }).filter(finding => !finding.key.endsWith(':missing'));
        expect(keysOf(findings)).toEqual([
            `D201:${BINDING}->framer-motion`,
            `D201:${MODEL}->react`,
            `D208:${REGISTRY}->src/services/onlineMusic/omni`,
            `D209:${HOST}->src/assets/provider.svg`,
            `D211:${ACCOUNT}->src/library/core/account/useAccountStore`,
            `D211:${ACCOUNT}->src/services/onlineMusic/omni`,
        ]);
        // 这张现写的图里没有的登记文件，逐个报“不在了”
        const named = IMPORT_PINS.flatMap(pin => (Array.isArray(pin.files) ? pin.files : pin.present ?? []));
        expect(checkImportPins('', graph, { read }).filter(finding => finding.key.endsWith(':missing')).length)
            .toBe(named.filter(file => !graph.fileSet.has(file)).length);
    });
});

describe('D309 suite entries', () => {
    const entry = (suite: string) => `src/library/suites/${suite}/entry.ts`;
    const lines = (...parts: string[]) => parts.join('\n');
    const options = { defaultSuite: 'grid', eagerImports: ['src/library/suites/grid/home/Grid3D'] };

    it('lets a non-default entry import react only, with lazy components and a lazy stage', () => {
        const read = reader({
            [entry('lazy')]: lines(
                "import React from 'react';",
                "import type { Manifest } from '../../core/suite/suite.contract';",
                "const Stage = React.lazy(() => import('./Stage'));",
                "export default { id: 'lazy', stage: Stage, surfaces: { home: React.lazy(() => import('./Home')) } };",
            ),
            [entry('eager')]: lines(
                "import React from 'react';",
                "import Home from './Home';",
                "import { useStageStore } from './stageStore';",
                'const Stage = () => null;',
                "export default { id: 'eager', stage: Stage, surfaces: { home: Home } };",
            ),
        });
        const graph = graphOf([], { files: [entry('lazy'), entry('eager'), 'src/library/suites/eager/Home.tsx'] });
        expect(keysOf(checkSuiteEntries('', graph, { ...options, read }))).toEqual([
            `D309:${entry('eager')}->src/library/suites/eager/Home`,
            `D309:${entry('eager')}->src/library/suites/eager/stageStore`,
            `D309:${entry('eager')}:no-lazy`,
            `D309:${entry('eager')}:stage:Stage`,
        ]);
    });

    it('holds the default suite to its registered eager imports', () => {
        const read = reader({
            [entry('grid')]: lines(
                "import React from 'react';",
                "import Grid3D from './home/Grid3D';",
                "import GridMap from './directory/GridMap';",
                "export default { id: 'grid', surfaces: { home: Grid3D, directory: GridMap } };",
            ),
        });
        expect(keysOf(checkSuiteEntries('', graphOf([], { files: [entry('grid')] }), { ...options, read }))).toEqual([
            `D309:${entry('grid')}->src/library/suites/grid/directory/GridMap`,
        ]);
    });

    it('tells lazy stages from eager ones', () => {
        const lazy = [
            lines("const S = React.lazy(() => import('./Stage'));", "export default { id: 'x', stage: S, surfaces: {} };"),
            lines("const S = ON ? React.lazy(() => import('./Stage')) : undefined;", 'const m = {', '    stage: S,', '};'),
            lines('const m = {', "    stage: React.lazy(() => import('./Stage')),", '};'),
            lines("const stage = React.lazy(() => import('./Stage'));", 'const m = {', '    stage,', '};'),
        ];
        const eager = [
            lines('const S = () => null;', 'const m = {', '    stage: S,', '};'),
            lines('const S = React.memo(() => null);', 'const m = {', '    stage: S,', '};'),
            lines('const m = {', '    stage: () => null,', '};'),
            lines('const m = {', '    stage: ON ? S : undefined,', '};'),
            lines('const m = {', '    stage: Missing', '};'),
        ];
        for (const source of [...lazy, ...eager]) expect(stageValues(source), source).toHaveLength(1);
        for (const source of lazy) expect(isLazyStageValue(source, stageValues(source)[0]), source).toBe(true);
        for (const source of eager) expect(isLazyStageValue(source, stageValues(source)[0]), source).toBe(false);
        // 注释里的字样与别的属性不算 stage。
        expect(stageValues(lines('// stage: Eager,', '/* stage: Eager */', 'const m = { backstage: 1, stageName: 2 };'))).toEqual([]);
    });
});

describe('D313 store-to-store coupling', () => {
    // 路径拼出来写：storeContract 会把测试里写成 src/stores/<名字>.ts 的字面路径当成对真 store 的引用去核对。
    const store = (name: string) => `${'src/stores'}/${name}.ts`;
    const coreStore = (name: string) => `${'src/library/core/collection'}/${name}.ts`;
    const VISUALIZER = 'src/components/visualizer';
    const options = {
        allowed: [
            { from: 'useSettingsDemoStore', to: 'useAssetDemoStore', why: 'argued' },
            { from: 'useLayoutDemoStore', to: 'usePositionDemoStore', why: 'argued' },
        ],
        infrastructure: ['storagePrimitives'],
        tuningStore: 'useSettingsDemoStore',
    };

    it('follows the tuning files of the visualizer folder to the stores behind them', () => {
        const graph = graphOf([
            [`${VISUALIZER}/monet/tuning.ts`, `${VISUALIZER}/monet/monetAssets.ts`],
            [`${VISUALIZER}/monet/monetAssets.ts`, store('useAssetDemoStore')],
            [`${VISUALIZER}/monet/tuning.ts`, store('useTypedDemoStore'), 'type'],
            [`${VISUALIZER}/monet/monetAssets.ts`, 'src/utils/outside.ts'],
            ['src/utils/outside.ts', store('useFarDemoStore')],
        ]);
        expect(storesBehindTunings(graph)).toEqual([store('useAssetDemoStore')]);
    });

    it('reports an unregistered edge, direct or through a tuning file, and a registered edge that is gone', () => {
        const graph = graphOf([
            // 登记过的：经 tuning 文件到素材 store
            [`${VISUALIZER}/monet/tuning.ts`, store('useAssetDemoStore')],
            // 没登记的：经 tuning 文件到另一个 store；直接的；只有类型的；core 里的 state 层
            [`${VISUALIZER}/cappella/settings.ts`, store('usePlaybackDemoStore')],
            [store('usePlaybackDemoStore'), store('useThemeDemoStore')],
            [store('useThemeDemoStore'), store('useLayoutDemoStore'), 'type'],
            [coreStore('useHiddenDemoStore'), store('useThemeDemoStore')],
            // 不报：基础设施、不是 store 的文件
            [store('usePlaybackDemoStore'), store('storagePrimitives')],
            [store('usePlaybackDemoStore'), 'src/utils/clamp.ts'],
            [coreStore('collectionRules'), store('useThemeDemoStore')],
        ], { files: [store('useSettingsDemoStore'), store('useLayoutDemoStore'), store('usePositionDemoStore')] });
        expect(keysOf(checkStoreCoupling(graph, options))).toEqual([
            `D313:${coreStore('useHiddenDemoStore')}->${store('useThemeDemoStore')}`,
            `D313:${store('usePlaybackDemoStore')}->${store('useThemeDemoStore')}`,
            `D313:${store('useSettingsDemoStore')}->${store('usePlaybackDemoStore')}`,
            `D313:${store('useThemeDemoStore')}->${store('useLayoutDemoStore')}`,
            'D313:useLayoutDemoStore->usePositionDemoStore:stale',
        ]);
    });
});
