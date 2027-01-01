import { describe, expect, it } from 'vitest';
import { type BeatMark, createMood, type Cue, type MoodFrame } from '../../src/components/visualizer/tune/mood';
import { explore, type FormalAction, type FormalModel } from './explorer';

// test/formal/tuneMood.model.test.ts
// 调谐小角色的姿势状态机（src/components/visualizer/tune/mood.ts）的有界穷举模型。动作是一段几秒的歌：响、中等、安静、
// 分析器没信号（假的呼吸值）、中等音量里开唱一句副歌、往回拖进度，按场景帧（30 fps）一帧帧喂给真实的 createMood。
// 每种动作的所有先后顺序都走到；三种配置：站着的停留点有节拍表（节拍表的时钟比歌词时钟慢 0.2 s）、站着用低音估拍且是平缓
// 主题、走路途中有节拍表。
// 响度是连续值、藏在闭包里，状态空间不封闭，所以观察值就是走过的动作序列：深度 4 以内的每条序列都从头重放、逐帧核对。
// 要保证的是：
//   - 每帧：离地高度一帧最多变 2 像素、蹲坐一帧最多变一级；侧移时抬起另一侧的脚，坐着时手放下、重心回正；跳起只在空中停 0.45 s 以内；
//   - 有节拍表时，点头只落在节拍表时钟的拍头上。开唱时的微蹲跟歌词时钟，只能出现在歌词行内；
//   - 平缓主题不跳不摇摆；没信号时不停步、不因为响度坐下；走路停步连续不超过 12 s，停着时脚在着地帧；
//   - 除了拖进度之后，坐下或站起之间至少隔 1.3 s（姿势至少保持 1.5 s，坐下要先蹲 0.16 s，站起当时就离开坐姿）；
//   - 放着不管：之后一直是中等音量的音乐、一句接一句地唱，角色最终站着、在地上、不停步（唱完最后一句后坐着听尾奏是有意的）。
// 变异检查：相位改回按歌词时钟算、去掉换姿势的最短保持、坐下时不先蹲、没信号时照样按响度判断、停步不设上限，模型都要报错。

const FPS = 30;
const LAG = -0.2;
const beats: BeatMark[] = Array.from({ length: 600 }, (_, i) => ({ t: i * 0.5, kind: i % 4 === 0 ? 'downbeat' : 'beat' }));

type Config = { name: string; act: string; list: boolean; calm: boolean };
type Piece = { label: string; seconds: number; power: number; signal: boolean; hook?: boolean; sing?: boolean; seek?: number };
const PIECES: Piece[] = [
    { label: 'loud', seconds: 3, power: 220, signal: true },
    { label: 'medium', seconds: 3, power: 70, signal: true },
    { label: 'quiet', seconds: 5, power: 2, signal: true },
    { label: 'no signal', seconds: 3, power: 30, signal: false },
    { label: 'hook line', seconds: 3, power: 90, signal: true, hook: true },
    { label: 'seek back', seconds: 2, power: 70, signal: true, seek: -10 },
];

interface System {
    config: Config;
    mood: ReturnType<typeof createMood>;
    cues: Cue[];
    now: number;
    last: MoodFrame | null;
    /** Song time of the last change between sitting and not, and whether a seek came since. */
    sitChange: number;
    seeked: boolean;
    airFor: number;
    holdFor: number;
    trace: string[];
    broken: string | null;
}

function play(system: System, piece: Piece) {
    const { config } = system;
    if (piece.seek) {
        system.now = Math.max(0, system.now + piece.seek);
        system.seeked = true;
    }
    if (piece.sing) {
        // Lines all through: the song goes on, no interlude to sit out.
        const lines = Array.from({ length: Math.ceil(piece.seconds / 2) + 1 }, (_, i) => ({ start: system.now + i * 2, end: system.now + i * 2 + 1.8, hook: false }));
        system.cues = [...system.cues.filter(cue => cue.end < system.now), ...lines];
    }
    if (piece.hook) {
        // A hook line starting now, after a verse line two seconds back.
        system.cues = [...system.cues.filter(cue => cue.end < system.now - 2), { start: system.now - 2, end: system.now - 0.5, hook: false }, { start: system.now, end: system.now + piece.seconds, hook: true }]
            .sort((a, b) => a.start - b.start);
    }
    const frames = piece.seconds * FPS;
    for (let k = 0; k < frames; k++) {
        system.now += 1 / FPS;
        const now = system.now;
        const kick = (now % 0.5) < 0.07;
        const frame = system.mood.step({
            now,
            dt: 1 / FPS,
            power: piece.power,
            bass: piece.signal && kick ? Math.min(255, piece.power + 120) : piece.power * 0.4,
            signal: piece.signal,
            beats: config.list ? beats : null,
            heard: config.list ? now + LAG : now,
            lift: 1,
            calm: config.calm,
        }, system.cues, config.act);
        check(system, frame, piece, k);
        system.last = frame;
        if (system.broken) return;
    }
    // Without a signal, loudness says nothing: by the end of the stretch a sit that came from it is over.
    if (!piece.signal && system.cues.length === 0 && system.last?.pose.low === 2) system.broken ??= `没信号、没歌词，${piece.seconds} s 了还坐着`;
}

