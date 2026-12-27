// src/utils/projectContributors.ts
// The contributor list is read from CONTRIBUTORS.md by Vite and injected as a compile-time define.

export type ProjectContributor = {
    name: string;
    login: string | null;
    url: string | null;
    avatar: string | null;
    localAvatar?: string | null;
};

export const getProjectContributors = (): readonly ProjectContributor[] => (
    typeof __CONTRIBUTORS__ === 'undefined' ? [] : __CONTRIBUTORS__
);
