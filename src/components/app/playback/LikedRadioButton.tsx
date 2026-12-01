import React from 'react';
import { HeartPulse } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useOnlineProviderAccountStore } from '@/stores/useOnlineProviderAccountStore';
import { usePlaybackStore } from '@/stores/usePlaybackStore';
import { omni } from '@/services/onlineMusic/omni';
import type { SongResult } from '@/types';
import { exitLikedRadio, startLikedRadio, useLikedRadio } from './likedRadio';

// Shortcut on the liked playlist, next to shuffle. The source owns the name of its radio.
function useLikedRadioButton(providerId: string) {
    const { t } = useTranslation();
    const current = useOnlineProviderAccountStore(state => state.activeProviderId);
    const signedIn = useOnlineProviderAccountStore(state => Object.hasOwn(state.accounts, current) && state.accounts[current].status === 'authenticated');
    const main = usePlaybackStore(state => state.activePlaybackContext === 'main');
    const held = useLikedRadio(state => state.session);
    const active = Boolean(held && held.phase !== 'returning');
    const sourceLabel = signedIn && main && providerId === current ? omni.getLikedRadioName(current) : null;
    const name = sourceLabel && t(sourceLabel.labelKey, sourceLabel.labelFallback);
    const label = name && (active ? t('likedRadio.exit', { name }) : name);
    return label ? { label, active } : null;
}

export type LikedRadioTarget = { providerId: string; play: (song: SongResult, queue: SongResult[]) => void | Promise<void> };

export function LikedRadioButton({ target, className, size = 16 }: { target: LikedRadioTarget; className: string; size?: number }) {
    const action = useLikedRadioButton(target.providerId);
    if (!action) return null;
    return (
        <button type="button" className={className} aria-label={action.label} title={action.label}
            aria-pressed={action.active} data-liked-radio-toggle=""
            onClick={() => { if (action.active) exitLikedRadio(); else void startLikedRadio(target.play, target.providerId); }}>
            <HeartPulse aria-hidden size={size} />
        </button>
    );
}
