// @builtin-sources
import { describe, expect, it } from 'vitest';
import { listOnlineMusicProviders } from '@/services/onlineMusic/providerRegistry';

// test/unit/onlineMusic/providerWatch.test.ts
// What a provider watches while the app is open (`watch`, started through omni.watchProviders): every source's provider
// has it, and passes on what the source tells through handle.notify. What a source tells (the NetEase source mod's
// local service, say) is that source's own, tested with it.

describe('what a provider watches while the app is open', () => {
    it('is, for every registered provider, only who listens for what the source tells (handle.notify)', () => {
        const providers = listOnlineMusicProviders();
        expect(providers.map(provider => provider.id)).toContain('qq');
        expect(providers.filter(provider => !provider.watch).map(provider => provider.id)).toEqual([]);
    });
});
