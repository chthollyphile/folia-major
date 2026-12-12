import { useSyncExternalStore } from 'react';
import { getLocalMetadataFillProgress, subscribeLocalMetadataFillProgress } from '../../../../../services/localMetadataFill';
import type { LocalMetadataFillProgress } from '../../../../../services/localMetadataFillQueue';

// src/components/modal/settings/pages/localLibrary/useLocalMetadataFillProgress.ts
// The background metadata fill's progress for the 本地曲库 page; the subscription ends with the component.

export const useLocalMetadataFillProgress = (): LocalMetadataFillProgress => (
    useSyncExternalStore(subscribeLocalMetadataFillProgress, getLocalMetadataFillProgress)
);
