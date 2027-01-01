import { afterEach, describe, expect, it } from 'vitest';
import { getVisualizerRegistryEntry } from '@/components/visualizer/registry';
import { getVisualizerBackgroundRegistryEntry } from '@/components/visualizer/backgrounds/registry';
import { backgroundsRegistry } from '@/mods/folium/registries/backgrounds';
import { visualizersRegistry } from '@/mods/folium/registries/visualizers';
import type { VisualizerBackgroundMode, VisualizerMode } from '@/types';

// test/unit/mod-system/foliumGestureDeclaration.test.ts
// A player-layer definition's gestures.touch reaches the host registry entry that decides whether the
// live style yields pointer hit-testing to a declared-touch background.

const MOD = 'gesture-declaration-mod';
const mount = () => undefined;

afterEach(() => {
    visualizersRegistry.unregisterAll(MOD);
    backgroundsRegistry.unregisterAll(MOD);
});

describe('Folium gestures.touch declaration', () => {
    it('is opt-in on the host visualizer and background entries', () => {
        visualizersRegistry.register(MOD, { id: 'owned-style', label: { en: 'Owned style' }, mount, gestures: { touch: true } });
        visualizersRegistry.register(MOD, { id: 'open-style', label: { en: 'Open style' }, mount });
        backgroundsRegistry.register(MOD, { id: 'owned-background', label: { en: 'Owned background' }, mount, gestures: { touch: true } });
        backgroundsRegistry.register(MOD, { id: 'open-background', label: { en: 'Open background' }, mount });

        expect(getVisualizerRegistryEntry(`mod:${MOD}:owned-style` as VisualizerMode).touchGestures).toBe(true);
        expect(getVisualizerRegistryEntry(`mod:${MOD}:open-style` as VisualizerMode).touchGestures).toBe(false);
        expect(getVisualizerBackgroundRegistryEntry(`mod:${MOD}:owned-background` as VisualizerBackgroundMode).touchGestures).toBe(true);
        expect(getVisualizerBackgroundRegistryEntry(`mod:${MOD}:open-background` as VisualizerBackgroundMode).touchGestures).toBe(false);
    });
});
