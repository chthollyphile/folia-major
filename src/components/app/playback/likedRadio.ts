import { create } from 'zustand';
import i18n from '@/i18n/config';
import { omni } from '@/services/onlineMusic/omni';
import { isSongUnavailable } from '@/services/onlineMusic/songAvailability';
import { noteWholeQueueWrite, wholeQueueWritesSoFar } from '@/services/wholeQueueWrites';
import { useOnlineProviderAccountStore } from '@/stores/useOnlineProviderAccountStore';
import { useAudioSettingsStore } from '@/stores/useAudioSettingsStore';
import { usePlaybackStore } from '@/stores/usePlaybackStore';
import { setStatusMessage } from '@/stores/useStatusMessageStore';
import type { SongResult, StageLoopMode } from '@/types';
import type { LikedRadioRequest } from '@/types/onlineMusic';
import { getPlaybackSourceRef, isSamePlaybackSong, samePlaybackKeySequence } from '@/utils/appPlaybackGuards';
import { freshFmSongs } from '@/utils/fmQueue';
import { dropPlaysInFlight, keepSongsOfProvidersStanding, providerDropsSoFar } from './currentSong';
import { forgetPlaybackCache, persistPlaybackCache } from './persistPlaybackCache';

// A source's liked-song radio borrows the ordinary queue. The bookmark belongs to this window and account.
type Bookmark = { queue: SongResult[]; song: SongResult | null; drops: number };
type Return = {
    phase: 'returning'; run: Run; queue: SongResult[]; song: SongResult; finishTrack: boolean;
    radioQueue: SongResult[]; request: LikedRadioRequest;
};
type Run = { providerId: string; userId: string; name: string; bookmark: Bookmark; writes: number; initialQueue: SongResult[] };
type Session =
    | { phase: 'loading'; run: Run }
    | { phase: 'starting' | 'playing'; run: Run; request: LikedRadioRequest; queue: SongResult[] }
    | Return;

export const useLikedRadio = create<{ session: Session | null }>(() => ({ session: null }));
const session = () => useLikedRadio.getState().session;
const setSession = (next: Session | null) => useLikedRadio.setState({ session: next });
export const radioPlaysSequentially = ({ session: held }: { session: Session | null }) =>
    held?.phase === 'playing' || (held?.phase === 'returning' && held.finishTrack);
const playback = usePlaybackStore.getState;
const notice = (key: string) => setStatusMessage({ type: 'error', text: i18n.t(`likedRadio.${key}`) });

function owner() {
    const { accounts, activeProviderId } = useOnlineProviderAccountStore.getState();
    const account = Object.hasOwn(accounts, activeProviderId) ? accounts[activeProviderId] : null;
    return account?.status === 'authenticated' && account.user
        ? { providerId: activeProviderId, userId: String(account.user.id), account } : null;
}

function likedRadioName(providerId: string): string | null {
    const label = omni.getLikedRadioName(providerId);
    return label ? i18n.t(label.labelKey, label.labelFallback) : null;
}

export function canStartLikedRadio(): boolean {
    const who = owner();
    const phase = session()?.phase;
    return Boolean(who && (!phase || phase === 'returning') && playback().activePlaybackContext === 'main' && likedRadioName(who.providerId));
}

// The loop on the audio element stays off until the departing recommendation finishes.
// Controls show the selected mode immediately, including in the remote window.
export function usePlaybackModeIndicator(effectiveLoopMode: StageLoopMode) {
    const held = useLikedRadio(state => state.session);
    const savedLoop = useAudioSettingsStore(state => state.loopMode);
    return {
        radioName: held && held.phase !== 'returning' ? held.run.name : null,
        loopMode: held?.phase === 'returning' ? savedLoop : effectiveLoopMode,
    };
}

export function cyclePlaybackMode(playSong: (song: SongResult, queue: SongResult[]) => void | Promise<void>) {
    const live = playback();
    if (live.activePlaybackContext !== 'main') return;
    const audio = useAudioSettingsStore.getState();
    const held = session();
    if (held && held.phase !== 'returning') {
        exitLikedRadio();
        audio.handleSetLoopMode('off');
    } else if (!live.isFmMode && audio.loopMode === 'one' && canStartLikedRadio()) {
        // The saved repeat preference is still the one to restore after an explicit Exit.
        // An empty or refused station must not trap the mode button on Repeat One.
        void startLikedRadio(playSong).then(started => {
            if (!started && !session() && playback().playQueue === live.playQueue
                && useAudioSettingsStore.getState().loopMode === 'one') {
                useAudioSettingsStore.getState().handleSetLoopMode('off');
            }
        });
    } else {
        audio.handleToggleLoopMode(live.isFmMode);
    }
}

