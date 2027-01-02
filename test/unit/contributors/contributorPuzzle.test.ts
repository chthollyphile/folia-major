import { describe, expect, it, vi } from 'vitest';
import { makeContributorOrder } from '../../../src/components/contributors/contributorPuzzle';

// 每轮题目覆盖整份名单。
describe('contributor puzzle', () => {
    it('starts a fresh shuffled round without skipping or repeating anyone', () => {
        const random = vi.spyOn(Math, 'random');
        try {
            random.mockReturnValue(0);
            const first = makeContributorOrder(5);
            random.mockReturnValue(0.99);
            const replay = makeContributorOrder(5);
            expect(first).not.toEqual(replay);
            for (const round of [first, replay]) {
                expect([...round].sort()).toEqual([0, 1, 2, 3, 4]);
            }
        } finally {
            random.mockRestore();
        }
    });

    it('handles empty and single-contributor lists', () => {
        expect(makeContributorOrder(0)).toEqual([]);
        expect(makeContributorOrder(1)).toEqual([0]);
    });
});
