import { platformWordPattern, readSourcePlatforms } from './eslint/sourcePlatforms.mjs';
import { PLAYBACK_PATH_FILES } from './playbackTokens.mjs';
// dev/dedicatus/restrictedApis.mjs
// 限制写法的登记表：某些 API 只能在少数几个地方用。每条写法用 esquery 选择器描述，按文件路径决定在哪里生效，
// 由本地规则 dedicatus/restricted-apis 检查（dev/dedicatus/eslint/plugin.mjs）。放在一张表里而不是用
// ESLint 自带的 no-restricted-*：那几条规则在不同配置块里的选项会互相覆盖。
// exclude 里每个例外都要写原因；新加例外要改这张表，审查时看得见。

/** 一段文字出现在标识符、字符串、模板字符串或 JSX 文字里（注释不算）。pattern 是正则源码，里面的 `/` 写成 `\\x2F`。 */
const namedAnywhere = (pattern, flags = '') => [
    `Identifier[name=/${pattern}/${flags}]`,
    `JSXIdentifier[name=/${pattern}/${flags}]`,
    `Literal[value=/${pattern}/${flags}]`,
    `TemplateElement[value.raw=/${pattern}/${flags}]`,
    `JSXText[value=/${pattern}/${flags}]`,
];

/** 渲染进程里 AI 文本服务的门面：四类名字都只有它认识（D112）。 */
const AI_DOOR = { path: 'src/services/aiText.ts', why: 'AI 文本服务的门面本身' };
const AI_DOOR_MESSAGE = '渲染进程经 src/services/aiText.ts 用 AI 文本服务，别处不写';

/** 内置平台的 id 和名字，读配置时从 sources/<id>/mod.json 取（D124）。 */
const PLATFORM_WORD = platformWordPattern(readSourcePlatforms());

/** 读写模组目录的文件：模组目录里的 .asar 要当成文件读（D614）。 */
const MOD_FOLDER_FILES = ['modDigest', 'modSignature', 'zipInstall', 'modFiles', 'discovery', 'approval'].map(name => `electron/modSystem/${name}.cjs`);

/**
 * @typedef {{ code: string, message: string, selectors: string[], include: string[], exclude?: { path: string, why: string }[] }} RestrictedApi
 * @type {RestrictedApi[]}
 */
