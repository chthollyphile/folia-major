import { useEffect, useState } from 'react';

// src/components/external-sources/useRecommendedModName.ts
// The name the mod market's catalog gives an Awesome-Folia entry (the recommended mod of a source Folia no longer
// ships), for the card that offers it; null until the catalog is read, or when it does not list the entry (the card
// then shows the entry's id). The market store loads on demand, as the install does, and the catalog is read once if
// nothing read it yet.

export const useRecommendedModName = (awesome: string | null): string | null => {
    const [name, setName] = useState<string | null>(null);
    useEffect(() => {
        setName(null);
        if (!awesome) return undefined;
        let alive = true;
        let unsubscribe = () => {};
        void import('../../mods/market/useModMarketStore').then(({ useModMarketStore }) => {
            if (!alive) return;
            const read = () => useModMarketStore.getState().catalog?.awesome.find((entry) => entry.id === awesome)?.name ?? null;
            setName(read());
            unsubscribe = useModMarketStore.subscribe(() => setName(read()));
            const market = useModMarketStore.getState();
            if (!market.catalog && !market.loading) void market.load();
        }).catch((error: unknown) => {
            console.warn('[ExternalSources] reading the mod market catalog for the recommended mod failed', error);
        });
        return () => {
            alive = false;
            unsubscribe();
        };
    }, [awesome]);
    return name;
};
