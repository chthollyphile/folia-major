// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Stores read localStorage at import time; see foliumVisualizerBackground.test.ts.
const storage = vi.hoisted(() => {
    const items = new Map<string, string>();
    Object.defineProperty(globalThis, 'localStorage', {
        configurable: true,
        value: {
            getItem: (key: string) => items.get(key) ?? null,
            setItem: (key: string, value: string) => { items.set(key, String(value)); },
            removeItem: (key: string) => { items.delete(key); },
            clear: () => items.clear(),
            key: (index: number) => Array.from(items.keys())[index] ?? null,
            get length() { return items.size; },
        },
    });
    return items;
});

import type { ModRuntimeInfo } from '@/mods/types';
import type { FoliumVisualizerChangeOrigin, FoliumVisualizerService } from '@/mods/folium/contract';
import { createFoliumClientApi } from '@/mods/folium/api';
import { addFoliumEventHandler, removeFoliumEventHandlers } from '@/mods/folium/events';
import { resetFoliumVisualizerWriteLimitsForTest } from '@/mods/folium/visualizer/service';
import { installFoliumHostVisualizer } from '@/mods/runtime/visualizer/hostVisualizer';
import { useSceneSettingsStore } from '@/components/scenes/settings/useSceneSettingsStore';
import { clientApiOptions } from './clientApiOptions';

// test/unit/mod-system/foliumVisualizerScene.test.ts
// Folium 2.5 on `folium.visualizer`: the scene list, the read, the write over the real scene settings store,
// its own permission and allowance, and the coalesced sceneChanged event with its origin.

installFoliumHostVisualizer();

const initialSceneState = useSceneSettingsStore.getState();
const flush = () => new Promise<void>((resolve) => { queueMicrotask(resolve); });

const modInfo = (id: string, overrides: Partial<ModRuntimeInfo> = {}): ModRuntimeInfo => ({
    id, name: `Mod ${id}`, version: '1.0.0', author: null, description: null, permissions: ['visualizer.scene'],
    status: 'loaded', error: null, enabled: true, trustStale: false, signature: { status: 'unsigned', reason: null, keyId: null, keyLabel: null, signedAt: null }, devSource: false, experimental: [], embedOrigins: [],
    folia: null, hasMain: false, clientUrl: null,
    ...overrides,
});

const visualizerOf = (mod: ModRuntimeInfo, options = clientApiOptions('main')): FoliumVisualizerService => (
    createFoliumClientApi(mod, options).visualizer
);
const sceneMod = () => visualizerOf(modInfo('scene-mod'));
const reader = () => visualizerOf(modInfo('reader', { permissions: [] }));

beforeEach(async () => {
    vi.spyOn(console, 'info').mockImplementation(() => {});
    storage.clear();
    useSceneSettingsStore.setState(initialSceneState, true);
    await flush();
});

afterEach(() => {
    removeFoliumEventHandlers('listener-mod');
    resetFoliumVisualizerWriteLimitsForTest();
    vi.useRealTimers();
    vi.restoreAllMocks();
});

describe('listScenes / getScene', () => {
    it('lists the selectable scenes in picker order, frozen, and reads the picked scene without a permission', () => {
        const scenes = reader().listScenes();
        expect(scenes.map((scene) => scene.id)).toContain('cinema');
        const cinema = scenes.find((scene) => scene.id === 'cinema');
        expect(cinema?.label.length).toBeGreaterThan(0);
        expect(cinema?.available).toBe(true);
        expect(Object.isFrozen(scenes) && Object.isFrozen(cinema)).toBe(true);
        expect(reader().getScene()).toBeNull();
        useSceneSettingsStore.getState().setSceneId('cinema');
        expect(reader().getScene()).toBe('cinema');
    });
});

describe('setScene', () => {
    it('switches the scene as the scene row does, saves it, and turns the scene off with null', () => {
        vi.useFakeTimers();
        const result = sceneMod().setScene('cinema');
        expect(result).toEqual({ ok: true, scene: 'cinema' });
        expect(Object.isFrozen(result)).toBe(true);
        expect(useSceneSettingsStore.getState().sceneId).toBe('cinema');
        expect(storage.get('scene_id')).toBe('cinema');
        vi.setSystemTime(Date.now() + 1000);
        expect(sceneMod().setScene(null)).toEqual({ ok: true, scene: null });
        expect(useSceneSettingsStore.getState().sceneId).toBeNull();
        expect(storage.get('scene_id')).toBeUndefined();
    });

    it('checks the permission, then the id; an unknown scene throws and writes nothing', () => {
        expect(() => reader().setScene('cinema')).toThrow('permission-denied:visualizer.scene');
        expect(() => reader().setScene(null)).toThrow('permission-denied:visualizer.scene');
        expect(() => sceneMod().setScene('mod:gone:cinema')).toThrow(TypeError);
        expect(() => sceneMod().setScene(123 as unknown as string)).toThrow('invalid-arguments');
        expect(useSceneSettingsStore.getState().sceneId).toBeNull();
    });

    it('accepts a write that changes nothing without counting it, and limits the others on an allowance of its own', () => {
        vi.useFakeTimers();
        const mod = sceneMod();
        expect(mod.setScene(null)).toEqual({ ok: true, scene: null });
        expect(mod.setScene('cinema').ok).toBe(true);
        vi.setSystemTime(Date.now() + 100);
        expect(mod.setScene(null)).toEqual({ ok: false, reason: 'rate-limited' });
        expect(mod.setScene('cinema')).toEqual({ ok: true, scene: 'cinema' });
        expect(visualizerOf(modInfo('other-scene-mod')).setScene(null).ok).toBe(true);
    });

    it('answers stopped once the activation was torn down, and throws in the export window', () => {
        const stopped = visualizerOf(modInfo('scene-mod'), clientApiOptions('main', { stopped: () => true }));
        expect(stopped.setScene('cinema')).toEqual({ ok: false, reason: 'stopped' });
        const exported = visualizerOf(modInfo('scene-mod'), clientApiOptions('export'));
        expect(() => exported.listScenes()).toThrow('visualizer-unavailable-in-export-context');
        expect(() => exported.getScene()).toThrow('visualizer-unavailable-in-export-context');
        expect(() => exported.setScene('cinema')).toThrow('visualizer-unavailable-in-export-context');
        expect(useSceneSettingsStore.getState().sceneId).toBeNull();
    });
});

describe('visualizer.sceneChanged', () => {
    const seen: Array<{ scene: string | null; origin: FoliumVisualizerChangeOrigin }> = [];
    beforeEach(() => {
        seen.length = 0;
        addFoliumEventHandler('listener-mod', 'visualizer.sceneChanged', (event) => { seen.push(event); });
    });

    it('fires once a task, as the mod that wrote and as the user', async () => {
        sceneMod().setScene('cinema');
        await flush();
        expect(seen).toEqual([{ scene: 'cinema', origin: { kind: 'mod', modId: 'scene-mod' } }]);

        useSceneSettingsStore.getState().setSceneId(null);
        await flush();
        expect(seen.slice(1)).toEqual([{ scene: null, origin: { kind: 'user', modId: null } }]);
    });

    it('fires none for changes that end where they began', async () => {
        useSceneSettingsStore.getState().setSceneId('cinema');
        useSceneSettingsStore.getState().setSceneId(null);
        await flush();
        expect(seen).toEqual([]);
    });
});
