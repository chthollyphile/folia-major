import type { CrossSourceRoute } from '../../services/onlineMusic/crossSource';

// src/components/shared/anonymousSource.ts
// Whether a source on offer is answered by the anonymous lyric fallback rather than by its platform's source
// (crossSource.ts's routes): the settings' lyric source, the lyric match window's tabs and the local song
// metadata match dialog's platform buttons all mark such a source 「匿名」 (AnonymousSourceTag.tsx).

export const isLyricSourceAnonymous = (routes: Readonly<Record<string, CrossSourceRoute>>, sourceId: string): boolean => (
    routes[sourceId] === 'fallback'
);
