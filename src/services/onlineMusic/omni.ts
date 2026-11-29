import { EMPTY_PERSONAL_FM_CATALOG } from './fmModes';
import type { PersonalFmCatalog } from '../../types/personalFm';
import type { SongResult, UnifiedSong } from '../../types';
import type {
    AudioQualityPreference,
    DailyStyleGroup,
    DailyStyleSelection,
    DailyStyleSongs,
    ExternalPlaybackStartOptions,
    ExternalPlaybackTraits,
    ExternalTrackRepeatAnswer,
    LoginStep,
    MediaId,
    OmniAudioSource,
    OmniChorusRange,
    OmniCollection,
    OmniExploreItemsPage,
    OmniExplorePage,
    PrepareNextOptions,
    OmniHistoryEntry,
    OmniLyricsResult,
    OmniPage,
    OmniPlaybackReport,
    OmniProviderCapabilities,
    OmniProviderId,
    OmniProviderSummary,
    OmniRequestRunner,
    OmniSearchKind,
    OmniSongAvailability,
    OmniSongDetail,
    OmniSongReplacement,
    OmniUser,
    OnlineAuthProvider,
    OnlineFailureOperation,
    OnlineMusicProvider,
    OnlineSearchProvider,
    PersonalFmRequestOptions,
    ProviderCatalogEntityKind,
    ProviderExternalPlaybackStatus,
    ProviderQueueWriteAnswer,
    ProviderLoginForm,
    ProviderSearchContext,
    ProviderSongCatalogRefs,
    ProviderLikedSongIds,
    LoginDiagnosticLine,
    LoginLocalService,
    LoginMethod,
    LoginSelfCheckResult,
    ProviderSetupView,
    ProviderNotice,
    LoginState,
    LoginTexts,
    ProviderMark,
    JsonValue,
    ProviderRawEndpoint,
    RecommendationPreferenceChanges,
    RecommendationPreferenceEntry,
    RecommendationPreferences,
    RecommendationPreferencesSaveResult,
} from '../../types/onlineMusic';
import { resolveProviderLyricsChorus } from '../../utils/lyrics/chorusResolver';
import { OnlineProviderError } from '../../types/onlineMusic';
import { resolveEffectiveProviderId, useOnlineProviderAccountStore, type OnlineProviderAccountState } from '../../stores/useOnlineProviderAccountStore';
import { getPlaybackSourceRef } from '../../utils/appPlaybackGuards';
import { toSafePlaybackUrl } from '../../utils/appPlaybackHelpers';
import { saveSongReplayGain } from './resourceCache';
import {
    canPlaySongExternally,
    getOnlineMusicProvider,
    getOnlineMusicProviderForSong,
    getOnlineMusicProviderRegistryVersion,
    listOnlineMusicProviders,
    playsSongOnSurface,
    sortOnlineMusicSourceIds,
    providerSupports,
    requireOnlineMusicProvider,
    subscribeOnlineMusicProviderRegistry,
} from './providerRegistry';
import { getSourceState, getSourceStates, getSourceStatesVersion, subscribeSourceStates } from './sourceStates';
import { itemTraits } from './itemTraits';
import { saveProviderAccountSnapshot } from './providerAccountCache';
import {
    checkRecommendationPreferenceChanges,
    normalizeRecommendationPreferences,
    readRecommendationPreferenceEntries,
} from './recommendationPreferences';
import { applyOmniAudioHook, applyOmniLyricsHook } from '../hostExtensionHooks';
import { createLikePresses } from '../../utils/likePresses';
import type { LikePress, LikePresses } from '../../utils/likePresses';
import { noteLoginFailure } from './login/loginFailureCase';
import { noteOnlineFailure } from './failure/onlineFailureCase';
import { diagnosticLine } from './login/loginDiagnosticReport';
import { errorFields, errorMessage } from '../../utils/errorText';
import { keptAfterRead } from './account/keptAfterRead';
import type { AccountRead } from './account/keptAfterRead';
import { createLikedChecks } from './account/likedChecks';
import type { SongInPlay } from './account/likedChecks';
import { createAccountMoments } from './account/readMoments';
import type { AccountMoment } from './account/readMoments';
import { createAccountReads } from './account/accountRead';
import { withoutCredentials } from './rawResponse';
import { resolveSongCatalogRefSet } from './catalogRefs';
import { ARTIST_SONGS_CAP, readAlignedPages } from './alignedPages';
import type { AccountReadOutcome, AccountReadReason } from './account/accountRead';

// src/services/onlineMusic/omni.ts
// Online Music Network Interface (Omni) - a unified interface for interacting with multiple online music providers.


type PageInput = { limit: number; offset: number };

// The quality levels, lowest first.
const AUDIO_QUALITY_LEVELS: readonly AudioQualityPreference[] = ['standard', 'high', 'ultra', 'lossless', 'hires'];
// A provider that lists none of its own tells these four apart. 'ultra' is not among them: it
// is a level only for a provider that lists it, so no other provider is ever asked at it.
const UNLISTED_AUDIO_QUALITY_LEVELS: readonly AudioQualityPreference[] = ['standard', 'high', 'lossless', 'hires'];
const audioQualityLevelsOf = (providerId: OmniProviderId): readonly AudioQualityPreference[] => {
    const listed = getOnlineMusicProvider(providerId)?.playback?.audioQualityLevels;
    return listed?.length ? AUDIO_QUALITY_LEVELS.filter(level => listed.includes(level)) : UNLISTED_AUDIO_QUALITY_LEVELS;
};
// The level a provider is asked for under the stored preference, which is one value for every
// provider: the preference itself where the provider lists it, else the nearest level it lists
// at or below (its lowest where it lists none below).
const audioQualityFor = (providerId: OmniProviderId, preference: AudioQualityPreference): AudioQualityPreference => {
    const levels = audioQualityLevelsOf(providerId);
    const rank = AUDIO_QUALITY_LEVELS.indexOf(preference);
    return [...levels].reverse().find(level => AUDIO_QUALITY_LEVELS.indexOf(level) <= rank) ?? levels[0];
};

// What is known of each URL handed out by `getAudioSource`, newest last: the level it was asked for
// at, whether its provider said it plays a preview clip of the song, and where that clip starts.
// The media cache asks by URL when it saves a song's bytes: the preference may have moved since the
// URL was fetched, and the URL is where the bytes came from. Playback asks by URL whether what it
// plays is a clip, and where the clip begins in the song, wherever it got the URL from (the prefetch
// pass, or its own request). In memory and bounded; a URL that has dropped out is of an unknown
// level and not known to be a clip.
const AUDIO_SOURCE_LEVEL_LIMIT = 200;
type HandedOutAudioSource = { level: AudioQualityPreference; preview: boolean; clipStartMs?: number };
const audioSourceLevels = new Map<string, HandedOutAudioSource>();
let audioSourceMetadataVersion = 0;
// One spelling per URL: the form playback holds (`toSafePlaybackUrl`), written as the URL parser
// writes it - a deck that has played out reports its element's `currentSrc`, which is that form.
const audioSourceLevelKey = (url: string): string => {
    const playbackUrl = toSafePlaybackUrl(url) ?? url;
    try {
        return new URL(playbackUrl).href;
    } catch {
        return playbackUrl;
    }
};
const noteAudioSourceLevel = (url: string, handedOut: HandedOutAudioSource): void => {
    const key = audioSourceLevelKey(url);
    audioSourceLevels.delete(key);
    audioSourceLevels.set(key, handedOut);
    if (audioSourceLevels.size > AUDIO_SOURCE_LEVEL_LIMIT) {
        const oldestKey = audioSourceLevels.keys().next().value;
        if (oldestKey !== undefined) audioSourceLevels.delete(oldestKey);
    }
    audioSourceMetadataVersion++;
};

// Which registered sources the interface has (Folium 2.0 plan §5.3). Only an enabled one is shown: a source used
// only for matching - and one the host still registers itself while it is switched off - is in none of the lists
// drawn for the listener (the switcher, the sign-in window, the search sources, the home and explore pages, the
// command palette, what folium.omni and folium.account show a mod), is never the source in effect, does not
// play, and counts as signed out: its account is not read, shown or reported to. It stays registered, so the
// lyric and the metadata match still ask it by id (crossSource.ts), and its name and mark are still read by id.
// Only the source state table decides (sourceStates.ts), the same for a source mod and for a platform the host
// registers itself.
const isSourceShown = (providerId: OmniProviderId): boolean => getSourceState(providerId) === 'enabled';

/** The registered sources the interface shows: the enabled ones, in the order they registered. */
const listShownProviders = (): OnlineMusicProvider[] => listOnlineMusicProviders().filter(provider => isSourceShown(provider.id));

/** The registered sources that may be asked to match: the shown ones and the ones used only for matching. */
const listMatchingProviders = (): OnlineMusicProvider[] => listOnlineMusicProviders()
    .filter(provider => getSourceState(provider.id) !== 'disabled');

/** Calls `listener` whenever the lists above may have changed: a source registered or removed, a state switched. */
const subscribeProviderLists = (listener: () => void): (() => void) => {
    const offRegistry = subscribeOnlineMusicProviderRegistry(listener);
    const offStates = subscribeSourceStates(listener);
    return () => {
        offRegistry();
        offStates();
    };
};

// The platform in effect is kept in the account store, in memory: the listener's stored choice while it is
// shown, else another shown one (useOnlineProviderAccountStore.resolveEffectiveProviderId). It is worked out
// again whenever a platform comes or goes or is switched, so a choice whose platform is missing for now
// (registered later, turned off, used only for matching, a build or branch without it) is never written over,
// and is in effect again once it is back. With no shown source at all the store would keep the stored choice in
// effect, for its readers to find missing; a source used only for matching is not missing (it stays registered),
// so then nothing is in effect ('').
const settleActiveProvider = () => {
    const shownIds = listShownProviders().map(provider => provider.id);
    const { chosenProviderId, activeProviderId: current } = useOnlineProviderAccountStore.getState();
    const next = resolveEffectiveProviderId(chosenProviderId, shownIds, current);
    const settled = shownIds.includes(next) || !getOnlineMusicProvider(next) ? next : '';
    if (settled !== current) useOnlineProviderAccountStore.setState({ activeProviderId: settled });
};
settleActiveProvider();
subscribeProviderLists(settleActiveProvider);
// A choice of a platform that is not registered (yet) is stored as it is; the one in effect falls back meanwhile.
useOnlineProviderAccountStore.subscribe((state, previous) => {
    if (state.chosenProviderId !== previous.chosenProviderId) settleActiveProvider();
});

const activeProviderId = (): OmniProviderId => useOnlineProviderAccountStore.getState().activeProviderId;

type HeldAccount = OnlineProviderAccountState | undefined;

/** How a source used only for matching is summed up: nobody signed in, nothing being read. */
const SIGNED_OUT: OnlineProviderAccountState = Object.freeze({
    status: 'anonymous',
    user: null,
    collections: [],
    likedSongIds: [],
    wantedLikes: {},
    hydration: 'ready',
    freshness: 'fresh',
});

/** One source's summary: what it is, and its account as held. */
const summaryOf = (provider: OnlineMusicProvider, account: HeldAccount): OmniProviderSummary => ({
    providerId: provider.id,
    displayName: provider.displayName,
    shortName: provider.shortName || provider.displayName,
    shortNameKey: provider.shortNameKey,
    availability: provider.getAvailability?.() ?? { configured: true },
    requiresAccount: provider.capabilities.auth,
    status: account?.status || 'unknown',
    user: account?.user || null,
    collections: account?.collections || [],
    error: account?.error,
    hydration: account?.hydration || 'loading',
    freshness: account?.freshness || 'stale',
    lastUpdatedAt: account?.lastUpdatedAt,
});

/** What a platform that is not there supports: nothing (no platform at all is an empty state, not an error). */
const NO_CAPABILITIES: OmniProviderCapabilities = Object.freeze({
    search: false,
    playback: false,
    lyrics: false,
    auth: false,
    userLibrary: false,
    playlists: false,
    albums: false,
    artists: false,
    recommendations: false,
    mutations: false,
    wordByWordLyrics: false,
});

/** A provider has recommendation preferences when it declares the capability and can both read and save them. */
const hasRecommendationPreferences = (provider: OnlineMusicProvider | null | undefined): provider is OnlineMusicProvider => (
    providerSupports(provider, 'recommendationPreferences')
    && typeof provider?.recommendations?.getRecommendationPreferences === 'function'
    && typeof provider.recommendations.saveRecommendationPreferences === 'function'
);

const unsupportedPreferences = (provider: OnlineMusicProvider): OnlineProviderError => (
    new OnlineProviderError('unsupported', `Recommendation preferences are not supported by ${provider.id}`, provider.id)
);

