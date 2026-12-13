import { describe, expect, it } from 'vitest';
import { createLyricPrematchStore, LYRIC_PREMATCH_TTL_MS, type LyricPrematchStore } from '../../src/services/lyricPrematch';
import { explore, type FormalAction } from './explorer';

// test/formal/lyricPrematch.model.test.ts
// 下一首歌词预匹配的内存结果（src/services/lyricPrematch.ts）的有界穷举模型：同一首歌，两组输入（x、y：标签或歌词设置变了），
// 预取发起预匹配、播放来取（take）、每个请求命中、没找到（miss）或失败、预取放掉不再是下一首的（retain 空 / 留着这首）、时间过了
// 有效期，这些动作的所有交错。
// 要保证的是：播放来取时，同一组输入的预匹配在跑或新鲜就不另发请求，否则只发自己的一个；预取在同一组输入在跑或新鲜时、或播放
// 正占着这首时不另发；播放拿到的结果总是同一组输入的；过期的、失败的、没找到的、输入不同的预匹配不交给播放（没找到的由播放自己再问）；
// 放掉之后只剩播放占着的，留着这首时什么都不动；放着不管（请求都命中、都没找到或都失败）时每次播放都有了结果（失败的只在它自己那次
// 请求失败时报错），不会一直等。
//
// 请求换成替身：发起时记下来（谁发的、哪组输入），由动作来了结。同时在跑的请求最多 3 个、在等的播放最多 2 个，状态才走得完。

type Fingerprint = 'x' | 'y';
const KEY = 'local:b';
const FINGERPRINTS: Fingerprint[] = ['x', 'y'];
const MAX_RUNS = 3;
const MAX_PLAYS = 2;

interface Run {
    origin: 'prematch' | 'play';
    fingerprint: Fingerprint;
    resolve: (value: string) => void;
    reject: (error: Error) => void;
}

interface Play {
    fingerprint: Fingerprint;
    outcome: { ok: true; value: string } | { ok: false } | null;
}

interface System {
    store: LyricPrematchStore;
    now: number;
    runs: Run[];
    plays: Play[];
    /** 这一步里发起的请求、了结的播放。 */
    startedNow: Array<Pick<Run, 'origin' | 'fingerprint'>>;
    settledNow: Play[];
    drained?: boolean;
}

interface Observed {
    entry: { fingerprint: string; state: string; taken: boolean; stale: boolean } | null;
    runs: Array<Pick<Run, 'origin' | 'fingerprint'>>;
    plays: Fingerprint[];
    startedNow?: Array<Pick<Run, 'origin' | 'fingerprint'>>;
    settledNow?: Play[];
}

const quiesce = () => new Promise<void>((resolve) => { setImmediate(resolve); });

const setup = (): System => {
    const system = { now: 0, runs: [], plays: [], startedNow: [], settledNow: [] } as unknown as System;
    system.store = createLyricPrematchStore({ now: () => system.now });
    return system;
};

const request = (system: System, origin: Run['origin'], fingerprint: Fingerprint) => () => new Promise<string>((resolve, reject) => {
    system.startedNow.push({ origin, fingerprint });
    system.runs.push({ origin, fingerprint, resolve, reject });
});

const step = async (system: System, act: () => void) => {
    system.startedNow = [];
    system.settledNow = [];
    act();
    await quiesce();
};

type Outcome = 'ok' | 'miss' | 'fail';
const MISS = ':miss';
const isHit = (found: string) => !found.endsWith(MISS);

const settle = (system: System, run: Run, outcome: Outcome) => {
    system.runs = system.runs.filter(candidate => candidate !== run);
    if (outcome === 'fail') run.reject(new Error('offline'));
    else run.resolve(`${run.fingerprint}:${run.origin}${outcome === 'miss' ? MISS : ''}`);
};

const actions = (system: System): FormalAction<System>[] => {
    const list: FormalAction<System>[] = [];
    if (system.runs.length < MAX_RUNS) {
        FINGERPRINTS.forEach(fingerprint => list.push({
            label: `prematch ${fingerprint}`,
            run: () => step(system, () => system.store.start(KEY, fingerprint, request(system, 'prematch', fingerprint), isHit)),
        }));
        if (system.plays.filter(play => !play.outcome).length < MAX_PLAYS) {
            FINGERPRINTS.forEach(fingerprint => list.push({
                label: `take ${fingerprint}`,
                run: () => step(system, () => {
                    const play: Play = { fingerprint, outcome: null };
                    system.plays.push(play);
                    system.store.take(KEY, fingerprint, request(system, 'play', fingerprint)).then(
                        (value) => { play.outcome = { ok: true, value }; system.settledNow.push(play); },
                        () => { play.outcome = { ok: false }; system.settledNow.push(play); },
                    );
                }),
            }));
        }
    }
    system.runs.forEach((run, index) => {
        (['ok', 'miss', 'fail'] as const).forEach(outcome => list.push({
            label: `run ${index} ${outcome}`,
            run: () => step(system, () => settle(system, run, outcome)),
        }));
    });
    list.push(
        { label: 'retain none', run: () => step(system, () => system.store.retain([])) },
        { label: 'retain b', run: () => step(system, () => system.store.retain([KEY])) },
        { label: 'expire', run: () => step(system, () => { system.now += LYRIC_PREMATCH_TTL_MS; }) },
    );
    return list;
};

