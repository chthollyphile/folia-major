import { describe, expect, it } from 'vitest';
import { allows, cooldownOf, createPet, type Doing, EDGE, type PetInput, TRICK_IDS, type TrickId, TRICKS, weightOf } from '../../src/components/visualizer/tune/pet';
import { explore, type FormalAction, type FormalModel } from './explorer';

// test/formal/tunePet.model.test.ts
// 调谐小角色的「桌宠」小动作调度（src/components/visualizer/tune/pet.ts）的有界穷举模型。动作是一段场景时间：在站着的
// 停留点闲着、音乐的动作开始（跳、随拍摇摆、开唱抬头）、唱一句带关键字「雨」或「雪」的、音乐忙着时唱一句带「雨」的、唱一句不带的、走路、喝茶、坐着（脚不能用）、
// 只剩几秒的停留点、暂停、拖进度、平缓主题、静态模式、闲一长段，
// 按场景帧一帧帧喂给真实的 createPet，走遍深度 4 以内的所有先后。
// 观察值是走过的动作序列（冷却、随机数藏在闭包里），每条序列从头重放、逐帧核对。要保证的是：
//   - 同一时刻最多一个小动作；它要的身体在这个停留点允许，不然就在收尾的那一小段里（EDGE）；
//   - 平缓主题下只有标了可保留的，不然在收尾；静态模式下什么都没有；
//   - 音乐的动作进行中不开始新的小动作，正在做的在 EDGE 内收掉；
//   - 小动作不超过自己的长度，开始时长度放得进停留点剩下的时间；闲置的小动作不在冷却里、不是最近三个之一；
//   - 关键字的道具一行最多一次，两次之间至少 25 s，同一个至少 90 s；
//   - 放着不管：站着的停留点上什么都没发生时，20 s 内会做点什么；平缓主题的飞机上（只有三个小动作可做）150 s 里至少做五个。
// 深度 4 够用：每条规则涉及的最多是「上一个小动作 + 这一段」或「两句关键字 + 中间一段」，冷却和 90 s 间隔另由活性
// 那两段长时间的驱动走到。
// 变异检查：去掉最近三个不重复、去掉冷却、音乐忙时照样开始、忙时不收尾、关键字不设间隔、同一关键字不设间隔、
// 关键字等过了自己那一行、不检查停留点、平缓主题不筛、长度不按停留点剩下的时间裁、平缓飞机上只剩最近三个时不放宽、静态模式不记冷却，模型都报错。
// allows 本身是规格（模型拿它判断），改它不算变异。

const FPS = 30;
type Piece = { label: string; seconds: number; input: Partial<PetInput>; line?: string; seek?: boolean };
const PIECES: Piece[] = [
    { label: 'free', seconds: 3, input: {} },
    { label: 'busy', seconds: 2, input: { busy: true } },
    { label: 'rain line', seconds: 3, input: {}, line: 'rain on the window' },
    { label: 'snow line', seconds: 3, input: {}, line: 'snow in the hills' },
    { label: 'rain line, busy', seconds: 2, input: { busy: true }, line: 'rain again' },
    { label: 'plain line', seconds: 3, input: {}, line: 'la la la' },
    { label: 'walk', seconds: 2, input: { act: 'walk', left: 2 } },
    { label: 'tea', seconds: 3, input: { act: 'tea', left: 6 } },
    { label: 'calm', seconds: 3, input: { calm: true } },
    { label: 'still', seconds: 1, input: { still: true } },
    { label: 'sitting', seconds: 3, input: { standing: false } },
    { label: 'short stop', seconds: 3, input: { left: 4 } },
    { label: 'paused', seconds: 2, input: { dt: 0 } },
    { label: 'seek', seconds: 1, input: {}, seek: true },
    { label: 'long wait', seconds: 20, input: {} },
];

interface System {
    pet: ReturnType<typeof createPet>;
    t: number;
    line: number;
    last: Doing | null;
    started: { id: TrickId; t: number; keyword: boolean }[];
    ended: Map<TrickId, number>;
    trace: string[];
    broken: string | null;
}

function play(system: System, piece: Piece) {
    const lineIndex = piece.line ? ++system.line : -1;
    if (piece.seek) system.pet.seek();
    // 一段里只有剩余时间会变。每次重放各自构造输入，逐帧调用和核对仍按原来的帧率。
    const input: PetInput = {
        dt: 1 / FPS, act: 'look', left: 1e9, standing: true, busy: false, calm: false, still: false,
        character: 'claude', line: piece.line ? { index: lineIndex, text: piece.line } : null, ...piece.input,
    };
    for (let k = 0; k < piece.seconds * FPS; k++) {
        // A short stop runs down as it is played.
        if (piece.input.left !== undefined) input.left = piece.input.left - k / FPS;
        system.t += input.dt;
        const doing = system.pet.step(input);
        check(system, input, doing, piece);
        if (system.broken) return;
    }
}

