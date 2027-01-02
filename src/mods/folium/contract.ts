// src/mods/folium/contract.ts
// The public Folium contract: every type a mod can observe lives here and
// nowhere else. Host-internal types (Line, Theme, SongResult, store shapes)
// never appear in this file; the host projects them into these DTOs.
//
// Stability rule (mods/README.md): inside a folium major what a mod can use only
// grows. Folium 2.0 (plan §9) keeps both tracks: a `folium: 1` mod gets the
// interface as it was in 1.10 (folium.host.folium reads 1.10, the old names and
// internals of deprecated/ still work, nothing of Folium 2 is added to it); a
// `folium: 2` mod gets this file as it is now, with the sources of
// sources/contract.ts. This file holds the names that stay, and one shape that
// goes: FoliumLegacyLyricsResult, which getLyrics may still answer.
//
// Its one import is of types from sources/contract.ts, which the generated type
// file holds itself, so the generators drop that line; it may import nothing else.

import type { FoliumI18nService, FoliumSourcesService } from './sources/contract';

/** The Folium version this host implements; mods read it at runtime as `folium.host.folium`. */
export const FOLIUM_VERSION = Object.freeze({ major: 2, minor: 6 });

/** `modid:name`, like a Forge ResourceLocation. The mod id part is added by the host. */
export type FoliumId = string;

/** Localized text keyed by locale (`zh-CN`, `zh-TW`, `en`, `in`); the host falls back to `en`, then to any entry. */
export type FoliumLabel = Record<string, string | undefined>;

/** Undoes a registration, subscription or mount. Safe to call more than once. */
export type FoliumDisposer = () => void;

// ---------------------------------------------------------------- DTOs
//
// FoliumLine / FoliumTheme mirror the host's Line / Theme field for field:
// same names, same meanings, so code moves between a builtin visualizer and a
// mod without translation. They are still frozen projections (dto.ts), never
// the host objects themselves. The only Folium addition is FoliumTheme.isDaylight,
// which builtin modes receive as a separate prop.

/** Ruby (furigana) over part of a syllable. Times in seconds on the lyric clock. */
export interface FoliumLyricRuby {
    /** The ruby text. */
    text: string;
    /** Start, seconds. */
    startTime: number;
    /** End, seconds. */
    endTime: number;
}

/** One timed syllable of a word. Times in seconds on the lyric clock. */
export interface FoliumLyricSyllable {
    /** The syllable text. */
    text: string;
    /** Start, seconds. */
    startTime: number;
    /** End, seconds. */
    endTime: number;
    /** A space follows this syllable. */
    endsWithSpace?: boolean;
    /** Ruby over this syllable. */
    ruby?: FoliumLyricRuby[];
    /** Marked explicit by the lyric source. */
    obscene?: boolean;
    /** Beats of silence after the syllable, from the lyric source. */
    emptyBeat?: number;
}

/** Another rendering of a line or vocal: a translation, a romanization, or another role from the lyric source. */
export interface FoliumLyricAlternateText {
    /** 'translation', 'romanization' or another role from the lyric source. */
    role: string;
    /** BCP 47 language tag, when the source gives one. */
    language?: string;
    /** The full text. */
    text: string;
    /** Timed syllables, when the source has them. */
    syllables?: FoliumLyricSyllable[];
}

/** One timed word of a line. Times in seconds on the lyric clock. */
export interface FoliumWord {
    /** The word text, including a trailing space when there is one. */
    text: string;
    /** Start, seconds. */
    startTime: number;
    /** End, seconds. */
    endTime: number;
    /** Timed syllables, when the source has them. */
    syllables?: FoliumLyricSyllable[];
}

/** A background vocal (harmony) attached to a line, timed and structured like a line. */
export interface FoliumBackgroundVocal {
    /** The full text. */
    text: string;
    /** Start, seconds. */
    startTime: number;
    /** End, seconds. */
    endTime: number;
    /** Timed words. */
    words: FoliumWord[];
    /** The singer, when the source names one. */
    agentId?: string;
    /** Translation text. */
    translation?: string;
    /** Romanization text. */
    romanization?: string;
    /** All alternate texts from the source. */
    alternateTexts?: FoliumLyricAlternateText[];
}

/** How short a line is: `micro` and `short` lines get faster transitions. */
export type FoliumLineTimingClass = 'normal' | 'short' | 'micro';
/** How the host moves a line in and out: full, fast, or no transition. */
export type FoliumLineTransitionMode = 'normal' | 'fast' | 'none';
/** How the host reveals the words of a line: full, fast, or all at once. */
export type FoliumWordRevealMode = 'normal' | 'fast' | 'instant';

/** How the host times a line on screen; builtin modes read the same values. */
export interface FoliumLineRenderHints {
    /** `endTime - startTime`, seconds. */
    rawDuration: number;
    /** How short the line is. */
    timingClass: FoliumLineTimingClass;
    /** When the host stops showing the line (endTime plus hold/tail). */
    renderEndTime: number;
    /** How the line moves in and out. */
    lineTransitionMode: FoliumLineTransitionMode;
    /** How its words are revealed. */
    wordRevealMode: FoliumWordRevealMode;
}

/**
 * One lyric line, the same fields and meanings as the host `Line` builtin visualizers receive. Times in
 * seconds on the lyric clock.
 */
export interface FoliumLine {
    /** Timed words; a line without word timing has one word spanning the line. */
    words: FoliumWord[];
    /** Start, seconds. */
    startTime: number;
    /** The lyric's own end time. When the line leaves the screen is `renderHints.renderEndTime`. */
    endTime: number;
    /** The whole line. */
    fullText: string;
    /** Always present: the host fills in hints the lyric source did not carry. */
    renderHints: FoliumLineRenderHints;
    /** Translation text. */
    translation?: string;
    /** Romanization text. */
    romanization?: string;
    /** All alternate texts from the source, with language and role. */
    alternateTexts?: FoliumLyricAlternateText[];
    /** Line id from the source, when it has one. */
    id?: string;
    /** The singer, when the source names one. */
    agentId?: string;
    /** Song part name from the source, e.g. `Chorus`. */
    songPart?: string;
    /** Index of the song part this line belongs to. */
    blockIndex?: number;
    /** The line is part of a chorus. */
    isChorus?: boolean;
    /** The chorus effect builtin modes draw for it. */
    chorusEffect?: 'bars' | 'circles' | 'beams';
    /** Background vocals. */
    backgroundVocals?: FoliumBackgroundVocal[];
    /** The user's saved word split; `join('')` equals `fullText`. See `folium.lyrics.segmentWords`. */
    wordSegments?: string[];
}

/**
 * The current theme, the same fields and meanings as the host `Theme` builtin visualizers receive, plus
 * `isDaylight`.
 */
export interface FoliumTheme {
    /** Theme name. */
    name: string;
    /** CSS color. */
    backgroundColor: string;
    /** CSS color of lyric text. */
    primaryColor: string;
    /** CSS color for highlights. */
    accentColor: string;
    /** CSS color for secondary text. */
    secondaryColor: string;
    /** The builtin font family class. */
    fontStyle: 'sans' | 'serif' | 'mono';
    /** The user's chosen family, if any. For a CSS font-family value use `folium.theme.resolveFontStack(theme)`. */
    fontFamily?: string;
    /** The user's font fallback list. */
    fontFamilyStack?: string[];
    /** For a concrete weight use `folium.theme.resolveFontWeight(theme, fallback)`. */
    fontWeight?: number;
    /** How lively animations should be; builtin modes scale motion by it. */
    animationIntensity: 'calm' | 'normal' | 'chaotic';
    /** Keyword colors. For final stage colors use ctx.lyricColors. Match keywords with `folium.lyrics.buildWordColorRanges` / `resolveWordColor`. */
    wordColors?: { word: string; color: string }[];
    /** Decorative icon names the theme suggests. */
    lyricsIcons?: string[];
    /** Where the theme came from (e.g. an AI provider). */
    provider?: string;
    /** Theme description. */
    description?: string;
    /** Folium addition: builtin modes get this as a separate `isDaylight` prop. */
    isDaylight: boolean;
}

/**
 * A song as mods see it. Pass it back to the host (playSong, enqueue, beforePlay.replaceWith) only when it
 * carries a `ref`.
 *
 * To keep data of your own per song, key it on `source` and `id` together when `id` is not null (an id is
 * unique only within its source); for a song without an id, on `title` and `artist`. `ref` is no key: it
 * is valid for one session only.
 */
export interface FoliumSong {
    /** The song id at its source, as a string; unique only within `source`; null when unknown. */
    id: string | null;
    /** Song title. */
    title: string;
    /** Artists joined with ` / `, in the order the source gives them; '' when there are none. */
    artist: string;
    /** Album name. */
    album: string | null;
    /** Folium 2.4: cover image URL, or null when the song has none. Older hosts leave it out. */
    coverUrl?: string | null;
    /** Where the song comes from: an Omni provider id, 'local', 'navidrome', … */
    source: string | null;
    /**
     * Opaque handle the host can turn back into the real song (playSong,
     * enqueue, beforePlay.replaceWith). Valid for the session; null when the
     * DTO was not built from a host song.
     */
    ref: string | null;
}

/** The host player state. */
export type FoliumPlaybackState = 'playing' | 'paused' | 'stopped';

/** The repeat mode. `all` repeats the queue, `one` the current song. */
export type FoliumLoopMode = 'off' | 'all' | 'one';

/** One entry of the play queue, as `folium.playback.getQueue()` lists it. */
export interface FoliumQueueItem {
    /** The song; its `ref` works with playSong, enqueue and playQueueItem. */
    readonly song: FoliumSong;
    /** Its position in the host queue; stale as soon as the queue's `version` changes (`playback.queueChanged`). */
    readonly index: number;
}

/** A page of the play queue, from `folium.playback.getQueue()`. */
export interface FoliumQueueSnapshot {
    /** The requested page, in queue order; each item carries its absolute `index`. */
    readonly items: readonly FoliumQueueItem[];
    /** Songs in the whole queue, not just this page. */
    readonly length: number;
    /**
     * Position of the displayed song in the queue; -1 when it is not in it. The host finds the current
     * song by identity, so a song listed twice counts at its first position.
     */
    readonly currentIndex: number;
    /**
     * `queue`: the play queue. `fm`: Personal FM, whose queue is the current FM batch. `stage`: external
     * Stage playback; the queue has nothing to do with what is playing, and playQueueItem refuses.
     */
    readonly kind: 'queue' | 'fm' | 'stage';
    /**
     * Folium 1.7: the queue's version. Equal strings mean the same songs in the same order and the same
     * `kind`; it does not change when only the displayed song moves. Opaque and valid for this session:
     * pass it to `replaceQueue`, never store it. Pages read with the same version belong to the same queue.
     */
    readonly version: string;
}

/**
 * Folium 1.7: what a `playback.queueChanged` event carries. Frozen. Only the outline: read the songs with
 * `playback.getQueue()`.
 */
export interface FoliumQueueChange {
    /** Songs in the whole queue. */
    readonly length: number;
    /** Position of the displayed song in the queue (its first position); -1 when it is not in it. */
    readonly currentIndex: number;
    /**
     * Folium 1.7: the queue's version now, as `FoliumQueueSnapshot.version` gives it. The same as in the
     * event before when only the displayed song moved.
     */
    readonly version: string;
    /**
     * Folium 1.7: true only in the event the host fires for this mod's own `replaceQueue`, when nothing
     * else changed the queue in the same task; false for every other mod, for a change anyone else made
     * (the user's undo of it included), and when only the displayed song moved. A replacement made while
     * this mod was not listening is never reported as its own later.
     */
    readonly byThisMod: boolean;
}

/**
 * Folium 1.7: why `replaceQueue` left the queue as it was.
 * `stage`: external Stage playback holds the player; try again after a `playback.queueChanged` whose
 * snapshot `kind` is no longer `stage`.
 * `transition`: an automix blend is under way (a few seconds, rarely more than half a minute); try again
 * after a `playback.queueChanged`. One is also fired when the blend ends, and one that comes during the
 * blend (the arriving song landing in the queue, say) may be refused `transition` again: keep waiting.
 * `stale-version`: the queue is no longer the one `expectedVersion` names (the user, the host or a mod
 * changed it); read it again and decide anew rather than replacing blindly.
 * `stale-ref`: the song DTO at `index` has a `ref` that no longer resolves; read that song again.
 * `not-queueable`: the song at `index` cannot be in the play queue (a song of external Stage playback).
 * `rate-limited`: this mod replaced the queue a moment ago; try again after `retryAfterMs`.
 * Checked in this order: stage, transition, stale-version, then the songs from first to last (stale-ref or
 * not-queueable for the first song that fails, with its index), then rate-limited. Later minors may add
 * reasons: treat one you do not know like `transition`.
 */
export type FoliumQueueReplaceRefusal =
    | 'stage'
    | 'transition'
    | 'stale-version'
    | 'stale-ref'
    | 'not-queueable'
    | 'rate-limited';

/** Folium 1.7: `replaceQueue` replaced the queue, or found it already as asked. Frozen. */
export interface FoliumQueueReplaced {
    /** `replaced`. */
    readonly status: 'replaced';
    /** The queue's version now; the one you passed when nothing had to change. */
    readonly version: string;
    /** Songs in the queue now. */
    readonly length: number;
    /** Position of the displayed song in the new queue (its first position); -1 when it is not in it. */
    readonly currentIndex: number;
}

/** Folium 1.7: `replaceQueue` left the queue as it was. Frozen. */
export interface FoliumQueueReplaceRefused {
    /** `refused`. */
    readonly status: 'refused';
    /** Why. */
    readonly reason: FoliumQueueReplaceRefusal;
    /** The queue's version now, which this call did not change. */
    readonly version: string;
    /** For `stale-ref` and `not-queueable`, the position in `songs` of the first song refused; null otherwise. */
    readonly index: number | null;
    /** For `rate-limited`, milliseconds until this mod may replace the queue again; null otherwise. */
    readonly retryAfterMs: number | null;
}

/**
 * Folium 1.7: what `replaceQueue` resolves. `status` is `replaced` or `refused`; later minors may add
 * fields, not statuses.
 */
export type FoliumQueueReplaceResult = FoliumQueueReplaced | FoliumQueueReplaceRefused;

/** The whole playback picture, as main entries read it with `api.runtime.getPlaybackSnapshot()`. */
export interface FoliumPlaybackSnapshot {
    /** The displayed song. */
    song: FoliumSong | null;
    /** The player state. */
    state: FoliumPlaybackState;
    /** Seconds. */
    position: number;
    /** Seconds; 0 when unknown. */
    duration: number;
    /** Lyrics of the displayed song. */
    lines: FoliumLine[];
    /** The current theme. */
    theme: FoliumTheme | null;
    /** The current lyric animation mode id. */
    visualizerMode: string | null;
    /** Output volume, 0–1. */
    volume: number;
    /** The mute switch, separate from `volume`. */
    muted: boolean;
    /** The repeat mode. */
    loopMode: FoliumLoopMode;
}

/**
 * Lyric formats the host parses, the same parsers as local lyric files. These and nothing
 * else: lyrics in any other form (a platform's JSON, SRT, ASS, a custom word-timing scheme) are the mod's
 * to convert into one of them first. QRC and KRC are the decrypted plain text; the host does not decrypt.
 *
 * The format is never sniffed, and the content is not checked against it: an `lrc` track that carries
 * `<mm:ss.xx>` word tags is read as plain LRC (name it `enhanced-lrc`), and mislabelled or malformed text
 * parses to no lines or to garbled ones. `folium.lyrics.parse` runs the same pipeline, to check a conversion.
 */
export type FoliumLyricFormat = 'lrc' | 'enhanced-lrc' | 'yrc' | 'qrc' | 'krc' | 'ttml' | 'vtt' | 'awlrc';

/**
 * One lyric document in its raw text, parsed by the host's local lyric file pipeline.
 * Each text is at most 1,048,576 characters.
 */
export interface FoliumLyricsTrack {
    /** How to read `text`. */
    format: FoliumLyricFormat;
    /** The raw lyric document. */
    text: string;
    /**
     * Translation lines, matched to `text` by start time like a local `.t.lrc` file (VTT cues for a
     * `vtt` track). Ignored for `ttml`, which carries its translations inline.
     */
    translationText?: string;
    /** Romanization lines, matched like `translationText`. Ignored for `ttml`. */
    romanizationText?: string;
}

/**
 * Lyrics a provider hands the host. With both tracks the host shows `wordByWord`, and falls
 * back to `main` when it is missing or parses to no lines; a `wordByWord` track without its own
 * translation or romanization borrows the ones on `main`.
 */
export interface FoliumLyricsResult {
    /** Line-timed lyrics, also the fallback for `wordByWord`. */
    main?: FoliumLyricsTrack;
    /** Word-timed lyrics, shown in preference to `main`. */
    wordByWord?: FoliumLyricsTrack;
    /** An instrumental: the host shows its pure-music view and ignores both tracks. */
    isPureMusic?: boolean;
    /**
     * Chorus spans in seconds on the lyric clock; lines inside one get the chorus effect. Without them
     * the host detects choruses from repeated lines, and TTML `songPart` markers take precedence over both.
     * At most 64 are kept; a span needs finite times with `0 <= startTime < endTime`.
     */
    chorusRanges?: Array<{ startTime: number; endTime: number }>;
}

/**
 * The Folium 1.3 `getLyrics` answer: plain LRC, parsed as plain LRC. Deprecated in favor of
 * FoliumLyricsResult; Folium 2 drops it. A mod that answers it is told so once in its row in Settings.
 * @deprecated Answer a FoliumLyricsResult: `{ main: { format: 'lrc', text, translationText } }`.
 */
export interface FoliumLegacyLyricsResult {
    /** LRC text. */
    lrc: string;
    /** Translation LRC. */
    translationLrc?: string;
}

/** What `folium.lyrics.parse` returns. */
export interface FoliumParsedLyrics {
    /** The parsed lines; empty when the text holds none. The host's lyric display filter is not applied. */
    lines: readonly FoliumLine[];
    /** Whether the lines carry real word timings rather than timings the host estimated. */
    isWordByWord: boolean;
}

// ---------------------------------------------------------------- Parameters