export const RESTRICTED_APIS = [
    {
        code: 'D312',
        message: '判断“等待期间队列有没有被换掉”不比较 playQueue 的引用：加入、删除、重排、本地库刷新都会换引用，补歌和模式切换会被静默丢掉（#760）。用 wholeQueueWritesSoFar()、queueStartsSoFar() 或起播令牌。',
        selectors: [
            "BinaryExpression[operator=/^[!=]==$/] > Identifier[name='playQueue']",
            "BinaryExpression[operator=/^[!=]==$/] > MemberExpression[property.name='playQueue']",
        ],
        include: PLAYBACK_PATH_FILES,
    },
    {
        code: 'D508',
        message: '不直接读写 localStorage / sessionStorage，用 src/stores/storagePrimitives.ts（读写失败、隐私模式、Node 差异都在那里处理）。',
        selectors: [
            'Identifier[name=/^(localStorage|sessionStorage)$/]:not(MemberExpression[computed=false] > Identifier.property):not(Property > Identifier.key):not(TSPropertySignature > Identifier.key)',
            'MemberExpression[computed=false][object.name=/^(window|globalThis|self)$/][property.name=/^(localStorage|sessionStorage)$/]',
        ],
        include: ['src/**'],
        exclude: [
            { path: 'src/stores/storagePrimitives.ts', why: '存储读写的原语本身' },
            { path: 'src/components/**', why: '组件里由 D411 管（含义是“组件直读存储”），不重复报' },
            { path: 'src/**/*.d.ts', why: '类型声明' },
        ],
    },
    {
        code: 'D606',
        message: '不用 (window as any).electron 绕过类型：在 src/vite-env.d.ts 的 window.electron 里声明这个方法，让 preload、主进程、类型三处对得上（#874）。',
        selectors: ["MemberExpression[property.name='electron'] > TSAsExpression.object[typeAnnotation.type='TSAnyKeyword'][expression.name='window']"],
        include: ['src/**'],
    },
    {
        code: 'D607',
        message: '不用同步 IPC：渲染层的 sendSync 会卡住主线程等主进程（#874）；状态查询改用 invoke。',
        selectors: [
            "MemberExpression[computed=false][property.name='sendSync']",
            "AssignmentExpression > MemberExpression.left[computed=false][property.name='returnValue']",
        ],
        include: ['electron/**', 'src/**'],
    },
    {
        code: 'D608',
        message: '系统加密能不能用，一律经 electron/osEncryption.cjs 判断（含 Linux basic_text），各仓库的判断才一致。',
        selectors: [
            "MemberExpression[computed=false][object.name='safeStorage'][property.name=/^(isEncryptionAvailable|getSelectedStorageBackend)$/]",
        ],
        include: ['electron/**'],
        exclude: [
            { path: 'electron/osEncryption.cjs', why: '统一的判断本身' },
            { path: 'electron/aiCredentialStore.cjs', why: '#594：Linux 没有系统钥匙串（basic_text）时 AI 密钥刻意保持明文，和其他凭据仓库相反（维护者 2026-11-08 确认保留）' },
            { path: 'electron/loginBackendIpc.cjs', why: '登录自检只读出加密后端的状态写进诊断报告，不据此决定加不加密' },
        ],
    },
    {
        code: 'D609',
        message: '外链只经协议白名单打开：主进程用 electron/externalUrlPolicy.cjs 的 openExternalUrl，渲染层用 src/utils/system/outsideLink.ts 的 openOutsideLink（#615）。',
        selectors: [
            "MemberExpression[computed=false][object.name='shell'][property.name='openExternal']",
        ],
        include: ['electron/**'],
        exclude: [{ path: 'electron/externalUrlPolicy.cjs', why: '协议白名单本身' }],
    },
    {
        code: 'D609',
        message: '外链只经协议白名单打开：渲染层用 src/utils/system/outsideLink.ts 的 openOutsideLink，不直接 window.open 或 window.electron.openExternalUrl（#615）。',
        selectors: [
            "CallExpression[callee.type='MemberExpression'][callee.object.name=/^(window|globalThis)$/][callee.property.name='open']",
            "MemberExpression[computed=false][property.name='openExternalUrl']",
        ],
        include: ['src/**'],
        exclude: [
            { path: 'src/utils/system/outsideLink.ts', why: '统一的外链入口本身' },
            { path: 'src/**/*.d.ts', why: '类型声明' },
        ],
    },
    {
        code: 'D445',
        message: '按词切分歌词用 src/utils/lyrics/icuFolia/segmenter.ts（segmentLyricWords / segmentTextWords），不另建 granularity: word 的分割器：用户的精细分词才能一次覆盖所有模式。',
        selectors: [
            "NewExpression > ObjectExpression.arguments > Property[key.name='granularity'][value.value='word']",
        ],
        include: ['src/**'],
        exclude: [
            { path: 'src/utils/lyrics/icuFolia/segmenter.ts', why: '统一的分词器本身' },
            { path: 'src/library/suites/bravais/BravaisSeamPoster.tsx', why: '海报标题排版，不是歌词' },
        ],
    },
    {
        code: 'D112',
        message: `${AI_DOOR_MESSAGE}我们的 AI 网页路由（/api/generate-theme、/api/segment-lyrics）。`,
        selectors: namedAnywhere('\\x2Fapi\\x2F(?:generate-theme|segment-lyrics)'),
        include: ['src/**'],
        exclude: [AI_DOOR],
    },
    {
        code: 'D112',
        message: `${AI_DOOR_MESSAGE}桌面桥上的 AI 方法（generateTheme、segmentLyrics、testAiConnection、listAiModels）。`,
        selectors: namedAnywhere('\\b(?:generateTheme|segmentLyrics|testAiConnection|listAiModels)\\b'),
        include: ['src/**'],
        exclude: [
            AI_DOOR,
            { path: 'src/vite-env.d.ts', why: '给 TypeScript 声明桥上的方法' },
            { path: 'src/components/app/wall-tools/useAppWallToolsHost.ts', why: '上游的墙面工具直接向桥要主题；待挪到 services/aiText 后面' },
            { path: 'src/components/wall/useWallToolsCommonActions.ts', why: '同上' },
            { path: 'src/components/wall/wallToolsHost.ts', why: '同上' },
        ],
    },
    {
        code: 'D112',
        message: `${AI_DOOR_MESSAGE} AI 服务的地址：各家的主机名写在 shared/ai/ 的适配器里。`,
        selectors: namedAnywhere('generativelanguage\\.googleapis\\.com|api\\.openai\\.com|api\\.deepseek\\.com|api\\.anthropic\\.com|moonshot\\.(?:cn|ai)|bigmodel\\.cn|api\\.z\\.ai|dashscope|tencent(?:cloud)?maas|xiaomimimo'),
        include: ['src/**'],
        exclude: [
            AI_DOOR,
            { path: 'src/utils/openAIEndpoint.ts', why: '上游的端点核对：存着的 AI 密钥是不是还对着这个地址' },
        ],
    },
    {
        code: 'D112',
        message: `${AI_DOOR_MESSAGE}存着的 AI 设置的名字（GEMINI_API_*、OPENAI_API_*、AI_PROVIDER）。`,
        selectors: namedAnywhere('\\b(?:GEMINI|OPENAI)_API_\\w+|\\b(?:VITE_)?AI_PROVIDER\\b', 'i'),
        include: ['src/**'],
        exclude: [
            AI_DOOR,
            { path: 'src/services/runtimeConfig.ts', why: '读网页部署选了哪家服务（构建时的 VITE_AI_PROVIDER）' },
            { path: 'src/components/modal/SettingsModal.tsx', why: '设置表单：按存储名显示和保存 AI 设置' },
            { path: 'src/components/modal/settings/pages/settingsPageContext.ts', why: '表单状态的类型，对话框交给画表单的页面' },
            { path: 'src/components/modal/settings/pages/ai/AiProviderSettings.tsx', why: '画 AI 设置表单的页面' },
            { path: 'src/utils/openAIEndpoint.ts', why: '上游的端点核对：存着的 AI 密钥是不是还对着这个地址' },
        ],
    },
    {
        code: 'D112',
        message: '主进程里转交 AI 请求的两个文件不写服务细节（主机名、模型名、密钥的请求头和设置名）：请求由 electron/aiTextClient.cjs 发，各家的细节在 shared/ai/ 的适配器里。',
        selectors: namedAnywhere('generativelanguage\\.googleapis\\.com|api\\.openai\\.com|api\\.deepseek\\.com|gemini-\\d|gpt-\\d|deepseek-v\\d|x-goog-api-key|(?:GEMINI|OPENAI)_API_KEY', 'i'),
        include: ['electron/main.cjs', 'electron/preload.cjs'],
    },
    {
        code: 'D124',
        message: '登录窗口和共用的登录文件不点名平台（id 或名字）：一个平台自己的规则写在它的 adapter 里，经 omni 问。',
        selectors: namedAnywhere(PLATFORM_WORD),
        include: [
            'src/components/login/**',
            'src/services/onlineMusic/login/**',
            'packages/folium-source-kit/src/loginRequestLimit.ts',
            'packages/folium-source-kit/src/errorText.ts',
        ],
    },
    {
        code: 'D131',
        message: '主进程不 require 音源模组（sources/）里的文件：主进程只经模组运行时用音源。',
        selectors: [
            "CallExpression[callee.name='require'][arguments.0.value=/\\bsources\\x2F/]",
            "CallExpression[callee.name='require'] > TemplateLiteral > TemplateElement[value.raw=/\\bsources\\x2F/]",
        ],
        include: ['electron/**', 'shared/**'],
    },
    {
        code: 'D446',
        message: 'store 里不放 MotionValue：逐帧变的值进了 store 状态，整棵树会按帧率重渲染。实例放 src/stores/motionSignals.ts。',
        selectors: [
            'CallExpression[callee.name=/^(motionValue|useMotionValue)$/]',
            'CallExpression[callee.property.name=/^(motionValue|useMotionValue)$/]',
        ],
        include: ['src/stores/**', 'src/library/core/**/use*Store.ts'],
        exclude: [{ path: 'src/stores/motionSignals.ts', why: '唯一可以持有 MotionValue 的模块：它只存实例，不存值' }],
    },
    {
        code: 'D447',
        message: 'textShadow 的关键帧数组只写在 wordGlow.ts：framer-motion 会连半径一起逐帧插值，那里只在开关关着时才这样做。',
        selectors: ["Property[key.name='textShadow'] > ArrayExpression.value"],
        include: ['src/components/visualizer/**'],
        exclude: [{ path: 'src/components/visualizer/**/wordGlow.ts', why: '带开关的发光模块本身' }],
    },
    {
        code: 'D605',
        message: '窗口不关 contextIsolation、不开 nodeIntegration：页面里的脚本会拿到 Node 和 preload 的全部权限。',
        // 值不是字面的 true / false 的也报（`!0`、变量）：看不出来的就当成放开了。键名写成字符串、['…'] 的也认
        selectors: [
            "ObjectExpression > Property:matches([key.name='contextIsolation'], [key.value='contextIsolation'])[value.value!=true]",
            "ObjectExpression > Property:matches([key.name='nodeIntegration'], [key.value='nodeIntegration'])[value.value!=false]",
        ],
        include: ['electron/**'],
    },
    {
        code: 'D612',
        message: '主进程不调 app.setDesktopName：Linux 的桌面身份由 package.json 的 desktopName 定，Electron 启动时自己应用，再设一次会和它不一致。',
        selectors: ["MemberExpression[computed=false][property.name='setDesktopName']"],
        include: ['electron/**'],
    },
    {
        code: 'D614',
        message: '读写模组目录的文件用 ./rawFs.cjs（original-fs），不 require fs：模组目录里的 .asar 是一个文件，要照文件算哈希、验签、安装和量大小。',
        selectors: ["CallExpression[callee.name='require'][arguments.0.value=/^(?:node:)?fs(?:\\x2Fpromises)?$/]"],
        include: MOD_FOLDER_FILES,
    },
    {
        code: 'D614',
        message: 'builtinSources.cjs 用普通的 fs，不用 rawFs / original-fs：它读的是应用自己的 package.json，打包后在 asar 里，要认 asar 的 fs 才读得到。',
        selectors: ["CallExpression[callee.name='require'][arguments.0.value=/rawFs|^original-fs$/]"],
        include: ['electron/modSystem/builtinSources.cjs'],
    },
];
