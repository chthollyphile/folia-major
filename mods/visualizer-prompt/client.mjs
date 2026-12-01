// mods/visualizer-prompt/client.mjs
// 提示词：一句一个小窗，逐词打字并划下划线，镜头跟着唱到的位置推近、横移。
//
// 这个样式在 Folia 里原本是内建模式（src/components/visualizer/prompt），视觉与排版
// 全部留在原实现里，模组只做两件事：
//   1. 建一个 iframe 装舞台页（页面由 rolldown 把 Pixi 运行时打成单文件 stage/stage.js）；
//   2. 把歌词、主题、种子与播放时间推给它，播放中每秒十次足够 —— 页面自己按时钟外推。
//
// 坑：folia-mod:// 只放行 .js / .mjs，iframe.src 直接指 index.html 会 403。
// 所以页面本体由 promptPage.mjs 带进来塞 srcdoc，<base> 负责让 ./stage.js 找得到。

import { stageHtml } from './promptPage.mjs';

/** 页内相对资源的落点：模组自己目录下的 stage/。 */
const STAGE_BASE = new URL('./stage/', import.meta.url).href;
const STAGE_SOURCE = 'folia-prompt';
const STAGE_READY = 'jizura-prompt-stage';

/** srcdoc 没有自己的地址，相对路径只能靠 <base> 指路。 */
const withBase = (html) => {
    const tag = `<base href="${STAGE_BASE}">`;
    if (/<head[^>]*>/i.test(html)) return html.replace(/<head[^>]*>/i, (match) => match + tag);
    return tag + html;
};

/** 只带引擎读得到的纯数据：结构化克隆不接受实例与函数。 */
const plainLine = (line) => ({
    fullText: line.fullText,
    startTime: line.startTime,
    endTime: line.endTime,
    words: (line.words || []).map((word) => ({
        text: word.text,
        startTime: word.startTime,
        endTime: word.endTime,
        wordSegments: word.wordSegments,
    })),
    renderHints: line.renderHints ? {
        rawDuration: line.renderHints.rawDuration,
        timingClass: line.renderHints.timingClass,
        renderEndTime: line.renderHints.renderEndTime,
        lineTransitionMode: line.renderHints.lineTransitionMode,
        wordRevealMode: line.renderHints.wordRevealMode,
    } : null,
    translation: line.translation,
    romanization: line.romanization,
    wordSegments: line.wordSegments,
    isChorus: line.isChorus,
});

const themePayload = (theme) => (theme ? {
    name: theme.name,
    backgroundColor: theme.backgroundColor,
    primaryColor: theme.primaryColor,
    secondaryColor: theme.secondaryColor,
    accentColor: theme.accentColor,
    fontStyle: theme.fontStyle,
    fontFamily: theme.fontFamily,
    fontFamilyStack: theme.fontFamilyStack,
    fontWeight: theme.fontWeight,
    animationIntensity: theme.animationIntensity,
    wordColors: theme.wordColors,
    isDaylight: theme.isDaylight,
} : null);

/**
 * @param {import('../folia').FoliumClientApi} folium
 * @param {HTMLElement} container
 * @param {import('../folia').FoliumStageContext} ctx
 */
const mountPrompt = (folium, container, ctx) => {
    const wrap = document.createElement('div');
    wrap.style.cssText = 'position:absolute;inset:0;overflow:hidden;';
    container.appendChild(wrap);

    const frame = document.createElement('iframe');
    frame.title = '提示词';
    // 画面不吃点击：播放页的按钮得能按到。
    frame.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;border:0;pointer-events:none;background:transparent;';
    frame.srcdoc = withBase(stageHtml);
    wrap.appendChild(frame);

    const disposers = [];
    let ready = false;
    let lastPush = 0;

    const post = (message) => {
        frame.contentWindow?.postMessage({ source: STAGE_SOURCE, ...message }, '*');
    };

    const sendSong = () => {
        if (!ready) return;
        post({
            type: 'song',
            lines: ctx.lines.map(plainLine),
            theme: themePayload(ctx.getTheme()),
            seed: ctx.seed ?? 'prompt',
            // 宿主的「歌词字号」系数不在舞台上下文里，这里按 1 走（页面自身按屏宽分档）。
            fontScale: 1,
            staticMode: Boolean(ctx.staticMode),
            time: ctx.lyricTime.get(),
            playing: !ctx.isPaused(),
        });
    };

    const time = (t) => {
        if (!ready) return;
        const now = performance.now();
        // 10Hz 足够：页面自己按 clock 往前走，插值的平滑度由它负责。
        if (now - lastPush < 100) return;
        lastPush = now;
        post({ type: 'time', time: t, playing: !ctx.isPaused() });
    };
    ctx.onLyricTime(time);

    const onMessage = (event) => {
        if (event.source !== frame.contentWindow) return;
        const data = event.data;
        if (!data || data.source !== STAGE_READY) return;
        if (data.type === 'boot') {
            ready = true;
            sendSong();
            return;
        }
        if (data.type === 'error') {
            console.warn('[prompt] 舞台报错：', data.message);
        }
    };
    window.addEventListener('message', onMessage);
    disposers.push(() => window.removeEventListener('message', onMessage));

    // 舞台加载完可能先发 boot（脚本在页面里就发了一次）；漏了就补一次。
    frame.addEventListener('load', () => {
        window.setTimeout(() => {
            if (!ready) {
                ready = true;
                sendSong();
            }
        }, 400);
    });

    const applyDisplay = () => {
        frame.style.visibility = ctx.getDisplay().showText ? 'visible' : 'hidden';
    };
    applyDisplay();
    ctx.onChange(() => applyDisplay());

    // 歌词换了（同一首歌重新解析、加翻译）：重推一次整份。
    const reload = () => sendSong();
    if (typeof folium.events?.on === 'function') {
        const off = folium.events.on('lyrics.loaded', reload);
        if (typeof off === 'function') disposers.push(off);
    }

    return () => {
        disposers.forEach((fn) => { try { fn(); } catch { /* 忽略 */ } });
        wrap.remove();
    };
};

/** @param {import('../folia').FoliumClientApi} folium */
export default function activate(folium) {
    folium.registries.visualizers.register({
        id: 'prompt',
        label: { 'zh-CN': '提示词', en: 'Prompt' },
        order: 54,
        mount: (container, ctx) => mountPrompt(folium, container, ctx),
        settings: [],
    });
}