/**
 * Field kinds: a slider (a number), a text box (a string), a switch (a boolean), a choice among `options`
 * (the chosen option's `value`), or a colour, shown as the app's own colour picker (a `#rrggbb` string,
 * in lower case).
 *
 * Folium 1.7: `secret`, a key or token the user types in (an API key). Settings sections only. The form shows
 * a masked input that never shows a saved value, only whether one is set, and a button to clear it. The
 * value is not one of the section's values (`settings.get()` leaves it out, `settings.set` ignores it, a
 * `defaultValue` is ignored): the host keeps it in the main process, encrypted, and the mod reads it through
 * `folium.secrets` / `api.secrets` (FoliumSecretAccess). It never enters the stored
 * settings values (`folia_folium_params_v1`), the visual config export and import, the export window or the
 * logs. Anywhere else (visualizer and background settings, tunings, command params) a `secret` field is
 * dropped like a field of an unknown type, and the mod's row says so. A Folium 1.6 host drops it in
 * settings sections too (a section left with no field then fails to register), so check
 * `folium.host.folium.minor >= 7` before declaring one.
 */
export type FoliumSettingType = 'number' | 'text' | 'boolean' | 'select' | 'color' | 'secret';

/** One choice of a `select` field. */
export interface FoliumSettingOption {
    /** The stored value. */
    value: string;
    /** What the user sees. */
    label: FoliumLabel;
}

/**
 * One declarative field. The same schema drives settings sections, visualizer
 * settings, tunings of builtin modes and command parameters, and it is the only
 * source of keys, defaults and validation for the values it describes.
 *
 * A field the host cannot use (no key, a key used twice, an unknown type, a
 * default of the wrong kind, a select without options) is dropped, and the
 * mod's row in Settings > Mods says which and why (`settings <key>`).
 *
 * Values read back are typed `unknown` (FoliumSettingValues). The host has
 * already checked each against its field, so a read can be cast once to the
 * shape the schema declares: a JSDoc `@type` cast in plain JS, or
 * `as { speed: number; tint: string }` in TypeScript.
 */
export interface FoliumSetting {
    /** Value key, unique within the schema. */
    key: string;
    /** Field kind. */
    type: FoliumSettingType;
    /** Field label. */
    label: FoliumLabel;
    /** Help text. */
    description?: FoliumLabel;
    /** Fields sharing a group label render together under that heading. */
    group?: FoliumLabel;
    /**
     * Used until the user changes the field; also what `reset` restores. Its kind must match `type`; a
     * `color` default must be `#rrggbb`. Without one: `min` or 0, false, the first option, '' or `#ffffff`.
     */
    defaultValue?: string | number | boolean;
    /** `number`: lower bound (values are clamped). */
    min?: number;
    /** `number`: upper bound (values are clamped). */
    max?: number;
    /** `number`: slider step. Default 1 when both bounds are integers, else 0.01. */
    step?: number;
    /** `text` and `secret`: placeholder. */
    placeholder?: string;
    /** `select`: the choices; values outside them are rejected. */
    options?: FoliumSettingOption[];
}

/** Values keyed by field `key`, defaults merged. Read-only; write through `FoliumSettingAccess.set`. */
export type FoliumSettingValues = Readonly<Record<string, unknown>>;

/** Read/write access to one schema's persisted values (defaults already merged). */
export interface FoliumSettingAccess {
    /** The fields, as registered (invalid declarations dropped), `secret` fields included. */
    readonly schema: readonly FoliumSetting[];
    /**
     * Current values, defaults merged. The same object until a value changes. `secret` fields are not in
     * it; read them through `folium.secrets`.
     */
    get(): FoliumSettingValues;
    /** Validated against the schema: unknown keys are dropped, numbers clamped, selects checked. */
    set(patch: Record<string, unknown>): void;
    /** Restores every default. Stored `secret` values stay; clear them with `folium.secrets.set(key, null)`. */
    reset(): void;
    /** Calls `listener` after any value changes, whoever changed it (the user, `set`, `reset`, an import). */
    onChange(listener: () => void): FoliumDisposer;
}

// ---------------------------------------------------------------- Host containers

/**
 * Everything UI-shaped is mounted into a container the host owns. The host
 * creates it (inside a ShadowRoot for panels), passes theme colors as
 * `--folium-*` CSS custom properties, and calls the disposer when it removes the
 * container. Mods never query or mutate host DOM outside their container.
 *
 * `mount` may be `async` and return a promise of its disposer. A disposer that arrives after the host
 * removed the container runs at once.
 */
export type FoliumMount<Ctx> = (container: HTMLElement, ctx: Ctx) => void | FoliumDisposer | Promise<void | FoliumDisposer>;

/** The size of a mount's container, as `onResize` reports it. */
export interface FoliumSize {
    /** Width, CSS pixels. */
    readonly width: number;
    /** Height, CSS pixels. */
    readonly height: number;
}

/**
 * Helpers every mount context carries. Each one keeps calling the function it is given until the mount
 * ends, and the host stops it then, whether or not the mod kept the disposer it returned. A mount that
 * throws, or whose promise rejects, has ended.
 *
 * A listener belongs to the mount that subscribed it: the same function given by two mounts runs once for
 * each of them.
 */
export interface FoliumMountHelpers {
    /**
     * Calls `listener` when a value this context reads through a getter changes; each context says which.
     * Read the new values through the getters inside the listener.
     */
    onChange(listener: () => void): FoliumDisposer;
    /**
     * Calls `listener` once for every frame the app draws, with the time the app's frame loop began that frame
     * (milliseconds on the `performance.now()` clock; a little later than the number the browser passes to a
     * `requestAnimationFrame` callback). It runs on the app's own frame loop, shared by every mod. A listener
     * runs at most once a frame: one subscribed while a frame runs starts with the next frame.
     */
    onFrame(listener: (timestamp: number) => void): FoliumDisposer;
    /** Calls `listener` with the container's size once it is laid out, and again whenever the size changes. */
    onResize(listener: (size: FoliumSize) => void): FoliumDisposer;
    /**
     * Calls `listener` every `ms` milliseconds. `ms` is at least 16 and at most 2147483647 (the longest a
     * browser timer can wait); for work on every frame use `onFrame`.
     */
    every(ms: number, listener: () => void): FoliumDisposer;
    /**
     * Runs `disposer` when the mount ends, after the disposer `mount` returned; at once when the mount has
     * already ended. Returns nothing.
     */
    onDispose(disposer: FoliumDisposer): void;
}

/**
 * Context for panel-like containers (player panel tabs, settings panels). `onChange` fires when the theme
 * changes (a theme switch, day and night).
 */
export interface FoliumPanelContext extends FoliumMountHelpers {
    /** The UI locale, e.g. `zh-CN`. */
    readonly locale: string;
    /** The current theme. */
    getTheme(): FoliumTheme;
}

/**
 * Context for a custom settings panel (`settingsPanel`): the panel draws the form, the schema still owns the
 * values. `onChange` fires when the theme changes; `settings.onChange` when a value does.
 */
export interface FoliumSettingsPanelContext extends FoliumPanelContext {
    /** Read and write the values the schema describes. */
    readonly settings: FoliumSettingAccess;
}

/**
 * A clock in seconds. Read it with `get` when you need the time now; to be called on every change, use the
 * context's `onLyricTime` or `onPlaybackTime`.
 */
export interface FoliumClock {
    /** Current time, seconds. */
    get(): number;
}

/** What the host draws around the content. */
export interface FoliumSurface {
    /** The host renders onto a transparent surface (OBS source, alpha export). */
    transparent: boolean;
    /** The host is painting its configured background under this content. */
    hostBackground: boolean;
}

/** Analyser band energies, each 0..1. */
export interface FoliumAudioBands {
    /** 20–150 Hz */
    readonly bass: number;
    /** 150–400 Hz */
    readonly lowMid: number;
    /** 400–1200 Hz */
    readonly mid: number;
    /** 1000–3500 Hz */
    readonly vocal: number;
    /** 3500 Hz and up */
    readonly treble: number;
}

/**
 * The host's audio analyser, for audio-reactive content. Values
 * change every frame and nothing is announced: read them inside your own frame
 * loop. Previews feed a synthetic signal; silence (or no analyser) reads as 0.
 */
export interface FoliumAudio {
    /** Overall energy (bass + low mid, shaped), 0..1. */
    getPower(): number;
    /** The same object on every call, refreshed in place; copy it to keep a reading. */
    getBands(): FoliumAudioBands;
    /** Raw analyser FFT magnitudes (0–255), or null when there are none. The host reuses the array. */
    getSpectrum(): Uint8Array | null;
}

/**
 * The host's display settings for lyric content, named and valued
 * as builtin modes receive them. A mod that turns off `hostLayers.subtitles`
 * and draws its own reads the subtitle settings here.
 */
export interface FoliumDisplay {
    /**
     * False while lyrics should not be drawn (e.g. the settings modal covers the player, or the player page
     * is not shown): a mod draws no lyric text then, as builtin modes do. Everything else may keep drawing.
     */
    showText: boolean;
    /** The user's lyric size multiplier; builtin modes scale lyric text by it. */
    lyricsFontScale: number;
    /** Subtitle size multiplier. */
    subtitleFontScale: number;
    /** Subtitle opacity, 0..1. */
    subtitleOverlayOpacity: number;
    /** Subtitles get a backing plate. */
    subtitleOverlayBackground: boolean;
    /** Upcoming-line subtitles are blurred. */
    subtitleUpcomingLyricsBlur: boolean;
    /** Background vocals are shown as subtitles. */
    showHarmonySubtitle: boolean;
    /** Harmony subtitles get a backing plate. */
    harmonySubtitleBackground: boolean;
    /** Subtitles show a translation or romanization. */
    showSubtitleTranslation: boolean;
    /** The host hides translation subtitles here (e.g. the lyrics already carry them). */
    hideTranslationSubtitle: boolean;
    /** What subtitles show. */
    subtitleContentMode: 'translation' | 'romanization' | 'none';
    /** The player controls are hidden. */
    isPlayerChromeHidden: boolean;
    /** The player panel is open. */
    isPanelOpen: boolean;
    /**
     * Lyric layer opacity, 0..1. The host already applies it to the layer a visualizer and the
     * `player.stage.*` layers draw in: do not apply it again, or the content fades twice.
     */
    visualizerOpacity: number;
}

/** Folium 2.6: a painted span of fullText in UTF-16 code units, end exclusive. */
export interface FoliumLyricColorRange {
    /** Inclusive start in the line's fullText. */
    readonly startOffset: number;
    /** Exclusive end in the line's fullText. */
    readonly endOffset: number;
    /** Resolved CSS color. */
    readonly color: string;
}

/** Folium 2.6: paint for one timed word, preserving its timing and geometry. */
export interface FoliumLyricWordPaint {
    /** First painted grapheme, absent when unpainted. */
    readonly color?: string;
    /** Per-grapheme overrides for mixed words. Undefined entries use the style's default. */
    readonly glyphs?: readonly (string | undefined)[];
}

/**
 * Folium 2.6: live, read-only coloring shared with builtin styles, including keywords, manual edits and
 * full-song paint. Indices refer to ctx.lines. Results are frozen snapshots. Read again on ctx.onChange,
 * including while paused. Unpainted text uses your style's default. No additional permission needed.
 */
export interface FoliumLyricColors {
    /** Color at a UTF-16 offset in fullText, undefined for unpainted or out-of-bounds positions. */
    getColor(lineIndex: number, offset: number): string | undefined;
    /** Ordered non-overlapping spans. Empty for missing lines or absent paint. */
    getRanges(lineIndex: number): readonly FoliumLyricColorRange[];
    /** In line.words order. Empty for missing lines or absent paint. */
    getWordPaint(lineIndex: number): readonly FoliumLyricWordPaint[];
    /** Split fullText in reading order. One color per fragment, undefined for missing or unmatched text. */
    getFragmentColors(lineIndex: number, fragments: readonly string[]): readonly (string | undefined)[];
}

/**
 * Context for lyric-synced content (visualizers, stage layers). Snapshot fields are fixed for one mount; the
 * host remounts only when the lyric data, the song or `staticMode` changes (or the preview line in static
 * mode). Everything else is read through getters, and `onChange` fires when the line index, pause, theme,
 * subtitle theme, lyric colors, cover, display, settings, surface or duration change, including while paused, when the
 * lyric clock stands still. The time itself comes through `onLyricTime`.
 */
export interface FoliumStageContext extends FoliumMountHelpers {
    /** Folium 2.6: stable for this mount. Available in previews and export too. */
    readonly lyricColors: FoliumLyricColors;
    /** Lyrics of this song (fixed for the mount). */
    readonly lines: readonly FoliumLine[];
    /** This song (fixed for the mount). */
    readonly song: FoliumSong | null;
    /** A still preview: draw one frame of `staticLineIndex`, do not animate. */
    readonly staticMode: boolean;
    /** Only meaningful in static mode: the line the preview shows. */
    readonly staticLineIndex: number | null;
    /**
     * The geometry seed builtin modes get (the displayed song's id,
     * or a per-mode fallback). Stable per song, identical in previews, playback
     * and export, so seeded randomness matches everywhere.
     */
    readonly seed: string | null;
    /** Rendering inside a settings preview rather than the player page. */
    readonly isPreview: boolean;
    /**
     * The lyric clock: the time lyric lines are timed in (`line.startTime`), seconds. It can differ from
     * the playback position (the user's lyric offset, Stage sources); in previews it is the preview's own
     * clock.
     */
    readonly lyricTime: FoliumClock;
    /**
     * The song's length, seconds; 0 while unknown (`onChange` fires when it becomes known). In a settings
     * preview it is the preview's length, in the export window the exported song's. Progress through the
     * song is `lyricTime.get() / getDuration()` when the duration is above 0; it can be off by the user's
     * lyric offset, since the lyric clock is not the playback position.
     */
    getDuration(): number;
    /** Index into `lines` of the active line; -1 between lines. */
    getLineIndex(): number;
    /**
     * Playback is paused, or the host holds the picture still while it plays (the background throttling
     * setting, while the window is minimised or hidden; the lyric clock and the line stand still too).
     * Either way, settle and stop animating.
     */
    isPaused(): boolean;
    /** The current theme. */
    getTheme(): FoliumTheme;
    /** The theme the host's subtitles use; equals getTheme() where there is none. */
    getSubtitleTheme(): FoliumTheme;
    /** Cover image URL of the displayed song, or null. */
    getCoverUrl(): string | null;
    /** The host's display settings. The same object until a value changes; `onChange` announces changes. */
    getDisplay(): FoliumDisplay;
    /** This entry's settings values (defaults merged); empty without a schema. */
    getSettings(): FoliumSettingValues;
    /** What the host draws around this content. */
    getSurface(): FoliumSurface;
    /**
     * EXPERIMENTAL (`player.layout`): frozen live-player geometry in viewport CSS pixels.
     * Null without the manifest opt-in, outside the live player (including previews, OBS and export),
     * or before a subscriber's first measurement. Reading never starts measurement; `onChange` also
     * fires when the opted-in layout changes.
     */
    getLayout(): FoliumPlayerLayout | null;
    /** The host's audio analyser. */
    readonly audio: FoliumAudio;
    /**
     * Calls `listener` with the lyric clock's time (`lyricTime`) on every change. The host stops it when
     * the mount ends.
     */
    onLyricTime(listener: (seconds: number) => void): FoliumDisposer;
}

// ---------------------------------------------------------------- Registry definitions

/** A lyric animation mode. Its mode id is `mod:<modid>:<id>`. */
export interface FoliumVisualizerDef {
    /** Local id; the mode id becomes `mod:<modid>:<id>`. */
    id: string;
    /** Name in the mode picker. */
    label: FoliumLabel;
    /** Position in the mode picker; default 500 (after builtin modes). */
    order?: number;
    /** Draws the visualizer into its container. */
    mount: FoliumMount<FoliumStageContext>;
    /**
     * Settings schema; the host renders the form under the mode picker, persists the values and includes them
     * in visual config import/export.
     */
    settings?: FoliumSetting[];
    /** Replaces the host-rendered form; values still follow `settings`. */
    settingsPanel?: FoliumMount<FoliumSettingsPanelContext>;
    /** Host-rendered layers around the visualizer. Both default to true. */
    hostLayers?: { background?: boolean; subtitles?: boolean };
}

/** Extra tuning knobs for a builtin visualizer mode that declares Folium tunables. */
export interface FoliumTuningDef {
    /** Local id. */
    id: string;
    /** A builtin visualizer mode that declares `foliumTunables`, e.g. "sonnet". */
    target: string;
    /** Card title. */
    label: FoliumLabel;
    /** Number fields only; keys and ranges are checked against the target's whitelist. */
    settings: FoliumSetting[];
}

/** What a command receives when it runs. */
export interface FoliumCommandContext {
    /** Validated parameter values (defaults merged). */
    readonly values: FoliumSettingValues;
}

/**
 * A command in the mods panel and the command palette. `run` executes in the renderer; hand Node work to the
 * main entry through `folium.rpc`.
 */
export interface FoliumCommandDef {
    /** Local id. */
    id: string;
    /** Command name. */
    label: FoliumLabel;
    /** Shown under the name. */
    description?: FoliumLabel;
    /** Extra search terms for the command palette (label texts are always included). */
    keywords?: string[];
    /**
     * The command's parameters, asked for in a form before it runs (the mods panel's card, or the command
     * palette, which opens the form for a command that has any).
     */
    params?: FoliumSetting[];
    /**
     * Folium 1.7: offer this command in Settings → Global shortcuts (desktop app), listed after the host's
     * playback commands under the mod's name. The user presses the combination there (modifiers of their
     * choice, within the host's rules against combinations other programs surely use, plus a letter, a digit, F1–F24, Space, Tab, Enter, Backspace, Delete or one of the navigation keys);
     * the mod never sees or chooses one.
     * Only for commands without `params`, since a key press cannot fill a form: the host ignores the flag on a
     * command that has any. A press runs `run` with an empty `values` object and shows no result, so use
     * `folium.ui.toast` when the press needs feedback; a throw is recorded against the mod like any failed
     * command. While the mod is stopped or disabled the binding is kept but its combination is not registered,
     * and it comes back when the command is registered again. Not offered on native Wayland, where the
     * desktop's shortcut portal takes a fixed list of the host's playback commands. Needs no permission:
     * binding a combination in Settings is the user's consent.
     */
    globalShortcut?: boolean;
    /** Runs the command; the result is shown as a summary (a string, `{ outputPath }` or `{ message }`). */
    run(ctx: FoliumCommandContext): unknown | Promise<unknown>;
}

/**
 * Lyric-free context for background types: they paint behind every mode, previews included. `onChange` fires
 * when pause, theme, settings or cover change.
 */
