import { audioBands, audioPower } from '@/stores/motionSignals';
import { registerFoliumRootAudioSource, type FoliumAudioSource } from '../../folium/audio';

// src/mods/runtime/audio/hostAudio.ts
// The main window's source of the root `folium.audio` (Folium 2.5): the same global analyser signals the
// visualizer and background mounts read, here for any mod. Values are the live ones; the export window
// never installs this source and reads silence.

const HOST_AUDIO: FoliumAudioSource = Object.freeze({ audioPower, audioBands });

let installed = false;

/** Installs the main window's `folium.audio` source (main window only; idempotent). */
export const installFoliumHostAudio = () => {
    if (installed) return;
    installed = true;
    registerFoliumRootAudioSource(() => HOST_AUDIO);
};
