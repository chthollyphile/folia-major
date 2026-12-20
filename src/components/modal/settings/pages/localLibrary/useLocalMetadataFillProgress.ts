import { useEffect, useState, useSyncExternalStore } from 'react';
import {
    getLocalMetadataCoverProgress,
    getLocalMetadataFillProgress,
    getLocalMetadataFillRatePerMinute,
    subscribeLocalMetadataCoverProgress,
    subscribeLocalMetadataFillProgress,
    type LocalMetadataCoverDownloadProgress,
} from '../../../../../services/localMetadataFill';
import type { LocalMetadataFillProgress } from '../../../../../services/localMetadataFillQueue';

// src/components/modal/settings/pages/localLibrary/useLocalMetadataFillProgress.ts
// The background metadata fill's progress, its cover downloads and its speed for the 本地曲库 page; the subscriptions
// and the speed's timer end with the component.

/** How often the speed is read again while the fill runs: it slides with time, not only when a song finishes. */
const RATE_REFRESH_MS = 2_000;

export const useLocalMetadataFillProgress = (): LocalMetadataFillProgress => (
    useSyncExternalStore(subscribeLocalMetadataFillProgress, getLocalMetadataFillProgress)
);

export const useLocalMetadataCoverProgress = (): LocalMetadataCoverDownloadProgress => (
    useSyncExternalStore(subscribeLocalMetadataCoverProgress, getLocalMetadataCoverProgress)
);

/** Songs per minute lately while `active`, null while too early to say or idle. Read again as songs finish and every few seconds. */
export const useLocalMetadataFillRate = (active: boolean, completed: number): number | null => {
    const [rate, setRate] = useState<number | null>(null);
    useEffect(() => {
        if (!active) {
            setRate(null);
            return undefined;
        }
        setRate(getLocalMetadataFillRatePerMinute());
        const timer = setInterval(() => setRate(getLocalMetadataFillRatePerMinute()), RATE_REFRESH_MS);
        return () => clearInterval(timer);
    }, [active, completed]);
    return rate;
};