export interface FoliumBackgroundContext extends FoliumMountHelpers {
    /** A still preview: draw one frame, do not animate. */
    readonly staticMode: boolean;
    /**
     * Playback is paused, or the host holds the picture still while it plays (the background throttling
     * setting, while the window is minimised or hidden). Either way, settle and stop animating.
     */
    isPaused(): boolean;
    /** The current theme. */
    getTheme(): FoliumTheme;
    /** This background's settings values (defaults merged). */
    getSettings(): FoliumSettingValues;
    /** Cover image URL of the displayed song. */
    getCoverUrl(): string | null;
    /** The host's audio analyser. */
    readonly audio: FoliumAudio;
}

/** A background type in the background picker; it paints behind every mode, previews and export included. */
export interface FoliumBackgroundDef {
    /** Local id. */
    id: string;
    /** Name in the background picker. */
    label: FoliumLabel;
    /** Position in the picker; default 500. */
    order?: number;
    /** Draws the background into its container. */
    mount: FoliumMount<FoliumBackgroundContext>;
    /** Settings schema, as for visualizers. */
    settings?: FoliumSetting[];
    /** Replaces the host-rendered form; values still follow `settings`. */
    settingsPanel?: FoliumMount<FoliumSettingsPanelContext>;
}

/**
 * Where a stage layer sits on the player page:
 *   - `player.stage.back`: above the background, under the lyrics;
 *   - `player.stage.front`: above the lyrics, under the player chrome;
 *   - `app.overlay`: above the whole app.
 */
export type FoliumStageSlot = 'player.stage.back' | 'player.stage.front' | 'app.overlay';

/**
 * A layer on the live player page (never in previews, OBS sources or the export window). Needs the `stageLayers`
 * permission.
 */
export interface FoliumStageLayerDef {
    /** Local id. */
    id: string;
    /** Where the layer sits. */
    slot: FoliumStageSlot;
    /** Stacking order within the slot; default 500. */
    order?: number;
    /**
     * When false (default) the layer is click-through, so it cannot block the
     * player; elements that should still take clicks set `pointer-events: auto`.
     * When true the whole layer captures the pointer.
     */
    interactive?: boolean;
    /** Draws the layer into its container. */
    mount: FoliumMount<FoliumStageContext>;
}

/**
 * The mod's own settings, shown in the mods panel when the mod's row is expanded. Values are readable in
 * every context.
 */
export interface FoliumSettingsSectionDef {
    /** Local id. */
    id: string;
    /** Section title. */
    label: FoliumLabel;
    /** Shown under the title. */
    description?: FoliumLabel;
    /** The fields. Folium 1.7: only here may a field be a `secret`. */
    settings: FoliumSetting[];
    /** Replaces the host-rendered form; values still follow `settings`. */
    settingsPanel?: FoliumMount<FoliumSettingsPanelContext>;
}

/** A tab in the player panel. `folium.ui.openPlayerPanel(id)` opens it. */
export interface FoliumPlayerPanelTabDef {
    /** Local id; pass it to `folium.ui.openPlayerPanel`. */
    id: string;
    /** Tab title. */
    label: FoliumLabel;
    /** Tab order; default 500. */
    order?: number;
    /**
     * Folium 1.9: the tab's icon, a lucide icon name as `folium.ui.icon` takes it (e.g. "message-circle").
     * The panel draws it when the tab row is too narrow for every label: the tabs that are not open show
     * their icon alone. Left out, or a name the host's lucide version does not have, the tab keeps the
     * puzzle icon. An older host ignores it.
     */
    icon?: string;
    /** Draws the tab into its container. */
    mount: FoliumMount<FoliumPanelContext>;
}

/** An owned full-page tab appended to Grid and Bravais home navigation. */
export interface FoliumHomeTabDef {
    /** Local id; pass it to `folium.ui.openHomeTab`. */
    id: string;
    /** Localized navigation label. */
    label: FoliumLabel;
    /** Order among contributed home tabs; default 500. Native tabs retain their order. */
    order?: number;
    /** Mounts in an isolated, bounded full-page container. Returns cleanup on leaving the page. */
    mount: FoliumMount<FoliumPanelContext>;
}

/**
 * Progress-bar context shared by progress buttons and progress layers. `onChange` fires when the duration or
 * the colors change (a new track, a theme switch).
 */
export interface FoliumProgressContext extends FoliumMountHelpers {
    /** The playback clock: the position in the track's audio, seconds (what `seek` takes). */
    readonly playbackTime: FoliumClock;
    /**
     * Calls `listener` with the playback clock's time (`playbackTime`) on every change. The host stops it
     * when the mount ends.
     */
    onPlaybackTime(listener: (seconds: number) => void): FoliumDisposer;
    /** Track duration, seconds; 0 when unknown. */
    getDuration(): number;
    /** 0..1 position of a time on the track (0 when the duration is unknown). */
    timeToRatio(seconds: number): number;
    /** Seeks the host player; ignored while the host bar is disabled. */
    seek(seconds: number): void;
    /** The host bar's colors, so mod UI can match it. */
    getColors(): { fill: string; track: string; text: string };
}

/** The side of the progress bar a progress button sits on. */
export type FoliumProgressButtonSlot = 'progress.leading' | 'progress.trailing';

/**
 * A button next to the progress bar. All three host progress bars (floating controls x2, Lattice) show it.
 * A click inside the button stays in it: the host stops it from reaching the bar's surroundings (the
 * floating capsule opens the player on a click), so the button need not stop propagation itself.
 */
export interface FoliumProgressButtonDef {
    /** Local id. */
    id: string;
    /** Left or right of the bar. */
    slot: FoliumProgressButtonSlot;
    /** Order within the slot; default 500. */
    order?: number;
    /**
     * Leave the collapsed floating capsule alone. The button is not
     * mounted there, only on the expanded capsule and Lattice. Default false.
     */
    hideWhenCollapsed?: boolean;
    /** Draws the button into its container. */
    mount: FoliumMount<FoliumProgressContext>;
}

/**
 * A layer over the progress track. Its container is click-through so seeking
 * keeps working; elements that should take clicks set `pointer-events: auto`.
 * As for progress buttons, the host keeps such a click inside the layer.
 */
export interface FoliumProgressLayerDef {
    /** Local id. */
    id: string;
    /** Stacking order; default 500. */
    order?: number;
    /** Draws the layer into its container, which spans the track. */
    mount: FoliumMount<FoliumProgressContext>;
}

/**
 * Mod CSS, injected inside `@layer folium-mods` and removed with the mod. The
 * stable targets are the host's public parts: `[data-folium-part="progress.track"]` etc.
 * (see mods/README.md for the list). Anything else in the host DOM is not API.
 */
export interface FoliumStyleDef {
    /** Local id. */
    id: string;
    /** The stylesheet. */
    css: string;
}

/** What `register` returns. */
export interface FoliumRegistryHandle {
    /** Full namespaced id (`modid:name`). */
    readonly id: FoliumId;
    /** Removes the entry now (the host also removes it when the mod stops). */
    unregister(): void;
}

/** What `settingsSections.register` returns: the handle plus the section's values. */
export interface FoliumSettingsSectionHandle extends FoliumRegistryHandle {
    /** The section's values (defaults merged) and write access. */
    readonly settings: FoliumSettingAccess;
}

/** Every registry has this one method. */
export interface FoliumRegistry<Def, Handle extends FoliumRegistryHandle = FoliumRegistryHandle> {
    /** Adds an entry; throws on an invalid definition or a duplicate id. */
    register(def: Def): Handle;
}

/**
 * All registries, as `folium.registries`. Some only make sense where there is app UI: they accept
 * registrations and do nothing in the export window. The table of registries in docs/folium/api.md
 * says which, and which need a permission.
 */
export interface FoliumRegistries {
    /** Lyric animation modes. */
    visualizers: FoliumRegistry<FoliumVisualizerDef>;
    /** Tuning knobs for builtin modes. */
    tunings: FoliumRegistry<FoliumTuningDef>;
    /** Commands. */
    commands: FoliumRegistry<FoliumCommandDef>;
    /** Background types. */
    backgrounds: FoliumRegistry<FoliumBackgroundDef>;
    /** Player page layers (`stageLayers`). */
    stageLayers: FoliumRegistry<FoliumStageLayerDef>;
    /** The mod's own settings. */
    settingsSections: FoliumRegistry<FoliumSettingsSectionDef, FoliumSettingsSectionHandle>;
    /** Player panel tabs. */
    playerPanelTabs: FoliumRegistry<FoliumPlayerPanelTabDef>;
    /** Full pages in home navigation. */
    homeTabs: FoliumRegistry<FoliumHomeTabDef>;
    /** Buttons beside the progress bar. */
    progressButtons: FoliumRegistry<FoliumProgressButtonDef>;
    /** Layers over the progress track. */
    progressLayers: FoliumRegistry<FoliumProgressLayerDef>;
    /** Mod CSS for public parts. */
    styles: FoliumRegistry<FoliumStyleDef>;
}

// ---------------------------------------------------------------- Events

/** Handler order for one event type; handlers of the same priority run in registration order. */
export type FoliumEventPriority = 'highest' | 'high' | 'normal' | 'low' | 'lowest';

/**
 * Why a song failed to play, coarsely. `auth`: sign-in needed or expired. `restricted`:
 * membership, purchase, entitlement, preview-only or region. `taken-down`: no longer offered. `network`:
 * network, timeout, service unavailable or rate limited. `unknown`: anything else. The host's own reason
 * codes are not API.
 */
export type FoliumPlaybackFailureReason = 'auth' | 'restricted' | 'taken-down' | 'network' | 'unknown';

/** Read-only notifications, emitted after the fact. */
export interface FoliumNotificationEvents {
    /** The displayed song changed. */
    'playback.songChanged': { readonly song: FoliumSong | null };
    /** Playing, paused or stopped. */
    'playback.stateChanged': { readonly state: FoliumPlaybackState };
    /** The user or a mod seeked; `position` in seconds. */
    'playback.seeked': { readonly position: number };
    /** Lyrics for the displayed song are ready (after `lyrics.transform`). */
    'lyrics.loaded': { readonly song: FoliumSong | null; readonly lines: readonly FoliumLine[] };
    /** The app switched views (e.g. `home`, `player`). */
    'app.viewChanged': { readonly view: string };
    /**
     * The lyric animation mode changed, one event for each change. Folium 1.8: `origin` says who changed it
     * (a host before 1.8 sends no `origin`).
     */
    'visualizer.modeChanged': { readonly mode: string; readonly origin: FoliumVisualizerChangeOrigin };
    /** The theme or daylight mode changed. */
    'theme.changed': { readonly theme: FoliumTheme };
    /**
     * Folium 1.10: whose theme is on screen changed, or whether `apply` may change it
     * (`folium.theme.getOverride()`). `theme.changed` fires too when what is on screen changed. One event for
     * all the changes of one task; its origin is the last of them that was not `host`, or `host` when all of
     * them were. Changes that end where they began fire none. Not emitted in the export window.
     */
    'theme.overrideChanged': { readonly override: FoliumThemeOverride; readonly origin: FoliumThemeOverrideChangeOrigin };
    /** `playback.getState().liked` changed (a like or unlike, or a new song). */
    'playback.likeChanged': { readonly liked: boolean };
    /** The volume or the mute switch changed, whoever changed it. */
    'playback.volumeChanged': { readonly volume: number; readonly muted: boolean };
    /** The repeat mode changed. */
    'playback.loopModeChanged': { readonly mode: FoliumLoopMode };
    /**
     * The queue changed, or the displayed song moved within it. Only the outline: call
     * `playback.getQueue()` for the songs. Changes made in one task arrive as one event.
     * Folium 1.7: also fired when an automix blend ends, so a replaceQueue refused `transition` can try again.
     */
    'playback.queueChanged': FoliumQueueChange;
    /**
     * A song failed to play; reported once, after the host's own retries. `phase` says
     * where it failed: `play`, the host got no playable source for the song just picked (sign-in,
     * membership, taken down, the address lookup failed, a missing local file); `restore`, the same
     * while restoring the last session; `mid-playback`, the player failed on the media itself (it
     * would not load, decode or keep streaming). Every media error is `mid-playback`, so a song
     * just picked or restored that fails before any sound is reported as `mid-playback` too.
     * `willAutoSkip`: the host is counting down to skip it (its policy or the user's "skip unplayable
     * songs" setting), so do not call `next()` yourself. Not emitted in the export window.
     */
    'playback.failed': {
        readonly song: FoliumSong | null;
        readonly reason: FoliumPlaybackFailureReason;
        readonly phase: 'play' | 'restore' | 'mid-playback';
        readonly willAutoSkip: boolean;
    };
    /**
     * Folium 1.7: someone signed in to an online source, signed out, or another account took the place of
     * the one there (`accountKey` changed); the payload is the source's new state, as
     * `folium.account.getState(providerId)` reads it. One event per source for all the changes of one
     * task; a source whose status and key end where they began fires none, and a new nickname or avatar
     * alone fires none either. A status that settles from `unknown` (the host finished asking the
     * platform, usually soon after start) fires too, for the same account as before: compare
     * `accountKey` before dropping data. Not emitted in the export window.
     */
    'account.changed': FoliumAccountState;
    /**
     * Folium 1.7: the equalizer changed: anything `folium.equalizer.getState()` reports (the switch, the
     * mode, the gains, `hostPlaysAudio`, `writable`). One event for all the changes of one task; its origin is
     * the last of them that was not `host`, or `host` when all of them were. Changes that end where they began
     * fire none. Not emitted in the export window.
     */
    'equalizer.changed': { readonly state: FoliumEqualizerState; readonly origin: FoliumEqualizerChangeOrigin };
    /**
     * Folium 1.8: the global lyric render quality changed (`folium.visualizer.getRenderQuality()`), whoever
     * changed it. One event for all the changes of one task; its origin is the last of them. Changes that end
     * where they began fire none, and neither does a change to one style's own override. Not emitted in the
     * export window.
     */
    'visualizer.renderQualityChanged': {
        readonly quality: FoliumLyricRenderQuality;
        readonly origin: FoliumRenderQualityChangeOrigin;
    };
    /**
     * Folium 1.8: the tuning of builtin mode `mode` changed (`folium.visualizer.getTuning(mode)`), whoever
     * changed it; only the keys mods may set count. One event per mode for all the changes of one task; its
     * origin is the last of them. Changes that end where they began fire none. Not emitted in the export window.
     */
    'visualizer.tuningChanged': {
        readonly mode: string;
        readonly tuning: FoliumVisualizerTuning;
        readonly origin: FoliumVisualizerChangeOrigin;
    };
    /**
     * Folium 1.8: a beat effect's setting or the 智能动感模式 switch changed (`folium.visualizer.getBeatEffects()`),
     * whoever changed it. One event for all the changes of one task; its origin is the last of them. Changes
     * that end where they began fire none. Not emitted in the export window.
     */
    'visualizer.beatEffectsChanged': {
        readonly state: FoliumBeatEffectsState;
        readonly origin: FoliumVisualizerChangeOrigin;
    };
    /**
     * Folium 1.9: the background type changed (`folium.visualizer.getBackground()`), whoever changed it. One
     * event for all the changes of one task; its origin is the last of them. Changes that end where they began
     * fire none. Not emitted in the export window.
     */
    'visualizer.backgroundChanged': {
        readonly background: string;
        readonly origin: FoliumVisualizerChangeOrigin;
    };
    /**
     * Folium 1.9: the animation intensity changed (`folium.visualizer.getAnimationIntensity()`), whoever changed
     * it. `theme.changed` fires for the same change, as the theme carries the intensity too. Not emitted in
     * the export window.
     */
    'visualizer.animationIntensityChanged': {
        readonly intensity: FoliumAnimationIntensity;
        readonly origin: FoliumVisualizerChangeOrigin;
    };
    /**
     * Folium 2.5: the scene changed (`folium.visualizer.getScene()`), whoever changed it. One event for all the
     * changes of one task; its origin is the last of them. Changes that end where they began fire none. Not
     * emitted in the export window.
     */
    'visualizer.sceneChanged': {
        readonly scene: string | null;
        readonly origin: FoliumVisualizerChangeOrigin;
    };
}

/**
 * Synchronous hook: runs when new lyrics reach the player, before they are
 * shown. Assign `lines` to rewrite them; lines left untouched (same object)
 * keep all their host-side data, new or changed ones are built from the DTO.
 *
 * It also runs when the lyric load of the current song ended with none (no
 * lyrics found, an instrumental, a failed fetch), with `lines` empty: assign
 * lines to give the song lyrics. Left empty, the song stays without lyrics, so
 * a handler that only rewrites the lines it is given changes nothing there.
 *
 * Always runs on untransformed lyrics, never on its own output: when the host
 * rebuilds lyrics already on screen (a word-segmentation update,
 * `folium.lyrics.refresh()`) it starts again from the untransformed version,
 * so handlers need not be idempotent. A rebuild can come at any time, for
 * whatever song is current then: key what you supply on `event.song`, never
 * on "the last thing I parsed".
 */
export interface FoliumLyricsTransformEvent {
    /**
     * The song the lyrics belong to: the player's current song. During an automix blend that is the track
     * the blend goes to, while the one it leaves is still the displayed song (`playback.getState().song`).
     */
    readonly song: FoliumSong | null;
    /** Assign a new array to rewrite the lyrics. Empty when the song's lyric load ended with none. */
    lines: readonly FoliumLine[];
}

/**
 * Async hook: runs before a song starts. Handlers may cancel it or play
 * another song instead. Not run for the track an automix blend advances to:
 * the blend starts that track seconds early on a fixed schedule and cannot
 * wait for handlers.
 */
export interface FoliumBeforePlayEvent {
    /** The song about to play. */
    readonly song: FoliumSong;
    /** A handler already cancelled. */
    readonly cancelled: boolean;
    /** Stops the song from playing; later handlers are skipped. */
    cancel(): void;
    /** Plays this song instead; it must carry a `ref` from the host. */
    replaceWith(song: FoliumSong): void;
}

/**
 * EXPERIMENTAL (manifest `experimental: ["omni.hooks"]`): Omni answered with
 * lyrics for an online song. Same line rules as `lyrics.transform`.
 */
export interface FoliumOmniLyricsEvent {
    /** The online song. */
    readonly song: FoliumSong;
    /** Assign a new array to rewrite the lyrics. */
    lines: readonly FoliumLine[];
    /** Omni reported the song as instrumental. */
    readonly isPureMusic: boolean;
}

/** EXPERIMENTAL (`omni.hooks`): Omni resolved an audio URL; assign `url` to use another one. */
export interface FoliumOmniAudioEvent {
    /** The online song. */
    readonly song: FoliumSong;
    /** Assign another https URL to play that instead. */
    url: string | null;
}

