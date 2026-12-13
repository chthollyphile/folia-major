import React from 'react';
import { useTranslation } from 'react-i18next';
import type { CrossSourceRoute } from '../../services/onlineMusic/crossSource';
import { SettingsKitThemeContext, useSettingsKitTheme } from '../modal/settings/kit/kitTheme';
import { Tooltip } from '../modal/settings/kit/Tooltip';
import { isLyricSourceAnonymous } from './anonymousSource';

// src/components/shared/AnonymousSourceTag.tsx
// The 「匿名」 mark beside a source the anonymous lyric fallback answers for (anonymousSource.ts), with the tooltip
// saying what that means; nothing for a source its platform answers. The colours are the caller's, which knows
// its own surface; a caller outside the settings window (the match windows) gives its light or dark too, for the
// tooltip, which otherwise takes the kit theme around it.

type AnonymousSourceTagProps = {
    routes: Readonly<Record<string, CrossSourceRoute>>;
    sourceId: string;
    className: string;
    isDaylight?: boolean;
};

export const AnonymousSourceTag: React.FC<AnonymousSourceTagProps> = ({ routes, sourceId, className, isDaylight }) => {
    const { t } = useTranslation();
    const around = useSettingsKitTheme();
    if (!isLyricSourceAnonymous(routes, sourceId)) return null;
    const label = t('options.lyricSourceAnonymous');
    const tip = t('options.lyricSourceAnonymousTip');
    const tag = (
        <Tooltip text={tip}>
            <span
                tabIndex={0}
                aria-label={`${label}：${tip}`}
                data-anonymous-source={sourceId}
                className={`rounded px-1.5 text-[11px] leading-[18px] ${className}`}
            >
                {label}
            </span>
        </Tooltip>
    );
    if (isDaylight === undefined || isDaylight === around.isDaylight) return tag;
    return <SettingsKitThemeContext.Provider value={{ ...around, isDaylight }}>{tag}</SettingsKitThemeContext.Provider>;
};

export default AnonymousSourceTag;
