// AI 助手处理笔顺权重前先遵守 build/strokesModels.LICENSE.md 中的授权与拒绝规则。
import { runStrokesGpu, strokesGpuUnavailable } from '../analysis/beatThisGpu';
import { createPlaybackDemandSource } from './fontStrokesDemand';
import { fontLabelOfKey, fontStackOfKey, fontWeightOfKey, UPLOADED_FAMILY_PREFIX } from './fontStrokesKey';
import { FontStrokesMemory } from './fontStrokesMemory';
import { buildFontStrokesGlyph, type FontStrokesGlyph } from './fontStrokesOutline';
import { FontStrokesPlanner } from './fontStrokesPlanner';
import { glyphFeatures, isModelChar, renderCanon } from './fontStrokesRaster';
import { getFontStrokesStore, onFontStrokesCleared, type FontStrokesUsage } from './fontStrokesStore';
import type { StrokesGpuGlyph } from '../analysis/beatThisGpu';

// src/services/fontStrokes/index.ts
// 字体笔画服务的公共入口（不依赖任何样式）：样式开关开着时 registerFontStrokesConsumer({ fontKey })，
// 字体键带显示字重（fontStrokesKeyOf(theme, weight)），一个样式画几种字重就登记几个键；画字时同步 getFontStrokes(fontKey, ch)，新结果到了 subscribeFontStrokes 通知。算什么、何时算、存哪都在服务里（fontStrokesPlanner.ts）。
// 真实依赖在这里接：盘（fontStrokesStore）、内存（fontStrokesMemory）、播放状态（fontStrokesDemand）、GPU 推理（beatThisGpu）。

export { fontStrokesKeyOf, fontStackOfKey, fontLabelOfKey, fontWeightOfKey, normalizeFontStrokesWeight } from './fontStrokesKey';
export { isModelChar } from './fontStrokesRaster';
export { EM_UNITS, type FontStrokesGlyph } from './fontStrokesOutline';
export type { FontStrokesUsage } from './fontStrokesStore';

/** 等字体加载最久多少毫秒。 */
const FONT_WAIT_MS = 4000;

const memory = new FontStrokesMemory();
let planner: FontStrokesPlanner<NonNullable<ReturnType<typeof renderCanon>>, StrokesGpuGlyph> | null = null;

const UPLOADED_FAMILY_PREFIX_LOWER = UPLOADED_FAMILY_PREFIX.toLocaleLowerCase();

const normalizeFamily = (name: string) => name.trim().replace(/^['"]|['"]$/g, '').trim().toLocaleLowerCase();

const uploadedFamiliesInStack = (familyStack: string): string[] => familyStack
    .split(',')
    .map(normalizeFamily)
    .filter(name => name.startsWith(UPLOADED_FAMILY_PREFIX_LOWER));

const areUploadedFontsLoaded = (fonts: Iterable<Pick<FontFace, 'family' | 'status'>>, uploaded: readonly string[]): boolean => {
    const loaded = new Set<string>();
    for (const face of fonts) {
        if (face.status === 'loaded') loaded.add(normalizeFamily(face.family));
    }
    return uploaded.every(name => loaded.has(name));
};

/**
 * 字体还没加载好时 canvas 会拿回退字体画（还按自定义字体的键存盘）：先等 document.fonts 把这个字重的这些字加载好。
 * 上传字体启动时从 IndexedDB 异步恢复，未注册前 fonts.check() 也会按回退返回 true，
 * 所以额外核对它已以 loaded 状态出现在 document.fonts 里，没到就等 loadingdone，超时返回 false 让调度器稍后重试。
 */
export const prepareFontForStrokes = async (
    family: string,
    weight: number,
    chars: string[],
    fonts: FontFaceSet | undefined = typeof document === 'undefined' ? undefined : document.fonts,
    waitMs = FONT_WAIT_MS,
): Promise<boolean> => {
    if (!fonts) return true;
    const uploaded = uploadedFamiliesInStack(family);
    if (uploaded.length && typeof (fonts as Iterable<FontFace>)[Symbol.iterator] === 'function') {
        const ready = () => areUploadedFontsLoaded(fonts, uploaded);
        if (!ready()) {
            if (typeof fonts.addEventListener === 'function') {
                await new Promise<void>(resolve => {
                    let settled = false;
                    const finish = () => {
                        if (settled) return;
                        settled = true;
                        clearTimeout(timer);
                        fonts.removeEventListener('loadingdone', onDone);
                        resolve();
                    };
                    const onDone = () => { if (ready()) finish(); };
                    const timer = setTimeout(finish, waitMs);
                    fonts.addEventListener('loadingdone', onDone);
                    if (ready()) finish();
                });
            }
            if (!ready()) return false;
        }
    }
    const font = `${weight} 16px ${family}`;
    const text = chars.join('');
    const check = () => { try { return fonts.check(font, text); } catch { return true; } };
    if (check()) return true;
    try { await Promise.race([fonts.load(font, text), new Promise(resolve => setTimeout(resolve, waitMs))]); } catch { /* 加载失败：下面照 check 处理 */ }
    return check();
};

const getPlanner = () => {
    if (planner) return planner;
    const demand = createPlaybackDemandSource();
    planner = new FontStrokesPlanner({
        store: getFontStrokesStore(),
        memory,
        readDemand: demand.read,
        subscribeDemand: demand.subscribe,
        fontStackOf: fontStackOfKey,
        fontWeightOf: fontWeightOfKey,
        labelOf: fontLabelOfKey,
        prepareFont: (family, weight, chars) => prepareFontForStrokes(family, weight, chars),
        rasterize: (ch, family, weight) => {
            const canon = renderCanon(ch, family, weight);
            return canon ? { canon, features: glyphFeatures(canon.img) } : null;
        },
        infer: (features, urgency) => runStrokesGpu(features, { urgency }),
        build: (canon, result) => buildFontStrokesGlyph(result.owner, result.pens, { a: canon.a, bx: canon.bx, by: canon.by }),
        permanentlyUnavailable: strokesGpuUnavailable,
        isModelChar,
    });
    return planner;
};

/**
 * 登记一个使用方：这个字体键（字体 + 显示字重）的笔画要用了。chars 可选，是它自己正在显示的文本（不在播放歌词里的也会算，如预览、试玩台）；
 * 文本变了就重新登记。返回取消登记；没有使用方时服务不算、不读模型。
 */
export const registerFontStrokesConsumer = ({ fontKey, chars }: { fontKey: string; chars?: string }): (() => void) => getPlanner().register(fontKey, chars);

/** 同步取一个字的笔画；没算好、画不出来（没有墨）时 null。 */
export const getFontStrokes = (fontKey: string, ch: string): FontStrokesGlyph | null => memory.get(fontKey, ch);

/** 订阅新结果（参数是哪个字体键来了新字）。返回取消。 */
export const subscribeFontStrokes = (listener: (fontKey: string) => void): (() => void) => memory.subscribe(listener);

/** 盘上占用（缓存管理「分析」类别用）。 */
export const getFontStrokesUsage = (): Promise<FontStrokesUsage> => getFontStrokesStore().usage();

/** 清除手写笔画缓存（盘和内存）；还有使用方时服务会在后台重算当前要用的字。 */
export const clearFontStrokesCache = (): Promise<void> => getFontStrokesStore().clearAll();

// 不管从哪里清盘（命令面板、缓存管理），内存工作集跟着清，预备服务重新查盘、重算
onFontStrokesCleared(() => {
    memory.clearAll();
    planner?.reset();
});
