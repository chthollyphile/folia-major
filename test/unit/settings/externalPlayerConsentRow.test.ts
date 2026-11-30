// @vitest-environment jsdom
import React, { act } from 'react';
import type * as ReactI18next from 'react-i18next';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import IntegrationPage from '@/components/modal/settings/pages/IntegrationPage';
import { SettingsPageContext, type SettingsPageContextValue } from '@/components/modal/settings/pages/settingsPageContext';
import en from '@/i18n/locales/en';
import inLocale from '@/i18n/locales/in';
import viLocale from '@/i18n/locales/vi';
import zhCN from '@/i18n/locales/zh-CN';

// test/unit/settings/externalPlayerConsentRow.test.ts
// 「允许 Folia 重启外部播放器」这一行在主进程答不出状态时要说清是读不到：开关画成关、说明还写着
// 「关掉这一项会怎样」都等于把一个没读到过的回答说成没同意过。后者尤其误导——用的人会以为撤销过。
// 四份语言都要有这两句话，且共用设置页上不点名平台。

const KEY = 'options.externalPlayerRestartConsentUnread';

const LOCALES = { 'zh-CN': zhCN, en, in: inLocale, vi: viLocale };

// The page's own text is the keys here: what is pinned is which key the row asks for.
vi.mock('react-i18next', async importOriginal => {
    const actual = await importOriginal<typeof ReactI18next>();
    return { ...actual, useTranslation: () => ({ t: (key: string) => key }) };
});

let root: Root | null = null;
let host: HTMLDivElement;

/** The settings dialog's view props, with nothing that the consent row reads from them. */
const viewProps = {
    integration: {
        navidrome: {
            navidromeConfigured: false, navidromeEnabled: false, navidromePassword: '', navidromeServerProfile: null,
            navidromeTestStatus: 'idle', navidromeUrl: '', navidromeUsername: '', navidromeCanRestorePreset: false,
            navidromeRestoreFailed: false, navidromeRestoring: false, navidromeUsesPreset: false,
            onRestoreNavidromePreset: () => {}, onClearNavidrome: () => {}, onToggleNavidrome: () => {},
            setNavidromePassword: () => {}, setNavidromeUrl: () => {}, setNavidromeUsername: () => {},
            testNavidromeConnection: () => {},
        },
        discord: { enabled: false, onToggle: () => {} },
        lyricApi: { status: null },
        stage: { nowPlayingConnectionStatus: 'disconnected' },
    },
} as unknown as SettingsPageContextValue['viewProps'];

/** `answer` is what the main process says about the agreement; null is a channel that answers nothing. */
const render = async (answer: boolean | null) => {
    Object.defineProperty(window, 'electron', {
        value: {
            platform: 'win32',
            saveSettings: vi.fn(),
            externalPlayerRestartConsent: vi.fn(async () => (answer === null ? undefined : answer)),
        },
        configurable: true,
        writable: true,
    });
    const value = {
        isElectron: true,
        viewProps,
        onToggleTransparentPlayerBackground: () => {},
        themeControls: {},
    } as unknown as SettingsPageContextValue;
    if (!root) {
        host = document.createElement('div');
        document.body.append(host);
        root = createRoot(host);
    }
    await act(async () => {
        root!.render(React.createElement(SettingsPageContext.Provider, { value }, React.createElement(IntegrationPage)));
    });
};

/** The row of the restart consent, and the switch in it. */
const row = () => host.querySelector<HTMLElement>('[data-settings-row="externalPlayerRestartConsent"]')!;
const switchIn = () => row().querySelector<HTMLButtonElement>('[role="switch"]')!;