/** Hooks: every handler receives the same event object, in priority order, and may change it. */
export interface FoliumHookEvents {
    /** Rewrite lyrics before they are shown (sync). */
    'lyrics.transform': FoliumLyricsTransformEvent;
    /** Cancel or replace a song before it plays (async, 1.5 s per handler). */
    'playback.beforePlay': FoliumBeforePlayEvent;
    /** Rewrite lyrics Omni fetched (experimental, `omni.hooks`). */
    'omni.lyricsResolved': FoliumOmniLyricsEvent;
    /** Replace the audio URL Omni resolved (experimental, `omni.hooks`). */
    'omni.audioSourceResolved': FoliumOmniAudioEvent;
}

/** Every event type and its payload. */
export type FoliumEventMap = FoliumNotificationEvents & FoliumHookEvents;

/** The event bus, as `folium.events`. */
export interface FoliumEvents {
    /**
     * Adds a handler; returns its disposer. Each handler runs in its own error boundary; a sync handler over
     * 16 ms logs a warning. The host removes the mod's handlers when the mod stops.
     *
     * Throws `unknown-event:<type>` for a name that is not an event type (the events table in
     * docs/folium/api.md lists them), and `experimental-not-declared:<name>` for an experimental event whose
     * opt-in the mod did not declare in mod.json `experimental`.
     */
    on<K extends keyof FoliumEventMap>(
        type: K,
        handler: (event: FoliumEventMap[K]) => void | Promise<void>,
        options?: { priority?: FoliumEventPriority },
    ): FoliumDisposer;
}

// ---------------------------------------------------------------- Services

/**
 * `folium.playback`. The readers (`getState`, `getVolume`, `getLoopMode` and `getQueue`)
 * need no permission; every other method needs the `playback.control` permission, except `replaceQueue`,
 * which needs `playback.queue`. All of it is unavailable in the export window.
 */
export interface FoliumPlaybackService {
    /**
     * The displayed song, player state, position and duration (seconds), `liked` (the displayed song is
     * liked; false with no song) and `canLike` (toggleLike would act now; the host's own like button
     * greys out otherwise).
     */
    getState(): {
        song: FoliumSong | null;
        /** Folium 2.5: the cover image URL of the displayed song, or null; missing on older hosts. */
        coverUrl?: string | null;
        state: FoliumPlaybackState;
        position: number;
        duration: number;
        liked: boolean;
        canLike: boolean;
    };
    /** Resumes playback. Needs `playback.control`. */
    play(): void;
    /** Pauses. Needs `playback.control`. */
    pause(): void;
    /** Play/pause. Needs `playback.control`. */
    toggle(): void;
    /** Seeks to a playback position (audio time), seconds. Needs `playback.control`. */
    seek(seconds: number): void;
    /**
     * Seeks to a point on the lyric clock, e.g. `line.startTime`,
     * the way clicking a lyric line does in builtin modes. The host converts
     * lyric time to playback time (lyric offsets, lyrics-only stage sources);
     * `seek(line.startTime)` would land off by the offset. Ignored while the
     * host has now-playing controls disabled. Needs `playback.control`.
     */
    seekToLyricTime(lyricSeconds: number): void;
    /** Next track. Needs `playback.control`. */
    next(): void;
    /** Previous track. Needs `playback.control`. */
    previous(): void;
    /** Plays a song by its host `ref`. Resolves false when the ref is unknown. Needs `playback.control`. */
    playSong(song: FoliumSong): Promise<boolean>;
    /**
     * Adds a song (by `ref`) to the queue the way the user's queue-add setting says (next or last), as the
     * host's own add does: a song already queued moves there; the song playing now, and a song its source
     * marks unavailable, are not added; the host shows its own notice. False when the ref is unknown; true
     * otherwise, also when the queue did not change. Needs `playback.control`.
     */
    enqueue(song: FoliumSong): boolean;
    /**
     * Shuffles the play queue, keeping the current song first.
     * False when there is nothing to shuffle (Personal FM, a queue of one,
     * external Stage playback). Needs `playback.control`.
     */
    shuffleQueue(): boolean;
    /**
     * Likes or unlikes the displayed song, like the host's like
     * button, which also reports the result. False when `canLike` is false.
     * Needs `playback.control`.
     */
    toggleLike(): boolean;
    /** Output volume (0–1) and the mute switch, which is separate from it. */
    getVolume(): { volume: number; muted: boolean };
    /**
     * Sets the volume, clamped to 0–1, the way the host's volume slider does; `muted` stays as
     * it is. Every call is saved, so set the value you settled on rather than animating through it.
     * Needs `playback.control`.
     */
    setVolume(volume: number): void;
    /**
     * Mutes or unmutes. A set rather than a toggle, so two windows acting at once cannot cancel
     * each other out. Needs `playback.control`.
     */
    setMuted(muted: boolean): void;
    /** The repeat mode. */
    getLoopMode(): FoliumLoopMode;
    /**
     * Sets the repeat mode; the host reports the change like its own repeat button does.
     * Setting the mode already in effect does nothing. Needs `playback.control`.
     */
    setLoopMode(mode: FoliumLoopMode): void;
    /**
     * A page of the play queue. `limit` defaults to 500, the most one call returns; without
     * `offset` the page is centred on the displayed song. Song refs come from a pool of 5,000 shared with
     * every other song DTO, the least recently handed out dropped first: every ref of the page you just read
     * resolves, so read the pages you show rather than the whole queue. To read a long queue whole, page it
     * while `version` stays the same; a page with another version means the queue changed: start again.
     */
    getQueue(options?: { offset?: number; limit?: number }): FoliumQueueSnapshot;
    /**
     * Plays queue entry `index`, with the same playback and navigation as clicking it in the
     * host's queue panel; if it fails to play, the retry and skip buttons follow the queue as it is when
     * pressed. In Personal FM, where the panel lists no queue, it plays the entry and FM stays on. With
     * `expectedRef`, resolves false without acting when that position no longer holds that song (the queue
     * changed between your calls). False for an index out of range and during external Stage playback.
     * Needs `playback.control`.
     */
    playQueueItem(index: number, expectedRef?: string): Promise<boolean>;
    /**
     * Folium 1.7: replaces the whole play queue with `songs` (by `ref`) in one step, if the queue is still the
     * one you read: `expectedVersion` is the `version` of your last `getQueue` page or `playback.queueChanged`
     * event. Either the whole queue is replaced or nothing changes (see FoliumQueueReplaceRefusal).
     *
     * Nothing starts playing and the song playing now plays on; when it is not in `songs`, `currentIndex`
     * becomes -1 and the next track is the first of `songs`. Should that song be played again while it is
     * not in the queue (the user retries it after a failure, or the host reloads it), the host may put it
     * back at the front, which reaches you as a `playback.queueChanged` with `byThisMod` false. Songs stay
     * exactly as given, in order: a song listed twice stays twice (the host finds the current song at its
     * first position), and songs their source marks unavailable stay too (the host deals with those when it
     * comes to them, as in any queue). The user's queue-add setting plays no part. Personal FM ends, as when
     * a list is played: the queue becomes `kind: 'queue'`. An empty array empties the queue. A list with the
     * same songs in the same order, outside Personal FM, changes nothing and resolves `replaced` with the
     * same version.
     *
     * At most 5,000 songs, the size of the shared ref pool (see `getQueue`): every ref must still resolve,
     * so collect the songs just before you replace, and mirror a window around the current song rather than a
     * very long queue. A replacement is saved like the host's own edits. The host tells the user which mod
     * replaced the queue and lets them undo it until the queue changes again; an undo reaches you as a
     * `playback.queueChanged` with `byThisMod` false. Your own replacement reaches you once, with `byThisMod`
     * true, if you listen at the time.
     *
     * Rejects with a TypeError (`invalid-arguments: …`) for malformed arguments: `songs` not an array or longer
     * than 5,000, an entry that is not a song DTO from the host (no `ref`, or a DTO that is not a song's, such
     * as a `folium.omni` album), or no `expectedVersion` string. Needs `playback.queue`.
     */
    replaceQueue(songs: readonly FoliumSong[], options: { expectedVersion: string }): Promise<FoliumQueueReplaceResult>;
}

/** A local file the user picked for this mod. */
export interface FoliumFileHandle {
    /** folia-mod:// URL usable as a media/img src for this session. */
    url: string;
    /** File name. */
    name: string;
    /** Size in bytes. */
    size: number;
    /**
     * Opaque id of a persisted grant (pickFile with `persist`, or
     * restoreFile). Store it to get the file back after a restart.
     */
    grantId?: string;
}

/** Options for `folium.ui.icon`. */
export interface FoliumIconOptions {
    /** Width and height in px. Default 24. */
    size?: number;
    /** Stroke width in the icon's 24-unit grid. Default 2. */
    strokeWidth?: number;
    /** Any CSS color. Default `currentColor`, so the icon follows the surrounding text. */
    color?: string;
}

/** `folium.ui`. Unavailable in the export window, except `icon`. */
export interface FoliumUiService {
    /** Shows a status message. */
    toast(message: string, options?: { type?: 'info' | 'success' | 'error'; durationMs?: number }): void;
    /** Opens the player panel, optionally on one of this mod's panel tabs (local id). */
    openPlayerPanel(tabId?: string): void;
    /** Opens this mod's registered home tab (local id). Rejects unknown tabs. */
    openHomeTab(tabId: string): void;
    /** Switches to the home or player view. */
    navigate(view: 'home' | 'player'): void;
    /** Opens the host volume panel (the command palette's volume command). */
    openVolume(): void;
    /**
     * Folium 1.9: goes back one level, as one press of Escape does. The topmost thing that can step back
     * takes it: an open dialog, the command palette or the settings window closes; then what a page has
     * open over itself (a focused card, a list panel, a filter); then the page: the player panel closes,
     * the player and the wall return to where they were opened from, a collection page returns to the one
     * before it, the search page and a mod's home page close. Returns true when the host took it, false
     * when there was nothing to go back from (the home page with nothing open): a mod that binds a mouse
     * button to it lets the click through then. An open window always takes it, also one that stays open:
     * a dialog busy with work, or one that Escape does not close; nothing under it moves. Unlike the key
     * it never leaves fullscreen. One call is one level: never call it in a loop, and not from a handler
     * of the Escape key, which the host answers itself. Call it on the press of the button
     * (`pointerdown`), before the host's own "press outside closes" handling takes a level of its own.
     * An older host has no `back`: check `folium.host.folium.minor >= 9` first.
     */
    back(): boolean;
    /**
     * Lets the user pick a local file; null when cancelled. With `persist`
     * the pick is remembered for this mod and the handle carries
     * a `grantId` for restoreFile.
     */
    pickFile(options?: { accept?: 'video' | 'audio' | 'image' | 'any'; persist?: boolean }): Promise<FoliumFileHandle | null>;
    /**
     * A file this mod picked with `persist`, as a fresh session
     * handle. Null when the grant is unknown to this mod or the file is gone.
     */
    restoreFile(grantId: string): Promise<FoliumFileHandle | null>;
    /** Forgets a persisted grant. URLs already handed out keep working this session. */
    releaseFile(grantId: string): Promise<void>;
    /**
     * Embeds an external page in `container` as a sandboxed iframe. The URL's
     * origin must be listed in the manifest `embedOrigins` (needs `net.embed`).
     */
    embed(container: HTMLElement, url: string, options?: { title?: string; allow?: string[] }): FoliumDisposer;
    /**
     * One of the host's icons as a new <svg> element the mod owns, from the icon set of
     * lucide-react 1.48, the version Folia bundles, named as on lucide.dev (e.g. "play", "skip-forward").
     * Resolves to null for a name that version does not have, including icons added in later lucide
     * releases. Works in every context, the export window included.
     */
    icon(name: string, options?: FoliumIconOptions): Promise<SVGSVGElement | null>;
}

/** Request options for `folium.net.fetch`. */
export interface FoliumFetchInit {
    /** Default `GET`. */
    method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE' | 'HEAD';
    /** Request headers. */
    headers?: Record<string, string>;
    /** Request body (text). */
    body?: string;
    /** Default 15000, at most 60000 (a source mod sets any). */
    timeoutMs?: number;
    /**
     * Folium 2, source mods only: `arrayBuffer` reads the body as bytes, for `arrayBuffer()` (an ordinary mod's
     * answers are text). Default `text`.
     */
    responseType?: 'text' | 'arrayBuffer';
    /** Folium 2, source mods only: the named partition the request goes through (as the main entry's `api.net.session`). */
    session?: string;
}

/**
 * A fully read response (body at most 5 MB, none for a source mod); `text` and `json` return synchronously.
 * Folium 2: a source mod's response also has `arrayBuffer()`.
 */
export interface FoliumFetchResponse {
    /** Status is 2xx. */
    readonly ok: boolean;
    /** HTTP status. */
    readonly status: number;
    /** HTTP status text. */
    readonly statusText: string;
    /** Response headers, lowercase names. */
    readonly headers: Readonly<Record<string, string>>;
    /** The body as text. */
    text(): string;
    /** The body parsed as JSON; throws on invalid JSON. */
    json<T = unknown>(): T;
    /**
     * Folium 2, source mods only: the body as bytes (asked with `responseType: 'arrayBuffer'`; otherwise the
     * text's UTF-8). An ordinary mod's response has none.
     */
    arrayBuffer?(): ArrayBuffer;
}

/**
 * `folium.lyrics`: the shared lyric helpers (FoliumLyricsHelpers, in both contexts), plus two members that
 * reach the displayed song's lyrics. Those two are unavailable in the export window: they throw
 * `lyrics-unavailable-in-export-context`.
 */
export interface FoliumLyricsService extends FoliumLyricsHelpers {
    /**
     * The lines on screen now; empty when there are none. For a mod that starts after `lyrics.loaded` fired:
     * read them once, then follow `lyrics.loaded`.
     */
    getLines(): readonly FoliumLine[];
    /**
     * Runs `lyrics.transform` again, now, and shows the result: on the displayed song's lyrics as they were
     * before any transform (the way the host does when it rebuilds lyrics on screen), or, when the song's
     * lyric load ended with none, on empty `lines` again. Does nothing while the song's lyrics are still
     * loading. Takes no arguments: the handlers decide. This is the way to supply lyrics that take time to
     * get, since the hook itself is synchronous: fetch or `parse` them, keep them keyed on the song, then
     * call `refresh()`. The result is the same song's lyrics rebuilt, not a new load: it is not announced as
     * `lyrics.loaded`. `getLines()` returns the new lines, and lyric mounts (visualizers, stage layers) get
     * them as a new mount.
     */
    refresh(): void;
}

/** `folium.net`. */
export interface FoliumNetService {
    /** Fetch through the host (no CORS limits); needs the `net.fetch` permission. */
    fetch(url: string, init?: FoliumFetchInit): Promise<FoliumFetchResponse>;
}

/**
 * Folium 1.7: who is signed in to one online source, as `folium.account.getState()` and the
 * `account.changed` event give it. Frozen.
 */
export interface FoliumAccountState {
    /** The source: an Omni provider id, as `FoliumSong.source` names it. */
    readonly providerId: string;
    /**
     * `signed-in`: an account is signed in. `signed-out`: nobody is, or the source has no accounts at all
     * (a mod's own source). `unknown`: the host has not found out yet, e.g. at start while it asks the
     * platform, or the platform could not be asked.
     */
    readonly status: 'signed-in' | 'signed-out' | 'unknown';
    /** What the host shows of the account: its nickname and avatar, nothing else. Null unless signed in. */
    readonly user: { readonly nickname: string; readonly avatarUrl?: string } | null;
    /**
     * An opaque key of the signed-in account, null unless signed in. The same account always has the same
     * key on this installation, across restarts; another account has another key. Key data of your own on
     * it, and drop what was kept under another key. It is no user id: it cannot be turned back into one.
     */
    readonly accountKey: string | null;
}

/**
 * Folium 1.7: `folium.account`, the sign-in state of the online sources. Needs no permission; it carries
 * no user id, cookie or token. Unavailable in the export window: `getState` throws
 * `account-unavailable-in-export-context`. An older host has no `folium.account`: check
 * `folium.host.folium.minor >= 7` first.
 */
export interface FoliumAccountService {
    /**
     * The state of one source; without `providerId`, of the source the host has selected now. Null for a
     * provider id the host does not know. Follow changes with the `account.changed` event.
     */
    getState(providerId?: string): FoliumAccountState | null;
}

/** Folium 1.7: a song's portable identity, as `FoliumSong.source` and `FoliumSong.id` give it. */
export interface FoliumSongKey {
    /** An Omni provider id (`FoliumSong.source`). */
    readonly source: string;
    /** The song id within that source (`FoliumSong.id`), as a string. */
    readonly id: string;
}

/**
 * Folium 1.7: one online source of the host, as `folium.omni.listProviders()` lists it. Frozen.
 * More `supports` flags may come in later minors; a flag that is absent reads as false.
 */
export interface FoliumOmniProviderInfo {
    /** The Omni provider id, as `FoliumSong.source` and `FoliumAccountState.providerId` name it. */
    readonly providerId: string;
    /** Full name, as the host's source switcher shows it. */
    readonly displayName: string;
    /** Short name, as the search overlay's source chip shows it. */
    readonly shortName: string;
    /** `host`: built into Folia. `mod`: registered by a mod (`omni.providers`, or Folium 2 `folium.sources`); gone while that mod is off. */
    readonly origin: 'host' | 'mod';
    /** Whether this is the source the host has selected now (what `searchSongs` uses without `providerId`). */
    readonly selected: boolean;
    /** False when the source is not set up in this host. True does not promise that a request succeeds. */
    readonly configured: boolean;
    /** What of `folium.omni` this source answers; a method on a source without its flag rejects `unsupported`. */
    readonly supports: {
        /** `searchSongs` can search it. */
        readonly search: boolean;
        /** `resolveSongs` can look its songs up by id. */
        readonly resolve: boolean;
        /** `getLyrics` can read its songs' lyrics. */
        readonly lyrics: boolean;
        /** `getAlbum`, and albums in `resolveCollection` / `getTracks`. */
        readonly albums: boolean;
        /** `getArtists`, and artists in `resolveCollection` / `getTracks` / `getArtistAlbums`. */
        readonly artists: boolean;
    };
}

/**
 * Folium 1.7: one page of a list `folium.omni` reads. Frozen. Ask for the next page with `nextCursor`;
 * sources page differently, so there is no offset to compute.
 */