/** Told which provider's account preferences were written, confirmed or not: what it recommends may differ now. */
const preferenceSaveListeners = new Set<(providerId: OmniProviderId) => void>();

const tellPreferencesSaved = (providerId: OmniProviderId) => {
    for (const listener of preferenceSaveListeners) {
        try {
            listener(providerId);
        } catch (error) {
            console.warn('[Omni] recommendation preference save listener failed', error);
        }
    }
};

const providerForSong = (song: SongResult) => {
    const provider = getOnlineMusicProviderForSong(song);
    if (!provider) throw new OnlineProviderError('unsupported', 'Song is not owned by an online provider');
    return provider;
};

// The provider a song plays from. A song of a source that is not shown (used only for matching, plan §5.3) stays
// in the queue, the history and the playlists, marked (songAvailability.isSongSourceMissing), and is not played:
// its source is not asked for audio.
const playbackProviderForSong = (song: SongResult) => {
    const provider = providerForSong(song);
    if (!isSourceShown(provider.id)) {
        throw new OnlineProviderError('unavailable', `The source ${provider.id} is not enabled; its songs do not play`, provider.id);
    }
    return provider;
};

// Favorite identities may differ from playback identities; keep all reads and presses on one key.
const likeSourceOf = (song: SongResult) => {
    const source = getPlaybackSourceRef(song);
    if (source.kind !== 'online') return source;
    const mediaId = getOnlineMusicProvider(source.providerId)?.library?.getSongLikeId?.(song) ?? source.mediaId;
    return { ...source, mediaId };
};

const providerForCollection = (collection: OmniCollection) => requireOnlineMusicProvider(collection.providerId);

const unsupported = (providerId: OmniProviderId, capability: string): never => {
    throw new OnlineProviderError('unsupported', `${capability} is not supported by ${providerId}`, providerId);
};

// Runs one step of a sign-in. Where the step throws, what the provider knows of the failure
// (`describeLoginFailure`) is left on the error for the sign-in dialog (login/loginFailureCase.ts);
// the error itself goes on as it is, also when the provider's function throws.
const runLoginStep = async <T>(auth: OnlineAuthProvider, step: LoginStep, run: () => Promise<T>): Promise<T> => {
    try {
        return await run();
    } catch (error) {
        try {
            noteLoginFailure(error, auth.describeLoginFailure?.(step, error));
        } catch (describeError) {
            console.warn('[Omni] describeLoginFailure threw; the sign-in error goes on without a note', { step }, describeError);
        }
        throw error;
    }
};

// Runs a request for a song's audio or a collection's tracks. Where it throws, what the provider
// knows of the failure (`describeFailure`) is left on the error for the message that tells of it
// (failure/onlineFailureCase.ts); the error itself goes on as it is, also when the provider's function throws.
const runRequest = async <T>(provider: OnlineMusicProvider, operation: OnlineFailureOperation, run: () => Promise<T>): Promise<T> => {
    try {
        return await run();
    } catch (error) {
        try {
            noteOnlineFailure(error, provider.describeFailure?.(operation, error));
        } catch (describeError) {
            console.warn('[Omni] describeFailure threw; the error goes on without a note', { operation }, describeError);
        }
        throw error;
    }
};

const emptyPage = <T>(offset: number): OmniPage<T> => ({ items: [], hasMore: false, nextOffset: offset });

// Lists the app makes from a provider's reads, that are nobody's playlist: the listening ranking
// (the platform's count of plays) and an artist's every song (`artist_songs`, #918). Nobody edits
// or saves them; their id is not a playlist's.
const isReadOnlyListType = (type: string): boolean => type === 'listening_rank' || type === 'artist_songs';

// A search with the caller's context (`ProviderSearchContext`) where it gave one, handed on as it
// is; a search without one reaches the provider as the host's own searches always have.
const searchWith = (
    search: OnlineSearchProvider,
    query: string,
    page: PageInput,
    context?: ProviderSearchContext,
): Promise<OmniPage<UnifiedSong>> => (
    context
        ? search.searchSongs(query, page.limit, page.offset, context)
        : search.searchSongs(query, page.limit, page.offset)
);

// A request that goes straight to the provider, for a caller that hands in no runner.
const runDirectly: OmniRequestRunner = work => work();

// One request through a caller's runner (`OmniRequestRunner`), telling a failure of the request
// itself (`failed`, with the provider's own error) apart from the runner refusing it or giving up
// waiting for it (`refused`, with what the runner rejected with).
type RunOutcome<T> =
    | { kind: 'answered'; value: T }
    | { kind: 'failed'; error: unknown }
    | { kind: 'refused'; error: unknown };

const runThrough = async <T>(run: OmniRequestRunner, work: () => Promise<T>): Promise<RunOutcome<T>> => {
    const own: { failed: boolean; error: unknown } = { failed: false, error: undefined };
    try {
        const value = await run(async () => {
            try {
                return await work();
            } catch (error) {
                own.failed = true;
                own.error = error;
                throw error;
            }
        });
        return { kind: 'answered', value };
    } catch (error) {
        return own.failed ? { kind: 'failed', error: own.error } : { kind: 'refused', error };
    }
};

const songDetailOf = (song: UnifiedSong | null | undefined): OmniSongDetail => (
    song ? { status: 'found', song } : { status: 'missing' }
);

// 点赞状态改完要落盘：只更内存的话，重启后靠快照 hydration 的那一帧会恢复旧心形，
// 后台刷新再失败就一直是旧的。
const persistProviderLikedSongIds = async (providerId: OmniProviderId): Promise<void> => {
    const account = useOnlineProviderAccountStore.getState().accounts[providerId];
    if (!account?.user) return;
    try {
        await saveProviderAccountSnapshot(providerId, {
            user: account.user,
            collections: account.collections || [],
            likedSongIds: account.likedSongIds || [],
        });
    } catch (error) {
        // 落盘失败不能把一次成功的 mutation 变成失败，下一次刷新会补上。
        console.warn('[Omni] Failed to persist liked songs after a like mutation', { providerId }, error);
    }
};

// The presses on hearts (likePresses.ts), one provider's songs apart from another's. What is
// wanted for a song whose request is not settled goes into the account store (`wantedLikes`),
// where `isSongLiked` reads it and the screen follows it.
const likePressesByProvider = new Map<OmniProviderId, LikePresses>();
const likePressesOf = (providerId: OmniProviderId): LikePresses => {
    let presses = likePressesByProvider.get(providerId);
    if (!presses) {
        presses = createLikePresses({
            name: providerId,
            onChange: wantedLikes => useOnlineProviderAccountStore.getState().updateAccount(providerId, { wantedLikes }),
        });
        likePressesByProvider.set(providerId, presses);
    }
    return presses;
};

// One like request to the song's provider. Taken, the account's liked ids follow it; refused,
// they stay as they are and the error goes up. `signal`: see `LikeSend` in likePresses.ts.
const sendSongLike = async (
    provider: OnlineMusicProvider,
    song: SongResult,
    source: { providerId: OmniProviderId; mediaId: MediaId },
    liked: boolean,
    signal: AbortSignal,
): Promise<void> => {
    if (!provider.mutations?.likeSong) return unsupported(provider.id, 'likes');

    const songKey = String(source.mediaId);
    const account = useOnlineProviderAccountStore.getState().accounts[source.providerId];
    // Whether the account is still the one the request is made for: an answer that comes after
    // it was cleared or changed writes nothing into the account that is there then. A request
    // sent before the account was named (app start: the session is there, its user is read a
    // moment later) belongs to whoever is named when it is answered.
    const sentAs = account?.user?.id;
    const isSameAccount = (): boolean => (
        sentAs === undefined || sentAs === null
        || String(useOnlineProviderAccountStore.getState().accounts[source.providerId]?.user?.id) === String(sentAs)
    );

    // 失败时点赞状态保持原样，错误往上抛给调用方。
    await provider.mutations.likeSong(song, liked);

    // An answer to a request that was given up (the heart was put back and the run ended as
    // failed) writes no like: the next whole read of the liked songs says what the provider
    // holds.
    if (signal.aborted) {
        console.log(`[Like] ${source.providerId}:${songKey} answered after the request was given up; nothing is written`);
        return;
    }
    // An answer for an account that was signed out or changed meanwhile writes nothing into the
    // account that is there now. The run still ends as taken: the provider did take it.
    if (!isSameAccount()) {
        console.log(`[Like] ${source.providerId}:${songKey} answered after its account left; nothing is written`);
        return;
    }

    // 成功之后写 likedSongIds：直接调 likeSong 的入口（例如"我喜欢"网格里删歌）也必须让账号缓存
    // 跟着走，否则和 toggleSongLike 两个入口语义不同。
    //
    // @note 网易云不再是例外（2026-10-09）：它的点赞集合原来由 useNeteaseLibrary 的本地 state 当家，
    // 再单向镜像到这个 store，所以从 GridView 直接调用这里时网易云的播放器心形不会跟着变。现在那份
    // state 已经挪进这个 store，useNeteaseLibrary 不再交出点赞的集合，播放器的心形直接读这个 store
    // （usePlayerPanelModel），这里写完心形就跟着变。
    const latest = useOnlineProviderAccountStore.getState().accounts[source.providerId];
    const likedSongIds = (latest?.likedSongIds || []).filter(id => String(id) !== songKey);
    useOnlineProviderAccountStore.getState().updateAccount(source.providerId, {
        likedSongIds: liked ? [...likedSongIds, source.mediaId] : likedSongIds,
    });
    await persistProviderLikedSongIds(source.providerId);
};

/** A read of an account's liked songs under way: the account's read, a moment's, or the liked list's own (`beginLikedListRead`). */
export interface LikedListRead extends AccountRead {
    providerId: OmniProviderId;
}

// How many reads of each provider's liked songs have begun, and the number of the newest whole
// one that was applied: an answer that comes after the whole answer of a read begun later is
// dropped. A read that was not whole only added, so it holds no other read back.
const likedReadsBegun = new Map<OmniProviderId, number>();
const likedReadsApplied = new Map<OmniProviderId, number>();

const beginLikedRead = (providerId: OmniProviderId, userId: MediaId): LikedListRead => {
    const order = (likedReadsBegun.get(providerId) ?? 0) + 1;
    likedReadsBegun.set(providerId, order);
    return { providerId, userId, beganAt: Date.now(), order };
};

// The end of a read of an account's liked songs: what was read meets what the listener pressed by
// the one rule (account/keptAfterRead.ts), and the account store is written where that changes
// what is held. Says whether it was applied, whether the liked ids changed (saving the snapshot is
// the caller's), and whether the account now holds what the answer held: it was applied and no
// song kept what Folia held because it was pressed. `notLiked`: the answer is a check of some
// songs (account/likedChecks.ts), and these it found not liked.
const applyLikedRead = (
    read: LikedListRead,
    answer: ProviderLikedSongIds,
    notLiked?: MediaId[],
): { applied: boolean; changed: boolean; alike: boolean } => {
    const account = useOnlineProviderAccountStore.getState().accounts[read.providerId];
    const held = account?.likedSongIds || [];
    const what = notLiked
        ? `hearts of ${answer.ids.length + notLiked.length} songs in play checked (${answer.ids.length} liked)`
        : `liked songs read (${answer.whole ? 'whole' : 'not whole'}, ${answer.ids.length} ids)`;
    const kept = keptAfterRead({
        read,
        answer,
        notKept: notLiked,
        held,
        signedInUserId: account?.user?.id,
        newestApplied: likedReadsApplied.get(read.providerId) ?? 0,
        touchedSince: likePressesOf(read.providerId).touchedSince,
    });
    if ('refused' in kept) {
        console.log(`[Like] ${read.providerId}: ${what} not applied: ${kept.refused}; the liked songs stay as they were`);
        return { applied: false, changed: false, alike: false };
    }
    if (answer.whole) likedReadsApplied.set(read.providerId, read.order);
    console.log(`[Like] ${read.providerId}: ${what} applied: ${kept.added} added, ${kept.removed} removed, ${kept.pressed.size} kept because pressed`);

    const changed = kept.added > 0 || kept.removed > 0;
    const alike = kept.pressed.size === 0;
    if (changed) useOnlineProviderAccountStore.getState().updateAccount(read.providerId, { likedSongIds: kept.ids });
    return { applied: true, changed, alike };
};

// Where a platform's liked list was not read to the end, the hearts of the songs in play are
// asked of it (account/likedChecks.ts), and settled by the one rule above.
const likedChecks = createLikedChecks({
    signedIn: providerId => useOnlineProviderAccountStore.getState().accounts[providerId]?.user?.id ?? null,
    asker: providerId => {
        const library = getOnlineMusicProvider(providerId)?.library;
        return library?.areSongsLiked ? ids => library.areSongsLiked!(ids) : null;
    },
    beginLikedRead,
    applyLikedCheck: (read, liked, notLiked) => {
        if (applyLikedRead(read, { ids: liked, whole: false }, notLiked).changed) void persistProviderLikedSongIds(read.providerId);
    },
});