beforeAll(() => { (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true; });
beforeEach(() => { window.localStorage.clear(); });
afterEach(async () => {
    await act(async () => { root?.unmount(); });
    host?.remove();
    root = null;
    vi.clearAllMocks();
    delete (window as any).electron;
});

describe('the restart consent row', () => {
    it('says the state could not be read, instead of describing a switch that is off', async () => {
        await render(null);
        const text = row().textContent ?? '';
        expect(text).toContain(KEY);
        expect(text).not.toContain('options.externalPlayerRestartConsentDesc');
        expect(switchIn().disabled).toBe(true);
    });

    it('describes the switch again once the answer is there', async () => {
        await render(true);
        const text = row().textContent ?? '';
        expect(text).toContain('options.externalPlayerRestartConsentDesc');
        expect(text).not.toContain(KEY);
        expect(switchIn().disabled).toBe(false);
        expect(switchIn().getAttribute('aria-checked')).toBe('true');
    });

    it('says what it means in every language, and names no platform', async () => {
        const PLATFORM_NAMES = /spotify|netease|qq|kugou|bodian|youtube|apple music|qishui|fnmusic/i;
        for (const [language, locale] of Object.entries(LOCALES)) {
            const text = (locale.options as Record<string, string>).externalPlayerRestartConsentUnread;
            expect(text, language).toBeTruthy();
            expect(text, language).not.toMatch(PLATFORM_NAMES);
        }
        expect(zhCN.options.externalPlayerRestartConsentUnread).toBe('读不到当前状态，暂时无法修改');
    });
});

// 这一行同时是命令面板里的一条命令：仓库的规矩是这类开关都进命令面板（它上头的四条已经在里面）。
// 命令读的是主进程记着的那个答案，所以每次按下都先问一次再翻：问不到就说读不到，不能把「问不到」
// 当成「没同意过」顺手记下一次同意。
describe('the same switch in the command palette', () => {
    /** Every command id of that player, in the order the settings page lists them. */
    const SIBLINGS = [
        'external-player-wake-on-launch',
        'external-player-close-on-quit',
        'external-player-hold-media-keys',
        'external-player-system-audio-spectrum',
        'external-player-restart-consent',
    ];

    const load = async () => {
        vi.resetModules();
        const { settingsCommands } = await import('@/components/command-palette/commands/settingsCommands');
        return (id: string) => settingsCommands.find(command => command.id === id)!;
    };

    const context = () => ({ shared: { t: (key: string, fallback?: string) => fallback ?? key, setStatusMsg: vi.fn() } });

    const withChannel = (answer: boolean | null, flipTo?: boolean) => {
        Object.defineProperty(window, 'electron', {
            value: {
                platform: 'win32',
                externalPlayerRestartConsent: vi.fn(async (grant?: boolean) => {
                    if (flipTo === undefined) return answer === null ? undefined : answer;
                    return typeof grant === 'boolean' ? grant : flipTo;
                }),
            },
            configurable: true,
            writable: true,
        });
    };

    it('ships every one of those switches as a Windows command, this one included', async () => {
        const find = await load();
        for (const id of SIBLINGS) {
            const command = find(id);
            expect(command, id).toBeDefined();
            expect(command.platform, id).toEqual(['win']);
        }
    });

    it('turns the answer off when the main process says it was given', async () => {
        withChannel(true);
        const find = await load();
        const shared = context();
        await expect(find('external-player-restart-consent').execute('', shared as never)).resolves.toBe(true);
        expect(window.electron!.externalPlayerRestartConsent).toHaveBeenCalledWith(false);
        expect(shared.shared.setStatusMsg).not.toHaveBeenCalled();
    });

    it('turns the answer on when there was none yet', async () => {
        withChannel(false);
        const find = await load();
        await expect(find('external-player-restart-consent').execute('', context() as never)).resolves.toBe(true);
        expect(window.electron!.externalPlayerRestartConsent).toHaveBeenCalledWith(true);
    });

    it('changes nothing, and says why, when the main process does not answer', async () => {
        withChannel(null);
        const find = await load();
        const shared = context();
        await expect(find('external-player-restart-consent').execute('', shared as never)).resolves.toBe(false);
        // Only the read: nothing was written, so no agreement was recorded on a question nobody answered.
        expect(window.electron!.externalPlayerRestartConsent).toHaveBeenCalledTimes(1);
        expect(window.electron!.externalPlayerRestartConsent).toHaveBeenCalledWith();
        expect(shared.shared.setStatusMsg).toHaveBeenCalledWith({
            type: 'error',
            text: 'The current state could not be read, so this cannot be changed for now',
        });
    });

    it('is titled the way the settings row is, in every language, and names no platform', async () => {
        const PLATFORM_NAMES = /spotify|netease|qq|kugou|bodian|youtube|apple music|qishui|fnmusic/i;
        for (const [language, locale] of Object.entries(LOCALES)) {
            const command = (locale.commandPalette.commands as Record<string, { title: string; description: string }>)[
                'external-player-restart-consent'
            ];
            expect(command, language).toBeTruthy();
            expect(command.title, language).toBe(locale.options.externalPlayerRestartConsent);
            expect(command.description, language).toBeTruthy();
            expect(command.description, language).not.toMatch(PLATFORM_NAMES);
        }
    });
});