export interface FoliumOmniPage<T> {
    /** The page, in the source's order; never more items than the `limit` asked for. */
    readonly items: readonly T[];
    /**
     * Pass it as `cursor` for the next page of the same list; null when the source has no more. Opaque, valid
     * for this session only, and a cursor not used for a while stops resolving (`stale-ref`): start again
     * without one. An album or an artist is the same list by its `source`, `kind` and `id`, whichever DTO of
     * it comes with the cursor (one read again by its key, say).
     */
    readonly nextCursor: string | null;
    /** The whole list's length when the source says it; null otherwise. */
    readonly total: number | null;
}

/**
 * Folium 1.7: what `resolveSongs` found for one key, in the order of the keys.
 * `found`: the song, with a `ref` for playSong and enqueue.
 * `not-found`: the source answered and has no such song.
 * `unsupported`: this host cannot look it up now: no source by that id (a mod's source while that mod is
 * off, a source of another Folia build), a source that is not online (`local`, `navidrome`, `stage`), or one
 * that cannot look songs up by id. This may change as sources come and go: keep the key.
 * `failed`: the lookup did not get an answer; `code` says why (never `unsupported`), and a later try may work.
 * Later minors may add statuses: treat one you do not know as `failed`.
 */
export type FoliumSongResolution =
    | { readonly status: 'found'; readonly song: FoliumSong }
    | { readonly status: 'not-found' }
    | { readonly status: 'unsupported' }
    | { readonly status: 'failed'; readonly code: FoliumOmniErrorCode };

/** Folium 1.7: what `describeSong` knows of an online song without asking its source. Frozen. */
export interface FoliumSongDetails {
    /** Duration in milliseconds; null when the source did not give it. */
    readonly durationMs: number | null;
    /** Cover image URL; null when there is none. */
    readonly coverUrl: string | null;
    /**
     * `playable`: the source marks nothing against it. `taken-down`: the source took it down. `restricted`:
     * the source marks it as limited (paying accounts, regions); whether it plays is found out when it is
     * played. `unknown`: the source says nothing either way. It is what the source told the account signed
     * in to it, so it may change with that account. Later minors may add values: treat one you do not know
     * as `unknown`.
     */
    readonly availability: 'playable' | 'taken-down' | 'restricted' | 'unknown';
    /** The song's public web page at its source; null when the source has none. */
    readonly pageUrl: string | null;
}

/**
 * Folium 1.7: an online song's lyrics, as `folium.omni.getLyrics` reads them. Frozen. `lines` and
 * `isWordByWord` mean what they mean for `folium.lyrics.parse`; a line's `isChorus` is the source's marking
 * or the host's detection from repeated lines.
 */
export interface FoliumOmniLyrics extends FoliumParsedLyrics {
    /** The source marks the song as instrumental. */
    readonly isPureMusic: boolean;
}

/** Folium 1.7: a portable key of an album or an artist, as `FoliumCollection` carries it. */
export interface FoliumCollectionKey {
    /** An Omni provider id (`FoliumCollection.source`). */
    readonly source: string;
    /** `album` or `artist`. */
    readonly kind: 'album' | 'artist';
    /** The id within that source and kind (`FoliumCollection.id`). */
    readonly id: string;
}

/**
 * Folium 1.7: an album or an artist at an online source. Frozen. Key data of your own on `source`, `kind`
 * and `id` together; `ref` is valid for this session only. Later minors may add kinds: treat a kind you do
 * not know as one you cannot read.
 */
export interface FoliumCollection {
    /** `album` or `artist`. */
    readonly kind: 'album' | 'artist';
    /** The Omni provider id. */
    readonly source: string;
    /** The id within the source and kind; `resolveCollection` takes it back. */
    readonly id: string;
    /** Its name. */
    readonly name: string;
    /** For an album, its artists joined with ` / `; '' for an artist or when unknown. */
    readonly artist: string;
    /** Cover or portrait URL; null when there is none. */
    readonly coverUrl: string | null;
    /** The source's description; null when it gives none. */
    readonly description: string | null;
    /** Songs on an album; null when unknown (a summary from a song or a list carries less). */
    readonly trackCount: number | null;
    /** An artist's albums; null when unknown. */
    readonly albumCount: number | null;
    /** An album's release time, milliseconds since the epoch; null when unknown. */
    readonly publishedAt: number | null;
    /** Opaque handle for getTracks / getArtistAlbums; valid for the session. */
    readonly ref: string;
}

/**
 * Folium 1.7: why a `folium.omni` call failed, as the rejection's `code` (and its message), or as a
 * `failed` resolution's `code`.
 * `unsupported`: the source does not answer this (its `supports` flag is false), or there is no such source.
 * `unavailable`: the source cannot take requests now (not set up, its service not running, or it refused).
 * `region-restricted`: the source does not answer from this region.
 * `not-signed-in` / `session-expired`: the source needs a signed-in account for this.
 * `vip-required`: only paying accounts may.
 * `rate-limited`: too many requests (see FoliumOmniService), or the source says so.
 * `network`: no answer in time, or a failure the source did not explain.
 * `account-changed`: the selected source or its account changed while the call was under way, so the
 * answer was dropped.
 * `stale-ref`: the DTO's `ref`, or the `cursor`, no longer resolves; read it again.
 * `aborted`: the call's `signal` aborted, or the mod stopped.
 * Later minors may add codes: treat one you do not know as `network`.
 */
export type FoliumOmniErrorCode =
    | 'unsupported'
    | 'unavailable'
    | 'region-restricted'
    | 'not-signed-in'
    | 'session-expired'
    | 'vip-required'
    | 'rate-limited'
    | 'network'
    | 'account-changed'
    | 'stale-ref'
    | 'aborted';

/**
 * Folium 1.7: `folium.omni`, the host's online music sources (Omni), read only: search, songs by id,
 * lyrics, albums and artists. Needs no permission. Requests are made as the account signed in to that
 * source in Folia. Songs come with a `ref`, so `folium.playback.playSong` and `enqueue` take them as they
 * are. Nothing here reads the signed-in account's own library, hands out audio URLs or changes anything at
 * a source.
 *
 * A song's `ref` is not its identity: the same song read twice (from the queue and from `resolveSongs`, say)
 * may come with different refs. Compare `source` and `id`.
 *
 * Each time the host has to ask a source for you counts once against this mod's allowance, shared with
 * `platform.raw`: currently 120 a minute (past it a call rejects `rate-limited`) and 8 at a time (past it a
 * call waits its turn). Looking up many songs may ask more than once; the host may answer from what it read
 * recently. The host may also limit requests per source across all mods, which rejects `rate-limited` too.
 * Requests to a source a mod provides (origin `mod`) count against the minute but never wait. A call that
 * gets no answer in a while rejects `network`. `aborted` (the call's `signal`, or the mod stopping) only
 * drops the answer: the request at the source may still run, and counts as under way until it ends.
 *
 * Main window only: in the export window the synchronous methods throw, and the others reject, an Error
 * whose message is `omni-unavailable-in-export-context` (it has no `code`). The main entry has no `omni`; ask
 * the client over `rpc`. An older host has no `folium.omni`: check `folium.host.folium.minor >= 7` first.
 * Async methods reject with an Error whose `code` is a FoliumOmniErrorCode, and with a TypeError
 * (`invalid-arguments: …`, no `code`) for malformed arguments, a song DTO without a `ref` included.
 */
export interface FoliumOmniService {
    /** The host's online sources, in the host's order. Synchronous; asks no source. */
    listProviders(): readonly FoliumOmniProviderInfo[];
    /**
     * Searches songs at `providerId`, or at the source the host has selected now. `query` is 1–200
     * characters after trimming. Without `cursor` it reads the first page; `limit` (default 30, at most 50)
     * is read only then, and later pages keep it. Song refs come from the host's shared pool (see
     * `playback.getQueue`): read the pages you show.
     */
    searchSongs(
        query: string,
        options?: { providerId?: string; cursor?: string; limit?: number; signal?: AbortSignal },
    ): Promise<FoliumOmniPage<FoliumSong>>;
    /**
     * Looks songs up by their portable identity (`FoliumSong.source` + `FoliumSong.id`), 1–50 keys a call;
     * resolves one FoliumSongResolution per key, in order. A key that fails does not fail the call; the
     * call rejects only for malformed arguments, the export window and `aborted`. A source without a way to
     * look many songs up at once is asked once per key: resolve the keys you are about to show. A song that
     * only existed on another device (a local file, a cloud upload, a source not installed here) may not
     * resolve, or may resolve to that source's public version. `not-found` comes only from the source's own
     * answer: a key whose request the source refused, or that this host cannot look up by that id yet, comes
     * back `failed`, so keep it. Nothing is played, and no audio address is fetched.
     */
    resolveSongs(keys: readonly FoliumSongKey[], options?: { signal?: AbortSignal }): Promise<readonly FoliumSongResolution[]>;
    /**
     * What the host knows of a song (by `ref`) without asking its source. Null for a song that is not
     * online, or whose `ref` no longer resolves. Synchronous.
     */
    describeSong(song: FoliumSong): FoliumSongDetails | null;
    /**
     * The lyrics of an online song (by `ref`), as its source gives them, parsed by the host. Mods'
     * `omni.lyricsResolved` hooks do not run for this read. Rejects `unsupported` for a song that is not
     * online or whose source has no lyrics.
     */
    getLyrics(song: FoliumSong, options?: { signal?: AbortSignal }): Promise<FoliumOmniLyrics>;
    /**
     * The album of an online song (by `ref`); null when its source has no album for it. May ask the source.
     * Rejects `unsupported` for a song that is not online or whose source has no albums.
     */
    getAlbum(song: FoliumSong, options?: { signal?: AbortSignal }): Promise<FoliumCollection | null>;
    /**
     * The artists of an online song (by `ref`) its source can open; empty when none. May ask the source.
     * Rejects `unsupported` for a song that is not online or whose source has no artists.
     */
    getArtists(song: FoliumSong, options?: { signal?: AbortSignal }): Promise<readonly FoliumCollection[]>;
    /**
     * An album or artist by its key, with the details its source gives; null when the source has none. A
     * source may also reject `unavailable` or `network` for an id it does not know.
     */
    resolveCollection(key: FoliumCollectionKey, options?: { signal?: AbortSignal }): Promise<FoliumCollection | null>;
    /**
     * A page of an album's songs, or of an artist's songs (in the source's order, most popular first for
     * most sources). Without `cursor` the first page; `limit` (default 50, at most 100) is read only then.
     */
    getTracks(
        collection: FoliumCollection,
        options?: { cursor?: string; limit?: number; signal?: AbortSignal },
    ): Promise<FoliumOmniPage<FoliumSong>>;
    /** A page of an artist's albums; paged as `getTracks`. */
    getArtistAlbums(
        artist: FoliumCollection,
        options?: { cursor?: string; limit?: number; signal?: AbortSignal },
    ): Promise<FoliumOmniPage<FoliumCollection>>;
    /**
     * Folium 2 (a `folium: 1` mod has none): a custom capability (`x.<mod id>.<name>@<version>`) of a source,
     * the very object its mod registered, or null where the source has none by that id (or is not there).
     * The host does not call into it, check it or time it: what it does is between the two mods. Synchronous.
     */
    capability(sourceId: string, id: string): unknown;
}

/** Folium 1.7: one band of the host's graphic equalizer, as `FoliumEqualizerState.bands` lists it. Frozen. */
export interface FoliumEqualizerBand {
    /** The band's frequency in Hz: the centre of a peaking band, the corner of a shelf. */
    readonly frequency: number;
    /**
     * `lowshelf` (the first band) lifts or cuts everything below its frequency, `highshelf` (the last band)
     * everything above it, `peaking` (the others) the frequencies around it. Later minors may add shapes:
     * read one you do not know as `peaking`.
     */
    readonly shape: 'lowshelf' | 'peaking' | 'highshelf';
}

/**
 * Folium 1.7: a built-in sound of the host, as the audio effects window lists it: `flat` (Level), `lofi`,
 * `radio`, `hall`, `vocal` and `bass` (Bass boost). Each is an equalizer curve together with a set of effects.
 * `setMode` takes each of these ids for all of Folium 1.x; later minors may add more.
 */
export type FoliumEqualizerPresetId = 'flat' | 'lofi' | 'radio' | 'hall' | 'vocal' | 'bass';

/**
 * Folium 1.7: one of the user's own saved sounds in the audio effects window (Custom 1 and Custom 2), each a
 * curve and a set of effects. `setMode` takes each of these ids for all of Folium 1.x; later minors may add more.
 */
export type FoliumEqualizerCustomId = 'custom1' | 'custom2';

/** Folium 1.7: a sound `folium.equalizer.setMode` can switch to: a built-in one, or one of the user's own. */
export type FoliumEqualizerUserMode =
    | { readonly kind: 'preset'; readonly id: FoliumEqualizerPresetId }
    | { readonly kind: 'custom'; readonly id: FoliumEqualizerCustomId };

/**
 * Folium 1.7: what the equalizer plays now. `preset` / `custom`: a sound the user chose (or a mod switched
 * to with `setMode`). `mod`: a curve a mod put in place with `applyCurve`, over the user's own effects;
 * `modId` names the mod. While that mod is disabled or removed the user's own sound plays, and the state
 * shows it; the curve comes back when the mod is enabled again. Later minors may add kinds: a mode you do
 * not know is one the user chose, so leave it be.
 */
export type FoliumEqualizerMode =
    | FoliumEqualizerUserMode
    | { readonly kind: 'mod'; readonly modId: string };

/**
 * Folium 1.7: the host's graphic equalizer as it is heard, as `folium.equalizer.getState()` and
 * `equalizer.changed` give it. Frozen. The user's custom sounds are not part of it, except the curve of the
 * one playing.
 */
export interface FoliumEqualizerState {
    /**
     * The processing switch of the audio effects window. While false the gains are kept but not heard, and
     * the effects are off too; the switch is the user's, and no `folium.equalizer` write turns it on.
     */
    readonly enabled: boolean;
    /** What plays now. */
    readonly mode: FoliumEqualizerMode;
    /** The gain of each band in dB, in the order of `bands`, from `minGain` to `maxGain`. Heard only while `enabled`. */
    readonly gains: readonly number[];
    /** The bands, lowest first: ten in Folium 1.7. The same frozen array on every read. */
    readonly bands: readonly FoliumEqualizerBand[];
    /** The lowest gain of a band in dB: -12 in Folium 1.7. */
    readonly minGain: number;
    /** The highest gain of a band in dB: 12 in Folium 1.7. */
    readonly maxGain: number;
    /**
     * Whether what plays goes through the host's own audio, where the equalizer sits. False during external
     * Stage playback (another player's now-playing, a Stage source with lyrics and no audio), and while an
     * online platform sounds the song in a player of its own (a page or a program of the platform's): the
     * equalizer has nothing to act on then. Its settings still apply once the host plays again.
     */
    readonly hostPlaysAudio: boolean;
    /**
     * False while the audio effects window is open: a write that would change something is refused
     * `panel-open` then, and `equalizer.changed` fires when the window closes. Later minors may add other
     * times it is false. The permission and the rate limit are not part of it.
     */
    readonly writable: boolean;
}

/**
 * Folium 1.7: who changed the equalizer, as `equalizer.changed` reports it. `user`: the user, in the audio
 * effects window. `command`: a host command (the command palette's sound commands). `mod`: a mod, through
 * `folium.equalizer`; compare `modId` with your own `folium.modId`. `host`: the host itself, with nobody
 * changing the sound (the sound left the host's own audio or came back to it, the audio effects window opened
 * or closed, the mod of the curve in place was disabled, removed or enabled again). Later minors may add
 * kinds: read one you do not know as `user`.
 */
export interface FoliumEqualizerChangeOrigin {
    /** Who it was. */
    readonly kind: 'user' | 'command' | 'host' | 'mod';
    /** The mod, for `mod`; null for the others. */
    readonly modId: string | null;
}

/**
 * Folium 1.7: why the host did not take a `folium.equalizer` write. `stopped`: this mod has stopped.
 * `unknown-mode`: this host has no such sound (one a later minor added). `panel-open`: the audio effects
 * window is open, so the user is at it; wait for `equalizer.changed` with `state.writable` true.
 * `rate-limited`: too many writes (see FoliumEqualizerService). When several apply, the first of these in
 * this order is given. A write that would change nothing is never refused for `panel-open` or `rate-limited`.
 * Later minors may add reasons: treat one you do not know as `rate-limited`, and try again later rather than
 * in a loop.
 */
export type FoliumEqualizerRefusal = 'stopped' | 'unknown-mode' | 'panel-open' | 'rate-limited';

/** Folium 1.7: the outcome of a `folium.equalizer` write; `state` is the equalizer after it. */
export type FoliumEqualizerWriteResult =
    | { readonly ok: true; readonly state: FoliumEqualizerState }
    | { readonly ok: false; readonly reason: FoliumEqualizerRefusal };

/**
 * Folium 1.7: `folium.equalizer`, the host's graphic equalizer (the bands of the audio effects window).
 * Reading needs no permission; `setMode`, `applyCurve` and `releaseCurve` need `equalizer.control`. A mod
 * gets the equalizer's settings, never its audio nodes. A write lands where the user's own choices do, so the
 * audio effects window and the sound follow it, and it is kept across restarts.
 *
 * No write changes the user's custom sounds or turns the processing switch on: while `enabled` is false a
 * write is kept but not heard. The user comes first: any choice the user makes in the audio effects window
 * (a sound, keeping a mod's curve as one of their own, going back to their own) ends a mod's curve, and
 * while that window is open writes are refused `panel-open`. Follow `equalizer.changed`: once its `origin`
 * is the user, a host command or another mod (not `host`, and not your own mod), step back: putting your
 * curve back after that overrides the user. The host tells the user which mod changed the sound.
 *
 * Every write that changes something is saved: write what you settled on rather than animating through it.
 * Currently a mod may make one such write a second and 20 a minute; past that a write is refused
 * `rate-limited`. A write changes nothing when the user's settings it would leave and the curve in place
 * are the same as now; such a write is accepted, does not count, and is never refused `panel-open` or
 * `rate-limited`. During an automix blend the host holds a mod's change back from the sound until the blend
 * has ended (`getState` reports it at once), and it glides a mod's gains in rather than switching them.
 *
 * Main window only: in the export window every method throws an Error whose message is
 * `equalizer-unavailable-in-export-context`. The main entry has no `equalizer`; ask the client over `rpc`.
 * An older host has no `folium.equalizer`: check `folium.host.folium.minor >= 7` first. Malformed arguments
 * throw a TypeError (`invalid-arguments: …`); a write without the permission throws
 * `permission-denied:equalizer.control`.
 */
