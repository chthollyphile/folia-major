import type { MotionValue } from 'framer-motion';
import * as live from '../../../services/beatFx/beatFxLive';
import {
    beatEffectPartId, isBeatEffectLive, resolveBeatEffectPartStrength, resolveBeatEffectSetting,
} from '../../../services/beatFx/beatEffects';
import {
    BEAT_FX_BEAT_DECAY_MS, BEAT_FX_DOWNBEAT_DECAY_MS, findNextBeatFxEvent, resolveBeatFxAccentGain, type BeatFxEvent,
} from '../../../services/beatFx/clock';
import { beatImpact, downbeatImpact } from '../../../stores/motionSignals';
import { useVisualizerSettingsStore } from '../../../stores/useVisualizerSettingsStore';
import { VISUALIZER_REGISTRY } from '../registry';
import { VISUALIZER_BACKGROUND_REGISTRY } from '../backgrounds/registry';
import { getPreviewAnalysis, type PreviewAnalysis } from './previewAnalysis';

// A sample and a playing track can share a screen. Only clocks explicitly bound to a sample read its analysis.
type Preview = Pick<PreviewAnalysis, 'drums' | 'vocals'> & { duration: number };
export type BeatFxReader = Pick<typeof live, Extract<keyof typeof live, `get${string}` | `is${string}`>> & {
    readonly beatImpact: number;
    readonly downbeatImpact: number;
    readonly preview: Preview | null;
};

const playback: BeatFxReader = {
    getBeatEffectStrength: live.getBeatEffectStrength,
    isBeatEffectPlaying: live.isBeatEffectPlaying,
    getBeatFxIntensities: live.getBeatFxIntensities,
    getBeatFxFiredCounts: live.getBeatFxFiredCounts,
    isBeatFxReady: live.isBeatFxReady,
    isBeatFxHearing: live.isBeatFxHearing,
    getBeatFxHeard: live.getBeatFxHeard,
    getBeatFxLastHeard: live.getBeatFxLastHeard,
    getBeatFxLastBeat: live.getBeatFxLastBeat,
    getBeatFxLastDownbeat: live.getBeatFxLastDownbeat,
    getBeatFxEvents: live.getBeatFxEvents,
    getBeatFxBeatPeriod: live.getBeatFxBeatPeriod,
    getBeatFxTrackScale: live.getBeatFxTrackScale,
    getBeatFxRotationSign: live.getBeatFxRotationSign,
    get beatImpact() { return beatImpact.get(); },
    get downbeatImpact() { return downbeatImpact.get(); },
    preview: null,
};

// Several thumbnails can show different modes. Resolve all offered effects once per settings change.
let previousSettings: ReturnType<typeof useVisualizerSettingsStore.getState>['smartBeat'] | undefined;
const strengths = new Map<string, number>();
const previewStrengths = () => {
    const settings = useVisualizerSettingsStore.getState().smartBeat;
    if (previousSettings !== settings) {
        strengths.clear();
        for (const entry of [...VISUALIZER_REGISTRY, ...VISUALIZER_BACKGROUND_REGISTRY]) {
            for (const effect of entry.beatEffects ?? []) {
                if (!isBeatEffectLive(settings, effect)) continue;
                const setting = resolveBeatEffectSetting(settings, effect.id);
                strengths.set(effect.id, setting.strength);
                for (const part of effect.parts ?? []) {
                    strengths.set(beatEffectPartId(effect.id, part.key), resolveBeatEffectPartStrength(setting, part.key));
                }
            }
        }
        previousSettings = settings;
    }
    return strengths;
};

const strength = (id: string) => previewStrengths().get(id) ?? 0;
const playing = (id: string) => previewStrengths().has(id);
const empty: readonly BeatFxEvent[] = [];

const envelope = (event: BeatFxEvent | null, time: number, decay: number) => {
    if (!event) return 0;
    const value = resolveBeatFxAccentGain(event, 1) * Math.exp(-(time - event.t) * 1000 / decay * 2.3);
    return value < 1e-4 ? 0 : value;
};

// Derive the entire frame from song time so a held thumbnail, a seek and a loop need no transport state.
const createReader = (currentTime: MotionValue<number>, duration: number, id: string): BeatFxReader => {
    const { events, drums, vocals } = getPreviewAnalysis(duration);
    const key = `preview:${duration}`;
    const period = live.resolveBeatFxBeatPeriod(events);
    const downbeats = events.filter(event => event.kind === 'downbeat');
    const beats = events.filter(event => event.kind === 'beat');
    const ready = () => playing(id);
    const time = () => currentTime.get();
    const count = (list: BeatFxEvent[]) => ready() ? findNextBeatFxEvent(list, time()) : 0;
    const last = (list: BeatFxEvent[]) => list[count(list) - 1] ?? null;
    const counts = { beats: 0, downbeats: 0 };
    const intensities = { beat: 0, downbeat: 0 };
    return {
        preview: { duration, drums, vocals },
        getBeatEffectStrength: strength,
        isBeatEffectPlaying: playing,
        isBeatFxReady: ready,
        isBeatFxHearing: () => true,
        getBeatFxHeard: () => ({ key, time: time() }),
        getBeatFxLastHeard: track => track === key ? time() : 0,
        getBeatFxEvents: () => ready() ? events : empty,
        getBeatFxLastBeat: () => last(beats),
        getBeatFxLastDownbeat: () => last(downbeats),
        getBeatFxTrackScale: () => 1,
        getBeatFxBeatPeriod: () => period,
        getBeatFxRotationSign: () => count(events) % 2 ? -1 : 1,
        getBeatFxFiredCounts: () => {
            counts.beats = count(events);
            counts.downbeats = count(downbeats);
            return counts;
        },
        getBeatFxIntensities: () => {
            intensities.beat = intensities.downbeat = strength(id);
            return intensities;
        },
        get beatImpact() { return strength(id) * envelope(last(events), time(), BEAT_FX_BEAT_DECAY_MS); },
        get downbeatImpact() { return strength(id) * envelope(last(downbeats), time(), BEAT_FX_DOWNBEAT_DECAY_MS); },
    };
};

const samples = new WeakMap<MotionValue<number>, { duration: number; readers: Map<string, BeatFxReader> }>();

export const bindPreviewBeatFx = (currentTime: MotionValue<number>, duration: number) => {
    if (samples.get(currentTime)?.duration === duration) return;
    samples.set(currentTime, { duration, readers: new Map() });
};

export const beatFxFor = (currentTime: MotionValue<number> | undefined, effectId: string): BeatFxReader => {
    if (!currentTime) return playback;
    const sample = samples.get(currentTime);
    if (!sample) return playback;
    let reader = sample.readers.get(effectId);
    if (!reader) {
        reader = createReader(currentTime, sample.duration, effectId);
        sample.readers.set(effectId, reader);
    }
    return reader;
};
