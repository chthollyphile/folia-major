import React, { useSyncExternalStore } from 'react';
import { useTranslation } from 'react-i18next';
import { LYRIC_FALLBACK_PLATFORMS } from '../../../../../../shared/lyricRelay.mjs';
import { useCrossSourceParticipants } from '../../../../../hooks/useCrossSourceParticipants';
import { getLyricFallbackGate, lyricFallbackBuildPlatforms } from '../../../../../services/lyricFallback/policy';
import { participants } from '../../../../../services/onlineMusic/crossSource';
import { sourceSwitchedOff } from '../../../../../services/onlineMusic/sourceReadiness';
import { getSourceStatesVersion, subscribeSourceStates } from '../../../../../services/onlineMusic/sourceStates';
import { useLyricFallbackSettingsStore } from '../../../../../stores/useLyricFallbackSettingsStore';
import { PlatformMark } from '../../../../login/PlatformMark';
import { Group, Reveal, Row, Status, Toggle, option, type SettingsGroupDef } from '../../kit';
import { lyricFallbackPlatformStatus, type LyricFallbackPlatformStatus } from './lyricFallbackStatus';

// src/components/modal/settings/pages/sources/LyricFallbackGroup.tsx
// The 匿名保底 group of Settings → Sources, under the source list: the master switch of the host's anonymous lyric and
// metadata fallback (useLyricFallbackSettingsStore) and, while it is on, one read-only line for each platform the fallback
// knows, saying who answers that platform's lyric and metadata match now (lyricFallbackStatus.ts). No switch per platform:
// a platform the listener does not want asked at all is switched off in the list above.

export const LYRIC_FALLBACK: SettingsGroupDef = { id: 'lyricFallback', titleKey: 'sourcesSettings.groupFallback', electronOnly: true };

const O = {
    enabled: option(LYRIC_FALLBACK, 'lyricFallbackEnabled', 'sourcesSettings.fallbackToggle'),
};

export const LYRIC_FALLBACK_OPTIONS = Object.values(O);

const STATUS_TONES: Readonly<Record<LyricFallbackPlatformStatus['kind'], 'ok' | 'warn' | undefined>> = {
    source: 'ok',
    fallback: 'ok',
    'switched-off': undefined,
    paused: 'warn',
    'not-in-build': undefined,
    waiting: undefined,
};

/**
 * Each platform's line now, worked out again whenever what it reads changes: the sources lists (a source comes or goes,
 * a sign-in, the fallback's policy: its switch, its breaker, the start prompt's answer, the sources settling) and the
 * source states (a platform switched off).
 */
const useLyricFallbackStatuses = (): Array<{ id: string; status: LyricFallbackPlatformStatus }> => {
    // Subscribed for their updates; the routes are read fresh below, the source states not being among their inputs.
    useCrossSourceParticipants('lyrics');
    useCrossSourceParticipants('metadata');
    useSyncExternalStore(subscribeSourceStates, getSourceStatesVersion);
    const carried = lyricFallbackBuildPlatforms();
    const gate = getLyricFallbackGate();
    const lyricRoutes = participants('lyrics').routes;
    const metadataRoutes = participants('metadata').routes;
    return LYRIC_FALLBACK_PLATFORMS.map(id => ({
        id,
        status: lyricFallbackPlatformStatus({
            carried: carried.includes(id),
            switchedOff: sourceSwitchedOff(id),
            routes: [lyricRoutes[id] ?? null, metadataRoutes[id] ?? null],
            pausedUntil: gate?.view(id).pausedUntil ?? null,
        }),
    }));
};

export const LyricFallbackGroup: React.FC = () => {
    const { t, i18n } = useTranslation();
    const enabled = useLyricFallbackSettingsStore(state => state.enabled);
    const setEnabled = useLyricFallbackSettingsStore(state => state.setEnabled);
    const statuses = useLyricFallbackStatuses();

    const statusText = (status: LyricFallbackPlatformStatus): string => {
        if (status.kind !== 'paused') return t(`sourcesSettings.fallbackStatus_${status.kind}`);
        const time = new Intl.DateTimeFormat(i18n.language, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(status.until);
        return t('sourcesSettings.fallbackStatus_paused', { time });
    };

    return (
        <Group def={LYRIC_FALLBACK}>
            <Row option={O.enabled} hint={t('sourcesSettings.fallbackHint')}>
                <Toggle checked={enabled} onChange={setEnabled} />
            </Row>
            <Reveal when={enabled}>
                {statuses.map(({ id, status }) => {
                    const name = t(`lyricProvider.${id}`);
                    return (
                        <Row
                            key={id}
                            sub
                            label={(
                                <span className="inline-flex min-w-0 items-center gap-2">
                                    <PlatformMark providerId={id} label={name} size={16} />
                                    <span className="truncate">{name}</span>
                                </span>
                            )}
                        >
                            <Status tone={STATUS_TONES[status.kind]}>{statusText(status)}</Status>
                        </Row>
                    );
                })}
            </Reveal>
        </Group>
    );
};

export default LyricFallbackGroup;
