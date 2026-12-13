import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { runnerImport } from 'vite';
import { LYRIC_FALLBACK_PLATFORMS, relayLyricFallbackRequest } from '../../shared/lyricRelay.mjs';

// test/manual/lyricFallbackProbe.mjs
// 匿名歌词保底的真实接口探针：每个平台用包里的真实代码（packages/lyric-fallback/src/<id>/）经中转的真实放行规则
// （shared/lyricRelay.mjs 的 relayLyricFallbackRequest，桌面主进程和各网页中转用的同一个函数）真的问一次：搜歌、取歌词、取副歌、
// 取详情。只打印通过与否和拿回来多少（几首歌、几行、有没有翻译），不打印歌词正文。另外核对两件只有真接口能答的事：
// - 网易云匿名带 yv=1 问歌词，答不答逐字的 yrc；
// - 网易云一首纯音乐（没有歌词）的歌，答的是不是 nolyric 加 pureMusic（netease/lyrics.ts 现在把单独的 nolyric 当「没有歌词」，
//   不当纯音乐）。
//
// 不进 CI（它联网、看平台脸色），发版前跑一下、看一眼（skills/prepare-folia-release）：
//
//   npm run manual:lyric-fallback-probe
//   npm run manual:lyric-fallback-probe -- qq kugou                 只问这几家
//   npm run manual:lyric-fallback-probe -- --query "晴天 周杰伦"     换一首歌问
//   npm run manual:lyric-fallback-probe -- --netease-word-id 1234    yv=1 那项换成这首网易云歌（默认 186016）
//   npm run manual:lyric-fallback-probe -- --netease-pure-id 1234    纯音乐那项换成这首网易云歌
//
// 有一家没过时退出码是 1；两项网易云核对只打印结果，不算过不过。

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

const args = process.argv.slice(2);
const optionOf = (name, fallback) => {
    const at = args.indexOf(name);
    return at >= 0 && args[at + 1] ? args[at + 1] : fallback;
};
const QUERY = optionOf('--query', '晴天 周杰伦');
// 「晴天」在网易云的 id：yv=1 那一项问它（它有逐字歌词）。
const NETEASE_WORD_TIMED_ID = optionOf('--netease-word-id', '186016');
// 一首网易云标成纯音乐的歌：钢琴曲 River Flows In You（Yiruma）。换了的话用 --netease-pure-id。
const NETEASE_PURE_QUERY = 'River Flows In You Yiruma';
const NETEASE_PURE_ID = optionOf('--netease-pure-id', '');
const valueOptions = new Set(['--query', '--netease-word-id', '--netease-pure-id']);
const wanted = args.filter((arg, index) => !arg.startsWith('--') && !valueOptions.has(args[index - 1]));
const platforms = wanted.length > 0 ? LYRIC_FALLBACK_PLATFORMS.filter(id => wanted.includes(id)) : [...LYRIC_FALLBACK_PLATFORMS];

/** 一个 TS 模块，按单测的别名解析（vitest.config.ts）。 */
const load = async (file) => (await runnerImport(pathToFileURL(path.join(ROOT, file)).href, {
    configFile: false,
    root: ROOT,
    logLevel: 'error',
    resolve: {
        alias: {
            '@folia/folium-source-kit': path.join(ROOT, 'packages/folium-source-kit/src/index.ts'),
            '@folia/lyric-fallback': path.join(ROOT, 'packages/lyric-fallback/src/index.ts'),
        },
    },
})).module;

/** 包的一个请求经中转的放行规则发出去，像 src/services/lyricFallback/transport.ts 那样读回答。 */
const request = async ({ url, method = 'GET', headers = {}, body }) => {
    const given = Object.fromEntries(Object.entries(headers).map(([name, value]) => [name.toLowerCase(), value]));
    const answer = await relayLyricFallbackRequest({
        targetUrl: url,
        method,
        readHeader: name => given[name.toLowerCase()],
        body,
        platforms: LYRIC_FALLBACK_PLATFORMS,
    });
    if (answer.relay) {
        throw Object.assign(new Error(`中转${answer.relay === 'refused' ? '拒绝' : '没送到'}（${answer.status}）：${answer.reason}`), {
            kind: answer.relay === 'refused' ? 'refused' : 'network',
        });
    }
    if (answer.status < 200 || answer.status >= 300) {
        throw Object.assign(new Error(`HTTP ${answer.status}`), { kind: answer.status === 429 || answer.status === 403 ? 'rate-limited' : 'http' });
    }
    return { status: answer.status, text: new TextDecoder().decode(answer.body) };
};

