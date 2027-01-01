import { createRequire } from 'module';
import { describe, expect, it } from 'vitest';
import { explore, type FormalAction } from './explorer';

// test/formal/windowPlaybackHandoff.model.test.ts
// 主窗口重建 / 整个进程重启时暂存播放现场的小仓库（electron/windowPlaybackHandoff.cjs）的有界穷举模型：存 A、存 B、
// 存一份不合法的、两个窗口和“没有窗口”来读、peek、询问窗口、carryForward、时钟走一格、重启（同一份磁盘上新建仓库），
// 这些动作的所有交错。要保证的是：过期的读不到也带不走；一次授予（一次 save 或一次成功的 carryForward）最多交出一次；
// 新的 save 之后旧的那份不再出现；carryForward 只对最近读到的那个窗口、在它被询问之后读的、且没有东西在等时成功；
// 还活着的交接过得了重启，过期和读走的不会在重启后回来；peek 不改变后面任何结果。
//
// 模块把状态藏在闭包里，所以性质对着测试台自己记的账（ghost）来核对：授予了什么、到什么时候、谁最后读到、什么时候读的。
// 账里的时刻在观察值里都换成相对现在的格数，过了再也用不上的时候就截断，状态空间因此有限。每一步模块交回来的东西
// （last）只给“每一步”的性质看，不算进状态的指纹：它是这一步的输出，不影响后面。
// peek 没有副作用这一条用影子仓库核对：影子收到同样的动作，只是从不 peek，两边 consume / carryForward 的结果必须一样。

const require = createRequire(import.meta.url);

interface HandoffStorage {
    get: (key: string) => unknown;
    set: (key: string, value: unknown) => void;
    delete: (key: string) => void;
}

interface HandoffStore {
    consume: (consumer?: unknown) => unknown;
    carryForward: (consumer: unknown, readSince?: number) => boolean;
    peek: () => unknown;
    save: (handoff: unknown) => boolean;
}

const { createWindowPlaybackHandoffStore } = require('../../electron/windowPlaybackHandoff.cjs') as {
    createWindowPlaybackHandoffStore: (options: { ttlMs: number; now: () => number; storage: HandoffStorage; storageKey: string }) => HandoffStore;
};

/** 交接的寿命，单位是时钟的格。到期那一格还读得到，再走一格才算过期。 */
const TTL = 2;
const STORAGE_KEY = 'handoff';
const WINDOWS = ['w1', 'w2'] as const;

type Item = 'A' | 'B';
type Win = typeof WINDOWS[number];
/** 最近一次成功读取之后发生过的事，只记种类。 */
type SinceEvent = 'save' | 'miss' | 'carry' | 'relaunch';

interface Disk {
    data: Map<string, unknown>;
    storage: HandoffStorage;
}

interface Side {
    disk: Disk;
    store: HandoffStore;
}

/** 最后一个动作从模块拿到的东西。 */
interface Last {
    /** consume / peek 交出来的：哪一份、什么都没有，或者一份谁也没存过的（'?'）。 */
    got?: Item | '?' | null;
    /** save / carryForward 的返回值。 */
    ok?: boolean;
    /** 从不 peek 的影子仓库，这一步的结果和主仓库一样不一样。 */
    twin?: boolean;
    /** 重启前后各 peek 一次的结果。 */
    peeks?: [Item | '?' | null, Item | '?' | null];
}

interface System {
    clock: { now: number };
    handoffs: Record<Item, object>;
    windows: Record<Win, object>;
    main: Side;
    /** 和 main 收到同样的动作，只是从不 peek。 */
    shadow: Side;
    /** 最近一次授予：一次合法的 save，或一次成功的 carryForward。不合法的 save 把它撤掉。 */
    grant: null | { item: Item; until: number; delivered: boolean };
    /** 最近一次成功的 consume：谁读的、读到哪一份、什么时候、那一份当时还能活到什么时候。 */
    read: null | { by: Win | null; item: Item; at: number; until: number; since: Set<SinceEvent> };
    askedAt: Record<Win, number | null>;
    last: Last | null;
    /** 最近一次调用模块的动作（时钟走一格和询问窗口不碰模块，不算）。 */
    trail: string | null;
}

