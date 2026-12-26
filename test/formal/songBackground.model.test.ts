import { expect, it } from 'vitest';
import { createBackgroundLocks } from '@/components/visualizer/songBackground/locks';
import { explore } from './explorer';

// A preset can be either of two pictures. Replay every ordering of edits, skips and old lock requests.
function setup() {
    const records = new Map<string, number>();
    const view = { key: null as string | null, locked: false, picture: 0, writes: 0 };
    const locks = createBackgroundLocks(new Map<string, number>(), () => view.picture, picture => {
        view.picture = picture;
        locks.changed();
    }, (key, next) => {
        view.writes++;
        if (next === undefined) records.delete(key);
        else records.set(key, next);
    }, (key, locked) => Object.assign(view, { key, locked }));
    return { records, view, locks };
}

it('keeps each lock independent while unlocked songs inherit the latest picture', async () => {
    const result = await explore({
        name: 'song backgrounds', setup, maxDepth: 12,
        actions: ({ locks, view }) => {
            const step = (label: string, action: () => void) => ({
                label, run: () => { view.writes = 0; action(); },
            });
            return [
                ...['A', 'B'].flatMap(key => [
                    step(key, () => locks.select(key)),
                    step('lock ' + key, () => locks.setLocked(key, true)),
                    step('unlock ' + key, () => locks.setLocked(key, false)),
                ]),
                step('stop', () => locks.select(null)),
                step('edit', () => { view.picture = 1 - view.picture; locks.changed(); }),
            ];
        },
        observe: ({ view, records }) => ({
            ...view, saved: { A: records.get('A'), B: records.get('B') } as Record<string, number | undefined>,
        }),
        invariants: {
            'lock matches current song': ({ key, locked, picture, saved }) =>
                locked === (key !== null && saved[key] !== undefined)
                && (!locked || saved[key!] === picture) ? null : 'inconsistent lock or picture',
        },
        transitions: {
            'no spurious changes': (before, action, after) => {
                const { key, picture, locked } = before;
                const expected = { ...before.saved };
                if (key && action === 'lock ' + key) expected[key] = picture;
                if (key && action === 'unlock ' + key) expected[key] = undefined;
                if (key && action === 'edit' && locked) expected[key] = 1 - picture;
                const selected = action === 'stop' ? null : ['A', 'B'].includes(action) ? action : key;
                const image = action === 'edit' ? 1 - picture : (selected && expected[selected]) ?? picture;
                if (after.picture !== image || after.key !== selected) return 'unexpected picture or song';
                const keys = ['A', 'B'];
                if (keys.some(k => after.saved[k] !== expected[k])) return 'wrong preset changed';
                return after.writes === keys.filter(k => before.saved[k] !== expected[k]).length ? null : 'extra write';
            },
        },
    });
    expect(result.exhausted).toBe(true);
    expect(result.states).toBeGreaterThan(30);
});
