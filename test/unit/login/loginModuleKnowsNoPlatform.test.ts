// @builtin-sources
import { describe, expect, it } from 'vitest';
import { omni } from '@/services/onlineMusic/omni';
import { listOnlineMusicProviders } from '@/services/onlineMusic/providerRegistry';

// test/unit/login/loginModuleKnowsNoPlatform.test.ts
// One platform's rule stays with the platform. The sign-in window (src/components/login/) names
// no platform (Dedicatus D124): what belongs to one is declared in that platform's adapter and asked
// for through omni. These tests pin what each adapter declares and that a platform nobody declared
// anything for is still served.

describe('what each platform declares for the sign-in window', () => {
    it('its mark: one letter and one colour', () => {
        const marks = Object.fromEntries(listOnlineMusicProviders().map(provider => [provider.id, omni.getProviderMark(provider.id)]));
        expect(marks).toEqual({
            kugou: { letter: 'K', color: '#2563eb' },
            qq: { letter: 'Q', color: '#16a34a' },
            bodian: { letter: '波', color: '#0d9488' },
            fnmusic: { letter: '飞', color: '#0891b2' },
            ytm: { letter: 'Y', color: '#e11d48' },
            spotify: { letter: 'S', color: '#22c55e' },
            appleMusic: { letter: 'A', color: '#fa243c' },
            lxmusic: { letter: '洛', color: '#2f9e6e' },
        });
    });

    it('its title and note, as text keys', () => {
        // The second lines a platform declares for single cases are pinned in loginView.test.ts.
        // A source without a sign-in (the LX source: it has no account) declares no texts and is not in the list.
        const texts = Object.fromEntries(listOnlineMusicProviders().flatMap(provider => {
            const declared = omni.getLoginTexts(provider.id);
            return declared ? [[provider.id, { title: declared.title, note: declared.note }]] : [];
        }));
        expect(omni.getLoginTexts('lxmusic')).toBeNull();
        expect(texts).toEqual({
            kugou: { title: 'folium-mod/kugou:login.title', note: 'folium-mod/kugou:login.note' },
            qq: { title: 'folium-mod/qq:login.title', note: 'folium-mod/qq:login.note' },
            // Folium 2.0 S5: a source mod's texts are keys of its own locale files (folium-mod/<mod id>).
            bodian: { title: 'folium-mod/bodian:login.title', note: 'folium-mod/bodian:login.note' },
            fnmusic: { title: 'folium-mod/fnmusic:login.title', note: 'folium-mod/fnmusic:login.note' },
            // The test runs where no browser tells the system: the note is the one for Windows and Linux.
            ytm: { title: 'folium-mod/ytm:login.title', note: 'folium-mod/ytm:login.note' },
            spotify: { title: 'folium-mod/spotify:login.title', note: 'folium-mod/spotify:login.note' },
            appleMusic: { title: 'folium-mod/apple-music:login.title', note: 'folium-mod/apple-music:login.note' },
        });
    });

    it('answers null for a platform that declared nothing, and for one that is not there', () => {
        expect(omni.getProviderMark('a-mod-source')).toBeNull();
        expect(omni.getLoginTexts('a-mod-source')).toBeNull();
        expect(omni.getLoginLocalService('a-mod-source')).toBeNull();
    });
});