interface Observed {
    /** 交出去的和过期的不再分是哪一份：之后它们都不该再出现。 */
    grant: null | 'expired' | 'delivered' | { item: Item; left: number };
    /**
     * 'expired'：读到的那一份已经过了它当时的寿命，再也带不走。'superseded'：之后又有过新的 save，也带不走了。
     * since 是读到之后有没有过别的事（没读到东西的 consume、成功的 carryForward、重启）：模块在这些之后不再认这次读取。
     */
    read: null | 'expired' | 'superseded' | { by: Win | null; item: Item; left: number; since: boolean };
    /**
     * 各窗口被询问的情况。时刻只在和“这个窗口最近那次还带得走的读取”比先后时有用，所以只留三种：
     * 没问过、'late'（那次读取之后才问的）、'early'（其余：在那次读取当时或之前问的，或者它没有这样的读取）。
     */
    asked: Record<Win, null | 'early' | 'late'>;
    disks: Array<null | 'expired' | { item: Item | '?'; left: number }>;
    /**
     * 最近一次调用模块的是哪个动作。账只记规格关心的事，模块里藏着的状态却可能被一次“按规格什么都不该变”的调用改掉；
     * 把它算进指纹，这样的调用之后的状态也会被展开一遍，而不是和调用之前并成同一个。
     */
    trail: string | null;
    /** 不可枚举，JSON.stringify 看不到。 */
    last?: Last | null;
}

const createDisk = (): Disk => {
    const data = new Map<string, unknown>();
    return {
        data,
        storage: {
            get: key => data.get(key),
            set: (key, value) => { data.set(key, value); },
            delete: (key) => { data.delete(key); },
        },
    };
};

const openStore = (system: Pick<System, 'clock'>, disk: Disk) => createWindowPlaybackHandoffStore({
    ttlMs: TTL,
    now: () => system.clock.now,
    storage: disk.storage,
    storageKey: STORAGE_KEY,
});

const nameOf = (system: System, value: unknown): Item | '?' | null => {
    if (value === null || value === undefined) return null;
    if (value === system.handoffs.A) return 'A';
    if (value === system.handoffs.B) return 'B';
    return '?';
};

const sides = (system: System) => [system.main, system.shadow];

const actions = (): FormalAction<System>[] => {
    const list: FormalAction<System>[] = [];

    for (const item of ['A', 'B'] as const) {
        list.push({
            label: `save ${item}`,
            run: system => {
                const [ok, shadowOk] = sides(system).map(side => side.store.save(system.handoffs[item]));
                system.grant = { item, until: system.clock.now + TTL, delivered: false };
                system.read?.since.add('save');
                system.last = { ok, twin: ok === shadowOk };
            },
        });
    }
    list.push({
        label: 'save invalid',
        run: system => {
            const [ok, shadowOk] = sides(system).map(side => side.store.save('not a handoff'));
            system.grant = null;
            system.last = { ok, twin: ok === shadowOk };
        },
    });

    for (const by of [...WINDOWS, null]) {
        list.push({
            label: `consume ${by ?? 'nobody'}`,
            run: system => {
                const [got, shadowGot] = sides(system).map(side => nameOf(system, side.store.consume(by ? system.windows[by] : undefined)));
                if (got === 'A' || got === 'B') {
                    system.read = { by, item: got, at: system.clock.now, until: system.grant?.until ?? system.clock.now, since: new Set() };
                    if (system.grant) system.grant.delivered = true;
                } else {
                    system.read?.since.add('miss');
                }
                system.last = { got, twin: got === shadowGot };
            },
        });
    }

    list.push({
        label: 'peek',
        run: system => { system.last = { got: nameOf(system, system.main.store.peek()) }; },
    });

    for (const win of WINDOWS) {
        list.push({
            label: `ask ${win}`,
            run: system => {
                system.askedAt[win] = system.clock.now;
                system.last = null;
            },
        });
        list.push({
            label: `carry ${win}`,
            run: system => {
                const [ok, shadowOk] = sides(system).map(side => side.store.carryForward(system.windows[win], system.askedAt[win] ?? undefined));
                if (ok && system.read) {
                    system.grant = { item: system.read.item, until: system.clock.now + TTL, delivered: false };
                    system.read.since.add('carry');
                }
                system.last = { ok, twin: ok === shadowOk };
            },
        });
    }

    list.push({
        label: 'tick',
        run: system => {
            system.clock.now += 1;
            system.last = null;
        },
    });
    list.push({
        label: 'relaunch',
        run: system => {
            const before = nameOf(system, system.main.store.peek());
            for (const side of sides(system)) side.store = openStore(system, side.disk);
            system.read?.since.add('relaunch');
            system.last = { peeks: [before, nameOf(system, system.main.store.peek())] };
        },
    });
    return list.map(action => (action.label === 'tick' || action.label.startsWith('ask') ? action : {
        label: action.label,
        run: (target) => {
            void action.run(target);
            target.trail = action.label;
        },
    }));
};