const observe = (system: System): Observed => {
    const entry = system.store.view().find(candidate => candidate.songKey === KEY);
    const observed: Observed = {
        entry: entry ? { fingerprint: entry.fingerprint, state: entry.state, taken: entry.taken, stale: entry.stale } : null,
        runs: system.runs.map(run => ({ origin: run.origin, fingerprint: run.fingerprint })),
        plays: system.plays.filter(play => !play.outcome).map(play => play.fingerprint),
    };
    Object.defineProperty(observed, 'startedNow', { value: [...system.startedNow], enumerable: false });
    Object.defineProperty(observed, 'settledNow', { value: [...system.settledNow], enumerable: false });
    return observed;
};

/** An entry the play may take for `fingerprint`: those inputs, not failed, not stale. */
const usableFor = (entry: Observed['entry'], fingerprint: string) => (
    entry !== null && entry.fingerprint === fingerprint && entry.state !== 'rejected' && !entry.stale
);

/** 放着不管：在跑的请求一个个以同一种结果了结，直到没有在跑的。 */
const drain = (outcome: Outcome) => async (system: System) => {
    for (let guard = 0; guard < 20; guard += 1) {
        const run = system.runs[0];
        if (!run) {
            system.drained = true;
            return;
        }
        await step(system, () => settle(system, run, outcome));
    }
};

describe('formal: lyric prematch', () => {
    it('sends one request between a prematch and the play, hands the play only a match for its inputs, and never leaves a play waiting', async () => {
        const result = await explore<System, Observed>({
            name: 'lyricPrematch',
            maxDepth: 14,
            maxStates: 60000,
            setup,
            actions,
            observe,
            invariants: {
                '在等的播放都有一个能等到的请求：占着这首的结果还在跑': ({ entry, plays, runs }) => {
                    if (plays.length === 0) return null;
                    // 播放在等它自己的或加入的那次请求：那次一定还在跑（成了或败了，播放就了结或改问自己的）。
                    return runs.length > 0 ? null : `${plays.length} 个播放在等，却没有在跑的请求（${JSON.stringify(entry)}）`;
                },
            },
            transitions: {
                '播放来取：同一组输入在跑或新鲜就不另发，否则只发自己的一个': (before, label, after) => {
                    const fingerprint = /^take ([xy])$/.exec(label)?.[1];
                    if (!fingerprint) return null;
                    const started = after.startedNow ?? [];
                    if (usableFor(before.entry, fingerprint)) {
                        return started.length === 0 ? null : `已有可用的 ${JSON.stringify(before.entry)}，又发了 ${started.length} 个`;
                    }
                    return started.length === 1 && started[0].origin === 'play' && started[0].fingerprint === fingerprint
                        ? null
                        : `没有可用的，该只发播放自己的一个，发了 ${JSON.stringify(started)}`;
                },
                '预匹配：同一组输入在跑或新鲜、或播放占着这首时不另发': (before, label, after) => {
                    const fingerprint = /^prematch ([xy])$/.exec(label)?.[1];
                    if (!fingerprint) return null;
                    const started = after.startedNow ?? [];
                    const held = before.entry !== null && (before.entry.taken || usableFor(before.entry, fingerprint));
                    if (held) return started.length === 0 ? null : `${JSON.stringify(before.entry)} 时又发了预匹配`;
                    return started.length === 1 ? null : `该发一个预匹配，发了 ${started.length} 个`;
                },
                '播放拿到的结果是同一组输入的': (_before, _label, after) => {
                    const wrong = (after.settledNow ?? []).filter(play => play.outcome?.ok && !play.outcome.value.startsWith(`${play.fingerprint}:`));
                    return wrong.length > 0 ? `输入 ${wrong[0].fingerprint} 的播放拿到了 ${(wrong[0].outcome as { value: string }).value}` : null;
                },
                '预匹配没找到的结果不交给播放': (_before, _label, after) => {
                    const missed = (after.settledNow ?? []).filter(play => play.outcome?.ok && play.outcome.value.endsWith(`:prematch${MISS}`));
                    return missed.length > 0 ? `播放拿到了预匹配没找到的结果 ${(missed[0].outcome as { value: string }).value}` : null;
                },
                '播放只在它自己的请求失败时报错': (before, label, after) => {
                    const failed = (after.settledNow ?? []).filter(play => play.outcome && !play.outcome.ok);
                    if (failed.length === 0) return null;
                    const index = Number(/^run (\d) fail$/.exec(label)?.[1] ?? -1);
                    const run = before.runs[index];
                    return run?.origin === 'play' ? null : `${label}（${run?.origin ?? '不是请求失败'}）让播放报了错`;
                },
                '放掉：retain 空之后只剩播放占着的，留着这首时什么都不动': (before, label, after) => {
                    if (label === 'retain none') return after.entry && !after.entry.taken ? `retain 空之后还留着 ${JSON.stringify(after.entry)}` : null;
                    if (label === 'retain b') return JSON.stringify(after.entry) === JSON.stringify(before.entry) ? null : 'retain 这首却动了它';
                    return null;
                },
            },
            eventually: {
                '放着不管、请求都命中：每次播放都拿到了结果': {
                    drive: drain('ok'),
                    holds: (observed, system) => (!system.drained ? '没停下' : observed.plays.length > 0 ? `${observed.plays.length} 个播放还在等` : null),
                },
                '放着不管、请求都没找到：每次播放都有了结果，不会一直等': {
                    drive: drain('miss'),
                    holds: (observed, system) => (!system.drained ? '没停下' : observed.plays.length > 0 ? `${observed.plays.length} 个播放还在等` : null),
                },
                '放着不管、请求都失败：每次播放都有了结果，不会一直等': {
                    drive: drain('fail'),
                    holds: (observed, system) => (!system.drained ? '没停下' : observed.plays.length > 0 ? `${observed.plays.length} 个播放还在等` : null),
                },
            },
        });
        expect(result.exhausted).toBe(true);
    }, 600_000);
});
