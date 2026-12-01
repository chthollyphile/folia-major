// mods/visualizer-kinetic/editorPage.mjs
// 文字PV 操作台：把原版单文件编辑台装进一个自建的全屏浮层。
//
// 这里不再注册 host 的 homeTabs（那会在首页导航里多出一个页签），
// 入口改由样式设置面板（client.mjs 的 settingsPanel）里的「文字PV 操作台」按钮打开。
//
// 外层这一份只做三件事：
//   1. 打开时把「当前歌词 + 这首歌存过的工程 + 主题四色」推给页面（inject）；
//   2. 页面每 500ms 回一份快照 → 落进工程库，并广播给正在放的渲染页；
//   3. 播放器的进度/播放态与页面的控制条互相同步。

import { readKineticProject, writeKineticProject } from './projectMemory.mjs';
import { editorHtml } from './editorPageHtml.mjs';

/** 页内相对资源（./editor-host.js 等）的落点：模组自己目录下的 jizura/。 */
const JIZURA_BASE = new URL('./jizura/', import.meta.url).href;
const MOD_SOURCE = 'folia-kinetic';
const HOST_SOURCE = 'jizura-editor-host';

/** srcdoc 没有自己的地址，相对路径只能靠 <base> 指路。 */
const withBase = (html) => {
    const tag = `<base href="${JIZURA_BASE}">`;
    if (/<head[^>]*>/i.test(html)) return html.replace(/<head[^>]*>/i, (match) => match + tag);
    return tag + html;
};

const toLrc = (lines) => lines.map((line) => {
    const minutes = Math.floor(Math.max(0, line.startTime) / 60);
    const seconds = Math.max(0, line.startTime) - minutes * 60;
    return `[${String(minutes).padStart(2, '0')}:${seconds.toFixed(2).padStart(5, '0')}]${line.fullText}`;
}).join('\n');

/** 与渲染侧同一套键：有「来源 + id」用它，没有退回「歌名 + 歌手」。 */
const resolveSongKey = (song) => {
    if (!song) return null;
    if (song.source && song.id) return `${song.source}:${song.id}`;
    const title = song.title || '';
    if (!title) return null;
    return `${title}|${song.artist || ''}`;
};

const resolveFontFamily = (theme) => {
    if (!theme) return '';
    if (theme.fontFamily) return theme.fontFamily;
    const stack = Array.isArray(theme.fontFamilyStack) ? theme.fontFamilyStack : [];
    return stack[0] || '';
};

/** 只把纯数据挑出来发给页面：主题对象里不需要的函数一概不带。 */
const themePayload = (theme) => (theme ? {
    backgroundColor: theme.backgroundColor,
    primaryColor: theme.primaryColor,
    secondaryColor: theme.secondaryColor,
    accentColor: theme.accentColor,
    wordColors: theme.wordColors,
} : null);

/**
 * 在一个已经挂到 body 上的容器里装载编辑台。
 *
 * @param {any} folium
 * @param {HTMLElement} container 全屏浮层容器（调用方负责 append / remove）
 * @param {{ theme?: any; onClose?: () => void }} options
 * @returns {{ destroy: () => void }}
 */