function check(system: System, input: PetInput, doing: Doing | null, piece: Piece) {
    const fail = (why: string) => {
        system.broken ??= `${why}（${system.t.toFixed(2)} s，${piece.label}）`;
    };
    const last = system.last;
    if (last && (!doing || doing.age < last.age)) system.ended.set(last.id, system.t);
    const fresh = doing && (!last || doing.age < last.age || doing.id !== last.id);
    system.last = doing;
    if (input.still && doing) fail('静态模式下还在做小动作');
    if (!doing) return;
    const def = TRICKS[doing.id];
    const leaving = doing.length - doing.age <= EDGE + 1e-6;
    if (doing.age > doing.length + 1e-6) fail(`${doing.id} 超过了自己的长度`);
    if (fresh && doing.length > input.left - EDGE + 1e-6) fail(`${doing.id} 放不进这个停留点剩下的时间`);
    if (!allows(def.need, input) && !leaving) fail(`${doing.id} 在 ${input.act} 上不允许却没在收尾`);
    if (input.calm && !def.calm && !leaving) fail(`平缓主题下 ${doing.id} 没在收尾`);
    if (input.busy && !leaving) fail(`音乐的动作进行中 ${doing.id} 没在收尾`);
    if (!fresh) return;
    if (input.busy) fail(`音乐的动作进行中开始了 ${doing.id}`);
    if (doing.keyword) {
        const keywords = system.started.filter(s => s.keyword);
        const previous = keywords[keywords.length - 1];
        if (previous && system.t - previous.t < 25 - 1e-6) fail(`两次关键字道具只隔了 ${(system.t - previous.t).toFixed(1)} s`);
        const same = keywords.filter(s => s.id === doing.id).pop();
        if (same && system.t - same.t < 90 - 1e-6) fail(`同一个关键字道具只隔了 ${(system.t - same.t).toFixed(1)} s`);
        if (!piece.line) fail(`没有唱着的那一行时开始了关键字道具 ${doing.id}`);
    } else {
        // The last three different doings, the latest last.
        const recent = [...new Set(system.started.map(s => s.id).reverse())].slice(0, 3).reverse();
        // Not one of them while anything else would do; never the latest.
        if (recent.includes(doing.id)) {
            const alternative = TRICK_IDS.some(id => !recent.includes(id) && idleFits(system, id, input));
            if (alternative || recent.at(-1) === doing.id) fail(`${doing.id} 是最近三个之一`);
        }
        const ended = system.ended.get(doing.id);
        if (ended !== undefined && system.t - ended < cooldownOf(doing.id, input.character) - 1e-6) fail(`${doing.id} 还在冷却里`);
    }
    system.started.push({ id: doing.id, t: system.t, keyword: doing.keyword });
}

/** Whether an idle doing could start now, by the table: the stop, the theme, the weight, the cool-down, the time left. */
function idleFits(system: System, id: TrickId, input: PetInput) {
    const def = TRICKS[id];
    const ended = system.ended.get(id);
    return allows(def.need, input) && (!input.calm || def.calm === true) && weightOf(id, input.character) > 0
        && (ended === undefined || system.t - ended >= cooldownOf(id, input.character))
        && input.left > def.seconds[0] * (input.calm ? 1.5 : 1) + EDGE;
}

const model: FormalModel<System, { trace: string[]; broken: string | null }> = {
    name: 'tunePet',
    reusableActions: true,
    pureObservation: true,
    setup: () => ({ pet: createPet(3), t: 0, line: 0, last: null, started: [], ended: new Map(), trace: [], broken: null }),
    actions: () => PIECES.map((piece): FormalAction<System> => ({
        label: piece.label,
        run: system => {
            system.trace.push(piece.label);
            play(system, piece);
        },
    })),
    observe: system => ({ trace: system.trace, broken: system.broken }),
    invariants: { 'every frame keeps its promises': observed => observed.broken },
    eventually: {
        'does something within 20 s at a free stop with nothing going on': {
            drive: system => {
                const before = system.started.length;
                play(system, { label: 'quiet stop', seconds: 20, input: {} });
                if (system.started.length === before && !system.last) system.broken ??= '20 s 里什么都没做';
            },
            holds: observed => observed.broken,
        },
        'keeps doing things in a calm flight, where only three doings fit': {
            drive: system => {
                const before = system.started.length;
                // In fifth-of-a-second frames, to keep the run short.
                const flight = { label: 'calm flight', seconds: 150, input: {} };
                const input: PetInput = {
                    dt: 0.2, act: 'fly', left: Infinity, standing: true, busy: false, calm: true, still: false, character: 'claude', line: null,
                };
                for (let k = 0; k < 150 * 5 && !system.broken; k++) {
                    system.t += input.dt;
                    check(system, input, system.pet.step(input), flight);
                }
                if (system.started.length - before < 5) system.broken ??= `平缓主题的飞机上 150 s 只做了 ${system.started.length - before} 个`;
            },
            holds: observed => observed.broken,
        },
    },
    maxDepth: 4,
    maxStates: 60_000,
};

describe('tunePet model', () => {
    it('explores every order of free, busy, keyword, walking, tea, sitting, short stops, pauses, seeks, calm, still and long stretches', async () => {
        const result = await explore(model);
        // 15 + 15^2 + 15^3 + 15^4 sequences and the start.
        expect(result.states).toBe((15 ** 5 - 1) / 14);
    }, 600_000);
});
