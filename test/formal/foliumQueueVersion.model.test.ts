import { describe, expect, it, vi } from 'vitest';
import type { SongResult } from '@/types';
import type { FoliumQueueSnapshot } from '@/mods/folium/contract';
import type * as QueueVersion from '@/mods/runtime/queue/queueVersion';
import { getPlaybackSongKey } from '@/utils/appPlaybackGuards';
import { explore, type FormalAction } from './explorer';

// test/formal/foliumQueueVersion.model.test.ts
// 播放队列版本号和“这次变化是哪个模组的 replaceQueue 写的”这个记号（src/mods/runtime/queue/queueVersion.ts）的有界穷举模型：
// 读版本、宿主写回一份内容相同的新数组、宿主加歌 / 去歌 / 换顺序、切换队列种类、两个模组各自 replaceQueue、
// queueChanged 事件到来（takeFoliumQueueChange）、微任务里丢掉记号（dropFoliumQueueWriter），这些动作的所有交错。
// 要保证的是：版本号变不变只看歌的顺序和种类自上次读以来变没变（相同内容的新数组不变，replace 一定是新的）；
// 一个版本号只属于一份内容，换过之后不再发出来；事件只在“那个模组的 replace 写下的正是现在这份内容、中间没有发过别的版本号”
// 时点它的名，而且一次 replace 最多点一次；记号丢掉之后直到下一次 replace 都不再点名。
//
// “中间没有别人改过歌”按最严的读法（宿主动过就不算）不成立：replace 之后宿主把歌改走又改回原样、其间没有人读过版本号，
// 事件仍然点那个模组的名（m1 replace same → host remove → host append → event）。模块只认内容，分不出这种情况；
// 事件报的内容和版本号都正是那次 replace 写下的，所以这里按“内容相同、中间没发过别的版本号”来查。
//
// 版本号本身只增不减，不进观察值：观察值里只有“现在的内容”“上次读到版本时的内容”和记号的账，
// 每一步拿到的版本号只归成三类（和上次一样 / 从没见过 / 以前发过的旧号）交给“每一步”的性质看，不算进状态的指纹。

type QueueKind = FoliumQueueSnapshot['kind'];
type QueueVersionModule = typeof QueueVersion;

const song = (id: string): SongResult => ({
    id, name: id, artists: [], album: { id: '', name: '' }, durationMs: 1000,
    sourceRef: { kind: 'online', providerId: 'bodian', mediaId: id },
});
const UNIVERSE = ['a', 'b'].map(song);
const KINDS: QueueKind[] = ['queue', 'fm'];
const MODS = ['m1', 'm2'] as const;
type Mod = typeof MODS[number];

/** 一份内容：种类加上歌的顺序。 */
const contentOf = (queue: readonly SongResult[], kind: QueueKind) => `${kind}|${queue.map(getPlaybackSongKey).join(',')}`;

/** 最后一个动作从模块拿到的东西。 */
interface Last {
    /** 拿到的版本号：和上次拿到的一样、从没发过、还是以前发过又被换掉的旧号。 */
    version?: 'same' | 'fresh' | 'old';
    /** 这个版本号以前是不是发给过另一份内容。 */
    clash?: boolean;
    /** 事件点了谁的名。 */
    writer?: string | null;
}

interface System {
    module: QueueVersionModule;
    queue: SongResult[];
    kind: QueueKind;
    /** 上一次拿到版本号（读、事件、replace）时的内容、数组和版本号。 */
    read: null | { content: string; array: readonly SongResult[]; version: string };
    /** 发过的每个版本号，和它是为哪份内容发的。 */
    handedOut: Map<string, string>;
    /** 最近一次 replace：谁写的、写下的内容、之后宿主改没改过歌或种类，以及它的记号是怎么了结的。 */
    replace: null | { mod: Mod; content: string; version: string; touched: boolean; closed: null | 'taken' | 'dropped' };
    last: Last | null;
    /** 最近一次调用模块的动作（宿主自己改队列不碰模块，不算）。 */
    trail: string | null;
}

