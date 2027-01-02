import React from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { Check, FoldHorizontal, MoreHorizontal, Plug } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { BravaisLayer, BravaisSeamTab } from './bravaisLayer';
import type { BravaisHomeAccount, BravaisHomeEntry, BravaisHomeSeam, BravaisHomeShortcut, BravaisHomeTool, BravaisHomeToolId } from './bravaisHomeModels';
import type { BravaisSeamLevel } from './bravaisSeamLevel';
import type { BravaisSeamMenuItem } from './bravaisSeamModels';
import BravaisProviderAvatar from './BravaisProviderAvatar';
import { SectionIcon } from './BravaisSeamHome';
import BravaisSeamHomeTools, { splitHomeTools, TOOL_ICONS } from './BravaisSeamHomeTools';
import BravaisSeamFilterField from './BravaisSeamFilterField';
import { BravaisSeamFlipText } from './BravaisSeamFlip';
import { BRAVAIS_SPECIAL_ICONS } from './bravaisSpecialIcons';
import { pickQuickCells, quickBusyIcon, quickPriority } from './bravaisSeamQuickCells';
import { useBravaisReducedTransitions } from './bravaisMotion';
import { bravaisRevealMotion } from './bravaisSeamMotion';
import { useBravaisUiStore } from './bravaisUiStore';
import './bravaisHomeWide.css';

// src/library/suites/bravais/BravaisSeamHomeWide.tsx
// 首页的宽信息条（home-wide，视口 ≥ 1100px，272px；2026-12-13 用户选定「书背版」）。窄缝（120px）把页签、二级切换、
// 直达、本页工具、账户、app 工具竖着叠在一列里，多数只剩图标；宽版拆成两栏：
// - 左栏是书背：书库、折叠、竖排页签（全名），底部是账户头像（登录后）与 app 工具一列；和右栏同一块扁平的底，不另画底色，两栏之间一道淡细线；
// - 右栏是目录页：页名（章名）、目录式的二级切换（序号 + 全名 + 图标）、直达、本页工具（图标 + 全名，「过滤当前页」
//   「有限墙模式」排最前）；
// - 未登录时账户入口是横跨两栏的「腰封」（强调色整条，「连接在线平台」+ 平台 · 未登录），登录后退回书背里的头像按钮。
//   在线页签之外，Folia 页签也给（home.wideAccount）；窄缝与横条不画它。
// 跨 1100px 阈值或开关设置「首页宽信息条」时整条翻成另一套内容（bravaisSeamTarget 的 home-wide），这里不处理窄 / 宽之间的切换。

type PageAction = { id: string; priority?: number } & ({ tool: BravaisHomeTool } | { item: BravaisSeamMenuItem });

/** 本页工具最多几行（不含总在前面的「过滤当前页」「有限墙模式」）。 */
const PAGE_ACTION_ROWS = 4;
/** 宽版里总是成行、排在本页工具最前面的几项（窄缝里它们在「⋯」）。 */
const PINNED_PAGE_TOOLS: readonly BravaisHomeToolId[] = ['filter', 'finite-wall'];

/**
 * 本页的动作（本页签的工具 + 本地动作）：按优先级挑前四个直接成行，其余留给「⋯」。「过滤当前页」「有限墙模式」不再留在
 * 「⋯」，排在最前面，不占四行的名额。返回成行的动作，和交给工具格 / 「⋯」的那一份首页模型。
 */
