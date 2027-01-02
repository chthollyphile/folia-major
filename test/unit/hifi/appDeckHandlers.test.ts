import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { PLAYBACK_DECK_ATTRIBUTE } from '@/components/hifi/useWebEngineYield';

// test/unit/hifi/appDeckHandlers.test.ts
// HiFi 路线上是 mpv 在放歌：App 的两个 deck 拿不到音源，它们还会发出的事件（让位时的那一下 pause）什么状态都不动。
//
// App 不能在单测里挂起来（它带着整个应用）。deck 那个 <audio> 的事件处理函数、src 和 useWebEngineYield 的参数从
// App.tsx 里原样取出来执行，只给它在 HiFi 路线上该用到的名字：守卫在，处理函数直接返回；守卫没了，
// 它会去碰没给的名字（automix、setPlayerState……），以 ReferenceError 失败。
// 取出来的几段现在都是不带类型的 JavaScript，直接执行；哪天里面写了类型标注，这里会报 SyntaxError，到时先去掉类型再执行。

const appText = readFileSync(path.resolve(__dirname, '../../../src/App.tsx'), 'utf8');

// deck 就是带着 useWebEngineYield 用来找它的那个属性的 <audio>。
const deckElements = [...appText.matchAll(/\n( *)<audio\n([\s\S]*?)\n\1\/>/g)]
    .map(match => match[2])
    .filter(attributes => new RegExp(`^ *${PLAYBACK_DECK_ATTRIBUTE}=`, 'm').test(attributes));
const deckAttributes = deckElements[0] ?? '';

/** deck 上各属性花括号里的表达式，按属性名：一行写完的，和从 `name={` 到同一缩进的 `}` 的。 */
const deckExpressions = new Map<string, string>();
for (const [, , name, expression] of deckAttributes.matchAll(/^( *)([A-Za-z][\w-]*)=\{(.*|.*\n[\s\S]*?\n\1\})\}$/gm)) {
    deckExpressions.set(name, expression);
}

/** 按给定的名字对一段取出来的表达式求值。 */
const evaluate = (expression: string, scope: Record<string, unknown>) => {
    const names = Object.keys(scope);
    return new Function(...names, `return (${expression});`)(...names.map(name => scope[name])) as unknown;
};

// 每个会动播放状态的事件。onLoadStart 只在出错时打日志，不在其中。
const GUARDED_HANDLERS = ['onPlay', 'onPlaying', 'onPause', 'onTimeUpdate', 'onSeeked', 'onEnded', 'onLoadedMetadata', 'onError'];

describe('the decks in App on the HiFi route', () => {
    it('finds the one deck element and its handlers', () => {
        expect(deckElements).toHaveLength(1);
        const handlers = [...deckExpressions.keys()].filter(name => /^on[A-Z]/.test(name) && name !== 'onLoadStart');
        // deck 多了一个事件处理时在这里红：它在 HiFi 路线上也得什么都不做，加进上面的清单。
        expect(handlers.sort()).toEqual([...GUARDED_HANDLERS].sort());
        expect(handlers).toHaveLength(8);
    });

    it.each(GUARDED_HANDLERS)('%s touches nothing while the route is HiFi', (name) => {
        const event = { currentTarget: {} };
        // onPause 先认领冲刷淡出造成的那一下暂停，再看路线：这一个名字给它，其余的都不给。
        const scope = (hifi: boolean) => ({ isHifiRoute: () => hifi, consumeProgrammaticPause: () => false });
        const onHifi = evaluate(deckExpressions.get(name) ?? 'undefined', scope(true)) as (e: unknown) => void;
        expect(typeof onHifi).toBe('function');
        expect(() => onHifi(event)).not.toThrow();
        // 同一个处理函数在 Web 路线上会往下走，碰到没给的名字：说明上面不抛确实是守卫拦下的。
        const onWeb = evaluate(deckExpressions.get(name) ?? 'undefined', scope(false)) as (e: unknown) => void;
        expect(() => onWeb(event)).toThrow(ReferenceError);
    });

    it('hands no deck a source while mpv plays the song', () => {
        const deckSrc = vi.fn((deck: string) => `blob:${deck}`);
        const src = (playbackRoute: string) => evaluate(deckExpressions.get('src') ?? 'null', { playbackRoute, automix: { deckSrc }, deck: 'a' });
        expect(src('hifi')).toBeUndefined();
        expect(deckSrc).not.toHaveBeenCalled();
        expect(src('web')).toBe('blob:a');
    });

    it('mounts the Web engine yield with the decks it unloads', () => {
        const calls = [...appText.matchAll(/^ *useWebEngineYield\((.*)\);$/gm)];
        expect(calls).toHaveLength(1);
        const scope = { audioRef: { current: null }, audioContextRef: { current: null }, automix: {} };
        const params = evaluate(calls[0][1], scope) as typeof scope;
        expect(params.audioRef).toBe(scope.audioRef);
        expect(params.audioContextRef).toBe(scope.audioContextRef);
        expect(params.automix).toBe(scope.automix);
    });
});