interface Observed {
    content: string;
    /** 现在的数组是不是上次拿版本号时的那一个。 */
    sameArray: boolean;
    /** 上次拿版本号时的内容。 */
    read: string | null;
    /** current：replace 之后还没有发过别的版本号。 */
    replace: null | 'taken' | 'dropped' | { mod: Mod; content: string; touched: boolean; current: boolean };
    /**
     * 最近一次调用模块的是哪个动作。账只记规格关心的事，模块里藏着的状态却可能被一次“按规格什么都不该变”的调用改掉；
     * 把它算进指纹，这样的调用之后的状态也会被展开一遍，而不是和调用之前并成同一个。
     */
    trail: string | null;
    /** 不可枚举，JSON.stringify 看不到。 */
    last?: Last | null;
}

/** 记下模块交出的一个版本号，归类。 */
const note = (system: System, version: string): Pick<Last, 'version' | 'clash'> => {
    const content = contentOf(system.queue, system.kind);
    const known = system.handedOut.get(version);
    const result: Pick<Last, 'version' | 'clash'> = {
        version: system.read?.version === version ? 'same' : known === undefined ? 'fresh' : 'old',
        clash: known !== undefined && known !== content,
    };
    if (known === undefined) system.handedOut.set(version, content);
    system.read = { content, array: system.queue, version };
    return result;
};

/** 宿主自己改了歌或种类：还没了结的 replace 记一笔“中间有人改过”。 */
const hostWrites = (system: System, queue: SongResult[], kind: QueueKind = system.kind) => {
    system.queue = queue;
    system.kind = kind;
    if (system.replace && !system.replace.closed) system.replace.touched = true;
    system.last = null;
};

const actions = (system: System): FormalAction<System>[] => {
    const { module } = system;
    const list: FormalAction<System>[] = [
        { label: 'read', run: () => { system.last = note(system, module.readFoliumQueueVersion(system.queue, system.kind)); } },
        {
            label: 'host copy',
            run: () => {
                system.queue = system.queue.map(entry => ({ ...entry }));
                system.last = null;
            },
        },
    ];
    const missing = UNIVERSE.find(entry => !system.queue.some(queued => queued.id === entry.id));
    if (missing) list.push({ label: 'host append', run: () => hostWrites(system, [...system.queue, missing]) });
    if (system.queue.length > 0) list.push({ label: 'host remove', run: () => hostWrites(system, system.queue.slice(1)) });
    if (system.queue.length > 1) {
        list.push({ label: 'host reorder', run: () => hostWrites(system, [system.queue[1], system.queue[0], ...system.queue.slice(2)]) });
    }
    list.push({ label: 'switch kind', run: () => hostWrites(system, system.queue, KINDS[(KINDS.indexOf(system.kind) + 1) % KINDS.length]) });

    for (const mod of MODS) {
        // 和 hostQueueReplace.ts 一样：先记版本，再写进 store；写下的队列总是普通队列（私人 FM 随之关掉）。
        const replaceWith = (next: SongResult[]) => {
            const version = module.recordFoliumQueueReplace(next, 'queue', mod);
            system.queue = next;
            system.kind = 'queue';
            system.last = note(system, version);
            system.replace = { mod, content: contentOf(next, 'queue'), version, touched: false, closed: null };
        };
        list.push({ label: `${mod} replace same`, run: () => replaceWith(system.queue.map(entry => ({ ...entry }))) });
        if (system.queue.length > 1) list.push({ label: `${mod} replace reversed`, run: () => replaceWith([...system.queue].reverse()) });
    }

    list.push({
        label: 'event',
        run: () => {
            const { version, writer } = module.takeFoliumQueueChange(system.queue, system.kind);
            system.last = { ...note(system, version), writer };
            if (system.replace && !system.replace.closed) system.replace.closed = 'taken';
        },
    });
    list.push({
        label: 'drop',
        run: () => {
            module.dropFoliumQueueWriter();
            if (system.replace && !system.replace.closed) system.replace.closed = 'dropped';
            system.last = null;
        },
    });
    return list.map(action => (action.label.startsWith('host') || action.label === 'switch kind' ? action : {
        label: action.label,
        run: (target) => {
            void action.run(target);
            target.trail = action.label;
        },
    }));
};

