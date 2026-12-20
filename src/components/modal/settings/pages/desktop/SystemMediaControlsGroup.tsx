import React, { useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { useShallow } from 'zustand/react/shallow';
import { loadNativeSmtcStatus, useNativeSmtcStatusStore } from '../../../../systemMediaControls/useNativeSmtc';
import {
    NATIVE_SMTC_COVER_SIZES,
    nativeSmtcCoverSizeAvailable,
    readNativeSmtcCoverSize,
    useDesktopSettingsStore,
    type NativeSmtcCoverSize,
} from '../../../../../stores/useDesktopSettingsStore';
import { Group, Reveal, Row, Segmented, Status, Toggle, option, type SettingsGroupDef } from '../../kit';

// src/components/modal/settings/pages/desktop/SystemMediaControlsGroup.tsx
// 桌面页的「系统媒体控制」一组（Windows 桌面版才有，#1506）：由 Folia 自己登记 SMTC 的开关（替代 Chromium 的，
// 重启后生效），和交给 SMTC 的封面尺寸。这次运行实际用的是哪一份由主进程报来（useNativeSmtcStatusStore）。

const IS_WINDOWS_DESKTOP = typeof window !== 'undefined' && window.electron?.platform === 'win32';

export const SYSTEM_MEDIA_CONTROLS: SettingsGroupDef = {
    id: 'systemMediaControls',
    titleKey: 'options.systemMediaControls',
    electronOnly: true,
    available: () => IS_WINDOWS_DESKTOP,
};

export const SYSTEM_MEDIA_CONTROLS_OPTIONS = {
    nativeSmtc: option(SYSTEM_MEDIA_CONTROLS, 'nativeSmtc', 'options.nativeSmtc'),
    nativeSmtcCoverSize: option(SYSTEM_MEDIA_CONTROLS, 'nativeSmtcCoverSize', 'options.nativeSmtcCoverSize'),
};

const O = SYSTEM_MEDIA_CONTROLS_OPTIONS;

const coverSizeLabel = (size: NativeSmtcCoverSize, originalLabel: string): string => (
    size === 'original' ? originalLabel : `${size}px`
);

export const SystemMediaControlsGroup: React.FC = () => {
    const { t } = useTranslation();
    const { nativeSmtc, coverSize, setNativeSmtc, setCoverSize } = useDesktopSettingsStore(useShallow(state => ({
        nativeSmtc: state.nativeSmtc,
        coverSize: state.nativeSmtcCoverSize,
        setNativeSmtc: state.handleToggleNativeSmtc,
        setCoverSize: state.handleSetNativeSmtcCoverSize,
    })));
    const status = useNativeSmtcStatusStore(state => state.status);

    useEffect(() => {
        void loadNativeSmtcStatus();
    }, []);

    if (!IS_WINDOWS_DESKTOP) return null;
    // 这次启动时存着的和现在的不一样：要重启。
    const waitsForRestart = status !== null && status.requested !== nativeSmtc;
    const runningNative = status?.active === true;
    // 启动时开着，但这台电脑上探不到 WinRT：这次运行照旧用 Chromium 的。
    const unavailable = status !== null && status.requested && !status.active && nativeSmtc;
    const failed = runningNative && status.registered === false && nativeSmtc;

    return (
        <Group def={SYSTEM_MEDIA_CONTROLS}>
            <Row option={O.nativeSmtc} hint={t('options.nativeSmtcDesc')} note={t('options.nativeSmtcNote')}>
                {runningNative && status.registered !== null && (
                    <Status tone={status.registered ? 'ok' : 'error'}>
                        {t(status.registered ? 'options.nativeSmtcRegistered' : 'options.nativeSmtcFailed')}
                    </Status>
                )}
                {unavailable && <Status tone="error">{t('options.nativeSmtcUnavailable')}</Status>}
                <Toggle checked={nativeSmtc} onChange={setNativeSmtc} />
            </Row>
            <Reveal when={waitsForRestart}>
                <Row sub notice={t('options.nativeSmtcRestartNotice')} />
            </Reveal>
            <Reveal when={unavailable}>
                <Row sub notice={t('options.nativeSmtcUnavailableNotice')} />
            </Reveal>
            <Reveal when={failed}>
                <Row sub notice={t('options.nativeSmtcFailedNotice')} />
            </Reveal>
            <Reveal when={nativeSmtcCoverSizeAvailable(nativeSmtc)}>
                <Row sub option={O.nativeSmtcCoverSize} hint={t('options.nativeSmtcCoverSizeDesc')}>
                    <Segmented
                        value={String(coverSize)}
                        options={NATIVE_SMTC_COVER_SIZES.map(size => ({
                            value: String(size),
                            label: coverSizeLabel(size, t('options.nativeSmtcCoverSizeOriginal')),
                        }))}
                        onChange={(value) => {
                            const size = readNativeSmtcCoverSize(value);
                            if (size) setCoverSize(size);
                        }}
                    />
                </Row>
            </Reveal>
        </Group>
    );
};

export default SystemMediaControlsGroup;