// A read of the liked ids, by the adapter (`getLikedSongIds`) or of the liked list from its first
// page (`endLikedListRead`), settled by the one rule; whether it was whole decides whether the
// songs in play are checked (account/likedChecks.ts).
const applyLikedIdsRead = (read: LikedListRead, answer: ProviderLikedSongIds): { changed: boolean; alike: boolean } => {
    const ended = applyLikedRead(read, answer);
    if (ended.applied) likedChecks.likedRead(read.providerId, read.userId, answer.whole);
    return ended;
};

// Reads an account's liked song ids whole from its provider. What was read meets what the
// listener pressed meanwhile, and a newer account, by the one rule, and the snapshot is saved
// where the liked ids changed. Rejects where the read failed: no liked id is changed then.
// Answers whether the account now holds what the answer held (see `applyLikedRead`).
// `countedEmpty`: the platform's count of the list, asked just before, was 0 (account/readMoments.ts).
const readLikedSongIds = async (providerId: OmniProviderId, userId: MediaId, countedEmpty = false): Promise<boolean> => {
    const read = { ...beginLikedRead(providerId, userId), countedEmpty };
    const answer = await omni.getProviderLikedSongIds(providerId, userId);
    const { changed, alike } = applyLikedIdsRead(read, answer);
    if (changed) await persistProviderLikedSongIds(providerId);
    return alike;
};

// The reads of an account from its platform (account/accountRead.ts): who is signed in, their
// playlists, their liked ids. The liked ids it reads are settled by the one rule above.
const accountReads = createAccountReads({
    beginLikedRead,
    applyLikedRead: applyLikedIdsRead,
    forgetLikePresses: providerId => likePressesByProvider.get(providerId)?.forget(),
    // Only spans of time are measured: a clock that is set back must not hold the reads off.
    now: () => performance.now(),
});

// The moments at which an account's liked songs may have been changed in its platform's own app
// (account/readMoments.ts decides what is asked and read then). The seam to the platforms is the
// two entries below, the same for every platform: the adapter's own count of its liked list, and
// the read of the liked ids. A moment that falls into a read of the account under way joins its
// liked part and reads no second time.
const accountMoments = createAccountMoments({
    account: providerId => {
        const account = useOnlineProviderAccountStore.getState().accounts[providerId];
        const userId = account?.user?.id;
        if (!account || userId === undefined || userId === null) return null;
        return { userId, likedHeld: (account.likedSongIds || []).length };
    },
    likedCount: (providerId, userId) => getOnlineMusicProvider(providerId)?.library?.getLikedSongCount?.(userId),
    readLikedWhole: (providerId, userId, countedEmpty) => accountReads.likedOfReadUnderWay(providerId) ?? readLikedSongIds(providerId, userId, countedEmpty),
    // Only spans of time are measured: a clock that is set back must not hold the checks off.
    now: () => performance.now(),
});

let activeRequestGeneration = 0;

// Rejects late active-provider responses after an account switch transaction begins.
const withActiveProvider = async <T>(run: (provider: OnlineMusicProvider) => Promise<T>): Promise<T> => {
    const providerId = activeProviderId();
    const generation = activeRequestGeneration;
    const result = await run(requireOnlineMusicProvider(providerId));
    if (generation !== activeRequestGeneration || providerId !== activeProviderId()) {
        throw new DOMException('Active online provider changed', 'AbortError');
    }
    return result;
};

/** How many songs one playlist-add request carries (omni.addSongsToPlaylist). */
export const PLAYLIST_ADD_BATCH = 50;

