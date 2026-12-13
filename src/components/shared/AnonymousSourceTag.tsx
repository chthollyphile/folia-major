import React from 'react';
import { useTranslation } from 'react-i18next';
import type { CrossSourceRoute } from '../../services/onlineMusic/crossSource';
import { Tooltip } from '../modal/settings/kit/Tooltip';
import { isLyricSourceAnonymous } from './anonymousSource';

// src/components/shared/AnonymousSourceTag.tsx
// The 「匿名」 mark beside a source the anonymous lyric fallback answers for (anonymousSource.ts), with the tooltip
// saying what that means; nothing for a source its platform answers. The colours are the caller's, which knows
// its own surface.

type AnonymousSourceTagProps = {
    routes: Readonly<Record<string, CrossSourceRoute>>;
    sourceId: string;
    className: string;
};

export const AnonymousSourceTag: React.FC<AnonymousSourceTagProps> = ({ routes, sourceId, className }) => {
    const { t } = useTranslation();
    if (!isLyricSourceAnonymous(routes, sourceId)) return null;
    return (
        <Tooltip text={t('options.lyricSourceAnonymousTip')}>
            <span tabIndex={0} data-anonymous-source={sourceId} className={`rounded px-1.5 text-[11px] leading-[18px] ${className}`}>
                {t('options.lyricSourceAnonymous')}
            </span>
        </Tooltip>
    );
};

export default AnonymousSourceTag;
