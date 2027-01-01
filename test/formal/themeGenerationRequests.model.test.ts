import { expect, it } from 'vitest';
import { createThemeGenerationRequests } from '@/hooks/themeGenerationRequests';
import { explore, type FormalAction } from './explorer';

// Two songs plus the previous request for each expose stale releases and cross-song interference.
const keys = ['a', 'b'];
type Request = NonNullable<ReturnType<ReturnType<typeof createThemeGenerationRequests>['begin']>>;
const setup = () => ({
    owner: createThemeGenerationRequests(),
    pending: new Map<string, Request>(),
    previous: new Map<string, Request>(),
});
type System = ReturnType<typeof setup>;
const observe = ({ owner, pending, previous }: System) => ({
    busy: owner.busy(),
    songs: keys.map(key => pending.get(key)?.canWrite() ?? null),
    old: keys.map(key => previous.get(key)?.canWrite() ?? null),
});
const actions = (): FormalAction<System>[] => keys.flatMap(key => [
    { label: 'begin' + key, run: (s: System) => {
        const task = s.owner.begin(key);
        if (Boolean(task) === s.pending.has(key)) throw Error('duplicate accepted or new song refused');
        if (task) s.pending.set(key, task);
    } },
    { label: 'edit' + key, run: (s: System) => s.owner.edited(key) },
    { label: 'stale' + key, run: (s: System) => s.previous.get(key)?.finish() },
    { label: 'end' + key, run: (s: System) => {
        const task = s.pending.get(key);
        if (task) {
            task.finish();
            s.previous.set(key, task);
            s.pending.delete(key);
        }
    } },
]);

it('manual saves revoke only the superseded write for every order of starts and completions', async () => {
    const result = await explore({
        name: 'theme generation ownership',
        setup, observe, actions,
        maxDepth: 12,
        invariants: {
            'busy until the last completion': (s, system) => s.busy === (system.pending.size > 0) ? null : 'wrong activity',
            'retired stays retired': s => s.old.includes(true) ? 'stale write' : null,
        },
        transitions: {
            'edits block only older writes for the same song': (before, label, after) => {
                const i = keys.indexOf(label.slice(-1));
                if (before.songs[1 - i] !== after.songs[1 - i]) return 'other song changed';
                const old = before.songs[i];
                const next = after.songs[i];
                if (label.startsWith('begin') && old === null) return next ? null : 'new request blocked';
                if (label.startsWith('end')) return next === null ? null : 'did not retire';
                if (label.startsWith('edit') && old !== null) return next === false ? null : 'edit lost';
                return old === next ? null : 'ownership changed';
            },
        },
        eventually: {
            'all replies arrive': {
                drive: s => { for (const task of s.pending.values()) task.finish(); },
                holds: s => s.busy || s.songs.includes(true) ? 'request still active' : null,
            },
        },
    });
    expect(result.exhausted).toBe(true);
});
