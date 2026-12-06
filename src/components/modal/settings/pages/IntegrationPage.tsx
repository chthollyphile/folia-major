import React from 'react';
import { useTranslation } from 'react-i18next';
import { usePlaybackReportReady, getPlaybackReportSettingProviderId } from '../../../../services/onlineMusic/playbackReportGate';
import { useAudioSettingsStore, isPlaybackReportEnabled } from '../../../../stores/useAudioSettingsStore';
import { useDesktopSettingsStore } from '../../../../stores/useDesktopSettingsStore';
import { usePlayerChromeSettingsStore } from '../../../../stores/usePlayerChromeSettingsStore';
import { useStageSettingsStore } from '../../../../stores/useStageSettingsStore';
import { Button, CopyValue, Group, Reveal, Row, Status, Toggle, Value, type SettingsOptionDef } from '../kit';
import { useExternalPlayerRestartConsent } from './integration/useExternalPlayerRestartConsent';
import NavidromeRows from './integration/NavidromeRows';
import { O, SERVICES, STREAMING } from './integration/options';
import { DesktopStageRows, WebStageRows } from './integration/StageModeRows';
import SyncServerRows from './integration/SyncServerRows';
import { useSettingsPage } from './settingsPageContext';

// src/components/modal/settings/pages/IntegrationPage.tsx
// The 连接与集成 page: what Folia connects to and what it shows to other programs. Services first
// (Navidrome, the sync server, Discord, the NetEase listening report), then streaming and stage
// (the transparent player background, the OBS browser source, the lyric interface, stage mode).
// Discord, OBS and the lyric interface exist in the desktop app only. The rows of Navidrome, the
// sync server and stage mode are in pages/integration.

export const OPTIONS: SettingsOptionDef[] = Object.values(O);

const OBS_GUIDE_STEPS = [1, 2, 3, 4, 5, 6];

