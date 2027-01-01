import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { LocalSong } from '../types';
import type { LocalLibraryAssignment, LocalLibraryEntity } from '../types/localLibrary';
import { ensureLocalLibraryInitialized } from '../services/localLibraryCatalogService';
import { getLocalLibraryAssignments, getLocalLibraryEntities } from '../services/localLibraryEntityRepository';
import { getLocalAlbumCoverLookup } from '../library/core/collection/cover/localAlbumCovers.service';
import { localCollectionCovers } from '../library/core/collection/cover/localCollectionCovers.service';

// src/hooks/useLocalLibraryCatalog.ts
// Refreshes the lightweight entity catalog whenever the owning local-song list changes. The catalog also carries the
// album covers lent to songs without one of their own (albumCoverOf, #1507): the lists built with it (search results,
// collection and artist pages, the playlist order editor, the player's display layer) show them. It pairs the songs
// the catalog was read for with that read, so a new song list does not hand out a new catalog before its read is in,
// and follows the custom album covers set on the album page.

export interface LocalLibraryCatalogSnapshot {
  entities: LocalLibraryEntity[];
  assignments: LocalLibraryAssignment[];
  ready: boolean;
  /** The catalog could not be read, and there is none from before: `ready` does not come by waiting. */
  failed: boolean;
  reload: () => Promise<void>;
  /** The cover a local album lends its songs without one (services/playbackAdapters LocalLibraryDisplayCatalog). */
  albumCoverOf?: (albumEntityId: string, size?: number) => string | undefined;
}

type CatalogRead = Omit<LocalLibraryCatalogSnapshot, 'reload' | 'albumCoverOf'> & { songs: readonly LocalSong[] };

const readCatalog = async () => {
  await ensureLocalLibraryInitialized();
  const [entities, assignments] = await Promise.all([
    getLocalLibraryEntities(),
    getLocalLibraryAssignments(),
  ]);
  return { entities, assignments };
};

export const useLocalLibraryCatalog = (localSongs: readonly LocalSong[]): LocalLibraryCatalogSnapshot => {
  const [catalog, setCatalog] = useState<CatalogRead>({
    entities: [],
    assignments: [],
    ready: false,
    failed: false,
    songs: [],
  });
  const latestSongsRef = useRef(localSongs);
  latestSongsRef.current = localSongs;
  const [albumCovers, setAlbumCovers] = useState(() => localCollectionCovers.getSnapshot());

  useEffect(() => {
    const follow = () => setAlbumCovers(localCollectionCovers.getSnapshot());
    const unsubscribe = localCollectionCovers.subscribe(follow);
    follow();
    return unsubscribe;
  }, []);

  const reload = useCallback(async () => {
    const songs = latestSongsRef.current;
    const read = await readCatalog();
    setCatalog({ ...read, ready: true, failed: false, songs });
  }, []);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const read = await readCatalog();
      if (!cancelled) setCatalog({ ...read, ready: true, failed: false, songs: localSongs });
    })().catch(error => {
      console.error('[LocalLibrary] Failed to load entity catalog', error);
      // A catalog read before stays the one in use.
      if (!cancelled) setCatalog(current => (current.ready ? current : { ...current, failed: true }));
    });
    return () => {
      cancelled = true;
    };
  }, [localSongs, reload]);

  return useMemo(() => {
    const { songs, ...read } = catalog;
    return {
      ...read,
      reload,
      albumCoverOf: read.ready && songs.length > 0 ? getLocalAlbumCoverLookup(songs, read, albumCovers) : undefined,
    };
  }, [albumCovers, catalog, reload]);
};