export const splitWidePageActions = (home: BravaisHomeSeam) => {
    const { dock, page, app } = splitHomeTools(home.tools);
    const pinned = page.filter(tool => PINNED_PAGE_TOOLS.includes(tool.id)).length;
    const priorityOf = (id: BravaisHomeToolId) => {
        const index = PINNED_PAGE_TOOLS.indexOf(id);
        return index >= 0 ? index - PINNED_PAGE_TOOLS.length : quickPriority(id);
    };
    const candidates: PageAction[] = [
        ...page.map(tool => ({ id: tool.id, priority: priorityOf(tool.id), tool })),
        ...(home.menu ?? []).map(item => ({ id: item.id, priority: item.priority, item })),
    ];
    const { promoted, rest } = pickQuickCells(candidates, PAGE_ACTION_ROWS + pinned);
    // 工具格只剩固定的几格与 app 级入口，「⋯」里是没成行的本页动作。
    const remaining: BravaisHomeSeam = {
        ...home,
        tools: [...dock, ...rest.flatMap(entry => ('tool' in entry ? [entry.tool] : [])), ...app],
        menu: rest.flatMap(entry => ('item' in entry ? [entry.item] : [])),
    };
    return { promoted, remaining };
};

const ActionRow: React.FC<{ action: PageAction }> = ({ action }) => {
    if ('tool' in action) {
        const { tool } = action;
        const Icon = tool.busy ? quickBusyIcon(TOOL_ICONS[tool.id]) : TOOL_ICONS[tool.id];
        return (
            <button type="button" className={`bravais-wide-row${tool.pressed ? ' is-pressed' : ''}`} data-bravais-seam-action={tool.id}
                aria-pressed={tool.pressed} disabled={tool.disabled} title={tool.label} onClick={tool.run}>
                <Icon aria-hidden className={tool.busy ? 'animate-spin' : undefined} /><span>{tool.label}</span>
            </button>
        );
    }
    const { item } = action;
    const Icon = item.busy ? quickBusyIcon(item.icon ?? MoreHorizontal) : item.icon ?? MoreHorizontal;
    return (
        <button type="button" className="bravais-wide-row" data-bravais-seam-action={item.id} disabled={item.disabled} title={item.label} onClick={item.run}>
            <Icon aria-hidden className={item.busy ? 'animate-spin' : undefined} /><span>{item.label}</span>
        </button>
    );
};

/** 目录式的二级切换：序号 + 全名 + 图标，一项一行；选中项是强调色。 */
const TocSections: React.FC<{ home: BravaisHomeSeam; label?: string }> = ({ home, label }) => (
    <div className="bravais-wide-list" role="tablist" aria-label={label} aria-orientation="vertical">
        {(home.sections ?? []).map((section, index) => (
            <button key={section.key} type="button" role="tab" aria-selected={section.active} data-bravais-section={section.key}
                disabled={section.disabled} title={section.title ?? section.label}
                className={`bravais-wide-row is-toc${section.active ? ' is-active' : ''}`} onClick={() => home.onSelectSection?.(section.key)}>
                <span className="bravais-wide-toc-no" aria-hidden>{String(index + 1).padStart(2, '0')}</span>
                <span>{section.label}</span>
                <SectionIcon section={section} />
            </button>
        ))}
    </div>
);

/** 直达入口：图标 + 短名，一项一行。 */
const Jumps: React.FC<{
    shortcuts: readonly BravaisHomeShortcut[];
    entries: readonly BravaisHomeEntry[];
    label?: string;
    openShortcut?: (shortcut: BravaisHomeShortcut) => void;
}> = ({ shortcuts, entries, label, openShortcut }) => {
    const { t } = useTranslation();
    if (shortcuts.length === 0 && entries.length === 0) return null;
    const name = (shortcut: BravaisHomeShortcut) => (shortcut.special === 'fm-station' && shortcut.label
        ? shortcut.label
        : t(`libraryBravaisHome.special.${shortcut.special}`));
    return (
        <div className="bravais-wide-group" role="group" aria-label={label} data-bravais-shortcuts="">
            {label && <div className="bravais-wide-caption" aria-hidden>{label}</div>}
            <div className="bravais-wide-list">
                {shortcuts.map(shortcut => {
                    const Icon = BRAVAIS_SPECIAL_ICONS[shortcut.special];
                    return (
                        <button key={shortcut.special} type="button" className="bravais-wide-row is-jump"
                            data-bravais-seam-action={`shortcut-${shortcut.special}`} data-bravais-shortcut={shortcut.special}
                            aria-label={shortcut.label} title={shortcut.label}
                            onClick={() => (openShortcut ? openShortcut(shortcut) : shortcut.open())}>
                            <Icon aria-hidden /><span aria-hidden>{name(shortcut)}</span>
                        </button>
                    );
                })}
                {entries.map(entry => (
                    <button key={entry.id} type="button" className="bravais-wide-row is-jump"
                        data-bravais-seam-action={entry.id} aria-label={entry.label} title={entry.label} onClick={entry.run}>
                        <entry.icon aria-hidden /><span aria-hidden>{entry.label}</span>
                    </button>
                ))}
            </div>
        </div>
    );
};