function check(system: System, frame: MoodFrame, piece: Piece, k: number) {
    const fail = (why: string) => {
        system.broken ??= `${why}（${system.now.toFixed(2)} s，${piece.label}）`;
    };
    const { pose } = frame;
    const last = system.last?.pose;
    // A seek ends a jump where it is: the time it was on is gone.
    if (last && !(piece.seek && k === 0) && Math.abs(pose.air - last.air) > 2) fail(`离地高度一帧变了 ${Math.abs(pose.air - last.air)}`);
    if (last && Math.abs(pose.low - last.low) > 1) fail(`从 ${last.low} 直接变到 ${pose.low}`);
    if (pose.low === 2 && pose.arms !== 'down') fail('坐着还举着手');
    if (pose.sway !== 0) {
        if (pose.low !== 0 || pose.air !== 0) fail('蹲坐或腾空时还在换重心');
        if (Math.abs(pose.sway) !== 1 || pose.step !== (pose.sway < 0 ? 3 : 1)) fail('侧移时没有抬起另一侧的脚');
    }
    system.airFor = pose.air > 0 ? system.airFor + 1 / FPS : 0;
    if (system.airFor > 0.45 + 1e-6) fail('在空中停太久');
    if (system.config.calm && (pose.air > 0 || pose.sway !== 0)) fail('平缓主题下跳或摇摆');
    if (frame.cueing && !system.cues.some(cue => cue.start <= system.now && system.now < cue.end)) fail('歌词行外还在做开唱动作');
    if (system.config.list && !frame.cueing && pose.dip === 1) {
        const phase = (((system.now + LAG) % 0.5) + 0.5) % 0.5;
        if (phase > 0.3 + 1 / FPS) fail(`点头不在节拍表的拍头上（相位 ${phase.toFixed(2)}）`);
    }
    if (frame.hold !== pose.halt) fail('停步和着地帧不一致');
    if (frame.hold && !piece.signal) fail('没信号时停步');
    system.holdFor = frame.hold ? system.holdFor + 1 / FPS : 0;
    if (system.holdFor > 12 + 1e-6) fail('停步超过 12 s');
    if (last && (pose.low === 2) !== (last.low === 2)) {
        // The pose holds 1.5 s; sitting shows a crouch (0.16 s) after the pose changes, standing at once.
        if (!system.seeked && system.now - system.sitChange < 1.3) fail(`坐下、站起只隔了 ${(system.now - system.sitChange).toFixed(2)} s`);
        system.sitChange = system.now;
        system.seeked = false;
    }
}

const model = (config: Config): FormalModel<System, { trace: string[]; broken: string | null }> => ({
    name: `tuneMood ${config.name}`,
    setup: () => ({
        config, mood: createMood(), cues: [], now: 0, last: null,
        sitChange: -Infinity, seeked: false, airFor: 0, holdFor: 0, trace: [], broken: null,
    }),
    actions: () => PIECES.map((piece): FormalAction<System> => ({
        label: piece.label,
        run: system => {
            system.trace.push(piece.label);
            play(system, piece);
        },
    })),
    observe: system => ({ trace: system.trace, broken: system.broken }),
    invariants: {
        'every frame keeps its promises': observed => observed.broken,
    },
    eventually: {
        'stands on the ground and walks on while the song goes on': {
            drive: system => play(system, { label: 'steady', seconds: 6, power: 70, signal: true, sing: true }),
            holds: (observed, system) => {
                if (observed.broken) return observed.broken;
                const pose = system.last?.pose;
                if (!pose || pose.low !== 0 || pose.air !== 0) return `没站回地上：${JSON.stringify(pose)}`;
                if (system.last?.hold) return '还停着';
                return null;
            },
        },
    },
    maxDepth: 4,
    maxStates: 2000,
});

describe('tuneMood model', () => {
    for (const config of [
        { name: 'listen, beat list', act: 'listen', list: true, calm: false },
        { name: 'look, bass onsets, calm', act: 'look', list: false, calm: true },
        { name: 'walk, beat list', act: 'walk', list: true, calm: false },
    ]) {
        it(`explores every order of loud, quiet, silent, lyric and seek stretches: ${config.name}`, async () => {
            const result = await explore(model(config));
            // Four pieces cover a sit, a hook, a seek and a return to music. Longer traces are distinct by construction.
            expect(result.exhausted).toBe(false);
            // 6 + 36 + 216 + 1296 sequences and the start.
            expect(result.states).toBe(1555);
        }, 300_000);
    }
});
