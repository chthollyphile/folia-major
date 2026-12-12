import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { FontStrokesMemory } from '../../src/services/fontStrokes/fontStrokesMemory';
import type { FontStrokesGlyph } from '../../src/services/fontStrokes/fontStrokesOutline';
import { FontStrokesPlanner } from '../../src/services/fontStrokes/fontStrokesPlanner';
import { explore, type FormalAction } from './explorer';

// test/formal/fontStrokesPlanner.model.test.ts
// 字体笔画的预备服务（src/services/fontStrokes/fontStrokesPlanner.ts）的有界穷举模型：使用方登记、取消登记，需求变了，
// 最早那次推理成功、答空、抛错，字体加载好，GPU 变成确定用不了，清缓存，到点的计时器（退避重试、字体等待）触发，这些动作的所有交错。
// 要保证的是文件头的承诺：没有使用方时不查盘、不推理；同一时刻最多一批在推理；盘上有的字、内存里有的字不再推理；
// 退避等待中不开新推理，确定用不了以后再也不推理；推理不管成败，「在算」的标记都会放掉；
// 放着不管（字体加载好、推理都答上）最终停下：有使用方时要的字都进了内存，不留计时器、不在跑。
//
// 依赖都换成替身：盘是一张表，推理交回一个等动作来了结的 promise，计时器用假的（只假 setTimeout，setImmediate 用来等微任务跑完）。
// 两个要算的字、一批一个字，够走到「一批在算时另一个字在等」「一个字在盘上另一个不在」这些情形。

const CHARS = ['一', '二'];
const KEY = 'k';
const glyph = (ch: string): FontStrokesGlyph => ({ pens: [new Int16Array([ch.charCodeAt(0), 0])], outlines: [[]], brush: new Uint8Array([1]) });
const flush = () => new Promise<void>(resolve => { setImmediate(resolve); });

interface InFlight { chars: string[]; resolve: (value: string[] | null) => void; reject: (error: Error) => void }

interface System {
    planner: FontStrokesPlanner<string, string>;
    memory: FontStrokesMemory;
    stored: Map<string, FontStrokesGlyph>;
    inflight: InFlight[];
    release: (() => void) | null;
    fontReady: boolean;
    gpuGone: boolean;
    demandListeners: Set<() => void>;
    /** 这一步里开始的推理（字）和查盘次数：只给每一步的性质看。 */
    started: string[][];
    storeReads: number;
    /** 推理开始时那个字已经在盘上 / 在内存里。 */
    inferredKnown: string | null;
}

interface Observed {
    registered: boolean;
    memory: string[];
    stored: string[];
    inflight: string[][];
    fontReady: boolean;
    gpuGone: boolean;
    running: boolean;
    again: boolean;
    unavailable: boolean;
    attempts: number;
    retryArmed: boolean;
    deferArmed: boolean;
    deferred: string[];
    pending: string[];
    checked: string[];
    timers: number;
    started: string[][];
    storeReads: number;
    inferredKnown: string | null;
}

type PlannerInternals = {
    running: boolean; again: boolean; unavailable: boolean; attempts: number;
    retryTimer: unknown; deferTimer: unknown; deferred: Set<string>; pending: Set<string>; storeChecked: Map<string, Set<string>>;
};

const setup = (): System => {
    vi.clearAllTimers();
    const memory = new FontStrokesMemory();
    const system = {
        memory,
        stored: new Map<string, FontStrokesGlyph>(),
        inflight: [] as InFlight[],
        release: null as (() => void) | null,
        fontReady: false,
        gpuGone: false,
        demandListeners: new Set<() => void>(),
        started: [] as string[][],
        storeReads: 0,
        inferredKnown: null as string | null,
    } as System;
    system.planner = new FontStrokesPlanner<string, string>({
        store: {
            getGlyphs: async (_key, chars) => {
                system.storeReads += 1;
                return new Map(chars.filter(ch => system.stored.has(ch)).map(ch => [ch, system.stored.get(ch)!]));
            },
            putGlyphs: async (_key, _label, glyphs) => { glyphs.forEach((g, ch) => system.stored.set(ch, g)); },
        },
        memory,
        readDemand: () => ({ near: CHARS, rest: [], background: [] }),
        subscribeDemand: cb => { system.demandListeners.add(cb); return () => { system.demandListeners.delete(cb); }; },
        fontStackOf: () => 'F',
        fontWeightOf: () => 400,
        labelOf: key => key,
        prepareFont: async () => system.fontReady,
        rasterize: ch => ({ canon: ch, features: new Float32Array([ch.charCodeAt(0)]) as Float32Array<ArrayBuffer> }),
        infer: features => new Promise<string[] | null>((resolve, reject) => {
            const chars = features.map(f => String.fromCharCode(f[0]));
            for (const ch of chars) if (system.stored.has(ch) || memory.has(KEY, ch)) system.inferredKnown = ch;
            system.started.push(chars);
            system.inflight.push({ chars, resolve, reject });
        }),
        build: canon => glyph(canon),
        permanentlyUnavailable: () => system.gpuGone,
        isModelChar: ch => CHARS.includes(ch),
        backoffMs: [5_000, 30_000],
        batch: 1,
    });
    return system;
};

const internals = (system: System) => system.planner as unknown as PlannerInternals;