/** 书背上的竖排页签：总是全名（宽版不需要窄缝的缩短阶梯）。 */
const SpineTabs: React.FC<{ title: string; tabs: readonly BravaisSeamTab[]; onSelect?: (key: string) => void }> = ({ title, tabs, onSelect }) => (
    <div className="bravais-seam-tabs" role="tablist" aria-label={title} aria-orientation="vertical">
        {tabs.map(tab => (
            <button key={tab.key} type="button" role="tab" aria-selected={tab.active} title={tab.title ?? tab.label} disabled={tab.disabled}
                data-bravais-tab={tab.key} className={`bravais-seam-home-tab${tab.active ? ' is-active' : ''}`} onClick={() => onSelect?.(tab.key)}>
                {tab.label}
            </button>
        ))}
    </div>
);

/** 未登录时的腰封：横跨书背与书页的一整条，「连接在线平台」+ 平台 · 状态；点它打开共用的登录窗口。 */
const Obi: React.FC<{ account: BravaisHomeAccount }> = ({ account }) => {
    const status = [account.providerLabel, account.detail].filter(Boolean).join(' · ');
    const label = `${account.connectLabel} · ${status}`;
    return (
        <div className="bravais-wide-obi" data-bravais-account-slot={account.providerId} data-bravais-account="guest">
            <button type="button" className="bravais-wide-obi-button" data-bravais-account-toggle="connect"
                aria-haspopup="dialog" aria-label={label} title={label} onClick={event => account.onOpen(event.currentTarget)}>
                <span className="bravais-wide-obi-mark" aria-hidden><Plug /></span>
                <span className="bravais-wide-obi-text" aria-hidden>
                    <strong>{account.connectLabel}</strong>
                    <small>{status}</small>
                </span>
            </button>
        </div>
    );
};

/** 登录后的账户入口：书背工具列最上面一颗头像按钮，点开同一个登录窗口。 */
const AccountButton: React.FC<{ account: BravaisHomeAccount }> = ({ account }) => {
    // 与窄缝的切换器同一个说法：平台 · 状态（无需登录、正在检查……），再接昵称。
    const label = `${account.toggleLabel} · ${[account.providerLabel, account.detail, account.nickname].filter(Boolean).join(' · ')}`;
    return (
        <div className="bravais-wide-account" data-bravais-account-slot={account.providerId}
            data-bravais-account={account.checking ? 'checking' : 'signed-in'}>
            <button type="button" className="bravais-wide-account-button" data-bravais-account-toggle="strip"
                aria-haspopup="dialog" aria-label={label} title={label} onClick={event => account.onOpen(event.currentTarget)}>
                <BravaisProviderAvatar providerId={account.providerId} name={account.providerLabel} avatarUrl={account.avatarUrl} />
            </button>
        </div>
    );
};