export const mountEditorOverlay = (folium, container, options = {}) => {
    const close = typeof options.onClose === 'function' ? options.onClose : () => undefined;
    const wrap = document.createElement('div');
    wrap.style.cssText = 'position:absolute;inset:0;overflow:hidden;background:#0b0b0c;';
    container.appendChild(wrap);

    const frame = document.createElement('iframe');
    frame.title = '文字PV 操作台';
    frame.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;border:0;';
    frame.setAttribute('allow', 'autoplay');
    // 与渲染页同一条路：html 当字符串进 srcdoc，<base> 把 ./editor-host.js 指回 jizura/。
    frame.srcdoc = withBase(editorHtml);
    wrap.appendChild(frame);

    // 浮层铺满整窗，把宿主导航挡住了：留一颗自己的返回钮。
    const backBtn = document.createElement('button');
    backBtn.type = 'button';
    backBtn.textContent = '←';
    backBtn.title = '关闭操作台';
    backBtn.style.cssText = [
        'position:fixed',
        'left:12px',
        'top:10px',
        'z-index:2147483647',
        'width:44px',
        'height:44px',
        'padding:0',
        'border:1px solid rgba(255,255,255,.24)',
        'border-radius:22px',
        'background:rgba(0,0,0,.78)',
        'color:#fff',
        'font-size:20px',
        'line-height:42px',
        'text-align:center',
        'cursor:pointer',
        'backdrop-filter:blur(10px)',
        'box-shadow:0 4px 16px rgba(0,0,0,.45)',
    ].join(';');
    backBtn.addEventListener('pointerenter', () => { backBtn.style.background = 'rgba(40,40,44,.9)'; });
    backBtn.addEventListener('pointerleave', () => { backBtn.style.background = 'rgba(0,0,0,.78)'; });
    wrap.appendChild(backBtn);

    const disposers = [];
    let ready = false;
    let closed = false;

    const playback = folium.playback.getState();
    const songKey = resolveSongKey(playback.song);
    const lines = folium.lyrics.getLines();
    const lrc = toLrc(lines);
    const theme = options.theme || null;
    const fontFamily = resolveFontFamily(theme);

    const post = (message) => {
        frame.contentWindow?.postMessage({ source: MOD_SOURCE, ...message }, '*');
    };

    /** 把歌词与存过的工程注进去；页面没就绪就等它的 ready。 */
    const sendInject = () => {
        if (!ready) return;
        const saved = readKineticProject(songKey) || {};
        post({
            type: 'inject',
            songKey,
            lrc,
            // 存过的工程原样带上：风格、比例、fx、配色、字体、手动时间、逐字覆写都在里面。
            project: saved,
            theme: themePayload(theme),
            fontFamily,
        });
    };

    /* ---- 编辑台 → 外层 ---- */
    let channel = null;
    if (typeof BroadcastChannel !== 'undefined') {
        channel = new BroadcastChannel('kinetic-project');
    }

    const onMessage = (event) => {
        if (event.source !== frame.contentWindow) return;
        const data = event.data;
        if (!data || data.source !== HOST_SOURCE) return;

        if (data.type === 'ready') {
            ready = true;
            sendInject();
            return;
        }

        if (data.type === 'snapshot') {
            const project = data.project;
            if (!project || !songKey) return;
            // plan 一并存：下次放这首歌能直接复用这份排版，不用引擎再算。
            writeKineticProject(songKey, { ...project, plan: data.plan || project.plan || null });
            if (channel) {
                channel.postMessage({ type: 'project', songKey, project });
                if (data.plan) {
                    channel.postMessage({ type: 'plan', songKey, sourceLyrics: lrc, plan: data.plan });
                }
            }
            return;
        }

        if (data.type === 'close') {
            close();
            return;
        }

        if (data.type === 'toggle-play') {
            try { folium.playback.toggle(); } catch (error) { console.warn('[kinetic] 播放切换失败', error); }
            return;
        }

        if (data.type === 'user-seek' && Number.isFinite(data.time)) {
            try { folium.playback.seekToLyricTime(Math.max(0, data.time)); } catch (error) { console.warn('[kinetic] 跳转失败', error); }
            return;
        }

        if (data.type === 'volume' && Number.isFinite(data.volume)) {
            try { folium.playback.setVolume(data.volume); } catch (error) { console.warn('[kinetic] 设音量失败', error); }
        }
    };
    window.addEventListener('message', onMessage);

    /* ---- 外层 → 编辑台：播放头与播放态 ---- */
    let lastPlaying = null;
    let lastPosition = null;
    const syncTransport = () => {
        if (!ready) return;
        let state;
        try {
            state = folium.playback.getState();
        } catch {
            return;
        }
        if (!state.song) return;
        const playing = state.state === 'playing';
        if (playing !== lastPlaying) {
            lastPlaying = playing;
            post({ type: 'set-playing', playing });
        }
        const position = state.position;
        if (Number.isFinite(position) && (lastPosition === null || Math.abs(position - lastPosition) > 0.35)) {
            lastPosition = position;
            post({ type: 'seek', time: position });
        }
    };
    const timer = window.setInterval(syncTransport, 300);
    disposers.push(() => window.clearInterval(timer));

    /* ---- 关闭：返回钮 / Esc ---- */
    const destroy = () => {
        if (closed) return;
        closed = true;
        disposers.forEach((fn) => { try { fn(); } catch { /* 忽略 */ } });
        window.removeEventListener('message', onMessage);
        window.removeEventListener('keydown', onKeydown, true);
        if (channel) channel.close();
        wrap.remove();
    };

    const onKeydown = (event) => {
        if (event.key !== 'Escape') return;
        event.preventDefault();
        event.stopPropagation();
        close();
    };

    backBtn.addEventListener('pointerdown', (event) => {
        event.preventDefault();
        close();
    });
    window.addEventListener('keydown', onKeydown, true);

    disposers.push(destroy);

    return { destroy };
};