export interface FoliumEqualizerService {
    /** The equalizer now, as it is heard. Synchronous; follow changes with `equalizer.changed`. */
    getState(): FoliumEqualizerState;
    /**
     * Switches to a built-in sound or to one of the user's own, as the command palette's sound commands do:
     * its curve and its effects together, and a mod's curve in place ends. Writes no custom sound and leaves
     * the processing switch as it is. Refused `unknown-mode` for a sound this host does not have. Needs
     * `equalizer.control`.
     */
    setMode(mode: FoliumEqualizerUserMode): FoliumEqualizerWriteResult;
    /**
     * Puts this mod's own curve in place, as mode `{ kind: 'mod' }`: 1 to `bands.length` finite gains in dB,
     * one per band from the lowest. Bands left out read 0; each gain is clamped to `minGain`–`maxGain` and
     * rounded to 0.1 dB, as `state.gains` then shows. The effects and the switch stay as the user had them.
     * The curve stays, across restarts and while this mod reloads, until the user or a mod changes the sound;
     * while this mod is disabled or removed the user's own sound plays, and the curve comes back when it is
     * enabled again. The user can go back to their own sound, or keep the curve as one of their own, from the
     * audio effects window. Needs `equalizer.control`.
     */
    applyCurve(gains: readonly number[]): FoliumEqualizerWriteResult;
    /**
     * Takes this mod's curve off and goes back to the user's own sound. True when this mod's curve was in
     * place; false otherwise, and nothing changes. Never refused for the rate or the open window.
     * Needs `equalizer.control`.
     */
    releaseCurve(): boolean;
}

/**
 * Folium 1.8: how many pixels the host's canvas and WebGL lyric styles draw, as a multiple of each style's own
 * default pixel density (for most, the screen's, capped at 2): below 1 draws fewer pixels (lighter, softer),
 * above 1 supersamples (sharper, heavier on the GPU). `setRenderQuality` takes each of these for all of
 * Folium 1.x; later minors may add more: read one you do not know as the nearest one you do.
 */
export type FoliumLyricRenderScale = 0.5 | 0.75 | 1 | 1.5 | 2;

/**
 * Folium 1.8: the antialiasing of the canvas and WebGL lyric styles. `auto`: each style's own default (some
 * use multisampling, some smooth in post-processing); `on` and `off` force it. `setRenderQuality` takes each
 * of these for all of Folium 1.x; later minors may add modes: read one you do not know as `auto`.
 */
export type FoliumLyricAntialias = 'auto' | 'on' | 'off';

/**
 * Folium 1.8: the host's global lyric render quality, the one level in Settings → Performance & motion, as
 * `folium.visualizer.getRenderQuality()` and `visualizer.renderQualityChanged` give it. Frozen. The canvas and
 * WebGL lyric styles follow it unless the user set an override in a style's own settings; those overrides
 * are not part of it, and no mod reads or writes them. Styles drawn with HTML and CSS do not use it.
 */
export interface FoliumLyricRenderQuality {
    /** The resolution, as a multiple of each style's own default pixel density. */
    readonly scale: FoliumLyricRenderScale;
    /** The antialiasing. */
    readonly antialias: FoliumLyricAntialias;
}

/**
 * Folium 1.8: who changed the render quality, as `visualizer.renderQualityChanged` reports it, and who changed
 * the mode, a mode's tuning or the beat effects, as the other `visualizer.*` events report it
 * (FoliumVisualizerChangeOrigin). `user`: anyone but a mod (the user in the settings, the player panel or the
 * command palette, or the host on the user's behalf: a mode picked at random for the song, an imported or
 * synced config). `mod`: a mod, through one of the `folium.visualizer.set*` methods; compare `modId` with your
 * own `folium.modId`. Later minors may add kinds: read one you do not know as `user`.
 */
export interface FoliumRenderQualityChangeOrigin {
    /** Who it was. */
    readonly kind: 'user' | 'mod';
    /** The mod, for `mod`; null for `user`. */
    readonly modId: string | null;
}

/**
 * Folium 1.8: why the host did not take a `setRenderQuality`. `stopped`: this mod has stopped.
 * `rate-limited`: too many writes (see FoliumVisualizerService). A write that would change nothing is never
 * refused `rate-limited`. Later minors may add reasons: treat one you do not know as `rate-limited`, and try
 * again later rather than in a loop.
 */
export type FoliumRenderQualityRefusal = 'stopped' | 'rate-limited';

/** Folium 1.8: the outcome of a `setRenderQuality`; `quality` is the render quality after it. */
export type FoliumRenderQualityWriteResult =
    | { readonly ok: true; readonly quality: FoliumLyricRenderQuality }
    | { readonly ok: false; readonly reason: FoliumRenderQualityRefusal };

/** Folium 1.8: who changed the mode, a mode's tuning or the beat effects; see FoliumRenderQualityChangeOrigin. */
export type FoliumVisualizerChangeOrigin = FoliumRenderQualityChangeOrigin;

/**
 * Folium 1.8: why the host did not take a `setMode`, `setTuning` or `setBeatEffects` (and, Folium 1.9, a
 * `setBackground` or `setAnimationIntensity`), as for `setRenderQuality` (FoliumRenderQualityRefusal):
 * `stopped` or `rate-limited`. Each kind of write has its own allowance (see FoliumVisualizerService). Treat
 * a reason you do not know as `rate-limited`.
 */
export type FoliumVisualizerWriteRefusal = FoliumRenderQualityRefusal;

/**
 * Folium 1.8: one key of a builtin mode's tuning that mods may read and write, as `listModes()` describes it,
 * with the same range or choices as the control in the mode's own settings. `number`: from `min` to `max`, a
 * value outside is clamped; with a `step`, a value lands on the nearest whole step from `min` (a count, say),
 * with none any value in the range is kept. `boolean`: a switch. `choice`: one of `options`. `defaultValue`:
 * the value before the user changed anything. A value `getTuning` reads may be one the key does not offer
 * (a choice left to the user, such as cappella's `custom` avatar, which needs a picture the user uploaded):
 * writing back the value the key holds is always taken. Later minors may add types: leave a key whose type you
 * do not know alone.
 */
export type FoliumTuningKeyInfo =
    | { readonly type: 'number'; readonly min: number; readonly max: number; readonly step: number | null; readonly defaultValue: number }
    | { readonly type: 'boolean'; readonly defaultValue: boolean }
    | { readonly type: 'choice'; readonly options: readonly string[]; readonly defaultValue: string };

/** Folium 1.8: a value of a mode's tuning key. */
export type FoliumTuningValue = number | boolean | string;

/** Folium 1.8: a builtin mode's tuning as mods see it: its declared keys (FoliumTuningKeyInfo) and their values now. Frozen. */
export type FoliumVisualizerTuning = Readonly<Record<string, FoliumTuningValue>>;

/**
 * Folium 1.8: what a beat effect of 智能动感模式 plays on. `beats`: the beat list of the track (Beat This!);
 * `drums`: the drum hits (the drum stem); `stems`: the drum hits and the vocal together. Later minors may add
 * sources: read one you do not know as `beats`.
 */
export type FoliumBeatEffectSource = 'beats' | 'drums' | 'stems';

/** Folium 1.8: a part of a beat effect with its own strength in place of the one (`parts`). */
export interface FoliumBeatEffectPartInfo {
    /** Stable: the key in FoliumBeatEffectState `parts` and FoliumBeatEffectPatch `parts`. */
    readonly key: string;
    /** Its name in the user's language. */
    readonly label: string;
}

/** Folium 1.8: a beat effect a builtin mode draws under 智能动感模式, as `listModes()` describes it. */
export interface FoliumBeatEffectInfo {
    /** Stable, `<mode>.<name>`, e.g. `sonnet.lensTear`. */
    readonly id: string;
    /** The mode that draws it. */
    readonly mode: string;
    /** Its name in the user's language, as the mode's settings show it. */
    readonly label: string;
    /** What it plays on. */
    readonly source: FoliumBeatEffectSource;
    /** Its parts, each with its own strength; empty for an effect with one strength. */
    readonly parts: readonly FoliumBeatEffectPartInfo[];
}

/** Folium 1.8: a lyric animation mode, as `folium.visualizer.listModes()` gives it. Frozen. */
export interface FoliumVisualizerModeInfo {
    /** The mode id: a builtin's (`sonnet`, `machi`) or a mod's (`mod:<modid>:<id>`). What `setMode` takes. */
    readonly id: string;
    /** Its name in the mode picker, in the user's language. */
    readonly label: string;
    /** `builtin` or `mod`. */
    readonly kind: 'builtin' | 'mod';
    /** The keys of its tuning mods may set with `setTuning`, by key; empty for a mode with none (every mod mode). */
    readonly tuning: Readonly<Record<string, FoliumTuningKeyInfo>>;
    /** The beat effects it draws under 智能动感模式; empty for a mode with none. */
    readonly beatEffects: readonly FoliumBeatEffectInfo[];
}

/** Folium 1.8: one beat effect's own setting, as `getBeatEffects()` gives it. */
export interface FoliumBeatEffectState {
    /** The effect, as FoliumBeatEffectInfo `id`. */
    readonly id: string;
    /** The mode that draws it. */
    readonly mode: string;
    /** Whether it plays (while 智能动感模式 is not `off`). */
    readonly on: boolean;
    /** Its strength, 0..2; 1 is the look it was made for. Unused for an effect with parts. */
    readonly strength: number;
    /** The strength of each of its parts, 0..2, by part key; empty for an effect with none. */
    readonly parts: Readonly<Record<string, number>>;
}

/**
 * Folium 1.8: the user's 智能动感模式 switch. `off`: no beat effect plays. `cached`: they play on tracks
 * already analysed, and nothing new is analysed. `on`: they play, and a track not yet analysed is analysed now
 * on the GPU, for the effects switched on in the mode on screen: an effect on `beats` runs the beat model, one
 * on `drums` or `stems` separates the drums, so switching such an effect on under `on` can start that work for
 * every new track. Read only: it is the user's (see FoliumVisualizerService). Later minors may add modes: read
 * one you do not know as `cached`.
 */
export type FoliumSmartBeatMode = 'off' | 'cached' | 'on';

/** Folium 1.8: the beat effects of every builtin mode, as `getBeatEffects()` and `visualizer.beatEffectsChanged` give them. Frozen. */
export interface FoliumBeatEffectsState {
    /** The user's 智能动感模式 switch; the effects play only while it is not `off`. */
    readonly smartBeat: FoliumSmartBeatMode;
    /** Every effect, in the order of the mode picker. */
    readonly effects: readonly FoliumBeatEffectState[];
}

/** Folium 1.8: a change to one beat effect: the fields given, the others as they are. */
export interface FoliumBeatEffectPatch {
    /** Whether it plays. */
    readonly on?: boolean;
    /** 0..2; a value outside is clamped. */
    readonly strength?: number;
    /** Strengths by part key, 0..2, each clamped; keys the effect has no part for are ignored. */
    readonly parts?: Readonly<Record<string, number>>;
}

/** Folium 1.8: the outcome of a `setMode`; `mode` is the mode after it. */
export type FoliumModeWriteResult =
    | { readonly ok: true; readonly mode: string }
    | { readonly ok: false; readonly reason: FoliumVisualizerWriteRefusal };

/**
 * Folium 1.8: the outcome of a `setTuning`: `tuning` is the mode's tuning after it (the values as they were
 * kept: clamped, rounded to a step, or changed with a key the mode's settings change together, as 云阶's
 * stagger moved past the other end takes that end along); `ignored` the keys of the patch
 * the mode does not let mods set.
 */
export type FoliumTuningWriteResult =
    | { readonly ok: true; readonly tuning: FoliumVisualizerTuning; readonly ignored: readonly string[] }
    | { readonly ok: false; readonly reason: FoliumVisualizerWriteRefusal };

/**
 * Folium 1.8: the outcome of a `setBeatEffects`: `state` is the beat effects after it; `ignored` the effect ids
 * of the patch no mode offers, and `<id>:<part>` for part keys the effect does not have.
 */
export type FoliumBeatEffectsWriteResult =
    | { readonly ok: true; readonly state: FoliumBeatEffectsState; readonly ignored: readonly string[] }
    | { readonly ok: false; readonly reason: FoliumVisualizerWriteRefusal };

/** Folium 1.9: a background type, as `folium.visualizer.listBackgrounds()` gives it. Frozen. */
export interface FoliumBackgroundInfo {
    /** The background id: a builtin's (`latent`, `monet`) or a mod's (`mod:<modid>:<id>`). What `setBackground` takes. */
    readonly id: string;
    /** Its name in the background picker, in the user's language. */
    readonly label: string;
    /** `builtin` or `mod`. */
    readonly kind: 'builtin' | 'mod';
}

/**
 * Folium 1.9: the animation intensity, the chip in the player panel: how lively the lyric styles and the
 * backgrounds move. `setAnimationIntensity` takes each of these for all of Folium 1.x; later minors may add
 * levels: read one you do not know as `normal`.
 */
export type FoliumAnimationIntensity = 'calm' | 'normal' | 'chaotic';

/** Folium 1.9: the outcome of a `setBackground`; `background` is the background type after it. */
export type FoliumBackgroundWriteResult =
    | { readonly ok: true; readonly background: string }
    | { readonly ok: false; readonly reason: FoliumVisualizerWriteRefusal };

/** Folium 1.9: the outcome of a `setAnimationIntensity`; `intensity` is the animation intensity after it. */
export type FoliumAnimationIntensityWriteResult =
    | { readonly ok: true; readonly intensity: FoliumAnimationIntensity }
    | { readonly ok: false; readonly reason: FoliumVisualizerWriteRefusal };

/** Folium 2.5: a scene, as `folium.visualizer.listScenes()` gives it. Frozen. */
export interface FoliumSceneInfo {
    /** The scene id: a builtin's (`cinema`), a mod's (`mod:<modid>:<id>`) or a data package's (`pkg:<id>`). What `setScene` takes. */
    readonly id: string;
    /** Its name in the scene picker, in the user's language. */
    readonly label: string;
    /** Whether the host can select it now. */
    readonly available: boolean;
}

/** Folium 2.5: the outcome of a `setScene`; `scene` is the scene after it, null for the plain player page. */
export type FoliumSceneWriteResult =
    | { readonly ok: true; readonly scene: string | null }
    | { readonly ok: false; readonly reason: FoliumVisualizerWriteRefusal };

/** Folium 2.5: the accents of a beat list, one entry per beat; only present when the host measured them. */
export interface FoliumBeatAccents {
    /** 0..1, how hard each beat hits. */
    readonly impact: readonly number[];
    /** Each band's share of the hit (sum 1). */
    readonly low: readonly number[];
    /** Each band's share of the hit (sum 1). */
    readonly mid: readonly number[];
    /** Each band's share of the hit (sum 1). */
    readonly high: readonly number[];
    /** Whether the beat's bar has rhythm; false for sustained sound only (no beat effect plays there). */
    readonly rhythmic: readonly boolean[];
    /** False for a beat the model counted between the felt beats (compound time, double tempo). */
    readonly pulse: readonly boolean[];
    /** 0.45..1, the track's dynamics scale. */
    readonly trackScale: number;
}

/**
 * Folium 2.5: one track's stored beat analysis, as `folium.analysis.getBeats()` gives it. Frozen. Reading never
 * starts an analysis: null when the track has none stored. The arrays are in beat order; `times` are seconds.
 */
export interface FoliumBeatAnalysis {
    /** The host's analysis key for the track (opaque; the key it is stored under). */
    readonly key: string;
    /** Every beat's time, in seconds. */
    readonly times: readonly number[];
    /** 0..1 how hard each beat hits; 1 for every beat when no accents were measured. */
    readonly strengths: readonly number[];
    /** 0 for a beat, 1 for a downbeat (the first beat of a bar). */
    readonly kinds: readonly number[];
    /** The downbeat times (a subset of `times`). */
    readonly downbeats: readonly number[];
    /** The accent details, when the host measured them; index-aligned with `times`. */
    readonly accents?: FoliumBeatAccents;
}

/**
 * Folium 2.5: one track's stored drum hits, as `folium.analysis.getDrums()` gives it. Frozen. Null from the
 * service when nothing is stored; a track analysed and found drumless has empty arrays.
 */
export interface FoliumDrumHits {
    /** The host's analysis key for the track (opaque; the key it is stored under). */
    readonly key: string;
    /** Hit times, in seconds. */
    readonly times: readonly number[];
    /** 0..1, how strong each hit is. */
    readonly strengths: readonly number[];
    /** 0 kick, 1 snare, 2 hat. Later minors may add kinds: read one you do not know as kick. */
    readonly kinds: readonly number[];
}

/**
 * Folium 2.5: one track's stored vocal envelope, as `folium.analysis.getVocalEnvelope()` gives it. Frozen. The
 * levels are 0..1 at 10 frames a second (100 ms each), the whole track's envelope.
 */
export interface FoliumVocalEnvelope {
    /** The host's analysis key for the track (opaque; the key it is stored under). */
    readonly key: string;
    /** Frames a second: 10. */
    readonly fps: number;
    /** The singing level of each frame, 0..1. */
    readonly levels: readonly number[];
}

/**
 * Folium 2.5: `folium.analysis`, the host's stored analysis of songs, read only. Needs no permission. Every read
 * is asynchronous and reads what the host has stored: it never starts an analysis or a separation. A song without
 * stored analysis - or a song DTO without the host's `ref` - answers null. With no argument it reads the displayed
 * song. Main window only: in the export window every method rejects `analysis-unavailable-in-export-context`.
 * An older host has no `folium.analysis`: check `folium.host.folium.minor >= 5` first.
 */
export interface FoliumAnalysisService {
    /** The stored beat analysis of `song`, or of the displayed song; null when none is stored. */
    getBeats(song?: FoliumSong): Promise<FoliumBeatAnalysis | null>;
    /** The stored drum hits of `song`, or of the displayed song; null when none is stored. */
    getDrums(song?: FoliumSong): Promise<FoliumDrumHits | null>;
    /** The stored 10 fps vocal envelope of `song`, or of the displayed song; null when none is stored. */
    getVocalEnvelope(song?: FoliumSong): Promise<FoliumVocalEnvelope | null>;
}