/** 一段歌词文本里带时间的行数（LRC、YRC、QRC、KRC 的行都以 `[数字` 开头），不看内容。 */
const timedLines = text => (text ? text.split(/\r?\n/).filter(line => /^\s*\[\d/.test(line)).length : 0);

const describeTrack = (track) => {
    if (!track) return '无';
    const sides = [
        track.translationText ? `翻译 ${timedLines(track.translationText) || '有'}` : null,
        track.romanizationText ? `音译 ${timedLines(track.romanizationText) || '有'}` : null,
    ].filter(Boolean);
    return `${track.format}，${timedLines(track.text)} 行${sides.length > 0 ? `（${sides.join('，')}）` : ''}`;
};

const errorText = error => `${error?.name ?? 'Error'}${error?.kind ? `[${error.kind}]` : ''}: ${error?.message ?? String(error)}`;

const step = async (label, work) => {
    const startedAt = Date.now();
    try {
        const value = await work();
        return { ok: true, value, ms: Date.now() - startedAt };
    } catch (error) {
        console.log(`    ${label}：出错 ${errorText(error)}（${Date.now() - startedAt} ms）`);
        return { ok: false, error, ms: Date.now() - startedAt };
    }
};

const { isPureMusicLyricText } = await load('src/utils/lyrics/pureMusic.ts');
const env = { request, isPureMusicText: text => isPureMusicLyricText(text) };

const probePlatform = async (id) => {
    console.log(`\n== ${id}`);
    const { createFallback } = await load(`packages/lyric-fallback/src/${id}/index.ts`);
    const platform = createFallback(env);

    const search = await step('搜歌', () => platform.search(QUERY, 10));
    if (!search.ok) return false;
    console.log(`    搜歌：${search.value.length} 首（${search.ms} ms）`);
    const song = search.value[0];
    if (!song) return false;
    console.log(`    第一首：id ${song.id}${song.publicId ? `，publicId ${song.publicId}` : ''}${song.lyricIds ? `，lyricIds ${JSON.stringify(song.lyricIds)}` : ''}`);

    const lyrics = await step('歌词', () => platform.lyrics(song));
    let lyricsOk = false;
    if (lyrics.ok) {
        const value = lyrics.value;
        if (!value) console.log(`    歌词：没有（${lyrics.ms} ms）`);
        else if (value.isPureMusic) console.log(`    歌词：纯音乐（${lyrics.ms} ms）`);
        else {
            lyricsOk = timedLines(value.main?.text) + timedLines(value.wordByWord?.text) > 0;
            console.log(`    歌词（${lyrics.ms} ms）：逐行 ${describeTrack(value.main)}；逐字 ${describeTrack(value.wordByWord)}；随歌词的副歌 ${value.chorusRanges?.length ?? 0} 段`);
        }
    }

    const chorus = await step('副歌', () => platform.chorus(song.id));
    if (chorus.ok) console.log(`    副歌：${chorus.value.length} 段（${chorus.ms} ms）${platform.sharesChorusRanges ? '' : '（这家不给副歌，由宿主从歌词里找）'}`);

    const detail = await step('详情', () => platform.detail(song.publicId ?? song.id));
    if (detail.ok) console.log(`    详情：${detail.value ? `有，id ${detail.value.id}` : '没有（这家没有按 id 取详情的匿名接口时也是这样）'}（${detail.ms} ms）`);

    const passed = lyricsOk;
    console.log(`    → ${passed ? '通过' : '没过'}`);
    return passed;
};

/** 网易云的歌词接口原样的回答（只读几个标记，不读歌词）。 */
const neteaseLyricAnswer = async (id) => {
    const { lyricRequest, readAnswer } = await load('packages/lyric-fallback/src/netease/requests.ts');
    return readAnswer(await request(lyricRequest(id)), 'lyric');
};

const flagsOf = (answer) => {
    const branchLines = key => timedLines(typeof answer[key]?.lyric === 'string' ? answer[key].lyric : '');
    return `nolyric ${answer.nolyric === true}，pureMusic ${answer.pureMusic === true}，uncollected ${answer.uncollected === true}，`
        + `lrc ${branchLines('lrc')} 行，yrc ${branchLines('yrc')} 行`;
};

const checkNetease = async () => {
    console.log('\n== 网易云的两项核对（只看结果，不算过不过）');
    const word = await step('yv=1', () => neteaseLyricAnswer(NETEASE_WORD_TIMED_ID));
    if (word.ok) {
        const yrcLines = timedLines(typeof word.value.yrc?.lyric === 'string' ? word.value.yrc.lyric : '');
        console.log(`    匿名带 yv=1 问 ${NETEASE_WORD_TIMED_ID}：${yrcLines > 0 ? `答了 yrc，${yrcLines} 行` : '没有 yrc'}（${flagsOf(word.value)}）`);
    }

    let pureIds = NETEASE_PURE_ID ? [NETEASE_PURE_ID] : [];
    if (pureIds.length === 0) {
        const { createFallback } = await load('packages/lyric-fallback/src/netease/index.ts');
        const found = await step('纯音乐的搜歌', () => createFallback(env).search(NETEASE_PURE_QUERY, 5));
        if (found.ok) pureIds = found.value.slice(0, 3).map(song => song.id);
    }
    for (const id of pureIds) {
        const pure = await step(`纯音乐 ${id}`, () => neteaseLyricAnswer(id));
        if (!pure.ok) continue;
        const both = pure.value.nolyric === true && pure.value.pureMusic === true;
        console.log(`    纯音乐候选 ${id}：${flagsOf(pure.value)}${both ? ' → nolyric 和 pureMusic 一起答' : ''}`);
    }
};

console.log(`[LyricFallbackProbe] 问 ${platforms.join('、') || '（没有平台）'}，查询「${QUERY}」`);
const results = [];
for (const id of platforms) {
    try {
        results.push([id, await probePlatform(id)]);
    } catch (error) {
        console.log(`    出错 ${errorText(error)}`);
        results.push([id, false]);
    }
}
if (platforms.includes('netease')) await checkNetease();

console.log('\n== 结果');
results.forEach(([id, passed]) => console.log(`    ${id}：${passed ? '通过' : '没过'}`));
process.exitCode = results.every(([, passed]) => passed) ? 0 : 1;
