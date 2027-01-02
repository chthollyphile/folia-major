import { describe, expect, it } from 'vitest';
import {
    getGrid3DCardGeometryKey,
    getGrid3DItemsSignature,
    getGrid3DTargetScrollLeft,
    getGrid3DWheelTarget,
    getGrid3DWindowRange,
    getGrid3DSliderDisplayName,
    getGrid3DSliderSecondaryText,
    getGrid3DSliderSummaryText,
    GRID3D_LEAP_CARDS,
    GRID3D_WINDOW_RADIUS,
    resolveGrid3DLeapPlan,
    resolveGrid3DTransitionMode,
    resolveGrid3DWheelInput,
} from '../../../src/library/suites/grid/home/Grid3DSlider';

// test/unit/gridView/grid3DSlider.test.ts
// Verifies collection cards use real descriptions instead of a hard-coded symbol.

describe('getGrid3DSliderSecondaryText', () => {
    it('uses the full local folder path as secondary text', () => {
        const folder = {
            type: 'folder',
            name: 'Astros/Classics/Cello',
            description: '本地',
        };

        expect(getGrid3DSliderDisplayName(folder)).toBe('Astros/…/Cello');
        expect(getGrid3DSliderSecondaryText(folder)).toBe('Astros/Classics/Cello');
    });

    // 虚拟的「全部歌曲」在路径的位置显示自己的名称，不退回描述「本地 / Folder」：这是 local-library
    // 截图基线里的文字。P3.1 起滑条条目带上 isVirtual 后这里改过一次，这条用例把它钉住。
    it('shows the virtual All Songs folder by its name on the second line, not its description', () => {
        for (const name of ['全部歌曲', 'All Songs']) {
            const folder = {
                type: 'folder',
                name,
                description: name === 'All Songs' ? 'Folder' : '本地',
                isVirtual: true,
            };

            expect(getGrid3DSliderDisplayName(folder)).toBe(name);
            expect(getGrid3DSliderSecondaryText(folder)).toBe(name);
            expect(getGrid3DSliderSummaryText(folder)).toBe('');
        }
    });

    it('prefers a playlist summary and falls back to its description', () => {
        expect(getGrid3DSliderSecondaryText({
            type: 'playlist',
            description: 'Creator',
            summary: '猜你喜欢的歌单',
        })).toBe('猜你喜欢的歌单');
        expect(getGrid3DSliderSecondaryText({
            type: 'playlist',
            description: 'Creator',
            summary: '',
        })).toBe('Creator');
    });

    it('does not create placeholder text when metadata is absent', () => {
        expect(getGrid3DSliderSecondaryText({ type: 'playlist' })).toBe('');
    });

    it('does not render the same playlist summary twice', () => {
        expect(getGrid3DSliderSummaryText({
            type: 'playlist',
            description: '歌单',
            summary: '猜你喜欢的歌单',
        })).toBe('');
        expect(getGrid3DSliderSummaryText({
            type: 'album',
            description: '歌手',
            summary: '专辑简介',
        })).toBe('专辑简介');
    });
});

describe('getGrid3DCardGeometryKey', () => {
    // 12 cards, 1280px viewport, 218px covers, 531px edge padding.
    const baseline = getGrid3DCardGeometryKey(12, 1280, 218, 531);

    it('stays stable while only scrolling, so centers are measured once per layout', () => {
        expect(getGrid3DCardGeometryKey(12, 1280, 218, 531)).toBe(baseline);
    });

    it('changes when a breakpoint resizes the covers without changing the card count', () => {
        // The floating player lowers the isLargeDesktop height threshold, so coverSize flips 312 -> 218
        // at an unchanged viewport width. Keying on the count alone left the cached centers stale.
        expect(getGrid3DCardGeometryKey(12, 1280, 312, 484)).not.toBe(baseline);
    });

    it('changes when edge padding shifts every card without resizing them', () => {
        expect(getGrid3DCardGeometryKey(12, 1280, 218, 480)).not.toBe(baseline);
    });

    it('changes when the viewport is resized', () => {
        expect(getGrid3DCardGeometryKey(12, 960, 218, 531)).not.toBe(baseline);
    });

    it('changes when cards are appended by progressive loading', () => {
        expect(getGrid3DCardGeometryKey(42, 1280, 218, 531)).not.toBe(baseline);
    });
});

