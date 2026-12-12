import React from 'react';
import { useTranslation } from 'react-i18next';
import { ArrowRight, Download, Eraser, Loader2, Store } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import ThemedDialog from '../shared/ThemedDialog';
import { SheetButton } from '../shared/Sheet';
import { useThemeSettingsStore } from '../../stores/useThemeSettingsStore';
import { sourceErrorReason } from '../modal/settings/pages/sources/sourcesModel';
import { installFailureText, useExternalSourceInstalls } from './externalSourceInstall';
import { externalSourceName } from './externalSourceName';
import {
    closeExternalSourcesPrompt,
    installFromExternalSourcesPrompt,
    openExternalSourceMarket,
    removeFromExternalSourcesPrompt,
    useExternalSourcesNoticeStore,
} from './externalSourcesNotice';
import { useRecommendedModName } from './useRecommendedModName';

// src/components/external-sources/ExternalSourcesPrompt.tsx
// The notice for a source Folia no longer ships (externalSourcesNotice.ts says when it shows and what each answer
// does), laid out as the Qishui notice is: one card per way on (remove it, download the recommended mod, find more in
// the mod market) and one button to close it ("got it": answered, see the notice). One source at a time. It may be
// closed while it installs: the install goes on, and a toast says how it ended.

export const ExternalSourcesPrompt: React.FC = () => {
    const { t, i18n } = useTranslation();
    const isDaylight = useThemeSettingsStore(state => state.isDaylight);
    const isOpen = useExternalSourcesNoticeStore(state => state.isOpen);
    const item = useExternalSourcesNoticeStore(state => state.items.at(0) ?? null);
    const installing = useExternalSourcesNoticeStore(state => state.installing);
    const error = useExternalSourcesNoticeStore(state => state.error);
    const removing = useExternalSourcesNoticeStore(state => state.removing);
    const removeError = useExternalSourcesNoticeStore(state => state.removeError);
    const shown = isOpen && item !== null;
    const modName = useRecommendedModName(shown ? item.awesome : null);
    const name = item ? externalSourceName(t, item.sourceId) : '';
    // Its mod being installed from elsewhere ("Settings → Sources") counts too: it may not be removed meanwhile.
    const installRunning = useExternalSourceInstalls(state => (item ? state.running.has(item.sourceId) : false));
    const busy = installing || removing || installRunning;
    const failed = error !== null || removeError !== null;

    return (
        <ThemedDialog
            isOpen={shown}
            onClose={closeExternalSourcesPrompt}
            isDaylight={isDaylight}
            size="m"
            title={t('externalSources.title', { name })}
            description={item?.reason === 'onboarding' ? t('externalSources.onboardingDescription', { name }) : t('externalSources.description', { name })}
            closeDisabled={removing}
            closeDisabledTitle={t('externalSources.removing')}
            footerNote={(
                <span className="text-[11px] leading-[17px] text-[color:var(--st-t3)]">
                    {installing ? t('externalSources.closeWhileInstallingHint') : failed ? t('externalSources.askAgainHint') : t('externalSources.laterHint')}
                </span>
            )}
            footer={(
                <SheetButton data-testid="external-sources-close" onClick={closeExternalSourcesPrompt} disabled={removing}>
                    {t('externalSources.close')}
                </SheetButton>
            )}
        >
            <div data-testid="external-sources-prompt" data-external-source={item?.sourceId} className="flex flex-col gap-2">
                {item?.reason === 'used' && (
                    <WayOn
                        icon={removing ? Loader2 : Eraser}
                        spinning={removing}
                        title={t('externalSources.removeTitle', { name })}
                        body={t('externalSources.removeBody', { name })}
                        action={removing ? t('externalSources.removing') : t('externalSources.removeAction')}
                        onClick={() => { void removeFromExternalSourcesPrompt(); }}
                        disabled={busy}
                        testId="external-sources-remove"
                    />
                )}
                {removeError !== null && (
                    <p role="alert" data-testid="external-sources-remove-error" className="px-1 text-xs leading-relaxed text-[color:var(--st-err)]">
                        {t('externalSources.removeFailed', { reason: sourceErrorReason(removeError, key => t(key), key => i18n.exists(key)) })}
                    </p>
                )}
                <WayOn
                    icon={installing ? Loader2 : Download}
                    spinning={installing}
                    title={t('externalSources.installTitle')}
                    body={modName ?? item?.awesome ?? ''}
                    tag={t('externalSources.thirdPartyTag')}
                    action={installing ? t('externalSources.installing') : t('externalSources.installAction')}
                    onClick={() => { void installFromExternalSourcesPrompt(); }}
                    disabled={busy}
                    testId="external-sources-install"
                />
                {error !== null && (
                    <p role="alert" data-testid="external-sources-error" className="px-1 text-xs leading-relaxed text-[color:var(--st-err)]">
                        {installFailureText(t, error)}
                    </p>
                )}
                <WayOn
                    icon={Store}
                    title={t('externalSources.marketTitle')}
                    body={t('externalSources.marketBody')}
                    action={t('externalSources.marketAction')}
                    onClick={openExternalSourceMarket}
                    disabled={busy}
                    testId="external-sources-market"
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
    /** A short mark after the body (the recommended mod comes from a third party). */
    tag?: string;
    action: string;
    onClick: () => void;
    disabled: boolean;
    testId: string;
}> = ({ icon: Icon, spinning = false, title, body, tag, action, onClick, disabled, testId }) => (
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
            <span className="mt-0.5 flex flex-wrap items-center gap-1.5 text-xs leading-relaxed text-[color:var(--st-t2)]">
                <span className="min-w-0">{body}</span>
                {tag && <span className="rounded-md bg-[var(--st-fill2)] px-1.5 text-[11px] leading-[18px] text-[color:var(--st-t3)]">{tag}</span>}
            </span>
            <span className="mt-1.5 inline-flex items-center gap-1 text-xs font-medium text-[color:var(--st-accent)]">
                {action}
                <ArrowRight className="h-3 w-3" />
            </span>
        </span>
    </button>
);
