import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { findBotComment, parseMarker } from '../../.github/scripts/triage/lib/comments.mjs';
import { canClose } from '../../.github/scripts/triage/lib/guards.mjs';
import { summarizeTimeline } from '../../.github/scripts/triage/lib/model.mjs';
import { prepareBodyForLlm, scrubCredentials } from '../../.github/scripts/triage/lib/sanitize.mjs';
// dev/coven/aeolianHooks.mjs
// Aeolian 的 Folia 部分（适配层的 aeolian 段）：intake 提示里的项目片段、送进模型前的正文压缩和凭据擦除、
// 分类机器人（.github/scripts/triage/）已有结论的摘要，以及关闭前的护栏。清洗和护栏直接用分类机器人的那一份，
// 已知问题从它的登录诊断表（login-playbook.json）和超范围主题生成，不另抄一份。

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const readJson = file => JSON.parse(fs.readFileSync(path.join(ROOT, file), 'utf8'));

let cached = null;
/** 分类机器人的配置和登录诊断表（只读，进程内读一次）。 */
function triage() {
    cached ??= { config: readJson('.github/triage/config.json'), playbook: readJson('.github/triage/login-playbook.json') };
    return cached;
}

/** intake 读的正文比分类机器人宽：它要真的回答问题，报错栈和复现步骤要多留一些。 */
const PREPARE_LIMITS = { headChars: 8000, tailChars: 2000, codeBlockMaxLines: 80 };

export function knownIssues() {
    const { config, playbook } = triage();
    const causes = playbook.causes.map(cause => [
        `- **${cause.title}**（${cause.providers.join(' / ') || '所有平台'}）：${cause.symptoms}`,
        ...cause.steps.map((step, index) => `  ${index + 1}. ${step}`),
    ].join('\n'));
    const outOfScope = config.outOfScope.map(item => `- 超出项目范围：${item.description}（选 escalate，不要回答成用户问题）`);
    return [...causes, ...outOfScope].join('\n');
}

/** 分类机器人在这个 issue 上已经给出的结论（它的隐藏标记里存着）。 */
export function triageFacts(comments) {
    const { config } = triage();
    const found = findBotComment(comments, config.botLogin, 'triage');
    const state = found?.state ?? null;
    if (!state) return null;
    const lines = [];
    if (state.module) lines.push(`模块：${state.module}`);
    if (state.missing?.length) lines.push(`它认为缺的信息：${state.missing.join('、')}`);
    if (state.providerRequest) lines.push('它认为这是新平台接入请求');
    if (state.diagnosis?.causes?.length) lines.push(`登录诊断命中：${state.diagnosis.causes.join('、')}`);
    if (state.reason) lines.push(`它的分类理由：${state.reason}`);
    if (state.tldr?.length) lines.push(`摘要：${state.tldr.join('；')}`);
    const closes = comments.map(comment => parseMarker(comment.body)).filter(marker => marker?.kind === 'close');
    if (closes.length > 0) lines.push(`它曾经关闭过这个 issue（${closes.map(marker => marker.reason).join('、')}）`);
    return lines.length > 0 ? lines.join('\n') : null;
}

/**
 * 关闭前的护栏：分类机器人的 canClose，理由 aeolian。维护者是作者、有 assignee 或 milestone、锁定、重开过、
 * 机器人关过、带 announcement / bot: skip 的都不关，停下来等维护者。
 */
export function canCloseForAeolian({ issue, verdict, timeline, requestedBy }) {
    const { config } = triage();
    const normalized = {
        number: issue.number, labels: issue.labels, state: issue.state, authorAssociation: issue.association,
        assignees: issue.assignees, hasMilestone: issue.milestone, locked: issue.locked,
    };
    const history = summarizeTimeline(timeline, { botLogin: config.botLogin, labels: issue.labels });
    return canClose({
        reason: 'aeolian', issue: normalized, history: { ...history, maintainerCommented: false },
        evidence: { verdict: verdict.verdict, requestedBy, replied: true },
        // 干跑时由 tracker 不写，这里照真跑判断，干跑的日志才看得出真跑会不会关
        mode: 'live', closesSoFar: 0, config,
    });
}

export const aeolianHooks = {
    prompts: {
        intake: () => ({
            about: 'Folia 是一个中文为主的音乐播放器（Electron 桌面版为主，也有自行部署的网页版），支持本地音乐库、Navidrome 和网易云、QQ 音乐、酷狗等在线音源，以歌词可视化（多种歌词样式）为特色。在线音源以音源模组的形式放在 `sources/<id>/`，模组 API 叫 Folium。',
            reading: [
                '- `README.md`：功能、安装、各版本的差别。',
                '- `docs/technical.md`：网页版部署和环境变量；`docs/qq-music-deployment.md`：QQ 音乐后端部署。',
                '- `sources/README.md` 和 `sources/<id>/README.md`：各音乐平台的能力和限制。',
                '- `docs/CODEMAP.md`：代码地图，判断是不是缺陷、缺陷在哪时用它定位，再读对应源码。',
                '- `src/i18n/locales/zh-CN.ts` 里的界面文字：回复里提到设置项时用界面上的原名。',
            ].join('\n'),
            knownIssues: knownIssues(),
            replyStyle: [
                '回复的写法：',
                '- 用 issue 的语言写（中文 issue 用简体中文）。先一句话说结论，再给编号的步骤。',
                '- 只写能从仓库里的文档或代码确认的事；版本号、设置项名字照仓库里的写。',
                '- 新平台接入请求不是用户问题：选 escalate。',
            ].join('\n'),
        }),
    },
    prepare: text => prepareBodyForLlm(text, PREPARE_LIMITS),
    scrub: scrubCredentials,
    triageFacts,
    canClose: canCloseForAeolian,
};