describe('getGrid3DWindowRange', () => {
    it('keeps a long slider bounded around the focused card', () => {
        expect(getGrid3DWindowRange(5_000, 10_000)).toEqual({ start: 4_982, end: 5_019 });
    });

    it('clamps the window at both list edges', () => {
        expect(getGrid3DWindowRange(0, 100)).toEqual({ start: 0, end: 19 });
        expect(getGrid3DWindowRange(99, 100)).toEqual({ start: 81, end: 100 });
    });
});

describe('resolveGrid3DWheelInput', () => {
    const sample = (deltaY: number, timeStamp = 0) => ({ deltaX: 0, deltaY, deltaMode: 0, timeStamp });

    it('waits for an isolated slow notch but keeps continuous gestures on the trackpad path', () => {
        const first = { delta: 8, target: 1064, timeStamp: 0 };
        expect(resolveGrid3DWheelInput(sample(8), null).kind).toBe('pending');
        expect(resolveGrid3DWheelInput(sample(8, 16), first).kind).toBe('scroll');
        expect(resolveGrid3DWheelInput(sample(12, 50), first).kind).toBe('scroll');
        expect(resolveGrid3DWheelInput(sample(80, 50), { ...first, target: null }).kind).toBe('scroll');
    });

    it('starts moving on the second equal slow notch without waiting for idle', () => {
        const first = { delta: 15, timeStamp: 0, target: getGrid3DWheelTarget(798, 15, 266, 3458) };
        const second = resolveGrid3DWheelInput(sample(15, 50), first);
        expect(second.kind).toBe('step');
        expect(getGrid3DWheelTarget(first.target, second.delta, 266, 3458)).toBe(1330);
    });

    it('steps immediately for a large vertical notch or line and page units', () => {
        expect(resolveGrid3DWheelInput(sample(100), null).kind).toBe('step');
        expect(resolveGrid3DWheelInput({ ...sample(3), deltaMode: 1 }, null).kind).toBe('step');
        expect(resolveGrid3DWheelInput({ ...sample(-1), deltaMode: 2 }, null).kind).toBe('step');
    });

    it('uses the dominant axis without changing trackpad direction', () => {
        expect(resolveGrid3DWheelInput({ ...sample(12.25), deltaX: 2.5 }, null)).toEqual({ kind: 'scroll', delta: 12.25 });
        expect(resolveGrid3DWheelInput({ ...sample(7), deltaX: -18 }, null)).toEqual({ kind: 'scroll', delta: -18 });
    });
});

describe('getGrid3DWheelTarget', () => {
    it.each([8, 15, 100, 300])('centres the next card for a single delta of %i', delta => {
        expect(getGrid3DWheelTarget(798, delta, 266, 3458)).toBe(1064);
    });

    it('uses the actual pitch, recentres from a partial offset and respects both ends', () => {
        expect(getGrid3DWheelTarget(750, -100, 360, 1440)).toBe(360);
        expect(getGrid3DWheelTarget(0, -100, 360, 1440)).toBe(0);
        expect(getGrid3DWheelTarget(1440, 100, 360, 1440)).toBe(1440);
    });
});

describe('getGrid3DItemsSignature', () => {
    it('serializes item IDs safely', () => {
        const items = [{ id: 'album-1' }, { id: 'album-2' }];
        expect(getGrid3DItemsSignature(items)).toBe('["album-1","album-2"]');
    });

    it('prevents collision when IDs contain commas', () => {
        const singleItemWithComma = [{ id: 'rock, pop' }];
        const twoItemsSplit = [{ id: 'rock' }, { id: ' pop' }];

        expect(getGrid3DItemsSignature(singleItemWithComma)).not.toBe(
            getGrid3DItemsSignature(twoItemsSplit),
        );
    });
});