const observe = (system: System): Observed => {
    const p = internals(system);
    return {
        registered: system.release !== null,
        memory: CHARS.map(ch => (system.memory.has(KEY, ch) ? (system.memory.get(KEY, ch) ? ch : `${ch}:空`) : '')).filter(Boolean),
        stored: [...system.stored.keys()].sort(),
        inflight: system.inflight.map(i => i.chars),
        fontReady: system.fontReady,
        gpuGone: system.gpuGone,
        running: p.running,
        again: p.again,
        unavailable: p.unavailable,
        // 只用来查退避表：超过表长就和最后一档一样
        attempts: Math.min(p.attempts, 2),
        retryArmed: p.retryTimer !== null,
        deferArmed: p.deferTimer !== null,
        deferred: [...p.deferred].sort(),
        pending: [...p.pending].sort(),
        checked: [...(p.storeChecked.get(KEY) ?? [])].sort(),
        timers: vi.getTimerCount(),
        started: system.started,
        storeReads: Math.min(system.storeReads, 1),
        inferredKnown: system.inferredKnown,
    };
};

/** 每个动作：清掉上一步的记录，做完等微任务全部跑完。 */
const act = (label: string, run: (system: System) => void): FormalAction<System> => ({
    label,
    run: async (system) => {
        system.started = [];
        system.storeReads = 0;
        run(system);
        await flush();
        await flush();
    },
});

const actions = (system: System): FormalAction<System>[] => {
    const list: FormalAction<System>[] = [];
    if (!system.release) list.push(act('登记', s => { s.release = s.planner.register(KEY, ''); }));
    else list.push(act('取消登记', s => { s.release?.(); s.release = null; }));
    list.push(act('需求变了', s => s.demandListeners.forEach(cb => cb())));
    if (system.inflight.length) {
        list.push(act('推理成功', s => { const i = s.inflight.shift()!; i.resolve(i.chars.map(ch => ch)); }));
        list.push(act('推理答空', s => s.inflight.shift()!.resolve(null)));
        list.push(act('推理抛错', s => s.inflight.shift()!.reject(new Error('device lost'))));
    }
    if (!system.fontReady) list.push(act('字体加载好', s => { s.fontReady = true; }));
    if (!system.gpuGone) list.push(act('GPU 用不了', s => { s.gpuGone = true; }));
    if (system.memory.has(KEY, CHARS[0]) || system.memory.has(KEY, CHARS[1]) || system.stored.size) {
        list.push(act('清缓存', s => { s.stored.clear(); s.memory.clearAll(); s.planner.reset(); }));
    }
    if (vi.getTimerCount() > 0) list.push(act('计时器到点', () => { vi.advanceTimersToNextTimer(); }));
    return list;
};

beforeAll(() => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }); });
afterAll(() => { vi.useRealTimers(); });

it('预备服务在所有动作交错下守住文件头的承诺，放着不管最终停下', async () => {
    const result = await explore<System, Observed>({
        name: 'fontStrokesPlanner',
        setup,
        teardown: (system) => { system.release?.(); vi.clearAllTimers(); },
        actions,
        observe,
        invariants: {
            '同一时刻最多一批在推理': o => (o.inflight.length > 1 ? `${o.inflight.length} 批同时在推理` : null),
            '「在算」只标在正在推理的字上': (o) => {
                const inflight = new Set(o.inflight.flat().map(ch => `${KEY}\u0000${ch}`));
                const stuck = o.pending.filter(key => !inflight.has(key));
                return stuck.length ? `没有推理在跑，却还标着在算：${stuck.join('、')}` : null;
            },
            '盘上或内存里已有的字不再推理': o => (o.inferredKnown ? `「${o.inferredKnown}」已经有结果了还去推理` : null),
            '确定用不了以后不排重试': o => (o.unavailable && o.retryArmed ? '已经确定用不了，还排着退避重试' : null),
            '没有使用方时不留重试': o => (!o.registered && (o.retryArmed || o.deferArmed) ? '没有使用方了，退避或字体等待的计时器还在' : null),
        },
        transitions: {
            '没有使用方时不查盘、不推理': (_before, label, after) => (
                !after.registered && (after.started.length || after.storeReads)
                    ? `没有使用方，「${label}」这一步还查了盘或开了推理` : null
            ),
            '退避等待中只有计时器能开新推理': (before, label, after) => (
                before.retryArmed && label !== '计时器到点' && after.started.length ? `退避还没到点，「${label}」开了新推理` : null
            ),
            '确定用不了以后不再推理': (before, label, after) => (
                before.unavailable && after.started.length ? `已经确定用不了，「${label}」又开了推理` : null
            ),
        },
        eventually: {
            '字体加载好、推理都答上之后会停下': {
                drive: async (system) => {
                    system.fontReady = true;
                    for (let i = 0; i < 40; i += 1) {
                        const next = system.inflight.shift();
                        if (next) next.resolve(next.chars.map(ch => ch));
                        else if (vi.getTimerCount() > 0) vi.advanceTimersToNextTimer();
                        else break;
                        await flush();
                        await flush();
                    }
                },
                holds: (o) => {
                    if (o.running) return '还在跑';
                    if (o.inflight.length) return '还有推理在等';
                    if (o.timers) return `还留着 ${o.timers} 个计时器`;
                    if (o.registered && !o.unavailable && o.memory.length !== CHARS.length) return `有使用方，要的字只有 ${o.memory.join('、') || '（没有）'} 进了内存`;
                    return null;
                },
            },
        },
        maxDepth: 14,
        maxStates: 20000,
    });
    expect(result.exhausted).toBe(true);
});