const observe = (system: System): Observed => {
    const { replace, read } = system;
    const observed: Observed = {
        content: contentOf(system.queue, system.kind),
        sameArray: read?.array === system.queue,
        read: read?.content ?? null,
        replace: replace && (replace.closed ?? {
            mod: replace.mod,
            content: replace.content,
            touched: replace.touched,
            current: replace.version === read?.version,
        }),
        trail: system.trail,
    };
    Object.defineProperty(observed, 'last', { value: system.last, enumerable: false });
    return observed;
};

const openReplace = (observed: Observed) => (observed.replace && typeof observed.replace === 'object' ? observed.replace : null);
const isReplace = (label: string) => label.includes(' replace ');

describe('formal: folium queue version', () => {
    it('follows the songs and the kind, never reuses a version, and names a writer only for its own untouched replacement', async () => {
        const result = await explore<System, Observed>({
            name: 'foliumQueueVersion',
            maxDepth: 30,
            maxStates: 60000,
            setup: async () => {
                vi.resetModules();
                const module = await import('@/mods/runtime/queue/queueVersion');
                return { module, queue: [UNIVERSE[0]], kind: 'queue', read: null, handedOut: new Map(), replace: null, last: null, trail: null };
            },
            actions,
            observe,
            invariants: {},
            transitions: {
                '歌和种类没变，版本号就不变；变了就一定换': (before, label, after) => {
                    if ((label !== 'read' && label !== 'event') || !after.last?.version) return null;
                    const unchanged = before.read !== null && before.read === before.content;
                    if (unchanged) return after.last.version === 'same' ? null : `内容还是 ${before.content}，${label} 却拿到另一个版本号`;
                    return after.last.version === 'same' ? `内容从 ${before.read ?? '（没读过）'} 变成 ${before.content}，${label} 拿到的还是原来的版本号` : null;
                },
                'replace 一定发新的版本号': (_before, label, after) => (
                    isReplace(label) && after.last?.version !== 'fresh' ? `${label} 拿到的版本号是${after.last?.version === 'same' ? '上一个' : '以前发过的'}` : null
                ),
                '一个版本号只属于一份内容，换掉之后不再发出来': (_before, label, after) => {
                    if (after.last?.clash) return `${label} 拿到的版本号以前发给过另一份内容`;
                    return after.last?.version === 'old' ? `${label} 拿到一个已经被换掉的旧版本号` : null;
                },
                '事件只给自己的、内容没被换掉的 replace 点名': (before, label, after) => {
                    if (label !== 'event' || !after.last?.writer) return null;
                    const replace = openReplace(before);
                    // 已经点过名、已经丢掉记号的两种，归下面两条性质管。
                    if (!replace) return before.replace ? null : `点了 ${after.last.writer} 的名，可是没有人 replace 过`;
                    if (after.last.writer !== replace.mod) return `点了 ${after.last.writer} 的名，最近 replace 的是 ${replace.mod}`;
                    if (replace.content !== before.content) return `点了 ${replace.mod} 的名，可是它写的是 ${replace.content}，现在是 ${before.content}`;
                    return replace.current ? null : `点了 ${replace.mod} 的名，可是它写完之后已经发过别的版本号（有人读到过别的内容）`;
                },
                '一次 replace 最多点一次名': (before, label, after) => (
                    label === 'event' && after.last?.writer && before.replace === 'taken' ? `已经有事件用掉了记号，又点了 ${after.last.writer} 的名` : null
                ),
                '记号丢掉之后，到下一次 replace 之前不再点名': (before, label, after) => (
                    label === 'event' && after.last?.writer && before.replace === 'dropped' ? `记号已经丢掉，还是点了 ${after.last.writer} 的名` : null
                ),
                'replace 之后没人动过，紧接着的事件一定点它的名': (before, label, after) => {
                    const replace = label === 'event' ? openReplace(before) : null;
                    return replace && !replace.touched && after.last?.writer !== replace.mod ? `${replace.mod} 刚 replace 完，事件点的是 ${after.last?.writer ?? '没有人'}` : null;
                },
            },
        });
        // 状态空间是有限的：深度内必须走完，否则上面的结论只对短序列成立。
        expect(result.exhausted).toBe(true);
        expect(result.states).toBeGreaterThan(1000);
    }, 60_000);
});
