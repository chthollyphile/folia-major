import React from 'react';
import { Cloud, Cpu } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { ThemeGenerationSource } from '../../../services/themePreferences';
import { OnboardingChoiceCards, type OnboardingChoiceArt } from './OnboardingChoiceCards';

// An upgrade leaves the current provider selected unless the listener explicitly picks Fusion.
export type ThemeSourceChoice = {
    value: ThemeGenerationSource;
    onChange: (value: ThemeGenerationSource) => void;
};

const LocalArt: OnboardingChoiceArt = ({ accentColor }) => <Cpu size={28} color={accentColor} />;
const ProviderArt: OnboardingChoiceArt = ({ accentColor }) => <Cloud size={28} color={accentColor} />;

export const ThemeSourceOnboardingOptions: React.FC<ThemeSourceChoice & {
    isDaylight: boolean;
    accentColor: string;
}> = props => {
    const { t } = useTranslation();
    return (
        <OnboardingChoiceCards<ThemeGenerationSource>
            {...props}
            dataAttribute="data-theme-source"
            gridClassName="grid-cols-2"
            cards={[
                {
                    value: 'fusion',
                    art: LocalArt,
                    title: t('themeSourceOnboarding.local'),
                    description: t('themeSourceOnboarding.localDesc'),
                },
                {
                    value: 'ai',
                    art: ProviderArt,
                    title: t('themeSourceOnboarding.keep'),
                    description: t('themeSourceOnboarding.keepDesc'),
                },
            ]}
        />
    );
};