describe('getGrid3DTargetScrollLeft', () => {
    it('centers the card when within container bounds', () => {
        // containerWidth: 1000, scrollWidth: 3000, cardPitch: 266, coverSize: 218, edgePadding: 391
        // target = 391 + 2 * 266 + 109 - 500 = 532
        const target = getGrid3DTargetScrollLeft(2, 1000, 3000, 266, 218, 391);
        expect(target).toBe(532);
    });

    it('clamps to zero at the start of the list', () => {
        const target = getGrid3DTargetScrollLeft(0, 1200, 3000, 266, 218, 100);
        expect(target).toBe(0);
    });

    it('clamps to maxScrollLeft at the end of the list', () => {
        const target = getGrid3DTargetScrollLeft(50, 1000, 2000, 266, 218, 391);
        expect(target).toBe(1000);
    });
});

describe('resolveGrid3DTransitionMode', () => {
    it('returns "none" when the collection list changes (such as initial mount or tab switching)', () => {
        expect(resolveGrid3DTransitionMode({
            isListChanged: true,
            prevIndex: 0,
            nextIndex: 5,
        })).toBe('none');
    });

    it('returns "none" when clicking the same collection card (returning directly to A)', () => {
        expect(resolveGrid3DTransitionMode({
            isListChanged: false,
            prevIndex: 3,
            nextIndex: 3,
        })).toBe('none');
    });

    it('returns "none" when reduced motion is requested on uiMicroMotion surface', () => {
        expect(resolveGrid3DTransitionMode({
            isListChanged: false,
            prevIndex: 1,
            nextIndex: 3,
            reduceMicroMotion: true,
        })).toBe('none');
    });

    it('returns "direct" when navigating within virtual window radius', () => {
        expect(resolveGrid3DTransitionMode({
            isListChanged: false,
            prevIndex: 1,
            nextIndex: 7,
        })).toBe('direct');
        expect(resolveGrid3DTransitionMode({
            isListChanged: false,
            prevIndex: 0,
            nextIndex: GRID3D_WINDOW_RADIUS,
        })).toBe('direct');
    });

    it('returns "leap" for distant jumps exceeding window radius to provide smooth leap-in transition', () => {
        expect(resolveGrid3DTransitionMode({
            isListChanged: false,
            prevIndex: 0,
            nextIndex: GRID3D_WINDOW_RADIUS + 1,
        })).toBe('leap');
        expect(resolveGrid3DTransitionMode({
            isListChanged: false,
            prevIndex: 0,
            nextIndex: 50,
        })).toBe('leap');
    });
});

describe('resolveGrid3DLeapPlan', () => {
    it('computes forward leap staging index using default GRID3D_LEAP_CARDS', () => {
        const plan = resolveGrid3DLeapPlan({
            prevIndex: 0,
            nextIndex: 30,
            itemCount: 100,
        });

        expect(plan.direction).toBe(1);
        expect(plan.stagingIndex).toBe(30 - GRID3D_LEAP_CARDS);
    });

    it('computes backward leap staging index', () => {
        const plan = resolveGrid3DLeapPlan({
            prevIndex: 50,
            nextIndex: 10,
            itemCount: 100,
        });

        expect(plan.direction).toBe(-1);
        expect(plan.stagingIndex).toBe(10 + GRID3D_LEAP_CARDS);
    });

    it('clamps staging index when near list boundaries', () => {
        const atStart = resolveGrid3DLeapPlan({
            prevIndex: 0,
            nextIndex: 2,
            itemCount: 5,
            leapCards: 4,
        });
        expect(atStart.direction).toBe(1);
        expect(atStart.stagingIndex).toBe(0);

        const atEnd = resolveGrid3DLeapPlan({
            prevIndex: 10,
            nextIndex: 3,
            itemCount: 5,
            leapCards: 4,
        });
        expect(atEnd.direction).toBe(-1);
        expect(atEnd.stagingIndex).toBe(4);
    });

    it('supports custom leapCards count', () => {
        const plan = resolveGrid3DLeapPlan({
            prevIndex: 0,
            nextIndex: 30,
            itemCount: 100,
            leapCards: 6,
        });

        expect(plan.stagingIndex).toBe(24);
    });
});
