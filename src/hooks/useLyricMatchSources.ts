import type { LyricProviderSource } from '../types';
import type { CrossSourceRoute } from '../services/onlineMusic/crossSource';
import { useCrossSourceParticipants } from './useCrossSourceParticipants';

// src/hooks/useLyricMatchSources.ts
// The lyric sources on offer now: the tabs of the match dialogs and the choices of the priority
// setting. Which ones take part is crossSource.ts's rule: a source whose platform is not there is
// left out, and one that needs an account comes and goes with that account's sign-in. With them,
// how each is answered: by its platform's source or by the anonymous fallback (marked 「匿名」).
export interface LyricMatchSources {
    sources: LyricProviderSource[];
    routes: Record<string, CrossSourceRoute>;
}

export const useLyricMatchSources = (): LyricMatchSources => {
    const { ready, routes } = useCrossSourceParticipants('lyrics');
    return { sources: ready, routes };
};
