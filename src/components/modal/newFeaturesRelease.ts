import { Feather, Images, MonitorPlay, PenLine, SlidersHorizontal, Smartphone, Snowflake } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';

// src/components/modal/newFeaturesRelease.ts

type NewFeatureCard = {
    id: string;
    icon: LucideIcon;
};

type NewFeaturesRelease = {
    i18nKey: string;
    /** 重大更新：介绍上方显示「<代号> Update · 重大更新」标签；代号不翻译，文案在 help.majorUpdateLabel。
     *  servicePack：同一重大更新的热修复版，标签改成「<代号> Update SP<n> · 重大更新」，文案在 help.servicePackLabel。 */
    majorUpdate?: { codename: string; servicePack?: number };
    features: NewFeatureCard[];
};

// Defines the current release's cards; their localized text lives under i18nKey in every locale.
export const NEW_FEATURES_RELEASE: NewFeaturesRelease = {
    i18nKey: 'releaseNotes.v0_8_5',
    majorUpdate: { codename: 'Neve' },
    features: [
        { id: 'fiaEditor', icon: SlidersHorizontal },
        { id: 'miro', icon: Feather },
        { id: 'handwriting', icon: PenLine },
        { id: 'snowRide', icon: Snowflake },
        { id: 'localCovers', icon: Images },
        { id: 'remotePlayback', icon: Smartphone },
        { id: 'windowsMedia', icon: MonitorPlay },
    ],
};
