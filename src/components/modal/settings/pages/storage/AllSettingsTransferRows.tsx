import React, { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { setStatusMessage } from '../../../../../stores/useStatusMessageStore';
import {
    buildSettingsBundle,
    downloadTextFile,
    serializeSettingsBundle,
    SETTINGS_BUNDLE_FILE_NAME,
} from '../../../../../services/settingsTransfer/settingsBundle';

import type { SettingsGroupId } from '../../../../../services/settingsTransfer/settingsCatalog';
import {
    applySettingsImport,
    plannedChangeTotal,
    planSettingsImport,
    type SettingsImportPlan,
} from '../../../../../services/settingsTransfer/settingsImportPlan';
import { useSettingsPage } from '../settingsPageContext';
import { Button, CopyButton, Row, Status, TextArea, useSettingsKitTheme } from '../../kit';
import type { ImportPlan } from '../../../../../utils/appearanceImportPlan';
import AllSettingsImportDialog from './AllSettingsImportDialog';
import { O } from './options';
import { applyImportedConfig, buildCurrentConfig, planConfigImport, type ExportThemeChoice } from './visualConfigTransfer';

// src/components/modal/settings/pages/storage/AllSettingsTransferRows.tsx
// The rows of the 全部设置 group: saving every portable setting as one JSON file, and taking one.
//
// This is not the visual config code beside it. That shortcode is shared with the web build's OBS
// quick import and keeps its shape; this file is a wider document that also carries the functional
// settings and the installed mods. Credentials are in neither: they are not stored under any key
// the catalog names.
//
// A paste or a picked file is read before it is taken: the dialog lists what would change, group by
// group, and only the groups picked are written. The page then reloads once, because most stores
// read their stored value when they are created.

/** The largest settings file that is read: a bundle of every setting is a few hundred kilobytes at most. */
const SETTINGS_FILE_MAX_BYTES = 4 * 1024 * 1024;

export const AllSettingsTransferRows: React.FC = () => {
    const { t } = useTranslation();
    const { isDaylight } = useSettingsKitTheme();
    const { viewProps } = useSettingsPage();
    const theme = viewProps.appearance;
    // The theme a copied appearance carries: follow what is on screen, as the config-code row does.
    const exportThemeType: ExportThemeChoice = theme.bgMode === 'ai' && theme.aiTheme
        ? 'ai'
        : theme.customTheme ? 'custom' : 'none';
    const [importText, setImportText] = useState('');
    const [pendingPlan, setPendingPlan] = useState<SettingsImportPlan | null>(null);
    const [pendingAppearance, setPendingAppearance] = useState<{ config: unknown; plan: ImportPlan } | null>(null);
    const [exporting, setExporting] = useState(false);
    /** A file of the wrong kind or too large: said by the row rather than only in the toast, so the reason
     *  stays on screen while the person picks another file. */
    const [fileError, setFileError] = useState<string | null>(null);
    const fileInputRef = useRef<HTMLInputElement>(null);

    // The bundle is built on the press: reading every catalog key costs a moment and must reflect
    // what is stored now, not what was stored when the page opened.
    const buildBundle = async () => {
        setExporting(true);
        try {
            // The visual config travels in the same file, through its own document. Building it
            // here reads the stores at press time, so the file holds what is on screen now.
            const appearance = buildCurrentConfig(theme, exportThemeType);
            return await buildSettingsBundle(appearance);
        } finally {
            setExporting(false);
        }
    };

    const download = () => {
        void buildBundle()
            .then(bundle => {
                downloadTextFile(serializeSettingsBundle(bundle), SETTINGS_BUNDLE_FILE_NAME);
                setStatusMessage({ type: 'success', text: t('options.allSettingsExported') });
            })
            .catch((error: unknown) => {
                console.error('[SettingsTransfer] Export failed', error);
                setStatusMessage({ type: 'error', text: t('options.allSettingsExportFailed') });
            });
    };

    // Plan a bundle: the settings rows come from the service, the visual config through its own
    // existing planner. The plan holds only a count for the latter; the dialog shows it as a group.
    const planBundle = (text: string): SettingsImportPlan => {
        const plan = planSettingsImport(text);
        setPendingAppearance(null);
        if (plan.appearance) {
            try {
                const appearance = planConfigImport(JSON.stringify(plan.appearance), theme);
                plan.appearanceChangeCount = appearance.plan.changes.length;
                setPendingAppearance(appearance);
            } catch (error) {
                console.warn('[SettingsTransfer] Could not read the visual config in the bundle', error);
            }
        }
        return plan;
    };

    const preview = () => {
        try {
            setPendingPlan(planBundle(importText));
        } catch (error) {
            console.error('[SettingsTransfer] Could not read the bundle', error);
            setStatusMessage({ type: 'error', text: t('options.allSettingsImportUnreadable') });
        }
    };

    // A picked file is read only when a file picker can read one; a test environment has none. The
    // toast says why an otherwise silent pick would do nothing.
    const readSettingsFile = (file: File): void => {
        setFileError(null);
        // Refused before it is read: a file this large is not a settings bundle, and reading it whole
        // into the page would only stall the settings window.
        if (file.size > SETTINGS_FILE_MAX_BYTES) {
            setFileError(t('options.allSettingsFileTooLarge'));
            setStatusMessage({ type: 'error', text: t('options.allSettingsFileTooLarge') });
            return;
        }
        if (typeof FileReader !== 'function') {
            console.warn('[SettingsTransfer] This environment cannot read a file');
            setStatusMessage({ type: 'error', text: t('options.allSettingsImportUnreadable') });
            return;
        }
        const reader = new FileReader();
        reader.onload = () => {
            const text = typeof reader.result === 'string' ? reader.result : '';
            setImportText(text);
            // Planned at once: the file was picked so that it could be taken, and the dialog is where
            // "this is not a settings file" and "nothing differs" are said.
            try {
                setPendingPlan(planBundle(text));
            } catch (error) {
                console.error('[SettingsTransfer] Could not read the bundle', error);
                setFileError(t('options.allSettingsImportUnreadable'));
                setStatusMessage({ type: 'error', text: t('options.allSettingsImportUnreadable') });
            }
        };
        reader.onerror = () => {
            console.error('[SettingsTransfer] Could not read the file', reader.error);
            setStatusMessage({ type: 'error', text: t('options.allSettingsImportUnreadable') });
        };
        reader.readAsText(file);
    };

    const apply = (groups: Array<SettingsGroupId | 'visualConfig'>) => {
        if (!pendingPlan) {
            return;
        }
        try {
            const settingsGroups = groups.filter((group): group is SettingsGroupId => group !== 'visualConfig');
            let written = applySettingsImport(pendingPlan, settingsGroups);
            if (groups.includes('visualConfig') && pendingAppearance) {
                const keys = pendingAppearance.plan.changes.map(change => change.key);
                applyImportedConfig(pendingAppearance.config, keys, theme);
                written += keys.length;
            }
            // Nothing picked means nothing to start over for: the reload would only be a flash.
            // Saying "nothing picked" when the file held nothing different would be wrong, so the
            // two cases get their own wording.
            if (written === 0) {
                setStatusMessage({
                    type: 'success',
                    text: t(plannedChangeTotal(pendingPlan) === 0 ? 'options.allSettingsImportNothing' : 'options.allSettingsImportNothingPicked'),
                });
                setPendingPlan(null);
                return;
            }
            setStatusMessage({ type: 'success', text: t('options.allSettingsImportApplied', { n: written }) });
            // The stores have already read their old values; a reload is how the written ones are
            // picked up. Done on the next turn so the status message is on screen for the reload.
            window.setTimeout(() => window.location.reload(), 400);
        } catch (error) {
            console.error('[SettingsTransfer] Import failed', error);
            setStatusMessage({ type: 'error', text: t('options.allSettingsImportFailed') });
            setPendingPlan(null);
        }
    };

    return (
        <>
            <Row
                option={O.allSettingsExport}
                below={<Status>{t('options.allSettingsDesktopStays')}</Status>}
            >
                <Button variant="primary" onClick={download} disabled={exporting}>
                    {t('options.allSettingsDownload')}
                </Button>
                <CopyButton text={() => buildBundle().then(serializeSettingsBundle)}>
                    {t('options.allSettingsCopyJson')}
                </CopyButton>
            </Row>
            <Row
                option={O.allSettingsImport}
                below={(
                    <>
                        <TextArea
                            value={importText}
                            onChange={(text) => {
                                setFileError(null);
                                setImportText(text);
                            }}
                            placeholder={t('options.allSettingsImportPlaceholder')}
                        />
                        {fileError && <Status tone="error">{fileError}</Status>}
                    </>
                )}
            >
                <Button onClick={() => fileInputRef.current?.click()}>
                    {t('options.allSettingsChooseFile')}
                </Button>
                <Button variant="primary" onClick={preview} disabled={!importText.trim()}>
                    {t('options.allSettingsPreview')}
                </Button>
                <input
                    ref={fileInputRef}
                    type="file"
                    accept="application/json,.json"
                    className="hidden"
                    onChange={(event) => {
                        const file = event.target.files?.[0];
                        // Emptied so the same file can be picked again after it was turned down.
                        event.target.value = '';
                        if (file) {
                            readSettingsFile(file);
                        }
                    }}
                />
            </Row>
            <AllSettingsImportDialog
                isOpen={pendingPlan !== null}
                plan={pendingPlan}
                isDaylight={isDaylight}
                onCancel={() => setPendingPlan(null)}
                onConfirm={apply}
            />
        </>
    );
};

export default AllSettingsTransferRows;
