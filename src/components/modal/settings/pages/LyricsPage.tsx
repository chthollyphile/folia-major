import React, { useState } from 'react';
import { RotateCcw } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useShallow } from 'zustand/react/shallow';
import { useCrossSourceParticipants } from '../../../../hooks/useCrossSourceParticipants';
import type { CrossSourceSkipReason } from '../../../../services/onlineMusic/crossSource';
import { LocalFolderUnavailableError, resyncAllFolders } from '../../../../services/localMusicService';
import { getSourceStates } from '../../../../services/onlineMusic/sourceStates';
import { useLyricSettingsStore } from '../../../../stores/useLyricSettingsStore';
import { openSettings } from '../../../../stores/useSettingsModalStore';
import { setStatusMessage } from '../../../../stores/useStatusMessageStore';
import { DEFAULT_LOCAL_LYRIC_FORMAT_ORDER, isSameLocalLyricFormatOrder, type LocalLyricFileFormat } from '../../../../utils/lyrics/localLyricFormatOrder';
import { getLyricProviderPreferenceLabel } from '../../../../utils/lyrics/lyricSourceLabels';
import { DEFAULT_PREFERRED_LYRIC_SOURCE, buildLyricSourceOrder } from '../../../../utils/lyrics/sourcePriority';
import { Button, FoldedGroup, Group, OrderList, Reveal, Row, Select, Toggle, Value, option, type SettingsGroupDef, type SettingsOptionDef } from '../kit';
import { AnonymousSourceTag } from '../../../shared/AnonymousSourceTag';
import { LyricFallbackToggleRow } from './sources/LyricFallbackToggleRow';
import { useSettingsPage } from './settingsPageContext';

// src/components/modal/settings/pages/LyricsPage.tsx
// The 歌词 page: where a song's lyrics come from, the two tools that shift and filter them (their
// rows open the existing dialogs), the switch that segments lyrics into words with AI by itself, and
// a folded group with the order in which lyric files beside a local song are preferred. On the web,
// which has no 音源 page, the source group also holds the anonymous lyric fallback's master switch.

const SOURCE: SettingsGroupDef = { id: 'lyrics', titleKey: 'options.settingsHeadingLyricSource' };
const ADJUST: SettingsGroupDef = { id: 'lyricAdjust', titleKey: 'options.settingsHeadingLyricTiming' };
const WORDS: SettingsGroupDef = { id: 'lyricWordSegmentation', titleKey: 'options.settingsHeadingLyricSegmentation' };
const FORMATS: SettingsGroupDef = { id: 'localLyricFormatOrder', titleKey: 'options.localLyricFormatOrder' };

const O = {
    autoBest: option(SOURCE, 'autoUseBestLyric', 'options.autoUseBestLyric'),
    matchPriority: option(SOURCE, 'lyricMatchPriority', 'settings.lyricMatchPriority'),
    keepProviderWordTiming: option(SOURCE, 'keepProviderWordTiming', 'options.keepProviderWordTiming'),
    // The fallback's master switch is in Settings → Sources on the desktop; the web has no such page, so it is here.
    lyricFallback: option(SOURCE, 'lyricFallbackEnabledWeb', 'sourcesSettings.fallbackToggle', { available: () => !isDesktopApp() }),
    globalOffset: option(ADJUST, 'globalLyricTimelineOffset', 'options.globalLyricTimelineOffset'),
    filter: option(ADJUST, 'lyricFilterRegex', 'options.lyricFilterRegex'),
    autoAiSegmentation: option(WORDS, 'autoAiLyricSegmentation', 'options.autoAiLyricSegmentation'),
    formatOrder: option(FORMATS, 'localLyricFormatOrderList', 'options.localLyricFormatOrderList'),
};

// How the settings say why a source is left out (crossSource.ts).
const CROSS_SOURCE_SKIP_REASON_KEYS: Readonly<Record<CrossSourceSkipReason, string>> = {
    'not-enabled': 'options.crossSourceSkipNotEnabled',
    'not-configured': 'options.crossSourceSkipNotConfigured',
    'runtime-unavailable': 'options.crossSourceSkipRuntimeUnavailable',
    'needs-account': 'options.crossSourceSkipNeedsAccount',
    'matching-only': 'options.crossSourceSkipMatchingOnly',
    'fallback-off': 'options.crossSourceSkipFallbackOff',
    'fallback-paused': 'options.crossSourceSkipFallbackPaused',
};