/**
 * Folium 1.8: `folium.visualizer`, the host's settings of the lyric display that mods may share: the global
 * lyric render quality (FoliumLyricRenderQuality), the lyric animation mode, the tuning of the builtin modes
 * (the keys each declares, FoliumTuningKeyInfo) and the beat effects of 智能动感模式; Folium 1.9 adds the
 * background type and the animation intensity; Folium 2.5 adds the scene. Reading needs no permission; each
 * kind of write needs its own: `setRenderQuality` `visualizer.renderQuality`, `setMode` `visualizer.mode`,
 * `setTuning` `visualizer.tuning`, `setBeatEffects` `visualizer.beatEffects`, `setBackground`
 * `visualizer.background`, `setAnimationIntensity` `visualizer.animationIntensity`, `setScene`
 * `visualizer.scene`. A write is the
 * same as the user making the change in the settings or the player panel: what shows the setting changes with
 * it, the styles follow it (a style may rebuild its renderer for it), and it is kept across restarts. A style's
 * own render override, its picture-cost settings (resolution, render quality) and the 智能动感模式 switch
 * (`off` / `cached` / `on`, which decides whether tracks may be analysed on the GPU at all) stay the user's: mods
 * read them at most, and never write them. Under `on`, though, the effects a mod switches on decide which
 * analysis runs (FoliumSmartBeatMode): switch on only the effects you mean the picture to have.
 *
 * The settings are the user's: follow the `visualizer.*Changed` events, and once an `origin` is the user (or
 * another mod), step back rather than writing yours again. Every write that changes something is saved and
 * can make the styles rebuild: write what you settled on, never animate through it. Each kind of write has
 * its own allowance per mod: currently one counted write a second and 20 a minute; past that a write is
 * refused `rate-limited`. A write that changes nothing is accepted, does not count and is never refused
 * `rate-limited`.
 *
 * Main window only: in the export window every method throws an Error whose message is
 * `visualizer-unavailable-in-export-context` (a visualizer of yours that also renders there checks
 * `folium.env.context` first). The main entry has no `visualizer`; ask the client over `rpc`. An older host
 * has no `folium.visualizer`: check `folium.host.folium.minor >= 8` first (`>= 9` for the background and the
 * animation intensity, `>= 5` for the scene in Folium 2.5). Malformed arguments throw a
 * TypeError (`invalid-arguments: …`); a write without its permission throws `permission-denied:<permission>`.
 */
export interface FoliumVisualizerService {
    /** The global lyric render quality now. Synchronous; follow changes with `visualizer.renderQualityChanged`. */
    getRenderQuality(): FoliumLyricRenderQuality;
    /**
     * Changes the global lyric render quality: the fields `patch` has, the others as they are. A `scale` or an
     * `antialias` this contract does not list throws a TypeError, and so does a `patch` that is no object;
     * other keys are ignored, and `{}` changes nothing. Needs `visualizer.renderQuality`.
     */
    setRenderQuality(patch: Partial<FoliumLyricRenderQuality>): FoliumRenderQualityWriteResult;
    /**
     * The lyric animation modes there are now, builtin and from mods, in the order of the mode picker, each with
     * the tuning keys and the beat effects it offers. Frozen; a mod mode comes and goes with its mod.
     */
    listModes(): readonly FoliumVisualizerModeInfo[];
    /** The mode on screen now. Synchronous; follow changes with `visualizer.modeChanged`. */
    getMode(): string;
    /**
     * Switches to the mode `id` (one of `listModes()`), as the user does in the player panel, without the
     * "switched" notice: like the player panel it also switches off "a random mode for every song". An `id` that
     * is not a mode now throws a TypeError. Switching to the mode on screen changes nothing, unless "a random
     * mode for every song" is on: then it switches that off, as the player panel does. While that setting is on,
     * the host picks a mode for each new song itself, and `visualizer.modeChanged` reports the pick as `user`.
     * Needs `visualizer.mode`.
     */
    setMode(id: string): FoliumModeWriteResult;
    /**
     * The tuning of builtin mode `mode` now: the keys `listModes()` lists for it, frozen. A mode that is none now
     * throws a TypeError; a mode with no such keys (every mod mode) gives `{}`. Follow changes with
     * `visualizer.tuningChanged`.
     */
    getTuning(mode: string): FoliumVisualizerTuning;
    /**
     * Changes the tuning of builtin mode `mode`, as its settings do: the keys `patch` has, the others as they
     * are, whether or not the mode is on screen. A key the mode does not offer is ignored (`ignored`); a value
     * of the wrong type, a number that is not finite, a choice not listed, or a `patch` that is no object throws
     * a TypeError, and nothing is written. A number outside its range is clamped; the value a key holds now is
     * taken as it is, so a tuning `getTuning` read writes back unchanged. `{}` changes nothing. Needs
     * `visualizer.tuning`.
     */
    setTuning(mode: string, patch: Readonly<Record<string, FoliumTuningValue>>): FoliumTuningWriteResult;
    /** The beat effects of every builtin mode now, and the user's 智能动感模式 switch. Follow changes with `visualizer.beatEffectsChanged`. */
    getBeatEffects(): FoliumBeatEffectsState;
    /**
     * Changes beat effects, as each mode's settings do: `patch` is FoliumBeatEffectPatch by effect id, the
     * fields given, the others as they are. An id no mode offers is ignored (`ignored`), and so is a part key the
     * effect has no part for; an `on` that is no boolean, a strength that is no finite number, or a patch that
     * is no object throws a TypeError, and nothing is written. Never changes the 智能动感模式 switch. `{}`
     * changes nothing. Needs `visualizer.beatEffects`.
     */
    setBeatEffects(patch: Readonly<Record<string, FoliumBeatEffectPatch>>): FoliumBeatEffectsWriteResult;
    /**
     * Folium 1.9: the background types there are now, builtin and from mods, in the order of the background
     * picker. Frozen; a mod background comes and goes with its mod.
     */
    listBackgrounds(): readonly FoliumBackgroundInfo[];
    /**
     * Folium 1.9: the background type the user has picked. Synchronous; follow changes with
     * `visualizer.backgroundChanged`. A mod's background can stay picked after its mod stopped (the host draws
     * its default one meanwhile), so the id may be none of `listBackgrounds()` for that time.
     */
    getBackground(): string;
    /**
     * Folium 1.9: switches to the background type `id` (one of `listBackgrounds()`), as the user does in the
     * background picker. An `id` that is not a background now throws a TypeError. The type only: what a type
     * draws from (the picture of `monet`, the list of `url`, each type's own options) stays as the user set
     * it, so a type the user never set up draws its empty state. Needs `visualizer.background`.
     */
    setBackground(id: string): FoliumBackgroundWriteResult;
    /** Folium 1.9: the animation intensity now. Synchronous; follow changes with `visualizer.animationIntensityChanged`. */
    getAnimationIntensity(): FoliumAnimationIntensity;
    /**
     * Folium 1.9: sets the animation intensity, as the chip in the player panel does. A value this contract
     * does not list throws a TypeError. While the app is still starting (no theme on screen yet) it throws
     * an Error whose message is `visualizer-unavailable-in-main-context`, as `folium.ui` does then: write
     * from an event or a user action rather than straight from `activate`. Needs
     * `visualizer.animationIntensity`.
     */
    setAnimationIntensity(value: FoliumAnimationIntensity): FoliumAnimationIntensityWriteResult;
    /**
     * Folium 2.5: the scenes there are now, builtin and from mods or data packages, in the order of the scene
     * picker; every one listed is selectable. The plain player page (no scene) is not listed: `setScene(null)`
     * picks it. Frozen. A scene comes and goes with its mod or package.
     */
    listScenes(): readonly FoliumSceneInfo[];
    /**
     * Folium 2.5: the scene picked now, or null for the plain player page. Synchronous; follow changes with
     * `visualizer.sceneChanged`. A mod's scene can stay picked after its mod stopped, so the id may be none of
     * `listScenes()` for that time.
     */
    getScene(): string | null;
    /**
     * Folium 2.5: switches to scene `id` (one of `listScenes()`), or to the plain player page with null, as the
     * scene row in the player panel does. An id that is no scene now throws a TypeError. The scene's own quality,
     * settings and seat map stay as the user set them. Needs `visualizer.scene`.
     */
    setScene(id: string | null): FoliumSceneWriteResult;
}

// ---------------------------------------------------------------- Experimental

/** EXPERIMENTAL (`player.layout`): a rectangle in viewport CSS pixels. */
export interface FoliumLayoutRect {
    /** Left edge. */
    readonly left: number;
    /** Top edge. */
    readonly top: number;
    /** Width. */
    readonly width: number;
    /** Height. */
    readonly height: number;
}

/** EXPERIMENTAL (`player.layout`): a native control or its interactive reveal region; no internal ids. */
export interface FoliumPlayerObstacle {
    /** Coarse purpose; future hosts may add roles. */
    readonly role: 'navigation' | 'window' | 'playback' | 'now-playing' | 'panel' | 'notification' | (string & {});
    /** Hidden controls still reserve the pointer region that reveals them. */
    readonly kind: 'control' | 'reveal-area';
    /** Occupied rectangle. */
    readonly rect: FoliumLayoutRect;
}

/** EXPERIMENTAL (`player.layout`): immutable snapshot; identity is stable until geometry changes. */
export interface FoliumPlayerLayout {
    /** Live-player bounds in viewport CSS pixels. */
    readonly bounds: FoliumLayoutRect;
    /** Four safe edge distances in CSS pixels, relative to bounds. */
    readonly insets: Readonly<{ top: number; right: number; bottom: number; left: number }>;
    /** Regions to avoid; not guaranteed complete. Count, order and roles are not compatibility promises; native ids stay private. */
    readonly obstacles: readonly FoliumPlayerObstacle[];
}

/** EXPERIMENTAL (`remote.actions`). Append-only buttons; native remote controls stay unchanged. */
export interface FoliumRemoteActionDef {
    /** Local action id; the host adds the owning mod and registration prefix. */
    id: string;
    /** Localized button label and accessible name. */
    label: FoliumLabel;
    /** Lucide icon name in kebab-case. */
    icon: string;
    /** Prevents invocation while true. */
    disabled?: boolean;
    /** Toggle state exposed through aria-pressed. */
    pressed?: boolean;
    /** Optional nonnegative finite count. */
    count?: number;
    /** Host-defined visual emphasis. */
    tone?: 'normal' | 'alert';
    /** `track` (default) expires when the displayed song changes; `session` survives a song change. */
    scope?: 'track' | 'session';
    /** Runs in the main window through the host's remote bridge. */
    run(): void | Promise<void>;
}

/** EXPERIMENTAL (`remote.actions`). Current playback context for additional buttons. */
export interface FoliumRemoteActionsContext {
    /** Currently displayed song, or null when no song is displayed. */
    readonly song: FoliumSong | null;
    /** Playback state of the displayed song. */
    readonly state: FoliumPlaybackState;
}

/** EXPERIMENTAL (`remote.actions`). A group of buttons appended after native remote controls. */
export interface FoliumRemoteActionsDef {
    /** Local registration id; the host adds the owning mod prefix. */
    id: string;
    /** Order among mod groups only; native buttons cannot be reordered. */
    order?: number;
    /** Buttons for the current context. The per-mod limit is not yet finalized. */
    actions(context: FoliumRemoteActionsContext): readonly FoliumRemoteActionDef[];
}

/** EXPERIMENTAL (`remote.actions`). Owns one additional remote-button registration. */
export interface FoliumRemoteActionsHandle extends FoliumRegistryHandle {
    /** Re-evaluates actions and refreshes the remote window without changing native buttons. */
    invalidate(): void;
}

/** EXPERIMENTAL (`omni.providers`): a song as a mod provider describes it. */
export interface FoliumProviderSong {
    /** Song id within this provider. */
    id: string;
    /** Song title. */
    title: string;
    /** Artist names. */
    artists: string[];
    /** Album name. */
    album?: string;
    /** Cover image URL. */
    coverUrl?: string;
    /** Duration in milliseconds. */
    durationMs?: number;
}

/** Audio quality levels an Omni provider may be asked for. */
export type FoliumAudioQuality = 'standard' | 'high' | 'lossless' | 'hires';

/**
 * EXPERIMENTAL (`omni.providers`): an online music source. The host adapts it
 * to its provider contract; songs from it play, queue and show lyrics like any
 * online song. Use folium.net.fetch for network access.
 */
export interface FoliumOmniProviderDef {
    /** Local provider id. */
    id: string;
    /** Full name: the second line of the source's row in the home provider switcher. */
    displayName: string;
    /**
     * Short name: the switcher row, the search overlay's source chip and the home placeholder title; its
     * first character is the avatar badge. Defaults to `displayName`.
     */
    shortName?: string;
    /** Search songs; `page` is offset-based. */
    search?(query: string, page: { limit: number; offset: number }): Promise<{ items: FoliumProviderSong[]; hasMore: boolean; total?: number }>;
    /** One song by id. */
    getSong?(id: string): Promise<FoliumProviderSong | null>;
    /** A playable URL for the song at a quality. */
    getAudioUrl?(song: FoliumProviderSong, quality: FoliumAudioQuality): Promise<{ url: string; expiresAt?: number } | null>;
    /**
     * Lyrics for a song, as raw text the host parses (FoliumLyricsResult), or the deprecated Folium 1.3
     * plain-LRC shape. Null when there are none.
     */
    getLyrics?(song: FoliumProviderSong): Promise<FoliumLyricsResult | FoliumLegacyLyricsResult | null>;
}

/** Folium 1.7: a JSON value, as `platform.raw` request parameters take them. */
export type FoliumJsonValue = string | number | boolean | null | FoliumJsonValue[] | { [key: string]: FoliumJsonValue };

/** Folium 1.7: EXPERIMENTAL (`platform.raw`): the backend library the host pins for a platform. */
export interface FoliumPlatformBackend {
    /** The library's package name. */
    readonly name: string;
    /** Its version, as the host pins it; raw answers follow it. */
    readonly version: string;
}

/** Folium 1.7: EXPERIMENTAL (`platform.raw`): what `describe` says of one platform. */
export interface FoliumPlatformDescription {
    /** Whether the platform's endpoints can be called through `request`. */
    readonly supported: boolean;
    /** The pinned backend library; only when supported. */
    readonly backend?: FoliumPlatformBackend;
}

/** Folium 1.7: EXPERIMENTAL (`platform.raw`): what `request` resolves to. */
export interface FoliumPlatformResponse {
    /** The platform's own JSON answer, credential fields (cookies, tokens) taken out at any depth. */
    readonly body: unknown;
    /** The `accountKey` of the account the request was made as (`folium.account`); null when nobody is signed in. */
    readonly accountKey: string | null;
}

/**
 * Folium 1.7: EXPERIMENTAL (`platform.raw`): why a `request` failed, as the rejection's `code` (and its
 * message). `permission-denied:<permission>`: mod.json lacks `platform.<id>.read` (or, for an endpoint
 * that changes the account, `platform.<id>.write`). `endpoint-denied`: the platform's table of endpoints
 * does not open this one (sign-in, session and credential endpoints never are, and neither is any endpoint
 * the table does not list). `unsupported`: the platform has no raw endpoints in this host.
 * `not-signed-in` / `session-expired`: the endpoint needs a signed-in account and there is none, or its
 * session ran out. `vip-required`: the platform answers that only paying accounts may. `rate-limited`:
 * too many requests, from this mod (currently 120 a minute per mod, shared with `folium.omni`; past 8 at a
 * time a request waits for one of them to finish instead of failing) or as the platform says.
 * `network`: the platform could not be reached or did not answer in time. `account-changed`: the account
 * signed out or changed while the request was under way, so the answer was dropped. `aborted`: the
 * request's `signal` aborted, or the mod stopped (a request still under way then is aborted by the host).
 */
export type FoliumPlatformErrorCode =
    | `permission-denied:${string}`
    | 'endpoint-denied'
    | 'unsupported'
    | 'not-signed-in'
    | 'session-expired'
    | 'vip-required'
    | 'rate-limited'
    | 'network'
    | 'account-changed'
    | 'aborted';

/**
 * Folium 1.7: EXPERIMENTAL (manifest `experimental: ["platform.raw"]`), as
 * `folium.experimental['platform.raw']`; main window only. A fallback for what Omni does not offer yet:
 * it calls a platform's own backend endpoints as the account signed in to Folia, for capabilities only
 * that platform has (listening records, say). Where Omni offers the same, use Omni: the host says so in
 * the developer log, and where `folium.omni` offers the same, use it. Answers are the platform's raw JSON
 * and follow the backend library the host pins (`describe`), so they can change with any Folia release;
 * nothing about them is promised.
 *
 * The host never hands out the session: the request goes through Omni and the platform's adapter, which
 * add it, and credential fields are taken out of the answer. Parameters the backend reads as options of the
 * request (the session, a proxy, the source IP and the like) are set by the host alone. Platform ids are
 * Omni provider ids; only a platform `describe` supports takes `platform.<id>.*` permissions.
 */
export interface FoliumPlatformService {
    /** Whether a platform can be called through `request`, with its backend library's name and version. */
    describe(providerId: string): FoliumPlatformDescription;
    /**
     * Calls one endpoint of the platform: `endpoint` is the pinned backend's own name for it (a module
     * name such as `user_record`). `params` are the endpoint's parameters; an endpoint
     * about the signed-in user gets that user's id when `params` leaves it out, so a mod never needs it.
     * Reading endpoints need the `platform.<id>.read` permission; endpoints that change the account need
     * `platform.<id>.write` as well. Rejects with an Error whose `code` is a FoliumPlatformErrorCode, and
     * with a TypeError for malformed arguments (`params` must be a plain object of JSON values, its names
     * letters, digits and `_`, at most 16 KB as JSON; a parameter the platform's backend writes into the
     * path of its own request, such as an id, takes only the format the platform's table gives it, digits
     * for ids).
     */
    request(
        providerId: string,
        endpoint: string,
        params?: Record<string, FoliumJsonValue>,
        options?: { signal?: AbortSignal },
    ): Promise<FoliumPlatformResponse>;
}

// ---------------------------------------------------------------- Shared helpers

/** One word from `folium.lyrics.segmentWords`. */
export interface FoliumWordSegment {
    /** The segment text. */
    segment: string;
    /** UTF-16 offset of the segment in the line's `fullText`. */
    index: number;
    /** False for whitespace and punctuation-only segments. */
    isWordLike: boolean;
}

/** A keyword-colored span of a line's `fullText` (UTF-16 offsets, end exclusive). */
export interface FoliumWordColorRange {
    /** Start offset in `fullText` (UTF-16). */
    startOffset: number;
    /** End offset, exclusive. */
    endOffset: number;
    /** CSS color from `wordColors`. */
    color: string;
    /** Longer and more specific matches rank higher. */
    priority: number;
}

/**
 * The pure lyric helpers builtin modes share, so a mod lays out,
 * times and colors lines exactly as they do. Available in both contexts.
 */
