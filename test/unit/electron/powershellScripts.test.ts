import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

// test/unit/electron/powershellScripts.test.ts - the PowerShell Folia runs is plain files, never a
// script typed out on the command line. A command line that carries -EncodedCommand (or a script as
// -Command text) reads to antivirus software as a script a program made up to run, and a security
// suite flags every start of it. Each script lives in the repository as a .ps1 and is handed over as
// -File with named parameters, so what runs is a file on disk that can be read, signed and scanned.
// Folium 2.0: the scripts live with the source mods that run them (sources/<id>/main/scripts/), and each
// mod keeps its own copy of the helper that hands them over.

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..', '..', '..');
// The helper is a CommonJS file of the mod, as it is at run time; the tests read it the same way.
const require = createRequire(import.meta.url);
const spotifyPowerShell: Record<string, unknown> = require('../../../sources/spotify/main/powershellScripts.cjs');

/** A repository path, spelled the way this platform spells it. */
const at = (...parts: string[]) => join(ROOT, ...parts);

/** The PowerShell Folia ships, as the file each caller names. */
const SCRIPTS = {
    mediaSession: 'sources/spotify/main/scripts/mediaSession.ps1',
    windowWatch: 'sources/spotify/main/scripts/windowWatch.ps1',
    windowSweep: 'sources/spotify/main/scripts/windowSweep.ps1',
} as const;

/** The modules that start PowerShell from a source mod's main entry. */
const CALLERS = ['sources/spotify/main/officialClient.cjs', 'sources/ytm/main/browserSignIn.cjs'];

const read = (file: string) => readFileSync(at(...file.split('/')), 'utf8');

describe('the PowerShell Folia runs', () => {
    it('ships every script as a readable file of its own', () => {
        for (const file of Object.values(SCRIPTS)) {
            const text = read(file);
            // A script on disk is what antivirus software can inspect and what a listener can read.
            expect(text.length, file).toBeGreaterThan(0);
            expect(text, file).toMatch(/^\uFEFF?(param\s*\(|\$ErrorActionPreference|#)/);
            // Every script is a file of its own: none of them is built from another one in code.
            expect(text, file).not.toContain('__FOLIA_PARAM__');
        }
    });

    it('hands the script over as a file, with no encoded or typed-out command line', () => {
        for (const file of CALLERS) {
            const text = read(file);
            // A base64 command line is exactly the shape a security suite takes for a made-up script.
            expect(text, file).not.toContain('-EncodedCommand');
            expect(text, file).not.toContain('toString(\'base64\')');
        }
    });

    it('names each script by the file it is, and passes nothing of it as text', () => {
        const client = read('sources/spotify/main/officialClient.cjs');
        for (const name of ['mediaSession.ps1', 'windowWatch.ps1', 'windowSweep.ps1']) {
            expect(client, name).toContain(name);
        }
    });

    it('finds a script inside the packed app through its unpacked tree', () => {
        // PowerShell opens the path itself, and an archive is not a file system to anything but Node and Electron.
        const { powershellScriptPath } = spotifyPowerShell as {
            powershellScriptPath: (folder: string, name: string) => string;
        };
        const packaged = join(ROOT, 'resources', 'app.asar', 'sources', 'spotify', 'main');
        expect(relative(ROOT, powershellScriptPath(packaged, 'windowWatch.ps1')).split(sep).join('/'))
            .toBe('resources/app.asar.unpacked/sources/spotify/main/windowWatch.ps1');
        const dev = join(ROOT, 'sources', 'spotify', 'main');
        expect(powershellScriptPath(dev, 'windowWatch.ps1')).toBe(join(dev, 'windowWatch.ps1'));
    });

    it('hands named parameters over as one argument each, and skips the ones it has none of', () => {
        const { powershellFileArguments, skipPidsArgument } = spotifyPowerShell as {
            powershellFileArguments: (scriptPath: string, parameters?: Record<string, unknown>) => string[];
            skipPidsArgument: (pids: unknown) => string;
        };
        const args = powershellFileArguments('C:/x/windowWatch.ps1', { SkipPids: '1,2', Empty: null });
        // The script's own name comes right after -File, and its named parameters after it.
        expect(args.slice(args.indexOf('-File'))).toEqual(['-File', 'C:/x/windowWatch.ps1', '-SkipPids', '1,2']);
        expect(args).not.toContain('-Empty');
        expect(args).not.toContain('-EncodedCommand');
        expect(skipPidsArgument([1, 2, 3])).toBe('1,2,3');
        expect(skipPidsArgument(['x', 1])).toBe('1');
    });
});