export const OPTIONS: SettingsOptionDef[] = Object.values(O);

const isDesktopApp = (): boolean => typeof window !== 'undefined' && Boolean(window.electron);

const LyricsPage: React.FC = () => {
    const { t } = useTranslation();
    const { onOpenGlobalLyricOffsetSettings, onOpenLyricFilterSettings } = useSettingsPage().viewProps.playback;
    const lyric = useLyricSettingsStore(useShallow(state => ({
        autoBest: state.autoUseBestLyric,
        preferredSource: state.preferredAlternativeLyricSource,
        keepProviderWordTiming: state.keepProviderWordTiming,
        formatOrder: state.localLyricFormatOrder,
        globalOffsetMs: state.globalLyricTimelineOffsetMs,
        autoAiSegmentation: state.autoAiLyricSegmentation,
        setAutoBest: state.handleToggleAutoUseBestLyric,
        setPreferredSource: state.handleSetPreferredAlternativeLyricSource,
        setKeepProviderWordTiming: state.handleToggleKeepProviderWordTiming,
        setFormatOrder: state.handleSetLocalLyricFormatOrder,
        setAutoAiSegmentation: state.handleToggleAutoAiLyricSegmentation,
    })));
    const { ready: sources, skipped, routes } = useCrossSourceParticipants('lyrics');
    // A choice that is not on offer now is not in force either: the matcher falls back the same way, to the
    // first source on offer in the default order. The stored choice is kept, and is in force again once its
    // source is back (Folium 2.0 plan §7.1).
    const shownSource = sources.includes(lyric.preferredSource)
        ? lyric.preferredSource
        : buildLyricSourceOrder(DEFAULT_PREFERRED_LYRIC_SOURCE).find(source => sources.includes(source)) ?? DEFAULT_PREFERRED_LYRIC_SOURCE;
    // Said once, under the choice, while the listener's own choice is left out: which source, and why.
    const preferredSkip = skipped.find(skip => skip.sourceId === lyric.preferredSource);
    // A source switched off or kept for matching is switched back in Settings → Sources (Folium 2.0 plan §7.1): the
    // line ends on the way there. One that needs an account, or is not set up, is not settled there, and one not
    // installed (or not started) has no row there: the states table lists only the sources it knows.
    const preferredSkipNote = preferredSkip
        ? (
            <>
                {t('options.lyricPreferredSourceSkipped', {
                    source: getLyricProviderPreferenceLabel(preferredSkip.sourceId),
                    reason: t(CROSS_SOURCE_SKIP_REASON_KEYS[preferredSkip.reason]),
                    next: getLyricProviderPreferenceLabel(shownSource),
                })}
                {(preferredSkip.reason === 'not-enabled' || preferredSkip.reason === 'matching-only')
                    && window.electron && Object.hasOwn(getSourceStates(), preferredSkip.sourceId) && (
                    <>
                        {' '}
                        <button
                            type="button"
                            onClick={() => openSettings('options', 'sources', null, 'sourceList')}
                            className="st-t-fast rounded-[3px] underline decoration-[var(--st-line2)] underline-offset-2 transition-colors hover:text-[color:var(--st-t1)] hover:decoration-current"
                        >
                            {t('sourcesSettings.openFromLyrics')}
                        </button>
                    </>
                )}
            </>
        )
        : undefined;

    // A new order only applies on the next scan of the local folders, so a change offers one.
    const [needsResync, setNeedsResync] = useState(false);
    const [isResyncing, setIsResyncing] = useState(false);
    const applyFormatOrder = (next: LocalLyricFileFormat[]) => {
        lyric.setFormatOrder(next);
        setNeedsResync(true);
    };
    // The scan tells the library itself that the songs changed; nothing to pass on from here.
    const resync = async () => {
        setIsResyncing(true);
        try {
            const importedSongs = await resyncAllFolders();
            setNeedsResync(false);
            setStatusMessage({
                type: importedSongs === null ? 'info' : 'success',
                text: t(importedSongs === null ? 'options.localLyricFormatResyncNoFolders' : 'options.localLyricFormatResyncDone'),
            });
        } catch (error) {
            console.error('[LocalLyricFormatOrder] Failed to resync local folders:', error);
            // 文件夹读不到时扫描自己已经说过原因了，不拿笼统的「失败」把它盖掉。
            if (!(error instanceof LocalFolderUnavailableError)) {
                setStatusMessage({ type: 'error', text: t('options.localLyricFormatResyncFailed') });
            }
        } finally {
            setIsResyncing(false);
        }
    };

    return (
        <>
            <Group def={SOURCE}>
                <Row option={O.autoBest} note={t(sources.includes('spotify') ? 'options.autoUseBestLyricDescSpotify' : 'options.autoUseBestLyricDesc')}>
                    <Toggle checked={lyric.autoBest} onChange={lyric.setAutoBest} />
                </Row>
                <Row option={O.matchPriority} note={t('settings.lyricMatchPriorityDesc')} hint={preferredSkipNote}>
                    <Select
                        value={shownSource}
                        options={sources.map(source => ({ value: source, label: getLyricProviderPreferenceLabel(source) }))}
                        onChange={lyric.setPreferredSource}
                    />
                    {/* The source in force answered by the host's anonymous fallback (not its mod): why its results may
                        differ from a signed-in search. */}
                    <AnonymousSourceTag routes={routes} sourceId={shownSource} className="bg-[var(--st-fill)] text-[color:var(--st-t2)]" />
                </Row>
                <Row option={O.keepProviderWordTiming} note={t('options.keepProviderWordTimingDesc')}>
                    <Toggle checked={lyric.keepProviderWordTiming} onChange={lyric.setKeepProviderWordTiming} />
                </Row>
                {!isDesktopApp() && <LyricFallbackToggleRow option={O.lyricFallback} />}
            </Group>

            <Group def={ADJUST}>
                <Row option={O.globalOffset} hint={t('options.globalLyricTimelineOffsetDesc')} onClick={onOpenGlobalLyricOffsetSettings}>
                    <Value>{`${lyric.globalOffsetMs > 0 ? '+' : ''}${lyric.globalOffsetMs} ms`}</Value>
                </Row>
                <Row option={O.filter} hint={t('options.lyricFilterRegexDesc')} onClick={onOpenLyricFilterSettings} />
            </Group>

            <Group def={WORDS}>
                <Row option={O.autoAiSegmentation} note={t('options.autoAiLyricSegmentationDesc')}>
                    <Toggle checked={lyric.autoAiSegmentation} onChange={lyric.setAutoAiSegmentation} />
                </Row>
            </Group>

            <FoldedGroup def={FORMATS} summary={t('options.localLyricFormatOrderFirst', { format: `.${lyric.formatOrder[0]}` })}>
                <Row
                    option={O.formatOrder}
                    hint={t('options.localLyricFormatOrderDesc')}
                    below={(
                        <OrderList
                            items={lyric.formatOrder.map(format => ({ id: format, label: `.${format}` }))}
                            onChange={applyFormatOrder}
                        />
                    )}
                >
                    <Button
                        icon={RotateCcw}
                        onClick={() => applyFormatOrder([...DEFAULT_LOCAL_LYRIC_FORMAT_ORDER])}
                        disabled={isSameLocalLyricFormatOrder(lyric.formatOrder, DEFAULT_LOCAL_LYRIC_FORMAT_ORDER)}
                    >
                        {t('options.localLyricFormatOrderReset')}
                    </Button>
                </Row>
                <Reveal when={needsResync}>
                    <Row notice={t('options.localLyricFormatResyncHint')}>
                        <Button onClick={() => void resync()} disabled={isResyncing}>
                            {t(isResyncing ? 'options.localLyricFormatResyncing' : 'options.localLyricFormatResync')}
                        </Button>
                    </Row>
                </Reveal>
            </FoldedGroup>
        </>
    );
};

export default LyricsPage;