export interface FoliumLyricsHelpers {
    /** When the host stops showing the line: `renderHints.renderEndTime`. -Infinity for null. */
    getLineRenderEndTime(line: FoliumLine | null | undefined): number;
    /** The user's saved split when valid, otherwise Folia's default word segmentation (icu-folia: Intl.Segmenter with jieba for Chinese and BudouX for Japanese; plain Intl.Segmenter until it has loaded). */
    segmentWords(line: Pick<FoliumLine, 'fullText' | 'wordSegments'>): FoliumWordSegment[];
    /** With no active line (index -1): the last line already over, for subtitles in gaps. */
    getRecentCompletedLine(lines: readonly FoliumLine[], lineIndex: number, time: number): FoliumLine | null;
    /** The next line: after the active one, or the first still ahead when none is active. */
    getUpcomingLine(lines: readonly FoliumLine[], lineIndex: number, time: number): FoliumLine | null;
    /** Up to `count` (default 2) lines after the active one; empty when none is active. */
    getUpcomingLines(lines: readonly FoliumLine[], lineIndex: number, count?: number): FoliumLine[];
    /** Non-overlapping keyword color spans of `fullText` for `theme.wordColors`. */
    buildWordColorRanges(fullText: string, wordColors: FoliumTheme['wordColors']): FoliumWordColorRange[];
    /** The keyword color of one word, or `fallbackColor`. */
    resolveWordColor(
        wordText: string,
        wordColors: FoliumTheme['wordColors'],
        fallbackColor: string,
        options?: { cjkMatchMode?: 'target-contains-token' | 'bidirectional-contains' | 'exact' },
    ): string;
    /**
     * Parses a lyric document with the host's local lyric file pipeline, off the main thread.
     * Rejects with a TypeError (`invalid-lyrics-track`) when the track is malformed.
     */
    parse(track: FoliumLyricsTrack): Promise<FoliumParsedLyrics>;
    /**
     * Folium 2: whether a lyric text is only the "instrumental, please enjoy" notice, by the host's own rule (the
     * one its lyric display and its platforms use). For a source's `lyrics@1` answer (`isPureMusic`). Synchronous.
     */
    isPureMusicText(text: string | null | undefined): boolean;
}

/**
 * Folium 1.10: one side (light or dark) of a theme a mod hands to `folium.theme.apply`. Every field may be
 * left out; one left out takes the host's default. Texts (names, descriptions, words, icons) are cut to 200
 * characters. Colors are hex (`#rgb` or `#rrggbb`); any other color
 * is a malformed argument. `name` defaults to the mod's name. The animation intensity, the fonts and
 * `isDaylight` are not taken from it: the intensity and the fonts stay the user's, and the side says which
 * mode it is for. A FoliumTheme (from `getCurrent` or `fromColors`) is accepted as it is.
 */
export interface FoliumThemeInput {
    /** Theme name, shown where the host names the theme. */
    name?: string;
    /** Background color. */
    backgroundColor?: string;
    /** Color of lyric text. */
    primaryColor?: string;
    /** Color for highlights. */
    accentColor?: string;
    /** Color for secondary text. */
    secondaryColor?: string;
    /** Keyword colors, each a word and a hex color; at most 64 are kept. */
    wordColors?: readonly { readonly word: string; readonly color: string }[];
    /** Decorative icon names; at most 12 are kept. */
    lyricsIcons?: readonly string[];
    /** Theme description. */
    description?: string;
}

/** Folium 1.10: a theme for both modes, as `folium.theme.apply` takes it. */
export interface FoliumDualThemeInput {
    /** The side shown in light (daylight) mode. */
    readonly light: FoliumThemeInput;
    /** The side shown in dark mode. */
    readonly dark: FoliumThemeInput;
}

/**
 * Folium 1.10: a theme for both modes from the host, as `folium.theme.fromColors` makes it. Frozen. Each side
 * is a full FoliumTheme (`isDaylight` true on `light`, false on `dark`).
 */
export interface FoliumDualTheme {
    /** The side for light (daylight) mode. */
    readonly light: FoliumTheme;
    /** The side for dark mode. */
    readonly dark: FoliumTheme;
}

/**
 * Folium 1.10: whose theme is on screen, as `folium.theme.getOverride()` and `theme.overrideChanged` give it.
 * Frozen.
 */
export interface FoliumThemeOverride {
    /** The mod whose theme is laid over the song's theme (compare it with your own `folium.modId`); null when none is. */
    readonly modId: string | null;
    /**
     * False while the user prefers their custom theme (the custom theme preference in the player panel): an
     * `apply` that would change something is refused `custom-preferred` then, and `theme.overrideChanged`
     * fires when it turns true again. Later minors may add other times it is false. The permission and the
     * rate limit are not part of it.
     */
    readonly writable: boolean;
}

/**
 * Folium 1.10: who changed the theme override, as `theme.overrideChanged` reports it. `user`: the user chose a
 * theme themselves (a theme source, the default or their custom theme, a theme they save or edit, a theme
 * they generate on request), which ends any mod's theme. `mod`: a mod, through `apply` or `release`; compare
 * `modId` with your own `folium.modId`. `host`: the host itself, with nobody choosing a theme (the mod of the
 * theme in place was disabled or removed, or the user's custom theme preference came on or off). Later minors
 * may add kinds: read one you do not know as `user`.
 */
export interface FoliumThemeOverrideChangeOrigin {
    /** Who it was. */
    readonly kind: 'user' | 'host' | 'mod';
    /** The mod, for `mod`; null for the others. */
    readonly modId: string | null;
}

/**
 * Folium 1.10: why the host did not take a `folium.theme.apply`. `stopped`: this mod has stopped.
 * `custom-preferred`: the user prefers their custom theme; wait for `theme.overrideChanged` with `writable`
 * true. `rate-limited`: too many writes (see FoliumThemeHelpers). When several apply, the first of these in
 * this order is given. A write that would change nothing is never refused for `custom-preferred` or
 * `rate-limited`. Later minors may add reasons: treat one you do not know as `rate-limited`, and try again
 * later rather than in a loop.
 */
export type FoliumThemeRefusal = 'stopped' | 'custom-preferred' | 'rate-limited';

/** Folium 1.10: the outcome of a `folium.theme.apply`; `override` is whose theme is on screen after it. */
export type FoliumThemeWriteResult =
    | { readonly ok: true; readonly override: FoliumThemeOverride }
    | { readonly ok: false; readonly reason: FoliumThemeRefusal };

/**
 * `folium.theme`: theme resolution builtin modes use (available in both contexts) and, Folium 1.10, the theme
 * on screen: read it, make a theme from colors, and lay a theme of your own over the song's theme.
 *
 * A mod's theme is a layer over the song's theme, not a theme of the user's: it is not saved as the user's
 * custom theme or as the song's theme, is not synced, and lasts for this run only (apply it again when your
 * mod starts). It stays while songs change, over the song themes the host restores or generates on its own.
 * The user comes first: any theme the user chooses themselves (a theme source in the player panel, the
 * default or their custom theme, a theme they save or edit, a theme they generate on request) ends it, and
 * while the user prefers their custom theme no mod's theme is shown. Follow `theme.overrideChanged`: once its
 * `origin` is the user or another mod, step back; applying your theme again at once overrides the user. The
 * theme ends too when its mod is disabled or removed. The host tells the user which mod took the theme over,
 * and the player panel offers to take it off.
 *
 * Every `apply` that changes something counts: currently one a second and 20 a minute per mod; past that it
 * is refused `rate-limited`. An `apply` that changes nothing (the same theme from the same mod) is accepted,
 * does not count and is never refused `custom-preferred` or `rate-limited`. Apply what you settled on, not
 * every step of a fade.
 *
 * `getCurrent`, `getOverride`, `apply` and `release` are main window only: in the export window they throw an
 * Error whose message is `theme-unavailable-in-export-context`. `apply` and `release` need `theme.write`, and
 * throw `permission-denied:theme.write` without it. Malformed arguments throw a TypeError
 * (`invalid-arguments: …`). An older host has none of the Folium 1.10 members: check
 * `folium.host.folium.minor >= 10` first.
 */
export interface FoliumThemeHelpers {
    /** CSS font-family value for lyric text. */
    resolveFontStack(theme: Pick<FoliumTheme, 'fontStyle' | 'fontFamily' | 'fontFamilyStack'>): string;
    /** CSS font-family value for translations and subtitles. */
    resolveTranslationFontStack(theme: Pick<FoliumTheme, 'fontStyle' | 'fontFamily' | 'fontFamilyStack'>): string;
    /** The theme's weight, normalized, or `fallback`. */
    resolveFontWeight(theme: Pick<FoliumTheme, 'fontWeight'> | null | undefined, fallback: number): number;
    /**
     * Folium 1.10: the theme on screen now, in the app's current mode, as `theme.changed` gives it. A mount
     * reads the same from its context; this is for code with no mount. Before the first screen (while
     * `activate` runs) it is the host's default dark theme: follow `theme.changed` for the real one. Main
     * window only.
     */
    getCurrent(): FoliumTheme;
    /** Folium 1.10: whose theme is on screen, and whether `apply` may change it now. Main window only. */
    getOverride(): FoliumThemeOverride;
    /**
     * Folium 1.10: a theme for both modes from 1 to 8 hex colors, the most prominent first, made the way the
     * host makes a theme from a song's cover (the cover theme source): hues kept close to the ones given,
     * text pushed to a readable contrast. Hand it to `apply` as it is, or change it first. The name and
     * description are picked at random from the host's tables, so two calls may name the same colors
     * differently. Pure: available in both contexts, needs no permission.
     */
    fromColors(colors: readonly string[]): FoliumDualTheme;
    /**
     * Folium 1.10: lays this mod's theme over the song's theme: the light side in light mode, the dark side
     * in dark mode. Replaces this mod's theme in place, or another mod's. It stays until the user chooses a
     * theme, another mod applies one, this mod releases it, or this mod is disabled or removed. Needs
     * `theme.write`.
     */
    apply(theme: FoliumDualThemeInput): FoliumThemeWriteResult;
    /**
     * Folium 1.10: takes this mod's theme off; the song's theme shows again. True when this mod's theme was on
     * screen; false otherwise, and nothing changes. Never refused for the rate or the custom theme preference.
     * Needs `theme.write`.
     */
    release(): boolean;
}

// ---------------------------------------------------------------- Client API

/** Where a client runs: the main window, or the transparent video export window. */
export type FoliumContextKind = 'main' | 'export';

/**
 * The host's versions (`folium.host`), for display and logs. Every member of this contract is there from
 * Folium 1.7 on; an older 1.x host lacks some of them. Folium 2.0: a mod whose mod.json says `folium: 1`
 * reads 1.10 here, the version its interface stays at; a `folium: 2` mod reads the host's own. A host that
 * runs a `folium: 2` mod has every member a "check `folium.host.folium.minor >= …`" below speaks of: such a
 * check is for `folium: 1` mods (in a `folium: 2` mod, check `major >= 2` or nothing).
 */
export interface FoliumHostInfo {
    /** The Folium version (`major`, `minor`). */
    folium: { major: number; minor: number };
    /** Folia app version, or null when the host cannot tell. */
    folia: string | null;
}

/**
 * `folium.storage`: this mod's data file (shared with its main entry, 1 MB). Needs the `filesystem.data`
 * permission; values must be JSON-serializable.
 */
export interface FoliumStorage {
    /** The stored value, or undefined. */
    get<T = unknown>(key: string): Promise<T | undefined>;
    /** Stores a JSON-serializable value. */
    set(key: string, value: unknown): Promise<void>;
    /** Whether the key exists. */
    has(key: string): Promise<boolean>;
    /** Removes the key. */
    delete(key: string): Promise<void>;
    /** All keys. */
    keys(): Promise<string[]>;
}

/**
 * Folium 1.7: `folium.secrets` (client) and `api.secrets` (main entry), the values of this mod's `secret`
 * settings fields. One store per mod, shared by both entries and the settings form, keyed by the field's
 * `key`; a mod reaches only its own. A key that no settings section of this mod declares as `secret` is
 * refused with `secret-undeclared:<key>`. The host learns the keys when the client registers the section,
 * and on every start of Folia the main entry runs before that: until the client has registered, `get` and
 * `has` of a key with no value give null and false (a key that holds a value works as usual), and `set` of
 * a key with no value is refused with `secret-undeclared:<key>`. Reloading the mod keeps what the host
 * learned in this run. A value is a string of at most 8 KB (UTF-8); a longer one is refused with
 * `secret-too-large:8192`.
 *
 * The host keeps the values in the main process, encrypted with the system's credential store (DPAPI on
 * Windows, Keychain on macOS, libsecret or kwallet on Linux), in a file of its own beside the mod's data
 * file, and never logs them. Where the system has no such store (Linux falling back to `basic_text`), it
 * keeps them in memory only, for this run, and the settings form says so. No permission is needed.
 *
 * In the export window `get`, `has` and `set` reject with `secrets-unavailable-in-export-context`, and
 * `subscribe` never fires.
 */
export interface FoliumSecretAccess {
    /** The stored value, or null when none is set (or the credential store cannot decrypt it right now). */
    get(key: string): Promise<string | null>;
    /** Whether a value is stored, without handing it over. */
    has(key: string): Promise<boolean>;
    /** Stores `value`; null or an empty string clears it. */
    set(key: string, value: string | null): Promise<void>;
    /**
     * Calls `listener` with the key, never the value, after a value is saved or cleared, whoever did it (the
     * settings form, the client or the main entry). The host stops it when the mod stops.
     */
    subscribe(listener: (key: string) => void): FoliumDisposer;
}

/** `folium.rpc`: calls into this mod's main entry, and (Folium 1.7) hears the messages it sends. */
export interface FoliumRpc {
    /**
     * Calls the function the main entry registered with `api.rpc.handle(name, fn)`; arguments and result must
     * be JSON-serializable.
     */
    call<T = unknown>(name: string, ...args: unknown[]): Promise<T>;
    /**
     * Folium 1.7: receives the main entry's `api.rpc.send(name, payload)`. Several listeners per name are fine;
     * each gets its own copy of the payload (`null` when the main entry sent none), and one that throws is
     * logged under the mod without stopping the others. Only messages from this mod's own main entry arrive,
     * and nothing sent before the listener was added is replayed: fetch the current state once with
     * `rpc.call` after adding it. `name` must match `/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/`, and `listener` must be
     * a function, or this throws. The listener is removed when the mod stops. In the export window nothing
     * is ever sent: the listener is accepted and never called. Older 1.x hosts lack it: check
     * `folium.host.folium.minor >= 7`.
     */
    on(name: string, listener: (payload: unknown) => void): FoliumDisposer;
}

/** `folium.log`. `error` entries show in the mods panel under the mod. */
export interface FoliumLogger {
    /** Informational log. */
    info(message: string, details?: unknown): void;
    /** Warning. */
    warn(message: string, details?: unknown): void;
    /** Error; shown in the mods panel. */
    error(message: string, details?: unknown): void;
}

/** The object a client entry's `activate(folium)` receives. */
export interface FoliumClientApi {
    /** This mod's id. */
    readonly modId: string;
    /** Host versions, for display and logs. */
    readonly host: FoliumHostInfo;
    /** Where this client runs. */
    readonly env: { readonly context: FoliumContextKind };
    /** Logging. */
    readonly log: FoliumLogger;
    /** Everything a mod can add to the host. */
    readonly registries: FoliumRegistries;
    /** The event bus. */
    readonly events: FoliumEvents;
    /** Playback state and control. */
    readonly playback: FoliumPlaybackService;
    /** Toasts, panels, files, embeds, icons. */
    readonly ui: FoliumUiService;
    /** Network access through the host. */
    readonly net: FoliumNetService;
    /** This mod's data file. */
    readonly storage: FoliumStorage;
    /** Folium 1.7: the values of this mod's `secret` settings fields. */
    readonly secrets: FoliumSecretAccess;
    /** Calls into this mod's main entry. */
    readonly rpc: FoliumRpc;
    /** The lyric helpers builtin modes use, and the displayed song's lyrics. */
    readonly lyrics: FoliumLyricsService;
    /** The theme helpers builtin modes use; Folium 1.10: the theme on screen, and a theme of your own over it. */
    readonly theme: FoliumThemeHelpers;
    /** Folium 1.7: who is signed in to the online sources. */
    readonly account: FoliumAccountService;
    /** Folium 1.7: the host's online music sources, read only: search, songs by id, lyrics, albums, artists. */
    readonly omni: FoliumOmniService;
    /** Folium 1.7: the host's graphic equalizer: read it, switch the user's sound, put a curve of your own in place. */
    readonly equalizer: FoliumEqualizerService;
    /** Folium 1.8: the host's settings of the lyric display: the global lyric render quality. */
    readonly visualizer: FoliumVisualizerService;
    /** Folium 2.5: the host's stored beat, drum and vocal analysis of songs, read only. */
    readonly analysis: FoliumAnalysisService;
    /**
     * Folium 2.5: the host's live audio analyser, for any mod (not only a visualizer or background mount). The
     * same readings as a mount's `ctx.audio`; values change every frame and nothing is announced. Without an
     * analyser `getSpectrum()` is null; while paused the bands carry the host analyser's idle breath, as
     * `ctx.audio` does. Main window only; the export window has no analyser (zero bands, null spectrum).
     */
    readonly audio: FoliumAudio;
    /**
     * Folium 2 (a `folium: 1` mod has none): a source mod's sources (`sources` in mod.json). Any `folium: 2`
     * mod may ask `supports`; only a source mod registers.
     */
    readonly sources: FoliumSourcesService;
    /** Folium 2 (a `folium: 1` mod has none): texts from the mod's own locale files (`locales` in mod.json). */
    readonly i18n: FoliumI18nService;
    /**
     * Calls `listener` every `ms` milliseconds (at least 16) until the mod stops; the host stops
     * it then.
     */
    every(ms: number, listener: () => void): FoliumDisposer;
    /**
     * Runs `disposer` when the mod stops, after the disposer `activate` returned; at once when
     * the mod has already stopped.
     */
    onDispose(disposer: FoliumDisposer): void;
    /** Unfrozen surfaces; each requires the matching manifest `experimental` opt-in. */
    readonly experimental: Readonly<Record<string, unknown>>;
}

/** The shape of a client entry module. */
export interface FoliumClientModule {
    /** `activate(folium)`; may return a disposer, which runs before the host removes the mod's registrations. */
    default: (folium: FoliumClientApi) => void | FoliumDisposer | Promise<void | FoliumDisposer>;
}
