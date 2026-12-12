import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';

// test/unit/electron/windowRebuildHandoff.test.ts
// Pins that every rebuild of the main window the main process starts by itself asks the page for its
// playback first, as the rebuilds the page asks for do: a provider's own player (the Apple Music
// companion) and mpv outlive the window, and a rebuild that hands nothing on leaves them sounding
// with nobody following them. main.cjs cannot be required (it starts the whole app): the rebuild
// helper is taken from the source as it is and run with stand-ins for the names it uses.

const rootDir = path.resolve(__dirname, '../../../');
const mainCjs = readFileSync(path.join(rootDir, 'electron/main.cjs'), 'utf8');

const helperBody = mainCjs.match(/\nasync function rebuildMainWindowWithPlaybackHandoff\(reason, stillWanted = \(\) => true\) \{\n([\s\S]*?)\n\}\n/)?.[1] ?? '';

const compileHelper = (deps: {
    requestWindowPlaybackHandoff: () => Promise<unknown>;
    recreateMainWindowWithTransparencyMode: (enabled: boolean, handoff: unknown) => void;
}) => new Function(
    'requestWindowPlaybackHandoff',
    'recreateMainWindowWithTransparencyMode',
    'isTransparentPlayerBackgroundEnabled',
    'console',
    `let mainProcessWindowRebuildGeneration = 0;\nreturn async (reason, stillWanted = () => true) => {\n${helperBody}\n};`,
)(
    deps.requestWindowPlaybackHandoff,
    deps.recreateMainWindowWithTransparencyMode,
    () => true,
    { log: () => {} },
) as (reason: string, stillWanted?: () => boolean) => Promise<boolean>;

// The start of recreateMainWindowWithTransparencyMode, up to the end of its first statement group: what
// the next window gets to restore, decided before any window is touched. A statement added to it names
// something this run does not hand in (ReferenceError): add the name here.
const recreateHead = mainCjs.match(/\nfunction recreateMainWindowWithTransparencyMode\(enabled, handoff = null\) \{\n([\s\S]*?\n {2}\}\n)\n/)?.[1] ?? '';
const pauserBody = mainCjs.match(/\nfunction pauseExternalPlayersNobodyFollows\(reason\) \{\n([\s\S]*?)\n\}\n/)?.[1] ?? '';

const runRecreateHead = (given: { handoff?: unknown; carried?: boolean; kept?: unknown; mainWindow?: unknown }) => {
    const modSystem = { notePlayersOrphaned: vi.fn() };
    const rememberWindowPlaybackHandoff = vi.fn();
    const mainWindow = 'mainWindow' in given ? given.mainWindow : {};
    new Function(
        'store', 'TRANSPARENT_PLAYER_BACKGROUND_SETTING_KEY', 'rememberWindowPlaybackHandoff', 'windowPlaybackHandoffStore',
        'mainWindow', 'lastWindowPlaybackHandoffRequestAt', 'modSystem', 'console',
        `const pauseExternalPlayersNobodyFollows = (reason) => {\n${pauserBody}\n};\n`
        + `return (enabled, handoff = null) => {\n${recreateHead}\n};`,
    )(
        { set: () => {} },
        'KEY',
        rememberWindowPlaybackHandoff,
        { carryForward: () => Boolean(given.carried), peek: () => given.kept ?? null },
        mainWindow,
        0,
        modSystem,
        { log: () => {} },
    )(true, given.handoff ?? null);
    return { modSystem, rememberWindowPlaybackHandoff };
};

describe('main-process window rebuilds and the playback handoff', () => {
    it('finds the pieces it checks in main.cjs', () => {
        expect(helperBody).not.toBe('');
        expect(recreateHead).not.toBe('');
        expect(pauserBody).not.toBe('');
    });

    it('pauses the players outside the window when the next window restores nothing', () => {
        // The players of source mods (Apple Music's companion, Spotify's Soloist) hear it through api.onPlayersOrphaned.
        const { modSystem, rememberWindowPlaybackHandoff } = runRecreateHead({});
        expect(modSystem.notePlayersOrphaned).toHaveBeenCalledTimes(1);
        expect(rememberWindowPlaybackHandoff).not.toHaveBeenCalled();
    });

    it('leaves them playing when the next window has something to restore, or there was no window to follow them', () => {
        const handoff = { version: 1 };
        const answered = runRecreateHead({ handoff });
        expect(answered.rememberWindowPlaybackHandoff).toHaveBeenCalledWith(handoff);
        expect(answered.modSystem.notePlayersOrphaned).not.toHaveBeenCalled();
        // The replaced window never answered but had read a handoff itself: that one is passed on.
        expect(runRecreateHead({ carried: true }).modSystem.notePlayersOrphaned).not.toHaveBeenCalled();
        // A handoff remembered earlier still waits for the next window.
        expect(runRecreateHead({ kept: handoff }).modSystem.notePlayersOrphaned).not.toHaveBeenCalled();
        expect(runRecreateHead({ mainWindow: null }).modSystem.notePlayersOrphaned).not.toHaveBeenCalled();
    });

    it('asks the page first and rebuilds with its answer', async () => {
        const order: string[] = [];
        const handoff = { version: 1 };
        const recreate = vi.fn(() => { order.push('rebuild'); });
        const rebuild = compileHelper({
            requestWindowPlaybackHandoff: async () => { order.push('ask'); return handoff; },
            recreateMainWindowWithTransparencyMode: recreate,
        });
        expect(await rebuild('test')).toBe(true);
        expect(order).toEqual(['ask', 'rebuild']);
        expect(recreate).toHaveBeenCalledWith(true, handoff);
    });

    it('drops a rebuild that is no longer needed once the page answered, or that a newer one superseded', async () => {
        const recreate = vi.fn();
        const answers: Array<(handoff: unknown) => void> = [];
        const rebuild = compileHelper({
            requestWindowPlaybackHandoff: () => new Promise(resolve => { answers.push(resolve); }),
            recreateMainWindowWithTransparencyMode: recreate,
        });
        const notNeeded = rebuild('test', () => false);
        answers[0]({ version: 1 });
        expect(await notNeeded).toBe(false);

        const first = rebuild('first');
        const second = rebuild('second');
        answers[1]({ version: 1, n: 1 });
        answers[2]({ version: 1, n: 2 });
        expect(await first).toBe(false);
        expect(await second).toBe(true);
        expect(recreate).toHaveBeenCalledTimes(1);
        expect(recreate).toHaveBeenCalledWith(true, { version: 1, n: 2 });
    });
});