/** A queue write, provider change, logout or Stage takeover retires the bookmark synchronously. */
export function watchLikedRadio() {
    const check = () => {
        const held = session();
        if (!held) return;
        const who = owner();
        const live = playback();
        const queueChangedBeforeStart = (held.phase === 'loading' || held.phase === 'starting')
            && live.playQueue !== held.run.initialQueue
            && !(held.phase === 'starting' && samePlaybackKeySequence(live.playQueue, held.queue));
        const resumed = held.phase === 'returning' && (!isSamePlaybackSong(live.currentSong, held.song)
            || !samePlaybackKeySequence(live.playQueue, held.queue));
        if (queueChangedBeforeStart || resumed || who?.providerId !== held.run.providerId || who.userId !== held.run.userId
            || (held.phase === 'playing' && !playback().playQueue.length)
            || held.run.writes !== wholeQueueWritesSoFar() || playback().activePlaybackContext !== 'main') {
            if (held.phase === 'starting') dropPlaysInFlight();
            setSession(null);
        }
    };
    const offAccount = useOnlineProviderAccountStore.subscribe(check);
    const offPlayback = usePlaybackStore.subscribe(check);
    return () => { offAccount(); offPlayback(); setSession(null); };
}

const usable = (songs: SongResult[], providerId: string) => songs.filter(song => {
    const source = getPlaybackSourceRef(song);
    return source.kind === 'online' && source.providerId === providerId && !isSongUnavailable(song);
});

export async function startLikedRadio(playSong: (song: SongResult, queue: SongResult[]) => void | Promise<void>, providerId?: string) {
    const who = owner();
    if (!who || (providerId && providerId !== who.providerId) || !canStartLikedRadio()) return false;
    const name = likedRadioName(who.providerId);
    if (!name) return false;
    const original = playback();
    const previous = session();
    // Cycling back before the audible track changes restores its station in place. A new
    // playSong call would replace the audio source and rewind it even if it picked the same song.
    if (previous?.phase === 'returning' && isSamePlaybackSong(previous.song, original.currentSong)
        && samePlaybackKeySequence(original.playQueue, previous.queue)
        && previous.radioQueue.some(song => isSamePlaybackSong(song, original.currentSong))) {
        dropPlaysInFlight();
        noteWholeQueueWrite();
        const queue = keepSongsOfProvidersStanding(previous.radioQueue, previous.run.bookmark.drops);
        const run = { ...previous.run, writes: wholeQueueWritesSoFar() };
        setSession({ phase: 'playing', run, request: previous.request, queue });
        original.replacePlayQueue(queue, false);
        saveQueue(original.currentSong, queue);
        return true;
    }
    const run: Run = {
        providerId: who.providerId, userId: who.userId, name,
        bookmark: previous?.run.bookmark ?? { queue: original.playQueue, song: original.currentSong, drops: providerDropsSoFar() },
        writes: wholeQueueWritesSoFar(), initialQueue: original.playQueue,
    };
    setSession({ phase: 'loading', run });
    const current = () => session()?.run === run;
    try {
        const isLiked = (item: { providerId: string; type: string; isLiked?: boolean }) =>
            item.providerId === who.providerId && item.type === 'playlist' && item.isLiked === true;
        let liked = who.account.collections.find(isLiked);
        let offset = 0;
        while (!liked) {
            const page = await omni.getUserPlaylists(who.userId, { limit: 100, offset });
            if (!current()) return false;
            liked = page.items.find(isLiked);
            if (!page.hasMore || page.nextOffset <= offset) break;
            offset = page.nextOffset;
        }
        if (!liked) { notice('emptyLikes'); return false; }
        const tracks = await omni.getCollectionTracks(liked, { limit: 100, offset: 0 });
        if (!current()) return false;
        const candidates = usable(tracks.items, who.providerId);
        if (!candidates.length) { notice('emptyLikes'); return false; }
        const seed = candidates.find(song => isSamePlaybackSong(song, original.currentSong))
            ?? candidates[Math.floor(Math.random() * candidates.length)];
        const id = getPlaybackSourceRef(seed).mediaId;
        const request = { playlistId: String(liked.id), seedId: id, startId: id };
        const batch = await omni.getLikedRadioSongs(who.providerId, request);
        if (!current()) return false;
        const fresh = freshFmSongs([seed], usable(batch, who.providerId));
        if (!fresh.length) { notice('emptyBatch'); return false; }
        const queue = [seed, ...fresh];
        setSession({ phase: 'starting', run, request, queue });
        await playSong(seed, queue);
        return current() && session()?.phase === 'playing';
    } catch (error) {
        console.warn('[LikedRadio] Could not start radio', error);
        if (current()) notice('failed');
        return false;
    } finally {
        if (current() && session()?.phase !== 'playing') setSession(previous);
    }
}

