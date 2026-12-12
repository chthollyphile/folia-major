import type { TFunction } from 'i18next';

// src/components/external-sources/externalSourceName.ts
// What a source Folia no longer ships is called in the notice and on the start prompt. No mod of it may be installed
// (nothing registers its name), so the name is the host's own text: `externalSources.sourceNames.<source id>` in each
// locale file, or the id when a row has none there.

export const externalSourceName = (t: TFunction, sourceId: string): string => (
    t(`externalSources.sourceNames.${sourceId}`, { defaultValue: sourceId })
);
