import { expect, it } from 'vitest';
import { motionValue } from 'framer-motion';
import {
    dropLeavingMonetPortraitLayers,
    endMonetPortraitHandoff,
    MONET_PORTRAIT_MAX_LAYERS,
    monetPortraitLeavingKey,
    monetPortraitTargetSource,
    pushMonetPortraitLayer,
    settleMonetPortraitLayers,
    type MonetPortraitLayer,
} from '@/components/visualizer/monet/monetPortraitCrossfade';
import { resolveMonetPortraitCover } from '@/components/visualizer/monet/monetSongHandoff';
import { explore, type FormalAction } from './explorer';

// 穷举莫奈已解码封面的切换、交接、回切和图层回收。三种地址允许交接中换地址，也允许回到仍在栈里的旧图。

interface System {
    shown: string | null;
    // undefined 表示没有交接，null 表示交接已开始但封面未到。
    incoming?: string | null;
    layers: MonetPortraitLayer[];
    serial: number;
}

const progress = motionValue(0.75);
const requested = ({ shown, incoming }: System) => resolveMonetPortraitCover(
    shown, incoming === undefined ? null : { coverUrl: incoming, progress },
);

const settlingKey = (layers: MonetPortraitLayer[]) => {
    const top = layers.length > 1 ? layers.at(-1) : undefined;
    return top && !top.leaving && top.handoffFrom === undefined ? top.key : undefined;
};

const targetLayer = (layers: MonetPortraitLayer[]) => layers.filter(layer => !layer.leaving).at(-1);

const observe = (s: System) => {
    const { shown, incoming, layers } = s;
    const target = monetPortraitTargetSource(layers);
    // 步间核对 React 节点身份时保留 key。状态去重只看次序，绝对编号不影响后续行为。
    return {
        shown, incoming, layers, target, src: requested(s).src, following: !!requested(s).progress,
        toJSON: () => ({ shown, incoming, target, layers: layers.map(({ src, leaving, handoffFrom }) => [src, leaving, handoffFrom]) }),
    };
};

const decode = (s: System, cover: string, outgoing = false) => {
    const incoming = s.incoming;
    const followed = requested(s).progress;
    if (incoming === undefined || outgoing) s.shown = cover;
    else s.incoming = cover;
    const { src, progress } = requested(s);
    if (followed && !progress) s.layers = endMonetPortraitHandoff(s.layers, src);
    if (!src || src === monetPortraitTargetSource(s.layers)) return;
    const from = progress ? (incoming === null ? 0.25 : 0.75) : undefined;
    s.layers = pushMonetPortraitLayer(s.layers, src, String(++s.serial), from);
};

const end = (s: System, cancel: boolean) => {
    if (s.incoming === undefined) return;
    if (!cancel) s.shown = s.incoming;
    s.incoming = undefined;
    s.layers = endMonetPortraitHandoff(s.layers, requested(s).src);
};

// 两个计时器时长相同，退场在先，后来才压上按时钟淡入的新图。
const nextTimer = ({ layers }: System): FormalAction<System> | undefined => {
    const leaving = monetPortraitLeavingKey(layers);
    if (leaving) return { label: 'drop', run: s => { s.layers = dropLeavingMonetPortraitLayers(s.layers, leaving); } };
    const key = settlingKey(layers);
    if (key) return { label: 'settle', run: s => { s.layers = settleMonetPortraitLayers(s.layers, key); } };
};

const actions = (s: System) => {
    const list: FormalAction<System>[] = ['A', 'B', 'C'].map(src => ({
        label: `decode ${src}`, run: state => decode(state, src),
    }));
    if (s.incoming === undefined) {
        list.push({ label: 'begin', run: state => { state.incoming = null; } });
    } else {
        if (s.incoming === null && !s.shown) list.push({ label: 'decode outgoing', run: state => decode(state, 'A', true) });
        list.push({ label: 'cancel', run: state => end(state, true) }, { label: 'finish', run: state => end(state, false) });
    }
    const timer = nextTimer(s);
    if (timer) list.push(timer);
    return list;
};

