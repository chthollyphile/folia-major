import React from 'react';
import { useTranslation } from 'react-i18next';
import { Loader2, Puzzle } from 'lucide-react';
import type { TFunction } from 'i18next';
import ThemedDialog from '../shared/ThemedDialog';
import { SheetButton } from '../shared/Sheet';
import { translateModError } from '../../mods/manager/modErrors';
import { useThemeSettingsStore } from '../../stores/useThemeSettingsStore';
import { externalSourceName } from './externalSourceName';
import {
    closeExternalSourcesPrompt,
    dismissExternalSourcesPrompt,
    installFromExternalSourcesPrompt,
    openExternalSourceMarket,
    useExternalSourcesNoticeStore,
} from './externalSourcesNotice';

// src/components/external-sources/ExternalSourcesPrompt.tsx
// The notice for a source Folia no longer ships (externalSourcesNotice.ts says when it shows and what each answer
// does): Folia does not carry it any more, a community-maintained third-party mod can take it over, and the sign-in
// and songs kept here are still there. Install, open the mod market, or do not remind me. It may be closed while it
// installs: the install goes on, and a toast says how it ended.

// A failed install in words: the catalog not listing the mod yet gets a sentence of its own.
const failureText = (t: TFunction, error: string): string => (
    error === 'market-mod-not-found'
        ? t('externalSources.notListed')
        : t('externalSources.installFailed', { reason: translateModError(t, error, 'install-failed') })
);

export const ExternalSourcesPrompt: React.FC = () => {
    const { t } = useTranslation();
    const isDaylight = useThemeSettingsStore(state => state.isDaylight);
    const isOpen = useExternalSourcesNoticeStore(state => state.isOpen);
    const item = useExternalSourcesNoticeStore(state => state.items.at(0) ?? null);
    const installing = useExternalSourcesNoticeStore(state => state.installing);
    const error = useExternalSourcesNoticeStore(state => state.error);
    const name = item ? externalSourceName(t, item.sourceId) : '';

    return (
        <ThemedDialog
            isOpen={isOpen && item !== null}
            onClose={closeExternalSourcesPrompt}
            isDaylight={isDaylight}
            size="m"
            title={t('externalSources.title', { name })}
            description={item?.reason === 'onboarding' ? t('externalSources.onboardingDescription', { name }) : t('externalSources.description', { name })}
            footerNote={installing || (error !== null && item?.reason === 'used') ? (
                <span className="text-[11px] leading-[17px] text-[color:var(--st-t3)]">
                    {installing ? t('externalSources.closeWhileInstallingHint') : t('externalSources.askAgainHint')}
                </span>
            ) : null}
            footer={(
                <>
                    <SheetButton data-testid="external-sources-dismiss" onClick={dismissExternalSourcesPrompt} disabled={installing}>
                        {t('externalSources.dismiss')}
                    </SheetButton>
                    <SheetButton data-testid="external-sources-market" onClick={openExternalSourceMarket} disabled={installing}>
                        {t('externalSources.openMarket')}
                    </SheetButton>
                    <SheetButton data-testid="external-sources-install" variant="primary" onClick={() => { void installFromExternalSourcesPrompt(); }} disabled={installing}>
                        {installing ? t('externalSources.installing') : t('externalSources.install')}
                    </SheetButton>
                </>
            )}
        >
            <div data-testid="external-sources-prompt" data-external-source={item?.sourceId} className="flex flex-col gap-2">
                <div className="flex items-start gap-3 rounded-2xl bg-[var(--st-fill)] px-4 py-3">
                    {installing
                        ? <Loader2 className="mt-0.5 h-4 w-4 shrink-0 animate-spin text-[color:var(--st-accent)]" />
                        : <Puzzle className="mt-0.5 h-4 w-4 shrink-0 text-[color:var(--st-accent)]" />}
                    <span className="min-w-0 flex-1">
                        <span className="block text-sm font-medium text-[color:var(--st-t1)]">{t('externalSources.modTitle', { name })}</span>
                        <span className="mt-0.5 block text-xs leading-relaxed text-[color:var(--st-t2)]">{t('externalSources.modBody', { name })}</span>
                    </span>
                </div>
                {error !== null && (
                    <p role="alert" data-testid="external-sources-error" className="px-1 text-xs leading-relaxed text-[color:var(--st-err)]">
                        {failureText(t, error)}
                    </p>
                )}
            </div>
        </ThemedDialog>
    );
};