const BravaisSeamHomeWide: React.FC<{
    layer: BravaisLayer;
    setLevel: (level: BravaisSeamLevel) => void;
    openShortcut?: (shortcut: BravaisHomeShortcut) => void;
}> = ({ layer, setLevel, openShortcut }) => {
    const { t } = useTranslation();
    const { seam } = layer;
    const home = seam.home;
    const reveal = bravaisRevealMotion(useBravaisReducedTransitions());
    const filterEditing = useBravaisUiStore(state => state.filterEditing);
    if (!home) return null;
    const tabs = seam.tabs ?? [];
    const active = tabs.find(tab => tab.active);
    const account = home.account ?? home.wideAccount ?? null;
    const { promoted, remaining } = splitWidePageActions(home);
    const foldLabel = t('libraryBravais.seamFold');

    return (
        <div className={`bravais-seam-home bravais-seam-home-wide${account?.guest ? ' has-obi' : ''}`} data-bravais-home-seam data-bravais-home-wide="">
            {/* 书背一栏与目录页同一块扁平的底；这一层画两栏之间的分隔线与天头细线。地脚细线跟着工具列。 */}
            <div className="bravais-wide-spine" aria-hidden><span className="bravais-wide-spine-head" /></div>
            <div className="bravais-wide-rail">
                <div className="bravais-seam-home-title">{seam.title}</div>
                <button type="button" className="bravais-seam-icon" data-bravais-seam-action="hide" onClick={() => setLevel('hidden')}
                    aria-label={foldLabel} title={foldLabel}>
                    <FoldHorizontal aria-hidden />
                </button>
                <SpineTabs title={seam.title} tabs={tabs} onSelect={seam.onSelectTab} />
            </div>
            <div className="bravais-wide-page">
                <div className="bravais-wide-heading">{active?.label}</div>
                <AnimatePresence initial={false}>
                    {home.scan && <motion.div key="scan" className="bravais-wide-note" data-bravais-scan {...reveal}>{home.scan}</motion.div>}
                </AnimatePresence>
                {home.sections && home.sections.length > 0 && <TocSections home={home} label={seam.meta} />}
                <AnimatePresence initial={false}>
                    {home.manage && (
                        <motion.div key="manage" className="bravais-seam-manage" data-bravais-manage={home.manage.mode} {...reveal}>
                            <span>{home.manage.title}</span>
                            <button type="button" aria-pressed={home.manage.mode === 'manage-hidden-only'} data-bravais-seam-action="hidden-only"
                                className={home.manage.mode === 'manage-hidden-only' ? 'is-active' : undefined} onClick={home.manage.onToggleHiddenOnly}>
                                {home.manage.mode === 'manage-hidden-only' && <Check aria-hidden />}{home.manage.hiddenOnlyLabel}
                            </button>
                            <button type="button" data-bravais-seam-action="manage-done" onClick={home.manage.onDone}>{home.manage.doneLabel}</button>
                        </motion.div>
                    )}
                </AnimatePresence>
                {seam.status && (
                    <BravaisSeamFlipText as="div" axis="y" flipKey={seam.status} className="bravais-wide-note" data-bravais-seam-status>{seam.status}</BravaisSeamFlipText>
                )}
                <Jumps shortcuts={home.shortcuts ?? []} entries={home.entries ?? []} label={home.shortcutsLabel} openShortcut={openShortcut} />
            </div>
            <div className="bravais-wide-rail-foot">
                {account && !account.guest && <AccountButton account={account} />}
                <BravaisSeamHomeTools home={remaining} compact={false} onExpand={() => setLevel('full')} onOpenShortcut={openShortcut} pageLimit={0} noticeDot />
            </div>
            <div className="bravais-wide-page-foot">
                <AnimatePresence initial={false}>
                    {seam.filter && (filterEditing || seam.filter.query) && (
                        <motion.div key="filter" {...reveal}>
                            <BravaisSeamFilterField filter={seam.filter} variant="home" />
                        </motion.div>
                    )}
                </AnimatePresence>
                {promoted.length > 0 && (
                    <div className="bravais-wide-group" role="group" aria-label={home.pageToolsLabel} data-bravais-page-tools="">
                        <div className="bravais-wide-caption" aria-hidden>{home.pageToolsLabel}</div>
                        <div className="bravais-wide-list">{promoted.map(action => <ActionRow key={action.id} action={action} />)}</div>
                    </div>
                )}
            </div>
            {/* 腰封画在最底下（grid 第三行），DOM 也排最后：方向键与 Tab 的顺序跟着画面从上到下。 */}
            {account?.guest && <Obi account={account} />}
        </div>
    );
};

export default BravaisSeamHomeWide;
