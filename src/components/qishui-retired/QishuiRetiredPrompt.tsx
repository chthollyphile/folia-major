import React from 'react';
import { useTranslation } from 'react-i18next';
import { Archive, ArrowRight, Loader2, MonitorSmartphone, Store } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import ThemedDialog from '../shared/ThemedDialog';
import { SheetButton } from '../shared/Sheet';
import { translateModError } from '../../mods/manager/modErrors';
import { useThemeSettingsStore } from '../../stores/useThemeSettingsStore';
import {
    canUseQishuiReplacementMod,
    closeQishuiRetiredPrompt,
    keepOldQishui,
    openAwesomeFoliaMods,
    openQishuiReplacementMod,
    useQishuiRetiredStore,
} from './qishuiRetiredNotice';

// src/components/qishui-retired/QishuiRetiredPrompt.tsx
// The one-time notice that the built-in Qishui source was removed (qishuiRetiredNotice.ts says when it shows and
// what each answer does): why, and the ways on.

export const QishuiRetiredPrompt: React.FC = () => {
    const { t } = useTranslation();
    const isDaylight = useThemeSettingsStore(state => state.isDaylight);
    const isOpen = useQishuiRetiredStore(state => state.isOpen);
    const keeping = useQishuiRetiredStore(state => state.keeping);
    const keepError = useQishuiRetiredStore(state => state.keepError);
    const showsReplacement = canUseQishuiReplacementMod();

    return (
        <ThemedDialog
            isOpen={isOpen}
            onClose={closeQishuiRetiredPrompt}
            isDaylight={isDaylight}
            size="m"
            title={t('qishuiRetired.title')}
            description={t('qishuiRetired.description')}
            closeDisabled={keeping}
            closeDisabledTitle={t('qishuiRetired.keepInstalling')}
            footerNote={(
                <span className="text-[11px] leading-[17px] text-[color:var(--st-t3)]">
                    {keepError === null ? t('qishuiRetired.signedOutHint') : null}
                </span>
            )}
            footer={(
                <SheetButton data-testid="qishui-retired-close" onClick={closeQishuiRetiredPrompt} disabled={keeping}>
                    {t('qishuiRetired.close')}
                </SheetButton>
            )}
        >
            <div data-testid="qishui-retired-prompt" className="flex flex-col gap-2">
                <WayOn
                    icon={keeping ? Loader2 : Archive}
                    spinning={keeping}
                    title={t('qishuiRetired.keepTitle')}
                    body={t('qishuiRetired.keepBody')}
                    action={keeping ? t('qishuiRetired.keepInstalling') : t('qishuiRetired.keepAction')}
                    onClick={() => { void keepOldQishui(); }}
                    disabled={keeping}
                    testId="qishui-retired-keep"
                />
                {keepError !== null && (
                    <p role="alert" data-testid="qishui-retired-keep-error" className="px-1 text-xs leading-relaxed text-[color:var(--st-err)]">
                        {t('qishuiRetired.keepFailed', { reason: translateModError(t, keepError, 'install-failed') })}
                    </p>
                )}
                {showsReplacement && (
                    <WayOn
                        icon={MonitorSmartphone}
                        title={t('qishuiRetired.smtcTitle')}
                        body={t('qishuiRetired.smtcBody')}
                        action={t('qishuiRetired.smtcAction')}
                        onClick={openQishuiReplacementMod}
                        disabled={keeping}
                        testId="qishui-retired-smtc"
                    />
                )}
                <WayOn
                    icon={Store}
                    title={t('qishuiRetired.awesomeTitle')}
                    body={t('qishuiRetired.awesomeBody')}
                    action={t('qishuiRetired.awesomeAction')}
                    onClick={openAwesomeFoliaMods}
                    disabled={keeping}
                    testId="qishui-retired-awesome"
                />
            </div>
        </ThemedDialog>
    );
};

const WayOn: React.FC<{
    icon: LucideIcon;
    spinning?: boolean;
    title: string;
    body: string;
    action: string;
    onClick: () => void;
    disabled: boolean;
    testId: string;
}> = ({ icon: Icon, spinning = false, title, body, action, onClick, disabled, testId }) => (
    <button
        type="button"
        data-testid={testId}
        onClick={onClick}
        disabled={disabled}
        className="flex w-full items-start gap-3 rounded-2xl bg-[var(--st-fill)] px-4 py-3 text-left transition-colors enabled:hover:bg-[var(--st-fill2)] disabled:opacity-60"
    >
        <Icon className={`mt-0.5 h-4 w-4 shrink-0 text-[color:var(--st-accent)] ${spinning ? 'animate-spin' : ''}`} />
        <span className="min-w-0 flex-1">
            <span className="block text-sm font-medium text-[color:var(--st-t1)]">{title}</span>
            <span className="mt-0.5 block text-xs leading-relaxed text-[color:var(--st-t2)]">{body}</span>
            <span className="mt-1.5 inline-flex items-center gap-1 text-xs font-medium text-[color:var(--st-accent)]">
                {action}
                <ArrowRight className="h-3 w-3" />
            </span>
        </span>
    </button>
);