export const omni = {
    invalidateActiveRequests(): void {
        activeRequestGeneration += 1;
    },

    getActiveRequestGeneration(): number {
        return activeRequestGeneration;
    },

    // The provider lists change at runtime: Folium mods register and remove sources, and a source is switched
    // between enabled, used only for matching and off (plan §5.3). A useSyncExternalStore pair for the UI: both
    // follow the registry and the source states.
    subscribeProviders(listener: () => void): () => void {
        return subscribeProviderLists(listener);
    },

    getProviderRegistryVersion(): number {
        return getOnlineMusicProviderRegistryVersion() + getSourceStatesVersion();
    },

    // The sources the interface shows (isSourceShown above): the enabled ones. Everything drawn for the
    // listener, and everything a mod is shown, lists these.
    getProviderSummaries(): OmniProviderSummary[] {
        const accounts = useOnlineProviderAccountStore.getState().accounts;
        return listShownProviders().map(provider => summaryOf(provider, accounts[provider.id]));
    },

    // The sources that may be asked to match (the lyric and the metadata match, plan §7.1): the shown ones, and
    // the ones used only for matching, which are summed up signed out (plan §5.3).
    getMatchingProviderSummaries(): OmniProviderSummary[] {
        const accounts = useOnlineProviderAccountStore.getState().accounts;
        return listMatchingProviders().map(provider => summaryOf(provider, isSourceShown(provider.id) ? accounts[provider.id] : SIGNED_OUT));
    },

    // The sources the interface does not show now (plan §5.3): registered and used only for matching or switched
    // off, and the ones the source states name as not enabled (a source mod switched off is not registered). Their
    // songs stay where they are (the play history, the queue), marked.
    getSourcesNotShown(): OmniProviderId[] {
        const ids = new Set(listOnlineMusicProviders().map(provider => provider.id).filter(id => !isSourceShown(id)));
        Object.entries(getSourceStates()).forEach(([id, state]) => {
            if (state !== 'enabled') ids.add(id);
        });
        return [...ids];
    },

    // Whether the interface shows `providerId` now: registered and enabled.
    isProviderShown(providerId: OmniProviderId): boolean {
        return Boolean(getOnlineMusicProvider(providerId)) && isSourceShown(providerId);
    },

    // Whether `providerId` is switched on in the source states (registered yet or not). A song of a source that
    // is switched to "used only for matching" or off does not play, not even from a kept copy.
    isSourceSwitchedOn(providerId: OmniProviderId): boolean {
        return isSourceShown(providerId);
    },

    getActiveProviderSummary(): OmniProviderSummary | undefined {
        const providerId = activeProviderId();
        return this.getProviderSummaries().find(provider => provider.providerId === providerId);
    },

    // Reads cached like state through Omni. A heart pressed and not yet settled answers with what
    // was asked for (`pressSongLike`).
    // A song of a source that is not shown shows no heart of the account it kept (plan §5.3).
    isSongLiked(song: SongResult): boolean {
        const source = likeSourceOf(song);
        if (source.kind !== 'online' || !isSourceShown(source.providerId)) return false;

        const account = useOnlineProviderAccountStore.getState().accounts[source.providerId];
        const songKey = String(source.mediaId);
        const wanted = account?.wantedLikes?.[songKey];
        if (wanted !== undefined) return wanted;

        for (const id of account?.likedSongIds || []) {
            if (String(id) === songKey) return true;
        }
        return false;
    },

    // Toggles a song through its source provider. `likeSong` is what keeps the account cache in
    // sync, so every entry point - this one, the liked grid, a command - lands in the same state.
    async toggleSongLike(song: SongResult): Promise<boolean> {
        const nextLiked = !this.isSongLiked(song);
        await this.likeSong(song, nextLiked);
        return nextLiked;
    },

    getActiveCapabilities(): OmniProviderCapabilities {
        return getOnlineMusicProvider(activeProviderId())?.capabilities ?? NO_CAPABILITIES;
    },

    getProviderCapabilities(providerId: OmniProviderId): OmniProviderCapabilities {
        return requireOnlineMusicProvider(providerId).capabilities;
    },

    supportsDailySongs(providerId: OmniProviderId): boolean {
        return typeof requireOnlineMusicProvider(providerId).recommendations?.getDailySongs === 'function';
    },

    // The names of a registered source whatever its state, for "Settings → Sources", which lists the sources not
    // shown too; null for one not registered now (a source mod switched off).
    getProviderNaming(providerId: OmniProviderId): { displayName: string; shortName: string; shortNameKey?: string } | null {
        const provider = getOnlineMusicProvider(providerId);
        return provider ? { displayName: provider.displayName, shortName: provider.shortName ?? '', shortNameKey: provider.shortNameKey } : null;
    },

    // Source ids in the order every list of sources follows (providerRegistry.ts); ids not registered now go last.
    sortSourceIds(ids: readonly OmniProviderId[]): OmniProviderId[] {
        return sortOnlineMusicSourceIds(ids);
    },

    getProviderLabel(providerId: OmniProviderId): string {
        const provider = getOnlineMusicProvider(providerId);
        return provider?.shortName || provider?.displayName || providerId;
    },

    // `context.session` keeps a caller's paging apart from the host's own (`ProviderSearchContext`);
    // without it the search is the host UI's.
    async searchSongs(query: string, page: PageInput, context?: ProviderSearchContext): Promise<OmniPage<UnifiedSong>> {
        return withActiveProvider(async provider => {
            if (!providerSupports(provider, 'search') || !provider.search) return emptyPage(page.offset);
            return searchWith(provider.search, query, page, context);
        });
    },

    async searchProviderSongs(
        providerId: OmniProviderId,
        query: string,
        page: PageInput,
        context?: ProviderSearchContext,
    ): Promise<OmniPage<UnifiedSong>> {
        const provider = requireOnlineMusicProvider(providerId);
        if (!providerSupports(provider, 'search') || !provider.search) return emptyPage(page.offset);
        return searchWith(provider.search, query, page, context);
    },

    // What the provider's search finds: songs wherever it searches, albums and playlists where it has
    // a search for them and also opens them. Empty for a provider that is not there or has no search.
    getProviderSearchKinds(providerId: OmniProviderId): OmniSearchKind[] {
        const provider = getOnlineMusicProvider(providerId);
        if (!provider || !providerSupports(provider, 'search') || !provider.search) return [];
        const search = provider.search;
        return [
            'song' as const,
            ...(search.searchAlbums && providerSupports(provider, 'albums') ? ['album' as const] : []),
            ...(search.searchPlaylists && providerSupports(provider, 'playlists') ? ['playlist' as const] : []),
        ];
    },

    // Albums or playlists found at one provider (`getProviderSearchKinds` says which it finds); an
    // empty page where it finds none of the kind.
    async searchProviderCollections(
        providerId: OmniProviderId,
        kind: Exclude<OmniSearchKind, 'song'>,
        query: string,
        page: PageInput,
    ): Promise<OmniPage<OmniCollection>> {
        if (!omni.getProviderSearchKinds(providerId).includes(kind)) return emptyPage(page.offset);
        const search = requireOnlineMusicProvider(providerId).search!;
        const found = kind === 'album'
            ? await search.searchAlbums!(query, page.limit, page.offset)
            : await search.searchPlaylists!(query, page.limit, page.offset);
        // A provider names its own collections: one that answers with another's would open nowhere.
        return { ...found, items: found.items.filter(collection => collection.providerId === providerId) };
    },

    // 平台的记号（一个字和一种颜色）。平台没有声明就回 null，界面自己从它的短名取。
    getProviderMark(providerId: OmniProviderId): ProviderMark | null {
        return getOnlineMusicProvider(providerId)?.mark ?? null;
    },

    // 登录窗口里这个平台自己的标题和说明（i18n key）；没有声明就回 null。
    getLoginTexts(providerId: OmniProviderId): LoginTexts | null {
        return getOnlineMusicProvider(providerId)?.auth?.getLoginTexts?.() ?? null;
    },

    // Starts what each provider watches while the app is open (`watch`): the registered ones,
    // once. Answers with the way to stop them all.
    // A provider registered later (a Folium source mod) is watched from then on, and one taken out is stopped.
    watchProviders(tell: (notice: ProviderNotice) => void): () => void {
        const watched = new Map<OnlineMusicProvider, () => void>();
        const settle = () => {
            const present = new Set(listOnlineMusicProviders());
            watched.forEach((stop, provider) => {
                if (present.has(provider)) return;
                watched.delete(provider);
                stop();
            });
            present.forEach(provider => {
                if (provider.watch && !watched.has(provider)) watched.set(provider, provider.watch(tell));
            });
        };
        settle();
        const off = subscribeOnlineMusicProviderRegistry(settle);
        return () => {
            off();
            watched.forEach(stop => stop());
            watched.clear();
        };
    },

    // 登录要靠的、可以在登录窗口里重启的本地服务；这个平台没有就回 null。
    getLoginLocalService(providerId: OmniProviderId): LoginLocalService | null {
        return getOnlineMusicProvider(providerId)?.auth?.localService ?? null;
    },

    // 没有这个能力就回空数组，UI 据此走单步流程；netease / kugou 完全不受影响。
    getLoginMethods(providerId: OmniProviderId): LoginMethod[] {
        return requireOnlineMusicProvider(providerId).auth?.getLoginMethods?.() ?? [];
    },

    async resolveLoginMethods(providerId: OmniProviderId): Promise<LoginMethod[]> {
        const auth = requireOnlineMusicProvider(providerId).auth;
        if (!auth) return [];
        return auth.resolveLoginMethods?.() ?? auth.getLoginMethods?.() ?? [];
    },

    // 表单式登录：provider 声明了字段，登录窗口按声明渲染表单；没有就回 null（UI 走扫码/浏览器流程）。
    // 宽松查询（像 getLoginTexts）：界面在选中一行时就要问，平台未注册时也要能回答“没有表单”。
    getLoginForm(providerId: OmniProviderId): ProviderLoginForm | null {
        return getOnlineMusicProvider(providerId)?.auth?.getLoginForm?.() ?? null;
    },

    // 提交表单式登录：字段值交给 provider 自己完成登录。
    async submitLoginForm(providerId: OmniProviderId, values: Record<string, string>): Promise<unknown> {
        const auth = requireOnlineMusicProvider(providerId).auth;
        if (!auth?.submitLoginForm) return unsupported(providerId, 'form-login');
        return runLoginStep(auth, 'form', () => auth.submitLoginForm!(values));
    },

    // 扫码的 provider 回二维码图片；在浏览器里确认的登录没有图片，回空串。
    async startLogin(providerId: OmniProviderId, methodId?: string): Promise<{ key: string; imageUrl: string }> {
        const provider = requireOnlineMusicProvider(providerId);
        const auth = provider.auth;
        if (!auth?.startLogin || (!auth.createQr && !auth.openLoginPage)) return unsupported(providerId, 'qr-login');
        return runLoginStep(auth, 'start', async () => {
            const key = await auth.startLogin!(methodId);
            return { key, imageUrl: auth.createQr ? await auth.createQr(key) : '' };
        });
    },

    // 在浏览器里确认的登录：没有二维码，UI 留一个打开浏览器的按钮。
    confirmsLoginInBrowser(providerId: OmniProviderId): boolean {
        const auth = requireOnlineMusicProvider(providerId).auth;
        return Boolean(auth?.openLoginPage && !auth.createQr);
    },

    // 这一次登录的页面由 provider 自己打开、不能再打开一次（`opensLoginPageItself`）。
    opensLoginPageItself(providerId: OmniProviderId, key: string): boolean {
        return requireOnlineMusicProvider(providerId).auth?.opensLoginPageItself?.(key) === true;
    },

    async openLoginPage(providerId: OmniProviderId, key: string): Promise<void> {
        const auth = requireOnlineMusicProvider(providerId).auth;
        if (!auth?.openLoginPage) return unsupported(providerId, 'qr-login-page');
        await runLoginStep(auth, 'open', () => auth.openLoginPage!(key));
    },

    async checkLogin(providerId: OmniProviderId, key: string): Promise<LoginState> {
        const auth = requireOnlineMusicProvider(providerId).auth;
        if (!auth?.checkLogin) return unsupported(providerId, 'qr-login');
        return runLoginStep(auth, 'check', () => auth.checkLogin!(key));
    },

    // 没有这个能力就静默 no-op：netease / kugou 的扫码流程完全不受影响。
    async cancelLogin(providerId: OmniProviderId, key: string): Promise<void> {
        await requireOnlineMusicProvider(providerId).auth?.cancelLogin?.(key);
    },

    // 诊断是失败之后的补救手段，自己不能再失败：provider 没实现就回空，抛错就把错误写进报告。
    async getLoginDiagnostics(providerId: OmniProviderId): Promise<LoginDiagnosticLine[]> {
        try {
            return await requireOnlineMusicProvider(providerId).auth?.getLoginDiagnostics?.() ?? [];
        } catch (error) {
            return [diagnosticLine`provider diagnostics unavailable: ${errorMessage(error)}`];
        }
    },

    // 登录失败后的主动自检：没有这个能力的 provider（mod 源也是）回 false / null。
    // 自检本身出错时照常抛出，由登录记进时间线与报告。
    canRunLoginSelfCheck(providerId: OmniProviderId): boolean {
        return Boolean(requireOnlineMusicProvider(providerId).auth?.canRunLoginSelfCheck?.());
    },

    async runLoginSelfCheck(providerId: OmniProviderId): Promise<LoginSelfCheckResult | null> {
        return await requireOnlineMusicProvider(providerId).auth?.runLoginSelfCheck?.() ?? null;
    },

    // 登录读到账号之后还要不要多查一步（`checkAfterLogin`）。宽松查询：平台不在了就是不查。
    checksAfterLogin(providerId: OmniProviderId): boolean {
        return Boolean(getOnlineMusicProvider(providerId)?.auth?.checkAfterLogin);
    },

    // 登录之后的那一步检查：回一份要用的人做完的配置清单，没有要做的回 null。抛错照常抛出，由账户 controller 记日志。
    async checkAfterLogin(providerId: OmniProviderId, methodId: string | null): Promise<ProviderSetupView | null> {
        return await requireOnlineMusicProvider(providerId).auth?.checkAfterLogin?.(methodId) ?? null;
    },

    // 平台有没有配置清单（账号那一幅、命令面板与播放失败的提示据它给「播放设置」的入口）。宽松查询。
    hasSetup(providerId: OmniProviderId): boolean {
        return Boolean(getOnlineMusicProvider(providerId)?.auth?.getSetup);
    },

    async getSetup(providerId: OmniProviderId): Promise<ProviderSetupView | null> {
        return await requireOnlineMusicProvider(providerId).auth?.getSetup?.() ?? null;
    },

    async runSetupAction(providerId: OmniProviderId, stepId: string, actionId: string, value?: string): Promise<ProviderSetupView> {
        const auth = requireOnlineMusicProvider(providerId).auth;
        if (!auth?.runSetupAction) return unsupported(providerId, 'setup');
        return auth.runSetupAction(stepId, actionId, value);
    },

    // 只有明确声明了这一次登录有效期的 provider 才由前端计时；其余照旧只认后端报出的过期状态。
    getLoginTtlMs(providerId: OmniProviderId): number | null {
        const ttlMs = requireOnlineMusicProvider(providerId).auth?.getLoginTtlMs?.();
        return typeof ttlMs === 'number' && ttlMs > 0 ? ttlMs : null;
    },

    async getUserPlaylists(userId: MediaId, page: PageInput): Promise<OmniPage<OmniCollection>> {
        return withActiveProvider(async provider => provider.library?.getUserPlaylists?.(userId, page.limit, page.offset) ?? emptyPage(page.offset));
    },

    // Reads who is signed in to a provider, their playlists and their liked songs from the
    // platform, and settles them in the account store (account/accountRead.ts): at app start,
    // after a sign-in, at a platform switch and for the sync button. A read asked for while one
    // of the provider is under way joins it. Never rejects.
    // A source that is not shown (used only for matching, plan §5.3) counts as signed out: it is not asked, and
    // what it kept stays as it is for when it is enabled again.
    readAccount(providerId: OmniProviderId, reason: AccountReadReason): Promise<AccountReadOutcome> {
        if (!isSourceShown(providerId)) {
            console.info(`[Omni] the account of ${providerId} is not read (${reason}): the source is not enabled`);
            return Promise.resolve('not asked');
        }
        return accountReads.read(providerId, reason);
    },

    // The listener signs out of a provider: the account leaves the screen at once, the platform
    // is told, and what was kept of the account on disk goes. Never rejects.
    signOutAccount(providerId: OmniProviderId): Promise<void> {
        return accountReads.signOut(providerId);
    },

    // Reads the playlists of the account shown again, after a change made to one in Folia and
    // when the home screen is entered, and keeps them with the account. Rejects where they could
    // not be read.
    refreshProviderPlaylists(providerId: OmniProviderId): Promise<OmniCollection[]> {
        return accountReads.readPlaylists(providerId);
    },

    // Returns the cached playlists owned by the provider that owns the current song.
    // None for a song of a source that is not shown: its kept account is not offered (plan §5.3).
    getPlaylistsForSong(song: SongResult): OmniCollection[] {
        const source = getPlaybackSourceRef(song);
        if (source.kind !== 'online' || !isSourceShown(source.providerId)) return [];
        const provider = getOnlineMusicProvider(source.providerId);
        if (
            !providerSupports(provider, 'mutations')
            || !providerSupports(provider, 'playlistTrackMutations')
            || !provider?.mutations?.updatePlaylistTracks
        ) {
            return [];
        }
        const collections = useOnlineProviderAccountStore.getState().accounts[source.providerId]?.collections || [];
        return collections.filter(collection => (
            collection.type === 'playlist'
            && (provider.mutations?.canAddToPlaylist?.(collection) ?? true)
        ));
    },

    // Not for a song of a source that is not shown: nothing is written to its kept account (plan §5.3).
    canAddSongToPlaylist(song: SongResult): boolean {
        const source = getPlaybackSourceRef(song);
        if (source.kind !== 'online' || !isSourceShown(source.providerId)) return false;
        const provider = getOnlineMusicProvider(source.providerId);
        return providerSupports(provider, 'mutations')
            && providerSupports(provider, 'playlistTrackMutations')
            && Boolean(provider?.mutations?.updatePlaylistTracks);
    },

    // Whether a playlist can be made on the song's provider to put the song in.
    canCreatePlaylistForSong(song: SongResult): boolean {
        const source = getPlaybackSourceRef(song);
        return source.kind === 'online'
            && this.canAddSongToPlaylist(song)
            && Boolean(getOnlineMusicProvider(source.providerId)?.mutations?.createPlaylist);
    },

    // Whether the source keeps likes in an account at all (its declared capabilities, whatever the song and whether
    // the source is shown). A source without it has no heart of its own: the app keeps those hearts itself, in
    // Folia's "Liked songs" (utils/foliaHeart). A source that is not registered has none either.
    sourceHasLikes(providerId: OmniProviderId): boolean {
        const provider = getOnlineMusicProvider(providerId);
        return providerSupports(provider, 'mutations')
            && providerSupports(provider, 'likes')
            && Boolean(provider?.mutations?.likeSong);
    },

    // Not for a song of a source that is not shown: nothing is written to its kept account (plan §5.3).
    canLikeSong(song: SongResult): boolean {
        const source = getPlaybackSourceRef(song);
        if (source.kind !== 'online' || !isSourceShown(source.providerId)) return false;
        return this.sourceHasLikes(source.providerId)
            // An item of a kind its source says cannot be liked (plan §4.4).
            && itemTraits(song).likable;
    },

    canEditCollectionTracks(collection: OmniCollection): boolean {
        const provider = getOnlineMusicProvider(collection.providerId);
        // The listening ranking is the platform's count of plays: nobody edits it; nor an artist's songs.
        if (isReadOnlyListType(collection.type) || !providerSupports(provider, 'mutations')) return false;
        if (collection.isLiked === true) {
            return providerSupports(provider, 'likes') && Boolean(provider?.mutations?.likeSong);
        }
        return providerSupports(provider, 'playlistTrackMutations')
            && Boolean(provider?.mutations?.updatePlaylistTracks)
            && (provider?.mutations?.canEditPlaylistTracks?.(collection) ?? true);
    },

    // Not for a song of a source that is not shown: nothing is written to its kept account (plan §5.3).
    canDislikeSong(song: SongResult): boolean {
        const source = getPlaybackSourceRef(song);
        if (source.kind !== 'online' || !isSourceShown(source.providerId)) return false;
        const provider = getOnlineMusicProvider(source.providerId);
        return providerSupports(provider, 'recommendations')
            && Boolean(provider?.recommendations?.dislikeSong);
    },

    /** 每日推荐里「不喜欢并换一首」：集合所属 provider 有 dislikeSong 才能管理推荐（有日推不等于能不喜欢）。 */
    canDislikeCollectionSongs(collection: OmniCollection): boolean {
        const provider = getOnlineMusicProvider(collection.providerId);
        return providerSupports(provider, 'recommendations')
            && Boolean(provider?.recommendations?.dislikeSong);
    },

    canSubscribeCollection(collection: OmniCollection): boolean {
        const provider = getOnlineMusicProvider(collection.providerId);
        if (
            isReadOnlyListType(collection.type)
            || !providerSupports(provider, 'mutations')
            || !providerSupports(provider, 'playlistSubscription')
            || provider?.mutations?.canSubscribe?.(collection) === false
        ) {
            return false;
        }
        if (collection.type === 'album') return Boolean(provider?.mutations?.subscribeAlbum);
        // 自己的歌单（含「我喜欢」）谈不上收藏。以前靠「能编辑就不显示收藏」挡住，但有的平台能收藏歌单却不能红心，
        // 「我喜欢」编辑不了，会落到收藏分支，一点就是去收藏自己的 201 目录。
        if (collection.isOwned === true || collection.isLiked === true) return false;
        return Boolean(provider?.mutations?.subscribePlaylist);
    },

    async getUserAlbums(userId: MediaId, page: PageInput): Promise<OmniPage<OmniCollection>> {
        return withActiveProvider(async provider => provider.library?.getUserAlbums?.(userId, page.limit, page.offset) ?? emptyPage(page.offset));
    },

    // A provider without this read answers with nothing read, and not whole: nothing held is taken away.
    async getLikedSongIds(userId: MediaId): Promise<ProviderLikedSongIds> {
        return withActiveProvider(async provider => provider.library?.getLikedSongIds?.(userId) ?? { ids: [], whole: false });
    },

    async getProviderLikedSongIds(providerId: OmniProviderId, userId: MediaId): Promise<ProviderLikedSongIds> {
        return requireOnlineMusicProvider(providerId).library?.getLikedSongIds?.(userId) ?? { ids: [], whole: false };
    },

    async getCloudCollection(user?: OmniUser): Promise<OmniCollection | null> {
        return withActiveProvider(async provider => provider.library?.getCloudCollection?.(user) ?? null);
    },

    async getHomeFeed(limit = 35): Promise<{
        personalFm: UnifiedSong[];
        dailySongs: UnifiedSong[];
        recommendedCollections: OmniCollection[];
        /** 有一块失败、按空处理了：调用方可以照常显示，但下次应该再读一遍。 */
        partial?: true;
    }> {
        return withActiveProvider(async provider => {
            const recommendations = provider.recommendations;
            // 三块各自成败：一块失败（例如日推被上游拒绝）只让那一块为空、结果标成 partial，不把 FM 与推荐歌单
            // 一起拖下去；三块都失败才算这次首页推荐失败。作废（AbortError）不算某一块的失败，整次照常作废。
            const [personalFm, dailySongs, recommendedCollections] = await Promise.allSettled([
                recommendations?.getPersonalFm?.() ?? [],
                recommendations?.getDailySongs?.() ?? [],
                recommendations?.getRecommendedCollections?.(limit) ?? [],
            ]);
            const settled = [personalFm, dailySongs, recommendedCollections];
            const failures = settled.filter((result): result is PromiseRejectedResult => result.status === 'rejected');
            const aborted = failures.find(failure => (failure.reason as { name?: unknown } | null)?.name === 'AbortError');
            if (aborted) throw aborted.reason;
            if (failures.length === settled.length) throw failures[0].reason;
            failures.forEach(failure => console.warn('[Omni] Home feed section failed', {
                providerId: provider.id,
                ...errorFields(failure.reason),
            }));
            const valueOf = <T>(result: PromiseSettledResult<T[]>): T[] => (result.status === 'fulfilled' ? result.value : []);
            return {
                personalFm: valueOf(personalFm),
                dailySongs: valueOf(dailySongs),
                recommendedCollections: valueOf(recommendedCollections),
                ...(failures.length > 0 ? { partial: true as const } : {}),
            };
        });
    },

    async getPersonalFmCatalog(providerId: OmniProviderId) {
        // A platform without a catalogue of its own has none; one with modes answers with its own. A platform that is
        // not registered (no platform at all) has none either: an empty state, not an error.
        return await getOnlineMusicProvider(providerId)?.recommendations?.getPersonalFmCatalog?.() ?? EMPTY_PERSONAL_FM_CATALOG;
    },

    /** The mode choices of one of the provider's extra radios; null where the provider has no such radio. */
    async getPersonalFmStationCatalog(providerId: OmniProviderId, station: string): Promise<PersonalFmCatalog | null> {
        return (await requireOnlineMusicProvider(providerId).recommendations?.getPersonalFmCatalog?.(station)) ?? null;
    },

    async getPersonalFm(options?: PersonalFmRequestOptions): Promise<UnifiedSong[]> {
        return withActiveProvider(async provider => provider.recommendations?.getPersonalFm?.(options) ?? []);
    },

    async getDailySongs(refresh?: boolean): Promise<UnifiedSong[]> {
        return withActiveProvider(async provider => provider.recommendations?.getDailySongs?.(refresh) ?? []);
    },

    async getRecommendationHistory(): Promise<OmniHistoryEntry[]> {
        return withActiveProvider(async provider => provider.recommendations?.getHistoryEntries?.() ?? []);
    },

    async getRecommendationHistoryDates(): Promise<string[]> {
        return withActiveProvider(async provider => provider.recommendations?.getHistoryDates?.() ?? []);
    },

    async getRecommendationHistorySongs(entry: OmniHistoryEntry | string): Promise<UnifiedSong[]> {
        return withActiveProvider(async provider => provider.recommendations?.getHistorySongs?.(entry) ?? []);
    },

    // Style recommendations (capability `dailyStyleRecommendations`): the style groups, the daily songs
    // of the picked styles, and saving a pick.
    async getDailyStyleGroups(): Promise<DailyStyleGroup[]> {
        return withActiveProvider(async provider => provider.recommendations?.getDailyStyleGroups?.() ?? []);
    },

    async getDailyStyleSongs(): Promise<DailyStyleSongs> {
        return withActiveProvider(async provider => (
            provider.recommendations?.getDailyStyleSongs?.() ?? { songs: [], selection: null }
        ));
    },

    async setDailyStyle(selection: DailyStyleSelection): Promise<void> {
        return withActiveProvider(async provider => {
            const setStyle = provider.recommendations?.setDailyStyle;
            if (!setStyle) throw new OnlineProviderError('unsupported', `Daily styles are not supported by ${provider.id}`, provider.id);
            await setStyle.call(provider.recommendations, selection);
        });
    },

    // Recommendation preferences (capability `recommendationPreferences`): whether the active provider
    // has them, where it offers them, reading them and saving what changed. A provider counts only when
    // it declares the capability and has both members.
    supportsRecommendationPreferences(): boolean {
        return hasRecommendationPreferences(getOnlineMusicProvider(activeProviderId()));
    },

    getRecommendationPreferenceEntries(): RecommendationPreferenceEntry[] {
        const provider = getOnlineMusicProvider(activeProviderId());
        return hasRecommendationPreferences(provider)
            ? readRecommendationPreferenceEntries(provider?.recommendations?.preferenceEntries)
            : [];
    },

    async getRecommendationPreferences(): Promise<RecommendationPreferences> {
        return withActiveProvider(async provider => {
            if (!hasRecommendationPreferences(provider)) throw unsupportedPreferences(provider);
            const recommendations = provider.recommendations!;
            return normalizeRecommendationPreferences(await recommendations.getRecommendationPreferences!.call(recommendations));
        });
    },

    async saveRecommendationPreferences(changes: RecommendationPreferenceChanges): Promise<RecommendationPreferencesSaveResult> {
        const checked = checkRecommendationPreferenceChanges(changes);
        return withActiveProvider(async provider => {
            if (!hasRecommendationPreferences(provider)) throw unsupportedPreferences(provider);
            // Nothing changed: nothing to write, and what the account has is what it had.
            if (!Object.keys(checked).length) return { confirmed: true };
            const recommendations = provider.recommendations!;
            const result = await recommendations.saveRecommendationPreferences!.call(recommendations, checked);
            // The write reached that account whatever is active by now, so the listeners hear of it first.
            tellPreferencesSaved(provider.id);
            return { confirmed: result?.confirmed === true };
        });
    },

    /** Hears which provider's account preferences were written; a provider that fails to save is not told of. */
    subscribeRecommendationPreferenceSaves(listener: (providerId: OmniProviderId) => void): () => void {
        preferenceSaveListeners.add(listener);
        return () => {
            preferenceSaveListeners.delete(listener);
        };
    },

    supportsExplore(providerId: OmniProviderId): boolean {
        const provider = getOnlineMusicProvider(providerId);
        return providerSupports(provider, 'explore') && Boolean(provider?.explore);
    },

    // The active provider's own recommendation page; `cursor` asks for its further sections, and
    // `listened` (see `OnlineExploreProvider`) goes with a read from the start.
    async getExploreFeed(cursor?: string, listened?: UnifiedSong[]): Promise<OmniExplorePage> {
        return withActiveProvider(async provider => provider.explore?.getFeed(cursor, listened) ?? { sections: [] });
    },

    async getExploreSectionItems(cursor: string): Promise<OmniExploreItemsPage> {
        return withActiveProvider(async provider => provider.explore?.getSectionItems?.(cursor) ?? { items: [] });
    },

    // The provider's `explore.songsShownAs`, or null where it has none (see `OnlineExploreProvider`).
    exploreSongsShownAs(providerId: OmniProviderId): ((songs: UnifiedSong[]) => Promise<Map<string, UnifiedSong | null>>) | null {
        const explore = getOnlineMusicProvider(providerId)?.explore;
        return explore?.songsShownAs ? songs => explore.songsShownAs!(songs) : null;
    },

    async getSongDetail(providerId: OmniProviderId, id: MediaId): Promise<UnifiedSong | null> {
        return requireOnlineMusicProvider(providerId).playback?.getSongDetail(id) ?? null;
    },

    // Songs by id at one provider: one OmniSongDetail for each id, in the order of `ids`. A provider
    // that looks many up in one request (`playback.getSongDetails`) is asked so, in groups of at most
    // `playback.songDetailsPerRequest` ids (all of them where it says no number), one group after
    // another; any other is asked `getSongDetail` for one id after another, never two at a time. A
    // group or an id whose request fails does not stop the others. Each of those calls to the
    // provider goes through `options.run` where the caller hands one in, for it to count and limit
    // them: once `run` refuses one (or stops waiting for it), nothing more is asked and the ids left
    // are `skipped`. The call itself rejects only for a provider that is not there.
    async getSongDetails(
        providerId: OmniProviderId,
        ids: MediaId[],
        options?: { run?: OmniRequestRunner },
    ): Promise<OmniSongDetail[]> {
        const playback = requireOnlineMusicProvider(providerId).playback;
        if (!playback || ids.length === 0) return ids.map(() => ({ status: 'missing' }));
        const run = options?.run ?? runDirectly;
        const lookUpMany = playback.getSongDetails?.bind(playback);
        if (lookUpMany) {
            const per = playback.songDetailsPerRequest;
            const size = typeof per === 'number' && Number.isSafeInteger(per) && per > 0 ? per : ids.length;
            const details: OmniSongDetail[] = [];
            for (let start = 0; start < ids.length; start += size) {
                const group = ids.slice(start, start + size);
                const outcome = await runThrough(run, () => lookUpMany(group));
                if (outcome.kind === 'refused') {
                    while (details.length < ids.length) details.push({ status: 'skipped', error: outcome.error });
                    break;
                }
                if (outcome.kind === 'failed') group.forEach(() => details.push({ status: 'failed', error: outcome.error }));
                else group.forEach((_, index) => details.push(songDetailOf(outcome.value[index])));
            }
            return details;
        }
        const details: OmniSongDetail[] = [];
        for (const id of ids) {
            const outcome = await runThrough(run, () => playback.getSongDetail(id));
            if (outcome.kind === 'refused') {
                while (details.length < ids.length) details.push({ status: 'skipped', error: outcome.error });
                break;
            }
            details.push(outcome.kind === 'failed' ? { status: 'failed', error: outcome.error } : songDetailOf(outcome.value));
        }
        return details;
    },

    // A song of a source that is not shown (used only for matching) does not play (playbackProviderForSong).
    // `playback` holds more than the audio (a source mod with `songs@1` alone has one, for its availability), so
    // the audio route counts only where the capability says so, as canPlayOnlineMusicSong reads it.
    canPlaySong(song: SongResult): boolean {
        const provider = getOnlineMusicProviderForSong(song);
        if (provider && !isSourceShown(provider.id)) return false;
        return (providerSupports(provider, 'playback') && Boolean(provider?.playback))
            || (canPlaySongExternally(song) && provider?.externalPlayback?.canPlay?.(song) !== false);
    },

    // A provider whose audio plays in a player of its own outside this app: the app steers that
    // player and follows its clock; no URL ever comes back.
    canPlayExternally(song: SongResult): boolean {
        const provider = getOnlineMusicProviderForSong(song);
        return (!provider || isSourceShown(provider.id)) && canPlaySongExternally(song);
    },

    async playSongExternally(song: SongResult, startSec = 0, options: ExternalPlaybackStartOptions = {}): Promise<void> {
        const provider = playbackProviderForSong(song);
        if (!providerSupports(provider, 'externalPlayback') || !provider.externalPlayback) {
            return unsupported(provider.id, 'externalPlayback');
        }
        await runRequest(provider, 'audio', () => provider.externalPlayback!.play(song, startSec, options));
    },

    // A window rebuild keeps the player sounding: the new window takes the running song over
    // instead of starting it again. A provider without the call has nothing of its own to carry over.
    adoptExternalPlayback(song: SongResult): void {
        getOnlineMusicProviderForSong(song)?.externalPlayback?.adopt?.(song);
    },

    // A song of `playback.surface` (plan §4.2): its player is the external route's and shows a picture of its own
    // in the box the host keeps under the player page.
    playsOnSurface(song: SongResult): boolean {
        return omni.canPlayExternally(song) && playsSongOnSurface(song);
    },

    // Puts the picture of `song` into `container`; answers what takes it out (nothing to take out where the song
    // does not play on a surface). Never throws: the adapter answers for the source.
    mountSurface(song: SongResult, container: HTMLElement): (() => void) | null {
        const provider = getOnlineMusicProviderForSong(song);
        if (!provider?.externalPlayback?.mount || !omni.playsOnSurface(song)) return null;
        return provider.externalPlayback.mount(container, song);
    },

    isExternalPlaybackPrepared(song: SongResult): boolean {
        return getOnlineMusicProviderForSong(song)?.externalPlayback?.isPrepared?.(song) === true;
    },

    async prepareExternalPlaybackQueue(song: SongResult, upcoming: SongResult[], options?: PrepareNextOptions): Promise<ProviderQueueWriteAnswer | void> {
        const provider = providerForSong(song);
        if (!provider.externalPlayback?.prepareNext) return;
        return await runRequest(provider, 'audio', () => provider.externalPlayback!.prepareNext!(song, upcoming, options));
    },

    async pauseExternalPlayback(song: SongResult): Promise<void> {
        const provider = providerForSong(song);
        if (!provider.externalPlayback) return unsupported(provider.id, 'externalPlayback');
        await runRequest(provider, 'audio', () => provider.externalPlayback!.pause(song));
    },

    async resumeExternalPlayback(song: SongResult): Promise<void> {
        const provider = providerForSong(song);
        if (!provider.externalPlayback) return unsupported(provider.id, 'externalPlayback');
        await runRequest(provider, 'audio', () => provider.externalPlayback!.resume(song));
    },

    // Whether an advance Folia made by itself that the external player cannot take stops where it is,
    // instead of failing the song: only a player that would have to be started again for it, and only
    // when the failure is that player being out of reach (a song it will not play, or a way to play
    // that is not set up, takes the ordinary path of a play that failed).
    stopsAutoAdvanceWhenExternalUnreachable(song: SongResult, error: unknown): boolean {
        const external = providerForSong(song).externalPlayback;
        if (external?.stopsAutoAdvanceWhenUnreachable?.() !== true) return false;
        return external.isUnreachableFailure?.(error) === true;
    },

    // What the provider of `song` declared about how its external player plays: a real spectrum, a
    // start without a wait, spaced-out status polls, keys held while the song sounds, a player whose
    // own window the listener keeps using, and how long a move of it may take. A song whose provider
    // has no external player, or a declaration it left out, answers false everywhere and no limit at
    // all.
    externalPlaybackTraits(song: SongResult): ExternalPlaybackTraits {
        const external = getOnlineMusicProviderForSong(song)?.externalPlayback;
        // A Folium 2 source declares them as one object (playback.external@1.traits), which the adapter assembles into
        // this same shape: a trait whose answer changes with the way the source plays is read again here.
        const declared = (external as { traits?: ExternalPlaybackTraits } | undefined)?.traits;
        if (declared) return declared;
        return {
            capturesSystemAudio: external?.capturesSystemAudio === true,
            startsWithoutWaiting: external?.startsWithoutWaiting === true,
            backsOffStatusPolls: external?.backsOffStatusPolls === true,
            holdsMediaKeysWhilePlaying: external?.holdsMediaKeysWhilePlaying === true,
            seekLimitMs: typeof external?.seekLimitMs === 'number' && Number.isFinite(external.seekLimitMs) && external.seekLimitMs > 0
                ? external.seekLimitMs : null,
            loopsTrackNatively: external?.loopsTrackNatively === true,
            followsPlayerChanges: external?.followsPlayerChanges === true,
        };
    },

    // Repeat one, handed to the player's own repeat of the track where it has one: it then sounds
    // the song again by itself. A player that declared nothing here is left alone, and its repeat
    // one stays Folia's own replay. The player's answer says what its repeat holds afterwards, and
    // is handed back as it came: only the track's own repeat is the player carrying the song around.
    async setExternalTrackRepeat(song: SongResult, on: boolean): Promise<ExternalTrackRepeatAnswer | null> {
        const external = getOnlineMusicProviderForSong(song)?.externalPlayback;
        if (external?.loopsTrackNatively !== true || !external.setTrackRepeat) return null;
        // Read once, so a provider that changes its own repeat of the track mid-call is not asked
        // twice, and bound to the provider the declaration was read from.
        const setTrackRepeat = external.setTrackRepeat.bind(external);
        return await runRequest(providerForSong(song), 'audio', () => setTrackRepeat(on)) ?? null;
    },

    // 一个播放不了的外部播放器（没装、版本改了找不到里面的播放器）之后，把平台的歌换回它自己的标准播放：
    // 平台自己换，共用层不认是哪一种播放方式。没有别的路可回的 provider 什么都不做。
    async leaveExternalPlaybackForStandard(providerId: OmniProviderId): Promise<void> {
        const provider = getOnlineMusicProvider(providerId);
        if (!provider?.externalPlayback?.useStandardPlayback) return;
        await provider.externalPlayback.useStandardPlayback();
    },

    async seekExternalPlayback(song: SongResult, seconds: number): Promise<void> {
        const provider = providerForSong(song);
        if (!provider.externalPlayback) return unsupported(provider.id, 'externalPlayback');
        await runRequest(provider, 'audio', () => provider.externalPlayback!.seek(seconds, song));
    },

    // Starts every registered provider's own player that has a start to give (a player that has to
    // be running before a song can sound in it), for the setting that wakes it with the app. A
    // provider that fails, or that has no external player here, does not stop the others.
    async warmUpExternalPlayers(): Promise<void> {
        for (const provider of listOnlineMusicProviders()) {
            // A provider whose external player is only sometimes on (by the way it plays)
            // decides inside its own warmUp.
            const external = provider.externalPlayback;
            if (!external?.warmUp) continue;
            try {
                await external.warmUp();
            } catch (error) {
                console.warn(`[Omni] ${provider.id}'s own player could not be started`, error);
            }
        }
    },

    // A player without its own level control is left alone: the call is a no-op, not an error.
    async setExternalPlaybackVolume(song: SongResult, volume: number): Promise<void> {
        const provider = providerForSong(song);
        if (!provider.externalPlayback?.setVolume) return;
        await runRequest(provider, 'audio', () => provider.externalPlayback!.setVolume!(volume, song));
    },

    // A player without its own single-track repeat is left alone: the route starts the track again itself.
    async setExternalPlaybackRepeatOne(song: SongResult, enabled: boolean): Promise<void> {
        const provider = providerForSong(song);
        const player = provider.externalPlayback;
        if (!player?.setRepeatOne) return;
        await runRequest(provider, 'audio', () => player.setRepeatOne?.(enabled, song) ?? Promise.resolve());
    },

    async getExternalPlaybackStatus(song: SongResult): Promise<ProviderExternalPlaybackStatus> {
        const provider = providerForSong(song);
        if (!provider.externalPlayback) return unsupported(provider.id, 'externalPlayback');
        return await runRequest(provider, 'audio', () => provider.externalPlayback!.getStatus(song));
    },

    isExternalPlaybackStatusForSong(song: SongResult, status: ProviderExternalPlaybackStatus): boolean {
        return getOnlineMusicProviderForSong(song)?.externalPlayback?.isStatusForSong(song, status) === true;
    },

    // Where a provider's own player is on this song right now, in milliseconds, or null where it is
    // not running it and where its player cannot be asked. Read once for a restored song, which shows
    // that position; nothing is started, resumed or paused for it.
    async getExternalPlaybackRunningPositionMs(song: SongResult): Promise<number | null> {
        const external = getOnlineMusicProviderForSong(song)?.externalPlayback;
        if (!external?.runningPositionMs) return null;
        return await external.runningPositionMs(song);
    },

    // What a provider's own player has for this song right now, for a session restored at launch: a
    // track it is playing is taken over as it stands, anything else is only shown where it is. One
    // read, which for a player with a port of its own may be the run's one search for that port.
    // Nothing is started, resumed or paused for it.
    async getExternalPlaybackRunningStatus(song: SongResult): Promise<ProviderExternalPlaybackStatus | null> {
        const external = getOnlineMusicProviderForSong(song)?.externalPlayback;
        if (!external?.runningStatus) return null;
        return await external.runningStatus(song);
    },

    // What a provider's own player has, asked of the provider rather than of a song: for the player
    // a way of playing follows while the screen shows a song of another kind, which that player
    // could never hold. Read by the provider's id, since no song here is that player's. A read only,
    // as the one above is, and nothing where the provider cannot be asked without steering it.
    async getExternalPlaybackRunningTrack(providerId: OmniProviderId): Promise<ProviderExternalPlaybackStatus | null> {
        const external = getOnlineMusicProvider(providerId)?.externalPlayback;
        if (!external?.runningTrack) return null;
        return await external.runningTrack();
    },

    // Whether the way of playing a provider is on now follows what the listener does in the player's
    // own window (the trait above, read without a song of that provider to name it).
    followsPlayerChangesOf(providerId: OmniProviderId): boolean {
        return getOnlineMusicProvider(providerId)?.externalPlayback?.followsPlayerChanges === true;
    },

    // The way of playing whose listener keeps using the player's own window, for a screen holding a
    // song that player could never sound: the one that declared it, read off the providers rather
    // than off a song. Null where no way of playing declares it now.
    followingPlayerChangesProviderId(): OmniProviderId | null {
        for (const provider of listOnlineMusicProviders()) {
            if (provider.capabilities.externalPlayback && provider.externalPlayback?.followsPlayerChanges === true) {
                return provider.id;
            }
        }
        return null;
    },

    // The quality levels a provider tells apart, lowest first (`OnlinePlaybackProvider.audioQualityLevels`;
    // standard, high, lossless and hires without it): the ones the quality option shows for it.
    // Read anew on every call: a provider's list may change with its account.
    getAudioQualityLevels(providerId: OmniProviderId): readonly AudioQualityPreference[] {
        return audioQualityLevelsOf(providerId);
    },

    // The i18n key of what the quality option says in place of its pick list for a provider whose sound the
    // preference does not choose now (`OnlinePlaybackProvider.audioQualityNoticeKey`); undefined for the pick list.
    audioQualityNoticeKey(providerId: OmniProviderId): string | undefined {
        return getOnlineMusicProvider(providerId)?.playback?.audioQualityNoticeKey || undefined;
    },

    // The level `preference` means to a provider: the one the quality option lights, and the one
    // `getAudioSource` asks the provider for.
    resolveAudioQuality(providerId: OmniProviderId, preference: AudioQualityPreference): AudioQualityPreference {
        return audioQualityFor(providerId, preference);
    },

    async getAudioSource(song: SongResult, quality: AudioQualityPreference): Promise<OmniAudioSource | null> {
        const provider = playbackProviderForSong(song);
        const level = audioQualityFor(provider.id, quality);
        let source: OmniAudioSource | null;
        try {
            source = await runRequest(provider, 'audio', async () => await (provider.playback?.getAudioSource(song, level) ?? null));
        } catch (error) {
            // The provider gave no address. An extension may still give one, as it may where the provider answers null;
            // without one the very error goes on, for the caller to sort (failure/onlineFailureCase.ts).
            const fromHook = await applyOmniAudioHook(song, null);
            if (fromHook?.url) return fromHook;
            throw error;
        }
        // Written here rather than at either caller because this is the only moment a provider ever
        // states a track's ReplayGain, and both callers - the prefetch pass and playback itself -
        // may be the one that happens to see it. See getCachedSongReplayGain for what is lost
        // otherwise: the URL is never fetched again once the bytes are cached.
        if (source?.replayGain) void saveSongReplayGain(song, source.replayGain);
        // The level asked for, not `source.quality`: a provider may serve a lower one, and a reader
        // of the media cache asks with the level the preference resolves to. Noted before the hook
        // below, so a URL an extension swaps in stays of an unknown level, and is not known to be a
        // clip: the mark is the provider's word about its own URL.
        // (A provider that lists the levels it tells apart is the exception: where it names another
        // of them, the file is that level's own, and a copy of it is kept as of that level. Kept as
        // of the level asked for, it would play in that level's place for good.)
        const listed = provider.playback?.audioQualityLevels;
        if (source?.url) {
            noteAudioSourceLevel(source.url, {
                level: listed?.includes(source.quality) ? source.quality : level,
                preview: Boolean(source.preview),
                ...(source.preview && Number.isFinite(source.clipStartMs) && source.clipStartMs! > 0
                    ? { clipStartMs: source.clipStartMs } : {}),
            });
        }
        // Extension layers (Folium omni hooks) may swap the URL; the ReplayGain above stays the provider's.
        return applyOmniAudioHook(song, source);
    },

    // The level a URL handed out by `getAudioSource` was asked for at. Undefined for any other URL
    // (a local file, a Navidrome stream, a blob), and for one handed out too long ago to be remembered.
    levelOfAudioSource(url: string): AudioQualityPreference | undefined {
        return audioSourceLevels.get(audioSourceLevelKey(url))?.level;
    },

    // Whether a URL handed out by `getAudioSource` plays a preview clip of its song, as its provider
    // said. False for any other URL, as for one handed out too long ago to be remembered.
    isPreviewAudioSource(url: string): boolean {
        return audioSourceLevels.get(audioSourceLevelKey(url))?.preview === true;
    },

    // The i18n key of the notice for a preview clip of a provider's song (`OnlinePlaybackProvider.previewNoticeKey`).
    previewNoticeKey(providerId: OmniProviderId): string {
        return getOnlineMusicProvider(providerId)?.playback?.previewNoticeKey ?? 'status.songPreviewOnly';
    },

    // Cheap invalidation for playback's small per-URL cache: a provider may reuse a URL with
    // different metadata, and the bounded registry may evict a previously remembered URL.
    audioSourceMetadataVersion(): number {
        return audioSourceMetadataVersion;
    },

    // Where a URL handed out by `getAudioSource` starts inside its song, for a preview clip; 0 for a
    // whole song, any other URL, and one handed out too long ago to be remembered.
    previewClipStartMsOfAudioSource(url: string): number {
        return Math.max(0, audioSourceLevels.get(audioSourceLevelKey(url))?.clipStartMs ?? 0);
    },

    // Asked once per track, including for local and Navidrome songs, so an unsupported source is a
    // plain `false` rather than the throw `providerForSong` would raise. A song its provider
    // cannot vouch for (`canReport`) is false too.
    // A source that is not shown takes no report (plan §5.3: it counts as signed out), also of a song that was
    // playing when it was switched.
    canReportPlayback(song: SongResult): boolean {
        const provider = getOnlineMusicProviderForSong(song);
        if (!providerSupports(provider, 'playbackReports') || !provider?.playbackReports || !isSourceShown(provider.id)) return false;
        // An item of a kind its source does not want reported (plan §4.4).
        if (!itemTraits(song).reported) return false;
        return provider.playbackReports.canReport?.(song) ?? true;
    },

    async reportPlayback(song: SongResult, report: OmniPlaybackReport): Promise<void> {
        const provider = playbackProviderForSong(song);
        if (!provider.playbackReports) return unsupported(provider.id, 'playbackReports');
        await provider.playbackReports.reportPlayback(song, report);
    },

    // `extensionHooks: false` answers the lyrics as the provider gave them, chorus marked, before any
    // extension layer rewrites them: a reader that is itself such a layer would otherwise call itself.
    async getLyrics(song: SongResult, context?: { userId?: MediaId | null; extensionHooks?: boolean }): Promise<OmniLyricsResult> {
        const provider = providerForSong(song);
        if (!provider.lyrics) return unsupported(provider.id, 'lyrics');
        const { extensionHooks = true, ...providerContext } = context ?? {};
        // A source used only for matching is asked as nobody (plan §5.3): no account of it is handed over.
        const accounts: Partial<Record<OmniProviderId, OnlineProviderAccountState>> = useOnlineProviderAccountStore.getState().accounts;
        const providerUserId = isSourceShown(provider.id)
            ? accounts[provider.id]?.user?.id ?? providerContext.userId
            : null;
        const providerResult = await provider.lyrics.getLyrics(song, { ...providerContext, userId: providerUserId });
        const resolved = (await resolveProviderLyricsChorus(providerResult, {
            providerId: provider.id,
            songId: song.id,
        })).result;
        if (!extensionHooks) return resolved;
        // Extension layers (Folium omni hooks) may rewrite the lyrics after the provider answered.
        return applyOmniLyricsHook(song, resolved);
    },

    async getChorusRanges(song: SongResult): Promise<OmniChorusRange[]> {
        const provider = providerForSong(song);
        return provider.lyrics?.getChorusRanges?.(song.id) ?? [];
    },

    // Whether a provider's own word-level lyric is the timing to keep even with automatic
    // matching on (`OnlineLyricsProvider.prefersOwnWordByWord`).
    prefersOwnWordByWordLyrics(song: SongResult): boolean {
        return getOnlineMusicProviderForSong(song)?.lyrics?.prefersOwnWordByWord === true;
    },

    // Ask only the song's own provider for a paired title and artist alias.
    async getLyricSearchAlias(song: SongResult): Promise<import('../../types/onlineMusic').ProviderLyricSearchAlias | null> {
        return await getOnlineMusicProviderForSong(song)?.lyrics?.getSearchAlias?.(song) ?? null;
    },

    // Another name the song's artist may be listed under elsewhere, when its provider knows one.
    async getAlternateArtistName(song: SongResult): Promise<string | null> {
        return await getOnlineMusicProviderForSong(song)?.lyrics?.getAlternateArtistName?.(song) ?? null;
    },

    getSongAvailability(song: SongResult): OmniSongAvailability {
        return providerForSong(song).playback?.getAvailability?.(song) ?? { state: 'unknown' };
    },

    // A lookup that fails is described as a failed request for the song's audio is: the caller tells a
    // network that failed from a version that is not there.
    async getSongReplacement(song: SongResult): Promise<OmniSongReplacement | null> {
        const provider = providerForSong(song);
        return runRequest(provider, 'audio', async () => await (provider.playback?.getReplacement?.(song) ?? null));
    },

    async getCollectionTracks(collection: OmniCollection, page: PageInput): Promise<OmniPage<UnifiedSong>> {
        const provider = providerForCollection(collection);
        return runRequest(provider, 'collection', async () => {
            if (collection.type === 'album') {
                return await (provider.catalog?.getAlbumTracks?.(collection.id, page.limit, page.offset, collection) ?? emptyPage(page.offset));
            }
            if (collection.type === 'cloud') {
                return await (provider.catalog?.getCloudTracks?.(page.limit, page.offset, collection) ?? emptyPage(page.offset));
            }
            if (collection.type === 'listening_rank') {
                // An entry that names no span is not one this build made: there is nothing to read for it.
                if (!collection.listeningRank) return emptyPage(page.offset);
                return await (provider.catalog?.getListeningRankTracks?.(collection.listeningRank, page.limit, page.offset, collection) ?? emptyPage(page.offset));
            }
            if (collection.type === 'artist_songs') {
                // The artist page's "all songs": the id is the artist's. Read in small pages on whole
                // multiples of their size, so a provider that pages by number reads each stretch once.
                // Stops at ARTIST_SONGS_CAP songs: an artist of tens of thousands is read that far and no further.
                const getArtistSongs = provider.catalog?.getArtistSongs?.bind(provider.catalog);
                if (!getArtistSongs || page.offset >= ARTIST_SONGS_CAP) return emptyPage(page.offset);
                const read = await readAlignedPages((limit, offset) => getArtistSongs(collection.id, limit, offset), {
                    limit: Math.min(page.limit, ARTIST_SONGS_CAP - page.offset),
                    offset: page.offset,
                });
                return {
                    ...read,
                    ...(read.total !== undefined ? { total: Math.min(read.total, ARTIST_SONGS_CAP) } : {}),
                    hasMore: read.hasMore && read.nextOffset < ARTIST_SONGS_CAP,
                };
            }
            return await (provider.catalog?.getPlaylistTracks?.(collection.id, page.limit, page.offset, collection) ?? emptyPage(page.offset));
        });
    },

    async getAlbumDetail(collection: OmniCollection): Promise<OmniCollection | null> {
        return providerForCollection(collection).catalog?.getAlbumDetail?.(collection.id, collection) ?? null;
    },

    async getCollectionDetail(collection: OmniCollection): Promise<OmniCollection | null> {
        const catalog = providerForCollection(collection).catalog;
        if (collection.type === 'album') return catalog?.getAlbumDetail?.(collection.id, collection) ?? collection;
        if (collection.type === 'playlist') return catalog?.getPlaylistDetail?.(collection.id, collection) ?? collection;
        return collection;
    },

    async getArtistDetail(collection: OmniCollection): Promise<OmniCollection | null> {
        return providerForCollection(collection).catalog?.getArtistDetail?.(collection.id) ?? null;
    },

    async getArtistSongs(collection: OmniCollection, page: PageInput): Promise<OmniPage<UnifiedSong>> {
        return providerForCollection(collection).catalog?.getArtistSongs?.(collection.id, page.limit, page.offset) ?? emptyPage(page.offset);
    },

    async getArtistAlbums(collection: OmniCollection, page: PageInput): Promise<OmniPage<OmniCollection>> {
        return providerForCollection(collection).catalog?.getArtistAlbums?.(collection.id, page.limit, page.offset) ?? emptyPage(page.offset);
    },

    async getSubscriptionStatus(collection: OmniCollection): Promise<boolean> {
        if (isReadOnlyListType(collection.type)) return false;
        const type = collection.type === 'album' ? 'album' : 'playlist';
        return providerForCollection(collection).catalog?.getSubscriptionStatus?.(type, collection.id, collection) ?? false;
    },

    async subscribe(collection: OmniCollection, subscribed: boolean): Promise<void> {
        const mutations = providerForCollection(collection).mutations;
        if (!this.canSubscribeCollection(collection)) {
            return unsupported(collection.providerId, 'collection-subscription');
        }
        if (collection.type === 'album') {
            if (!mutations?.subscribeAlbum) return unsupported(collection.providerId, 'album-subscription');
            return mutations.subscribeAlbum(collection.id, subscribed);
        }
        if (!mutations?.subscribePlaylist) return unsupported(collection.providerId, 'playlist-subscription');
        return mutations.subscribePlaylist(collection, subscribed);
    },

    async updateCollectionTracks(collection: OmniCollection, operation: 'add' | 'del', tracks: SongResult[]): Promise<void> {
        const provider = providerForCollection(collection);
        const mutations = provider.mutations;
        if (
            isReadOnlyListType(collection.type)
            || !providerSupports(provider, 'mutations')
            || !providerSupports(provider, 'playlistTrackMutations')
            || !mutations?.updatePlaylistTracks
        ) {
            return unsupported(collection.providerId, 'playlist-track-mutations');
        }
        return mutations.updatePlaylistTracks(operation, collection, tracks);
    },

    // Makes a playlist on the song's provider and puts the song in it.
    async createPlaylistWithSong(song: SongResult, name: string): Promise<void> {
        return this.createPlaylistWithSongs([song], name);
    },

    // Makes a playlist on the songs' provider (the first song's: they are all of one) and puts them in it.
    async createPlaylistWithSongs(songs: SongResult[], name: string): Promise<void> {
        const [song] = songs;
        const source = song ? getPlaybackSourceRef(song) : null;
        const mutations = source?.kind === 'online' ? getOnlineMusicProvider(source.providerId)?.mutations : undefined;
        if (!song || source?.kind !== 'online' || !this.canCreatePlaylistForSong(song) || !mutations?.createPlaylist) {
            throw new OnlineProviderError('unsupported', 'Song provider does not make playlists', source?.kind === 'online' ? source.providerId : undefined);
        }
        const playlist = await mutations.createPlaylist(name);
        try {
            await this.addSongsToPlaylist(songs, playlist);
        } catch (error) {
            // The playlist exists: it must show in the picker, or a second try makes a second one.
            void this.refreshProviderPlaylists(playlist.providerId).catch(() => undefined);
            throw error;
        }
    },

    async addSongToPlaylist(song: SongResult, playlist: OmniCollection): Promise<void> {
        return this.addSongsToPlaylist([song], playlist);
    },

    // Several songs into one playlist. Every song must be of the playlist's provider: one that is not
    // refuses the whole call before anything is sent. Sent PLAYLIST_ADD_BATCH at a time, in order: some
    // platforms take at most 100 a request and some put the list in the query string. A batch that
    // fails stops the rest, and the ones before it stay added.
    async addSongsToPlaylist(songs: SongResult[], playlist: OmniCollection): Promise<void> {
        if (songs.length === 0) return;
        for (const song of songs) {
            const source = getPlaybackSourceRef(song);
            if (source.kind !== 'online') {
                throw new OnlineProviderError('unsupported', 'Only online songs can be added to online playlists');
            }
            if (playlist.providerId !== source.providerId || playlist.type !== 'playlist') {
                throw new OnlineProviderError('unsupported', 'Playlist does not belong to the song provider', source.providerId);
            }
            if (!this.canAddSongToPlaylist(song)) {
                throw new OnlineProviderError('unsupported', 'Song provider does not support playlist track mutations', source.providerId);
            }
        }
        const provider = providerForCollection(playlist);
        if (provider.mutations?.canAddToPlaylist && !provider.mutations.canAddToPlaylist(playlist)) {
            throw new OnlineProviderError('unsupported', 'Playlist does not accept track mutations', playlist.providerId);
        }
        let sent = 0;
        try {
            for (; sent < songs.length; sent += PLAYLIST_ADD_BATCH) {
                await this.updateCollectionTracks(playlist, 'add', songs.slice(sent, sent + PLAYLIST_ADD_BATCH));
            }
        } catch (error) {
            // The batches before this one are in the playlist: the account's list still has to hear of them.
            if (sent > 0) {
                console.warn('[Omni] Playlist add stopped part way', { providerId: playlist.providerId, added: sent, of: songs.length });
                void this.refreshProviderPlaylists(playlist.providerId).catch(() => undefined);
            }
            throw error;
        }
        try {
            await this.refreshProviderPlaylists(playlist.providerId);
            if (playlist.isLiked === true && providerSupports(provider, 'likes')) {
                const userId = useOnlineProviderAccountStore.getState().accounts[playlist.providerId]?.user?.id;
                if (userId !== undefined && userId !== null) {
                    // A full liked list may be large: success does not wait for it.
                    void readLikedSongIds(playlist.providerId, userId).catch(error => {
                        console.warn('[Omni] Failed to refresh liked songs after playlist mutation', { providerId: playlist.providerId }, error);
                    });
                }
            }
        } catch (error) {
            console.warn('[Omni] Failed to refresh provider playlists after mutation', { providerId: playlist.providerId }, error);
        }
    },

    // A press on a song's heart: the other state than the one shown, or `liked` where it is given.
    // The heart answers at once - until the request is settled, `isSongLiked` says what was asked
    // for - and the request goes out after, one at a time for a song (likePresses.ts). `settled`
    // tells how it ended and never rejects; after a failed request the heart shows what the
    // account holds again. Throws at once where the song's provider takes no likes.
    pressSongLike(song: SongResult, liked?: boolean): LikePress {
        const provider = providerForSong(song);
        if (!this.canLikeSong(song) || !provider.mutations?.likeSong) return unsupported(provider.id, 'likes');

        // canLikeSong 已经保证了这一点，这里只是把类型收窄；真走到就说明上面的判断被绕过了。
        const source = likeSourceOf(song);
        if (source.kind !== 'online') return unsupported(provider.id, 'likes');

        const press = likePressesOf(source.providerId).press(
            String(source.mediaId),
            liked ?? !this.isSongLiked(song),
            (sent, signal) => sendSongLike(provider, song, source, sent, signal),
        );
        if (!press.joined) {
            void press.settled.then(outcome => {
                if (outcome.ok) return;
                console.warn(`[Like] ${source.providerId}:${String(source.mediaId)} put back: it shows ${this.isSongLiked(song) ? 'liked' : 'not liked'} again, which is what the account holds`);
            });
        }
        return press;
    },

    // The same press, waited for: resolves once the provider holds `liked`. Rejects when a
    // request failed, and when a heart pressed again meanwhile left the provider with the other
    // state: the caller did not get what it asked for (the liked list's grid keeps the row then).
    async likeSong(song: SongResult, liked: boolean): Promise<void> {
        const outcome = await this.pressSongLike(song, liked).settled;
        if (!outcome.ok) throw outcome.error;
        if (outcome.liked !== liked) {
            throw new Error(`The song ended ${outcome.liked ? 'liked' : 'not liked'}: its heart was pressed again meanwhile`);
        }
    },

    // The start of a read of a collection's songs from its first page. For the signed-in account's
    // liked list it answers with a note of the moment, to be handed back with the songs when the
    // read is over (`endLikedListRead`); for any other collection, with null.
    beginLikedListRead(collection: OmniCollection): LikedListRead | null {
        if (collection.isLiked !== true) return null;
        const account = useOnlineProviderAccountStore.getState().accounts[collection.providerId];
        const userId = account?.user?.id;
        if (userId === undefined || userId === null || !providerSupports(getOnlineMusicProvider(collection.providerId), 'likes')) return null;
        // The account's own liked list stands in its library with the mark. A list that only
        // carries the mark (someone else's, say) is not taken for it.
        const isOwn = (account?.collections || []).some(own => (
            own.isLiked === true && own.type === collection.type && String(own.id) === String(collection.id)
        ));
        return isOwn ? beginLikedRead(collection.providerId, userId) : null;
    },

    // The end of a read of the liked list. `whole`: every page was read in one go, none failed,
    // and the provider said the list ends there. The songs read meet what the account holds by the
    // one rule (account/keptAfterRead.ts): read whole, a song that left the list elsewhere loses
    // its heart here; not read whole, the list only adds hearts, and the songs in play are checked
    // (account/likedChecks.ts). While a pressed song's request is unsettled, what was asked for is
    // shown anyway.
    endLikedListRead(read: LikedListRead, songs: SongResult[], whole: boolean): void {
        const ids: MediaId[] = [];
        for (const song of songs) {
            const source = likeSourceOf(song);
            if (source.kind === 'online' && source.providerId === read.providerId) ids.push(source.mediaId);
        }
        if (applyLikedIdsRead(read, { ids, whole }).changed) void persistProviderLikedSongIds(read.providerId);
    },

    // A moment at which the account shown may have been changed in the platform's own app
    // (src/hooks/useAccountReads.ts tells of them). At the home screen its playlists are read
    // again (accountRead.ts guards how often); whether the platform is asked for its liked songs
    // is decided in account/readMoments.ts. Answers how the read of the playlists ended, 'not
    // asked' where none was made. Never throws or rejects.
    accountMoment(moment: AccountMoment): Promise<AccountReadOutcome> {
        const providerId = activeProviderId();
        const playlists = moment === 'home-entered' ? accountReads.readAtHome(providerId) : Promise.resolve<AccountReadOutcome>('not asked');
        void accountMoments(moment, providerId);
        return playlists;
    },

    // The songs being played and queued, the one playing first (src/hooks/useAccountReads.ts
    // tells of them). Where a platform's liked list was not read to the end, their hearts are
    // asked of the platform (account/likedChecks.ts). Never throws or rejects.
    // A source that is not shown is not asked (its account is not read, plan §5.3).
    songsInPlay(songs: SongResult[]): void {
        const inPlay: SongInPlay[] = [];
        for (const song of songs) {
            const source = likeSourceOf(song);
            if (source.kind === 'online' && isSourceShown(source.providerId)) inPlay.push({ providerId: source.providerId, mediaId: source.mediaId });
        }
        likedChecks.songsInPlay(inPlay);
    },

    async dislikeSong(song: SongResult): Promise<{ replacement?: UnifiedSong; limitReached?: boolean; removed?: boolean }> {
        const provider = providerForSong(song);
        if (!this.canDislikeSong(song) || !provider.recommendations?.dislikeSong) {
            return unsupported(provider.id, 'recommendation-dislike');
        }
        return provider.recommendations.dislikeSong(song.id);
    },

    canResolveCatalogRef(song: UnifiedSong, _kind: ProviderCatalogEntityKind): boolean {
        const source = getPlaybackSourceRef(song);
        if (source.kind !== 'online') return false;
        const catalog = getOnlineMusicProvider(source.providerId)?.catalog;
        return Boolean(catalog?.resolveSongCatalogRefs || catalog?.canResolveSongCatalogRefs?.(song));
    },

    async resolveCatalogRefs(song: UnifiedSong): Promise<UnifiedSong> {
        const source = getPlaybackSourceRef(song);
        if (source.kind !== 'online') return song;
        return getOnlineMusicProvider(source.providerId)?.catalog?.resolveSongCatalogRefs?.(song) ?? song;
    },

    // The catalog refs a song's album and artists open as at its provider (catalogRefs.ts), each
    // with the name the song gives it, from one lookup. Only the kinds the provider has (its
    // `albums` / `artists` capabilities); none for a song that is not online. May ask the provider.
    async getSongCatalogRefs(song: UnifiedSong): Promise<ProviderSongCatalogRefs> {
        const source = getPlaybackSourceRef(song);
        if (source.kind !== 'online') return { album: null, artists: [] };
        const provider = getOnlineMusicProvider(source.providerId);
        return resolveSongCatalogRefSet(song, {
            album: providerSupports(provider, 'albums'),
            artists: providerSupports(provider, 'artists'),
        });
    },

    getSongPageUrl(song: SongResult): string | null {
        return providerForSong(song).getSongPageUrl?.(song) ?? null;
    },

    // ---- 平台后端的原始接口（OnlineRawRequestProvider）：调用平台专有能力的后备通道，只给 Folium 的
    // 实验接口 platform.raw 用。omni 已有对应能力的接口，调用方应改用 omni（分类表的 `omni` 一列）。

    // 这个平台能否直通：后端库的名字和版本，和宿主自己设置的参数名。不能直通回 null。
    getRawRequestInfo(providerId: OmniProviderId): { backend: { name: string; version: string }; reservedParams: readonly string[] } | null {
        const raw = getOnlineMusicProvider(providerId)?.raw;
        return raw ? { backend: { name: raw.backend.name, version: raw.backend.version }, reservedParams: raw.reservedParams } : null;
    },

    // 一个接口在平台分类表里的那一行；不能直通的平台、表外的接口回 null。
    describeRawEndpoint(providerId: OmniProviderId, endpoint: string): ProviderRawEndpoint | null {
        return getOnlineMusicProvider(providerId)?.raw?.describeEndpoint(endpoint) ?? null;
    },

    // 参数的取值有没有问题（平台的 checkParams，比如会拼进上游路径的参数只收数字）：有回一句说明，没有回 null。
    // 调用方在发请求之前问，把问题当作参数错误报给它的调用方；requestProviderRaw 自己也会再挡一次。
    checkRawParams(providerId: OmniProviderId, endpoint: string, params: Record<string, JsonValue>): string | null {
        return getOnlineMusicProvider(providerId)?.raw?.checkParams?.(endpoint, params) ?? null;
    },

    // 以当前登录的会话调用一个平台接口，回平台原始的 JSON，凭据字段（rawResponse.ts）已经剥掉。
    // 权限由调用方查；这里再挡一次表外和永远拒绝的接口、宿主自己设置的参数、取值不合平台格式的参数（unsupported）。
    // 分类表说接口要「当前用户」而调用方没给时，填上当前账号的用户 id；没有登录就是 auth-required。
    async requestProviderRaw(
        providerId: OmniProviderId,
        endpoint: string,
        params: Record<string, JsonValue>,
        signal: AbortSignal,
    ): Promise<JsonValue> {
        const raw = getOnlineMusicProvider(providerId)?.raw;
        if (!raw) return unsupported(providerId, 'raw-requests');
        const rule = raw.describeEndpoint(endpoint);
        if (!rule || rule.access === 'denied') {
            throw new OnlineProviderError('unsupported', `${endpoint} is not open to raw requests`, providerId);
        }
        const reserved = Object.keys(params).find(name => raw.reservedParams.includes(name));
        if (reserved !== undefined) {
            throw new OnlineProviderError('unsupported', `The parameter ${reserved} is set by the host`, providerId);
        }
        const problem = raw.checkParams?.(endpoint, params) ?? null;
        if (problem !== null) {
            throw new OnlineProviderError('unsupported', `Refused parameters for ${endpoint}: ${problem}`, providerId);
        }
        let sent = params;
        if (rule.selfParam && params[rule.selfParam] === undefined) {
            const userId = useOnlineProviderAccountStore.getState().accounts[providerId]?.user?.id;
            if (userId === undefined || userId === null) {
                throw new OnlineProviderError('auth-required', `${endpoint} is about the signed-in account, and nobody is signed in`, providerId);
            }
            sent = { ...params, [rule.selfParam]: userId };
        }
        return withoutCredentials(await raw.request(endpoint, sent, signal), raw.credentialFields);
    },
};

export type OmniService = typeof omni;