/** A play through this queue keeps the run. A different queue, including FM, takes ownership. */
export function prepareLikedRadioPlay(song: SongResult, queue: SongResult[], fm: boolean): SongResult[] {
    const held = session();
    if (!held) return queue;
    const live = playback().playQueue;
    if (!fm) {
        if (held.phase === 'starting' && queue === held.queue) return queue;
        const inQueue = (queue.length === 0 || samePlaybackKeySequence(queue, live)) && live.some(item => isSamePlaybackSong(item, song));
        if (held.phase === 'playing' && inQueue) return queue;
        if (held.phase === 'returning' && inQueue && samePlaybackKeySequence(live, held.queue)) {
            if (isSamePlaybackSong(held.song, song)) return queue;
            return keepSongsOfProvidersStanding(held.run.bookmark.queue, held.run.bookmark.drops);
        }
    }
    setSession(null);
    return queue;
}

export function landLikedRadio(queue: SongResult[]) {
    const held = session();
    if (held?.phase === 'starting' && held.queue === queue) {
        setSession({ ...held, phase: 'playing' });
    }
}

let refill: { run: Run; queue: SongResult[]; task: Promise<void> } | null = null;

/** Simultaneous Next and lookahead share one request, and neither can refill a newer queue. */
export function refillLikedRadio(): Promise<void> {
    const held = session();
    if (held?.phase !== 'playing') return Promise.resolve();
    const queue = playback().playQueue;
    const tail = queue.at(-1);
    if (!tail) return Promise.resolve();
    if (refill?.run === held.run && refill.queue === queue) return refill.task;
    const source = getPlaybackSourceRef(tail);
    const request = { ...held.request, seedId: source.kind === 'online' && source.providerId === held.run.providerId ? source.mediaId : held.request.seedId };
    const task = omni.getLikedRadioSongs(held.run.providerId, request).then(batch => {
        if (session() !== held || playback().playQueue !== queue) return;
        const fresh = freshFmSongs(queue, usable(batch, held.run.providerId));
        if (fresh.length) playback().setPlayQueue([...queue, ...fresh]);
        else notice('emptyBatch');
    }).catch((error: unknown) => {
        console.warn('[LikedRadio] Could not refill radio', error);
        if (session() === held) notice('failed');
    }).finally(() => { if (refill?.task === task) refill = null; });
    refill = { run: held.run, queue, task };
    return task;
}

function saveQueue(song: SongResult | null, queue: SongResult[]) {
    void (queue.length ? persistPlaybackCache(song, queue) : forgetPlaybackCache())
        .catch((error: unknown) => console.warn('[LikedRadio] Could not save restored queue', error));
}

export function exitLikedRadio() {
    const held = session();
    if (!held || held.phase === 'returning') return;
    setSession(null);
    if (held.phase === 'loading') return;
    dropPlaysInFlight();
    if (held.phase === 'starting') return;
    const { currentSong, playQueue: radioQueue } = playback();
    const bookmark = held.run.bookmark;
    const original = keepSongsOfProvidersStanding(bookmark.queue, bookmark.drops);
    noteWholeQueueWrite();
    let queue = original;
    const finishTrack = !original.length || !isSamePlaybackSong(currentSong, bookmark.song);
    if (currentSong && finishTrack) {
        queue = original.filter(song => !isSamePlaybackSong(song, currentSong));
        const cursor = queue.findIndex(song => isSamePlaybackSong(song, bookmark.song));
        queue.splice(Math.max(0, cursor), 0, currentSong);
    }
    if (currentSong) {
        setSession({ phase: 'returning', run: { ...held.run, writes: wholeQueueWritesSoFar() }, queue,
            song: currentSong, finishTrack, radioQueue, request: held.request });
    }
    playback().replacePlayQueue(queue, false);
    saveQueue(currentSong, queue);
}

export function finishEmptyRadioReturn() {
    const held = session();
    if (held?.phase !== 'returning' || keepSongsOfProvidersStanding(held.run.bookmark.queue, held.run.bookmark.drops).length || !samePlaybackKeySequence(playback().playQueue, held.queue)) return;
    setSession(null);
    playback().setPlayQueue([]);
    saveQueue(null, []);
}