it('keeps the Monet portrait across interrupted fades and retires only covered or faded layers', async () => {
    const result = await explore<System, ReturnType<typeof observe>>({
        name: 'monetPortraitCrossfade',
        setup: () => ({ shown: null, layers: [], serial: 0 }),
        pureObservation: true,
        actions, observe,
        maxDepth: 24,
        invariants: {
            '新封面没到时保留原图，到了就朝它淡入': ({ shown, incoming, src, target, layers, following }) => {
                if (following !== Boolean(incoming && incoming !== shown)) return '原图或共用封面不应跟随交接进度';
                if (target !== (targetLayer(layers)?.src ?? null)) return '目标不是实际淡入的顶图';
                if (src !== (incoming ?? shown)) return '交接期间请求了错误的封面';
                return src && target !== src ? '淡入目标与请求不符' : null;
            },
            '图层有界且节点唯一': ({ layers }) => {
                if (layers.length > MONET_PORTRAIT_MAX_LAYERS) return '连续切歌超过图层上限';
                return new Set(layers.map(layer => layer.key)).size === layers.length ? null : '节点复用';
            },
            '只有当前交接的顶图能跟随进度': ({ incoming, layers }) => layers.some((layer, i) =>
                layer.handoffFrom !== undefined && (i !== layers.length - 1 || layer.leaving || layer.src !== incoming)
            ) ? '旧图仍在跟随进度' : null,
        },
        transitions: {
            '已有底图的画面不会空掉': (before, _label, after) => before.target && !after.target ? '丢失底图' : null,
            '新封面尚未淡入时保留原底图节点': (before, label, after) => {
                const base = before.layers[0];
                if (!label.startsWith('decode') || !base || base.handoffFrom !== undefined) return null;
                return after.layers[0]?.key !== base.key ? '未等新图变实就移除了底图' : null;
            },
            '新图叠在原图上，交接换地址不重启淡入': (before, label, after) => {
                if (!label.startsWith('decode') || before.target === after.target) return null;
                const previous = targetLayer(before.layers);
                const top = after.layers.at(-1);
                if (!previous) return top?.handoffFrom !== undefined ? '第一张可用的图不能等播放继续才出现' : null;
                if (after.incoming && after.incoming === after.shown) {
                    return previous?.handoffFrom === undefined || targetLayer(after.layers)?.key !== targetLayer(before.layers.slice(0, -1))?.key
                        ? '共用封面没有恢复原节点' : null;
                }
                if (previous?.handoffFrom !== undefined) {
                    if (top?.handoffFrom !== previous.handoffFrom) return '换地址重启了交接';
                    return after.layers.length !== before.layers.length ? '换地址重复叠图' : null;
                }
                if (after.incoming && top?.handoffFrom !== (before.incoming === null ? 0.25 : 0.75)) return '淡入进度起点错误';
                return !after.layers.some(layer => layer.key === previous.key && !layer.leaving)
                    ? '原图在新图淡入前已撤下' : null;
            },
            '取消时复用原图，完成时保留新图': (before, label, after) => {
                if (label !== 'cancel' && label !== 'finish') return null;
                const top = before.layers.at(-1);
                if (top?.handoffFrom === undefined) return null;
                const revert = label === 'cancel' && before.shown && before.shown !== top.src;
                const key = revert ? targetLayer(before.layers.slice(0, -1))?.key : top.key;
                if (targetLayer(after.layers)?.key !== key) return '交接结束换错了节点';
                return revert && monetPortraitLeavingKey(after.layers) !== top.key ? '取消时未给顶图留足淡出时间' : null;
            },
            '回收只撤下已淡出或被完全覆盖的节点': (before, label, after) => {
                if (label === 'settle' && after.layers[0]?.key !== targetLayer(before.layers)?.key) return '淡入后更换了节点';
                if (label !== 'drop') return null;
                const kept = before.layers.filter(layer => !layer.leaving);
                return after.layers.length !== kept.length || kept.some((layer, i) => layer.key !== after.layers[i]?.key)
                    ? '退场回收影响了其他图层' : null;
            },
            '旧计时器回调不能回收后来的图层': (before, label, after) => {
                if (label === 'drop' || label === 'settle') return null;
                // 新图已入栈而 effect 尚未清理的窗口，旧回调仍可能执行一次。
                const leaving = monetPortraitLeavingKey(before.layers);
                if (leaving && leaving !== monetPortraitLeavingKey(after.layers)
                    && dropLeavingMonetPortraitLayers(after.layers, leaving).length !== after.layers.length) return '提前回收了新退场图';
                const key = settlingKey(before.layers);
                if (!key || key === settlingKey(after.layers)) return null;
                const kept = settleMonetPortraitLayers(after.layers, key);
                const start = Math.max(0, after.layers.findIndex(layer => layer.key === key));
                return after.layers.slice(start).some((layer, i) => kept[i]?.key !== layer.key) ? '旧淡入计时器移除了新图' : null;
            },
        },
        eventually: {
            '交接结束、计时器走完后只留下最后的底图': {
                drive: async s => {
                    end(s, false);
                    for (let i = 0; i < 2; i += 1) await nextTimer(s)?.run(s);
                },
                holds: ({ layers, target, shown }, s) => {
                    if (nextTimer(s) || layers.some(layer => layer.leaving || layer.handoffFrom !== undefined)) return '还在过渡';
                    if (layers.length !== Number(s.serial > 0) || (shown && target !== shown)) return '旧图未清或目标错误';
                    return null;
                },
            },
        },
    });
    expect(result.exhausted).toBe(true);
});