const observe = (system: System): Observed => {
    const { now } = system.clock;
    const { grant, read } = system;
    const carriable = read !== null && now <= read.until && !read.since.has('save');
    const asked = (win: Win) => {
        const at = system.askedAt[win];
        if (at === null) return null;
        return carriable && read.by === win && at > read.at ? 'late' : 'early';
    };
    const observed: Observed = {
        grant: grant && (grant.delivered ? 'delivered' : now > grant.until ? 'expired' : { item: grant.item, left: grant.until - now }),
        read: read && (now > read.until ? 'expired' : read.since.has('save') ? 'superseded' : {
            by: read.by,
            item: read.item,
            left: read.until - now,
            since: read.since.size > 0,
        }),
        asked: { w1: asked('w1'), w2: asked('w2') },
        disks: sides(system).map((side) => {
            const saved = side.disk.data.get(STORAGE_KEY) as { handoff: unknown; expiresAt: number } | undefined;
            if (!saved) return null;
            return now > saved.expiresAt ? 'expired' : { item: nameOf(system, saved.handoff) ?? '?', left: saved.expiresAt - now };
        }),
        trail: system.trail,
    };
    Object.defineProperty(observed, 'last', { value: system.last, enumerable: false });
    return observed;
};

const isRead = (label: string) => label.startsWith('consume') || label === 'peek';
const carrier = (label: string) => (label.startsWith('carry ') ? label.slice('carry '.length) as Win : null);
const liveGrant = (observed: Observed) => (observed.grant && typeof observed.grant === 'object' ? observed.grant : null);
const carriableRead = (observed: Observed) => (observed.read && typeof observed.read === 'object' ? observed.read : null);

