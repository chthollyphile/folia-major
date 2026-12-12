import React from 'react';
import { useTranslation } from 'react-i18next';
import { Download, Store } from 'lucide-react';
import { setStatusMessage } from '../../../../../stores/useStatusMessageStore';
import { externalSourceName } from '../../../../external-sources/externalSourceName';
import {
    installExternalSourceMod,
    installFailureText,
    requestModsQuery,
    SOURCE_MODS_QUERY,
    useExternalSourceInstalls,
    type ExternalSourceTarget,
} from '../../../../external-sources/externalSourceInstall';
import { PlatformMark } from '../../../../login/PlatformMark';
import { Button, Row } from '../../kit';

// src/components/modal/settings/pages/sources/UnheldExternalSourceRow.tsx
// A row of "Settings → Sources" for a source Folia no longer ships that nothing holds (externalSourceHolders.ts): its
// name and "not installed", the button that installs its recommended mod (externalSourceInstall.ts, the same install
// as the external sources notice; its state is shared, so an install the notice started shows here too), and a way to
// the source mods in the mod market. Once the mod holds the source, the page draws it as a source row instead.

const installedText = (t: (key: string, options?: Record<string, unknown>) => string, name: string, switchedOn: boolean) => (
    switchedOn ? t('externalSources.installedToast', { name }) : t('sourcesSettings.externalInstalledOff', { name })
);

type UnheldExternalSourceRowProps = {
    target: ExternalSourceTarget;
    /** Opens the mods window over this page (closing it comes back here). */
    onOpenModsWindow: () => void;
};

export const UnheldExternalSourceRow: React.FC<UnheldExternalSourceRowProps> = ({ target, onOpenModsWindow }) => {
    const { t } = useTranslation();
    const installing = useExternalSourceInstalls(state => state.running.has(target.sourceId));
    const failure = useExternalSourceInstalls(state => state.failed[target.sourceId] ?? null);
    const name = externalSourceName(t, target.sourceId);

    const install = async () => {
        const outcome = await installExternalSourceMod(target);
        if (outcome.kind === 'installed') {
            setStatusMessage({ type: outcome.switchedOn ? 'success' : 'info', text: installedText(t, name, outcome.switchedOn) });
        }
    };

    const hint = installing
        ? t('sourcesSettings.externalInstalling')
        : failure !== null
            ? installFailureText(t, failure)
            : t('externalSources.thirdPartyTag');

    return (
        <Row
            label={(
                <span className="inline-flex min-w-0 items-center gap-2" data-unheld-source={target.sourceId}>
                    <PlatformMark providerId={target.sourceId} label={name} size={18} />
                    <span className="truncate">{t('sourcesSettings.externalMissing', { name })}</span>
                </span>
            )}
            hint={hint}
        >
            <Button
                variant="quiet"
                icon={Store}
                tip={t('sourcesSettings.externalFindMods')}
                onClick={() => {
                    requestModsQuery(SOURCE_MODS_QUERY);
                    onOpenModsWindow();
                }}
            />
            <Button icon={Download} disabled={installing} onClick={() => void install()}>
                {installing ? t('sourcesSettings.externalInstalling') : t('sourcesSettings.externalInstall')}
            </Button>
        </Row>
    );
};