const IntegrationPage: React.FC = () => {
    const { t } = useTranslation();
    const { isElectron, viewProps, onToggleTransparentPlayerBackground } = useSettingsPage();
    const { discord, lyricApi, stage } = viewProps.integration;
    const obs = stage.obsBrowserSourceStatus;
    const lyricApiStatus = lyricApi.status;
    const transparentPlayerBackground = usePlayerChromeSettingsStore(state => state.transparentPlayerBackground);
    const obsKeepAnimation = useStageSettingsStore(state => state.obsKeepMainWindowAnimation);
    const setObsKeepAnimation = useStageSettingsStore(state => state.handleToggleObsKeepMainWindowAnimation);
    const wakeExternalPlayers = useDesktopSettingsStore(state => state.wakeExternalPlayersOnLaunch);
    const setWakeExternalPlayers = useDesktopSettingsStore(state => state.handleToggleWakeExternalPlayersOnLaunch);
    const closeExternalPlayerOnQuit = useDesktopSettingsStore(state => state.closeExternalPlayerOnQuit);
    const setCloseExternalPlayerOnQuit = useDesktopSettingsStore(state => state.handleToggleCloseExternalPlayerOnQuit);
    const holdMediaKeys = useDesktopSettingsStore(state => state.holdMediaKeysForExternalPlayer);
    const setHoldMediaKeys = useDesktopSettingsStore(state => state.handleToggleHoldMediaKeysForExternalPlayer);
    const externalSpectrum = useDesktopSettingsStore(state => state.externalSystemAudioSpectrum);
    const setExternalSpectrum = useDesktopSettingsStore(state => state.handleToggleExternalSystemAudioSpectrum);
    const restartConsent = useExternalPlayerRestartConsent();
    // The rows are drawn where the player they steer exists at all: the Windows build.
    const wakesExternalPlayer = isElectron && window.electron?.platform === 'win32';
    // Subscribed to, so the row follows the reporting account signing in or out while the page is open.
    const canScrobble = usePlaybackReportReady();
    // The setting is stored per source (Folium 2.0 S1); the one row is the setting of the source that takes reports.
    const scrobbleSourceId = getPlaybackReportSettingProviderId();
    const scrobbleEnabled = useAudioSettingsStore(state => isPlaybackReportEnabled(state, scrobbleSourceId));
    const handleSetPlaybackReport = useAudioSettingsStore(state => state.handleSetPlaybackReport);
    const setScrobbleEnabled = (enable: boolean) => {
        if (scrobbleSourceId) handleSetPlaybackReport(scrobbleSourceId, enable);
    };

    return (
        <>
            <Group def={SERVICES}>
                <NavidromeRows />
                <SyncServerRows />
                {isElectron && (
                    <>
                        <Row option={O.discord} hint={t('options.discordRichPresenceDesc')}>
                            {discord.enabled && (
                                <Status tone={!discord.status?.enabled ? undefined : discord.status.connected ? 'ok' : 'warn'}>
                                    {t(!discord.status?.enabled
                                        ? 'options.discordPresenceDisabled'
                                        : discord.status.connected ? 'options.discordPresenceConnected' : 'options.discordPresenceDisconnected')}
                                </Status>
                            )}
                            <Toggle checked={discord.enabled} onChange={enabled => void discord.onToggle(enabled)} />
                        </Row>
                        <Reveal when={Boolean(discord.status?.error)}>
                            <Row sub label={<Status tone="error">{discord.status?.error}</Status>} />
                        </Reveal>
                    </>
                )}
                <Row
                    option={O.scrobble}
                    hint={t(canScrobble ? 'options.neteaseScrobbleDesc' : 'options.neteaseScrobbleSignInHint')}
                    disabled={!canScrobble}
                >
                    <Toggle checked={scrobbleEnabled} onChange={setScrobbleEnabled} />
                </Row>
                {wakesExternalPlayer && (
                    <>
                        <Row option={O.wakeExternalPlayers} hint={t('options.wakeExternalPlayersOnLaunchDesc')}>
                            <Toggle checked={wakeExternalPlayers} onChange={setWakeExternalPlayers} />
                        </Row>
                        <Row option={O.closeExternalPlayerOnQuit} hint={t('options.closeExternalPlayerOnQuitDesc')}>
                            <Toggle checked={closeExternalPlayerOnQuit} onChange={setCloseExternalPlayerOnQuit} />
                        </Row>
                        {/* The keys held between songs too, and only for that same app: the switch asks
                            nothing of the build that cannot run it. */}
                        <Row option={O.holdMediaKeys} hint={t('options.holdMediaKeysForExternalPlayerDesc')}>
                            <Toggle checked={holdMediaKeys} onChange={setHoldMediaKeys} />
                        </Row>
                        {/* The bars of that route, from the machine's own sound rather than from the
                            playing position: it captures everything the machine sounds, so the row is
                            off until the listener asks for it. */}
                        <Row option={O.externalSpectrum} hint={t('options.externalSystemAudioSpectrumDesc')}>
                            <Toggle checked={externalSpectrum} onChange={setExternalSpectrum} />
                        </Row>
                        {/* The one answer that was kept: it is what lets Folia close that player when it
                            has to reopen it, and turning it off here means it is asked again next time.
                            Nothing is drawn while the main process has not answered: a switch that
                            cannot be read is not a switch that is off, so the row says the state could
                            not be read instead of telling the listener what turning it off does. */}
                        <Row
                            option={O.restartConsent}
                            hint={t(restartConsent.granted === null
                                ? 'options.externalPlayerRestartConsentUnread'
                                : 'options.externalPlayerRestartConsentDesc')}
                            disabled={restartConsent.granted === null}
                        >
                            <Toggle
                                checked={restartConsent.granted === true}
                                onChange={restartConsent.setGranted}
                                disabled={restartConsent.granted === null}
                            />
                        </Row>
                    </>
                )}
            </Group>

            <Group def={STREAMING}>
                <Row option={O.transparentBackground} hint={t('options.transparentPlayerBackgroundDesc')}>
                    <Toggle checked={transparentPlayerBackground} onChange={onToggleTransparentPlayerBackground} />
                </Row>
                {isElectron && obs && (
                    <>
                        <Row option={O.obs} hint={t('options.obsBrowserSourceDesc')}>
                            <Toggle checked={obs.enabled} onChange={enabled => void stage.onToggleObsBrowserSource?.(enabled)} />
                        </Row>
                        <Reveal when={obs.enabled}>
                            <Row sub label={t('options.obsBrowserSourceAddress')}>
                                {obs.url ? <CopyValue value={obs.url} /> : <Value>http://127.0.0.1</Value>}
                                <Button onClick={() => void stage.onRegenerateObsBrowserSourceToken?.()}>
                                    {t('options.regenerateObsBrowserSourceToken')}
                                </Button>
                            </Row>
                            <Row sub label={t('options.obsBrowserSourceClients')}>
                                <Status tone={obs.clientCount > 0 ? 'ok' : undefined}>{obs.clientCount}</Status>
                            </Row>
                            <Row sub option={O.obsKeepAnimation} hint={t('options.obsKeepMainWindowAnimationDesc')}>
                                <Toggle checked={obsKeepAnimation} onChange={setObsKeepAnimation} />
                            </Row>
                            <Row
                                sub
                                label={t('options.obsBrowserSourceGuideTitle')}
                                note={(
                                    <ol className="list-decimal space-y-0.5 pl-[18px]">
                                        {OBS_GUIDE_STEPS.map(step => <li key={step}>{t(`options.obsBrowserSourceGuideStep${step}`)}</li>)}
                                    </ol>
                                )}
                            />
                        </Reveal>
                    </>
                )}
                {isElectron && lyricApiStatus && (
                    <>
                        <Row option={O.lyricApi} hint={t('options.lyricApiDesc')}>
                            {lyricApiStatus.enabled && (
                                <Status tone={lyricApiStatus.running ? 'ok' : 'error'}>
                                    {t(lyricApiStatus.running ? 'options.lyricApiRunning' : 'options.lyricApiUnavailable')}
                                </Status>
                            )}
                            <Toggle checked={lyricApiStatus.enabled} onChange={enabled => void lyricApi.onToggle?.(enabled)} />
                        </Row>
                        <Reveal when={lyricApiStatus.enabled}>
                            <Row sub label={t('options.lyricApiAddress')}>
                                {lyricApiStatus.url
                                    ? <CopyValue value={lyricApiStatus.url} />
                                    : <Value>{`http://127.0.0.1:${lyricApiStatus.port}/v1/lyric`}</Value>}
                            </Row>
                        </Reveal>
                        <Reveal when={lyricApiStatus.enabled && Boolean(lyricApiStatus.error)}>
                            <Row sub label={<Status tone="error">{lyricApiStatus.error}</Status>} />
                        </Reveal>
                    </>
                )}
                {isElectron ? <DesktopStageRows /> : <WebStageRows />}
            </Group>
        </>
    );
};

export default IntegrationPage;