describe('formal: window playback handoff', () => {
    it('hands each grant out at most once, never past its lifetime, and only carries forward what the asking window read', async () => {
        const result = await explore<System, Observed>({
            name: 'windowPlaybackHandoff',
            maxDepth: 40,
            maxStates: 60000,
            setup: () => {
                const clock = { now: 100 };
                const main = createDisk();
                const shadow = createDisk();
                return {
                    clock,
                    handoffs: { A: { song: 'a' }, B: { song: 'b' } },
                    windows: { w1: { id: 1 }, w2: { id: 2 } },
                    main: { disk: main, store: openStore({ clock }, main) },
                    shadow: { disk: shadow, store: openStore({ clock }, shadow) },
                    grant: null,
                    read: null,
                    askedAt: { w1: null, w2: null },
                    last: null,
                    trail: null,
                };
            },
            actions,
            reusableActions: true,
            pureObservation: true,
            observe,
            invariants: {},
            transitions: {
                '过期的交接读不到，也不会被 carryForward 救活': (before, label, after) => {
                    if (isRead(label) && after.last?.got && before.grant === 'expired') return `${label} 交出了过期的 ${after.last.got}`;
                    if (carrier(label) && after.last?.ok && before.read === 'expired') return `${label} 把读到时的寿命已经过了的那一份又存了回去`;
                    return null;
                },
                '一次授予最多被 consume 交出一次': (before, label, after) => {
                    if (!label.startsWith('consume') || !after.last?.got) return null;
                    if (!before.grant) return `${label} 交出了 ${after.last.got}，可是没有东西存着`;
                    return before.grant === 'delivered' ? `${label} 把已经交出去的那一份又交了一次（${after.last.got}）` : null;
                },
                '读到的只会是最近授予的那一份；新的 save 之后旧的不再被带走': (before, label, after) => {
                    const grant = liveGrant(before);
                    if (isRead(label) && after.last?.got && grant && after.last.got !== grant.item) {
                        return `${label} 交出了 ${after.last.got}，最近存的是 ${grant.item}`;
                    }
                    if (carrier(label) && after.last?.ok && before.read === 'superseded') return `${label} 带走了更新的 save 之前读到的那一份`;
                    return null;
                },
                'carryForward 只对最近读到的窗口、在被询问之后读的、且没有东西在等时成功': (before, label, after) => {
                    const win = carrier(label);
                    if (!win || !after.last?.ok) return null;
                    if (!before.read) return `${label} 成功了，可是没有窗口读到过东西`;
                    const read = carriableRead(before);
                    // 过期和被新的 save 盖过的两种，归上面两条性质管。
                    if (!read) return null;
                    if (read.by !== win) return `${label} 成功了，最近读到的是 ${read.by ?? '没有窗口'}`;
                    if (before.asked[win] !== 'early') return `${label} 成功了，可是这个窗口${before.asked[win] ? '是在读到之后才被询问的' : '没被询问过'}`;
                    const waiting = liveGrant(before);
                    return waiting ? `${label} 成功了，可是 ${waiting.item} 还在等着被读` : null;
                },
                '还活着的交接过得了重启，别的不会在重启后回来': (_before, label, after) => {
                    const peeks = label === 'relaunch' ? after.last?.peeks : undefined;
                    return peeks && peeks[0] !== peeks[1] ? `重启前 peek 到 ${peeks[0] ?? '空'}，重启后 peek 到 ${peeks[1] ?? '空'}` : null;
                },
                'peek 不改变后面的结果': (_before, label, after) => (
                    after.last?.twin === false ? `${label} 的结果和从不 peek 的那一份不一样` : null
                ),
                '还活着、没交出去的交接一定读得到': (before, label, after) => (
                    isRead(label) && liveGrant(before) && after.last?.got !== liveGrant(before)?.item
                        ? `${liveGrant(before)?.item} 还剩 ${liveGrant(before)?.left} 格，${label} 却得到 ${after.last?.got ?? '空'}`
                        : null
                ),
                'save 认得合不合法': (_before, label, after) => {
                    if (!label.startsWith('save')) return null;
                    return after.last?.ok === (label !== 'save invalid') ? null : `${label} 返回 ${after.last?.ok}`;
                },
                'peek 和询问不动账': (before, label, after) => {
                    if (label !== 'peek' && !label.startsWith('ask')) return null;
                    return JSON.stringify(before.grant) === JSON.stringify(after.grant) && JSON.stringify(before.read) === JSON.stringify(after.read)
                        ? null
                        : `${label} 之后账变了`;
                },
            },
        });
        // 状态空间是有限的：深度内必须走完，否则上面的结论只对短序列成立。
        expect(result.exhausted).toBe(true);
        expect(result.states).toBeGreaterThanOrEqual(3000);
        expect(result.transitions).toBeGreaterThanOrEqual(39_000);
    }, 30_000);
});
