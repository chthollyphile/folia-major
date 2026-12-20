import {
    noteLyricSourceFallbackPolicyChanged,
    setLyricSourceFallbackPolicy,
    type LyricSourceFallbackAccess,
    type LyricSourceFallbackPolicy,
} from '../../utils/lyrics/lyricSources';
import { getSourceState, isSourcesOnboardingOwed, subscribeSourceStates } from '../onlineMusic/sourceStates';
import { isLyricFallbackSwitchOn, subscribeLyricFallbackSwitch } from './fallbackSwitch';
import { createLyricFallbackGate, LyricFallbackGateError, type LyricFallbackGate } from './gate';

// src/services/lyricFallback/policy.ts
// The anonymous lyric fallback's policy (lyricSources.ts LyricSourceFallbackPolicy), which the routing of crossSource.ts
// reads. A platform's fallback may be asked ('on') only while all of these hold, and is 'off' otherwise:
// - the master switch is on (fallbackSwitch.ts; on by default);
// - this build carries the platform (the build parameter FOLIA_LYRIC_FALLBACK_PLATFORMS, __LYRIC_FALLBACK_PLATFORMS__);
// - the start prompt's sources page is not owed (sourceStates.ts): it turns answered together with the states the
//   answer wrote, so that a platform just declined is never asked in between.
// While the gate's breaker has the platform paused it is 'paused'. Every call of a fallback goes through the gate
// (`reach`), and the above is checked again, with the platform not switched off (a disabled source has no fallback,
// crossSource.ts), both as the call is made and as the gate starts it: an access taken while it was on, or a background
// call queued then, asks nothing once it is off. The source's breaker (the gate's) answers `sourcePaused`.
//
// Installed in the main window only (bootstrap.tsx): the other windows have no source states of their own, and run no
// automatic match.

/** What the policy is made of; the installed one reads the app's own (installLyricFallbackPolicy). */
export interface LyricFallbackPolicyInputs {
    gate: LyricFallbackGate;
    /** The platforms this build carries. */
    buildPlatforms: readonly string[];
    switchOn: () => boolean;
    onboardingOwed: () => boolean;
    /** Whether the listener switched the platform off (its source state 'disabled'). */
    sourceDisabled: (id: string) => boolean;
}

/** The platforms this build carries (dev/build/lyricFallbackPlatforms.mjs); none where the build did not say (tests). */
export const lyricFallbackBuildPlatforms = (): readonly string[] => (
    typeof __LYRIC_FALLBACK_PLATFORMS__ === 'undefined' ? [] : __LYRIC_FALLBACK_PLATFORMS__
);

/**
 * Every platform the fallback knows, carried by this build or not (the settings list the ones it does not carry as such);
 * this build's own where the build did not say (tests).
 */
export const lyricFallbackKnownPlatforms = (): readonly string[] => (
    typeof __LYRIC_FALLBACK_KNOWN_PLATFORMS__ === 'undefined' ? lyricFallbackBuildPlatforms() : __LYRIC_FALLBACK_KNOWN_PLATFORMS__
);

const refuse = (id: string) => Promise.reject(new LyricFallbackGateError('off', `${id}: the fallback is off`));

export const createLyricFallbackPolicy = (inputs: LyricFallbackPolicyInputs): LyricSourceFallbackPolicy => {
    const allowed = (id: string) => inputs.buildPlatforms.includes(id) && inputs.switchOn() && !inputs.onboardingOwed();
    const callable = (id: string) => allowed(id) && !inputs.sourceDisabled(id);
    // `access` with each call checked first: put in front of the gate (when a call is made) and behind it (when it starts).
    const checked = (id: string, access: LyricSourceFallbackAccess): LyricSourceFallbackAccess => ({
        ...access,
        search: (query, limit) => (callable(id) ? access.search(query, limit) : refuse(id)),
        fetch: (song, lent) => (callable(id) ? access.fetch(song, lent) : refuse(id)),
        getChorusRanges: songId => (callable(id) ? access.getChorusRanges(songId) : refuse(id)),
        getSongDetail: songId => (callable(id) ? access.getSongDetail(songId) : refuse(id)),
    });
    return {
        availability: (id) => {
            if (!allowed(id)) return 'off';
            return inputs.gate.paused(id) ? 'paused' : 'on';
        },
        sourcePaused: id => inputs.gate.sourcePaused(id),
        reach: (id, access, priority) => checked(id, inputs.gate.reach(id, checked(id, access), priority)),
        noteSourceOutcome: (id, outcome) => inputs.gate.noteSourceOutcome(id, outcome),
    };
};

let installed: { gate: LyricFallbackGate; uninstall: () => void } | null = null;

/** The gate of the installed policy (for its state on the settings page); null before it is installed. */
export const getLyricFallbackGate = (): LyricFallbackGate | null => installed?.gate ?? null;

/** Puts the fallback's policy in force (once); returns the function that takes it out again. */
export const installLyricFallbackPolicy = (): (() => void) => {
    if (installed) return installed.uninstall;
    const gate = createLyricFallbackGate({
        clock: {
            now: () => Date.now(),
            schedule: (callback, ms) => {
                const timer = setTimeout(callback, ms);
                return () => clearTimeout(timer);
            },
        },
    });
    const policy = createLyricFallbackPolicy({
        gate,
        buildPlatforms: lyricFallbackBuildPlatforms(),
        switchOn: isLyricFallbackSwitchOn,
        onboardingOwed: isSourcesOnboardingOwed,
        sourceDisabled: id => getSourceState(id) === 'disabled',
    });
    // The sources lists follow what the policy answers: a breaker, the switch, the start prompt's answer.
    let owedAsHeard = isSourcesOnboardingOwed();
    const stops = [
        setLyricSourceFallbackPolicy(policy),
        gate.subscribe(noteLyricSourceFallbackPolicyChanged),
        subscribeLyricFallbackSwitch(noteLyricSourceFallbackPolicyChanged),
        subscribeSourceStates(() => {
            const owed = isSourcesOnboardingOwed();
            if (owed === owedAsHeard) return;
            owedAsHeard = owed;
            noteLyricSourceFallbackPolicyChanged();
        }),
    ];
    const uninstall = () => {
        if (installed?.uninstall !== uninstall) return;
        installed = null;
        stops.forEach(stop => stop());
    };
    installed = { gate, uninstall };
    console.info(`[LyricFallback] policy installed; this build carries ${lyricFallbackBuildPlatforms().join(', ') || 'no platform'}`);
    return uninstall;
};
