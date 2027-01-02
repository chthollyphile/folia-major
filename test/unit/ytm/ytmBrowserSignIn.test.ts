import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { describe, expect, it, vi } from 'vitest';

// test/unit/ytm/ytmBrowserSignIn.test.ts — the browser sign-in module, without a browser: the
// pipe's message splitting, which cookies are kept and sent, where a browser is looked for, and
// how the end of a browser run is read. The browser is a stand-in process with stand-in pipes.

const require = createRequire(import.meta.url);
const {
    createBrowserSignIn, BrowserSignInError, browserCandidates, commandExecutable, cookieHeaderOf, createPipeReader, isSignedIn, registeredPlaces, youtubeCookies, startedOn, FOLDER_MARK,
    withoutCompatLayer, sanitizeDiagnostics, formatBrowserDiagnostics, parseProcessList, SKIP_COMPAT_RELAUNCH,
} = require('../../../sources/ytm/main/browserSignIn.cjs');
const { toErrorResult, describeError } = require('../../../sources/ytm/main/errors.cjs');

const cookie = (name: string, value: string, domain: string, cookiePath = '/') => ({ name, value, domain, path: cookiePath });

describe('the pipe reader', () => {
    it('joins a message cut across two chunks', () => {
        const read = createPipeReader();
        expect(read(Buffer.from('{"id":1,"res'))).toEqual([]);
        expect(read(Buffer.from('ult":{}}\0'))).toEqual(['{"id":1,"result":{}}']);
    });

    it('splits two messages that came in one chunk, and keeps the start of a third', () => {
        const read = createPipeReader();
        expect(read(Buffer.from('{"id":1}\0{"id":2}\0{"id"'))).toEqual(['{"id":1}', '{"id":2}']);
        expect(read(Buffer.from(':3}\0'))).toEqual(['{"id":3}']);
    });

    it('keeps a character whole when the cut falls inside it', () => {
        const read = createPipeReader();
        const bytes = Buffer.from('{"name":"音乐"}\0');
        const cut = bytes.indexOf(Buffer.from('乐')) + 1;
        expect(read(bytes.subarray(0, cut))).toEqual([]);
        expect(read(bytes.subarray(cut))).toEqual(['{"name":"音乐"}']);
    });
});

describe('the cookie filter', () => {
    it('keeps youtube.com and its subdomains, and only the four fields', () => {
        const kept = youtubeCookies([
            { name: 'SAPISID', value: 'a', domain: '.youtube.com', path: '/', expires: 1, httpOnly: false, secure: true },
            { name: 'host', value: 'b', domain: 'www.youtube.com', path: '/' },
            { name: 'music', value: 'c', domain: '.music.youtube.com', path: '/' },
            { name: 'bare', value: 'd', domain: 'youtube.com', path: '/' },
        ]);
        expect(kept).toEqual([
            cookie('SAPISID', 'a', '.youtube.com'), cookie('host', 'b', 'www.youtube.com'),
            cookie('music', 'c', '.music.youtube.com'), cookie('bare', 'd', 'youtube.com'),
        ]);
    });

    it('leaves out other domains, also ones that only look like YouTube', () => {
        expect(youtubeCookies([
            cookie('SAPISID', 'a', '.google.com'), cookie('x', 'b', 'notyoutube.com'), cookie('y', 'c', '.youtube.com.example.org'),
            cookie('z', 'd', 'accounts.google.com'), null, { name: 'broken' },
        ])).toEqual([]);
    });

    it('leaves out a cookie that is kept apart for another site', () => {
        expect(youtubeCookies([
            { ...cookie('embedded', 'a', '.youtube.com'), partitionKey: { topLevelSite: 'https://example.org', hasCrossSiteAncestor: true } },
            { ...cookie('older', 'b', '.youtube.com'), partitionKey: 'https://example.org' },
            { ...cookie('own', 'c', '.youtube.com'), partitionKey: { topLevelSite: 'https://youtube.com', hasCrossSiteAncestor: false } },
        ])).toEqual([cookie('own', 'c', '.youtube.com')]);
    });
});

describe('cookieHeaderOf', () => {
    it('has a name once, and of two the one of .youtube.com, whichever comes first', () => {
        expect(cookieHeaderOf([cookie('PREF', 'host', 'www.youtube.com'), cookie('PREF', 'account', '.youtube.com'), cookie('SID', 's', '.youtube.com')]))
            .toBe('PREF=account; SID=s');
        expect(cookieHeaderOf([cookie('PREF', 'account', '.youtube.com'), cookie('PREF', 'host', 'www.youtube.com')])).toBe('PREF=account');
    });

    it('leaves out what a browser would not send to www.youtube.com/youtubei/', () => {
        expect(cookieHeaderOf([
            cookie('other-host', 'a', 'music.youtube.com'), cookie('other-subdomain', 'b', '.music.youtube.com'), cookie('host-only', 'c', 'youtube.com'),
            cookie('other-path', 'd', '.youtube.com', '/embed'), cookie('', 'e', '.youtube.com'),
            cookie('own-path', 'f', '.youtube.com', '/youtubei'), cookie('www', 'g', '.www.youtube.com'),
        ])).toBe('own-path=f; www=g');
    });

    it('is empty for no cookies', () => {
        expect(cookieHeaderOf([])).toBe('');
    });
});

describe('isSignedIn', () => {
    it('needs the SAPISID cookie of .youtube.com', () => {
        expect(isSignedIn([cookie('SID', 's', '.youtube.com'), cookie('SAPISID', 'a', '.youtube.com')])).toBe(true);
        expect(isSignedIn([cookie('SID', 's', '.youtube.com')])).toBe(false);
        expect(isSignedIn([cookie('SAPISID', 'a', 'music.youtube.com')])).toBe(false);
        expect(isSignedIn([cookie('SAPISID', '', '.youtube.com')])).toBe(false);
        expect(isSignedIn([])).toBe(false);
    });
});

describe('where a browser is looked for', () => {
    const windows = { ProgramFiles: 'C:\\Program Files', 'ProgramFiles(x86)': 'C:\\Program Files (x86)', LOCALAPPDATA: 'C:\\Users\\某人\\AppData\\Local' };
    // `registry` is what the registry query prints on Windows, or the error it fails with.
    const registryOf = (registry: string | Error = '', printed = '') => vi.fn((_file: string, _args: string[], _options: any, done: (error: Error | null, stdout?: string) => void) => {
        if (registry instanceof Error) done(registry, printed);
        else done(null, registry);
    });
    const finder = (platform: string, env: Record<string, string>, installed: string[], registry: string | Error = '', lines: string[] = []) => createBrowserSignIn({
        platform, env, exists: (candidate: string) => installed.includes(candidate), execFile: registryOf(registry),
        log: (line: string) => lines.push(line), warn: (line: string) => lines.push(line),
    }).findBrowser();

    it('lists the four stable browsers first on Windows, every browser under the computer\'s programs folders before any under the person\'s own', () => {
        const candidates = browserCandidates({ platform: 'win32', env: windows });
        // Seven browsers under two programs folders (Chrome Canary is never installed there), then all eight under the person's own.
        expect(candidates).toHaveLength(22);
        expect(candidates.slice(0, 4)).toEqual([
            'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
            'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
            'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
            'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
        ]);
        expect(candidates[7]).toBe('C:\\Program Files (x86)\\BraveSoftware\\Brave-Browser\\Application\\brave.exe');
        expect(candidates.slice(14).every((candidate: string) => candidate.startsWith('C:\\Users\\某人\\AppData\\Local\\'))).toBe(true);
        expect(candidates[14]).toBe('C:\\Users\\某人\\AppData\\Local\\Google\\Chrome\\Application\\chrome.exe');
    });

    it('then Chrome Beta, Dev and Helium under the programs folders, and Chrome Canary only under the person\'s own on Windows', () => {
        const candidates = browserCandidates({ platform: 'win32', env: windows });
        expect(candidates.slice(8, 14)).toEqual([
            'C:\\Program Files\\Google\\Chrome Beta\\Application\\chrome.exe',
            'C:\\Program Files (x86)\\Google\\Chrome Beta\\Application\\chrome.exe',
            'C:\\Program Files\\Google\\Chrome Dev\\Application\\chrome.exe',
            'C:\\Program Files (x86)\\Google\\Chrome Dev\\Application\\chrome.exe',
            'C:\\Program Files\\imput\\Helium\\Application\\chrome.exe',
            'C:\\Program Files (x86)\\imput\\Helium\\Application\\chrome.exe',
        ]);
        expect(candidates.slice(18)).toEqual([
            'C:\\Users\\某人\\AppData\\Local\\Google\\Chrome Beta\\Application\\chrome.exe',
            'C:\\Users\\某人\\AppData\\Local\\Google\\Chrome Dev\\Application\\chrome.exe',
            'C:\\Users\\某人\\AppData\\Local\\Google\\Chrome SxS\\Application\\chrome.exe',
            'C:\\Users\\某人\\AppData\\Local\\imput\\Helium\\Application\\chrome.exe',
        ]);
        expect(candidates.filter((candidate: string) => candidate.includes('Chrome SxS'))).toHaveLength(1);
    });

    it('takes Chrome before Edge, any browser of the computer before a person\'s own Chrome, and that one when it is all there is', async () => {
        const chrome = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
        const edge = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
        const brave = 'C:\\Program Files\\BraveSoftware\\Brave-Browser\\Application\\brave.exe';
        const ownChrome = 'C:\\Users\\某人\\AppData\\Local\\Google\\Chrome\\Application\\chrome.exe';
        expect(await finder('win32', windows, [edge, chrome])).toBe(chrome);
        expect(await finder('win32', windows, [ownChrome, edge])).toBe(edge);
        expect(await finder('win32', windows, [ownChrome, brave])).toBe(brave);
        expect(await finder('win32', windows, [ownChrome])).toBe(ownChrome);
        expect(await finder('win32', windows, [])).toBeNull();
    });

    it('takes a stable browser before Chrome\'s other channels and Helium, and one of those when it is all there is', async () => {
        const beta = 'C:\\Program Files\\Google\\Chrome Beta\\Application\\chrome.exe';
        const helium = 'C:\\Program Files\\imput\\Helium\\Application\\chrome.exe';
        const canary = 'C:\\Users\\某人\\AppData\\Local\\Google\\Chrome SxS\\Application\\chrome.exe';
        const brave = 'C:\\Program Files (x86)\\BraveSoftware\\Brave-Browser\\Application\\brave.exe';
        expect(await finder('win32', windows, [helium, beta, brave])).toBe(brave);
        expect(await finder('win32', windows, [helium, beta])).toBe(beta);
        expect(await finder('win32', windows, [canary, helium])).toBe(helium);
        expect(await finder('win32', windows, [canary])).toBe(canary);
    });

    it('names the browser it found in the log, also where the file is chrome.exe for several', async () => {
        const lines: string[] = [];
        await createBrowserSignIn({
            platform: 'win32', env: windows, exists: (candidate: string) => candidate.includes('imput'), log: (line: string) => lines.push(line), warn: () => {},
        }).findBrowser();
        expect(lines).toEqual(['[Ytm] Sign-in can use Helium (chrome.exe)']);
    });

    // Issue 1227: a portable Edge, set as the default browser, under a folder of the person's choosing.
    const portableEdge = 'D:\\便携软件\\Edge\\App\\msedge.exe';
    const registered = [
        `"${portableEdge}" --single-argument %1`,
        'C:\\Program Files\\Internet Explorer\\iexplore.exe',
        `"${portableEdge}"`,
        '"C:\\Program Files\\Mozilla Firefox\\firefox.exe"',
        'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
        '',
    ].join('\r\n');

    it('on Windows, takes the default browser from the registry where no browser is installed', async () => {
        const lines: string[] = [];
        expect(await finder('win32', windows, [portableEdge], registered, lines)).toBe(portableEdge);
        expect(lines).toEqual(['[Ytm] Sign-in can use a browser from the registry (msedge.exe)']);
    });

    it('asks the registry only where no browser is installed, and only on Windows', async () => {
        const chrome = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
        const execFile = registryOf(registered);
        const found = await createBrowserSignIn({ platform: 'win32', env: windows, exists: (candidate: string) => candidate === chrome || candidate === portableEdge, execFile, log: () => {}, warn: () => {} }).findBrowser();
        expect(found).toBe(chrome);
        expect(execFile).not.toHaveBeenCalled();
        const elsewhere = registryOf(registered);
        expect(await createBrowserSignIn({ platform: 'linux', env: {}, exists: () => false, execFile: elsewhere, log: () => {}, warn: () => {} }).findBrowser()).toBeNull();
        expect(elsewhere).not.toHaveBeenCalled();
    });

    it('asks the system\'s own PowerShell, by its full path and hidden', async () => {
        const execFile = registryOf('');
        await createBrowserSignIn({ platform: 'win32', env: { ...windows, SystemRoot: 'C:\\Windows' }, exists: () => false, execFile, log: () => {}, warn: () => {} }).findBrowser();
        const [file, args, options] = execFile.mock.calls[0];
        expect(file).toBe('C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe');
        expect(args.slice(0, 3)).toEqual(['-NoProfile', '-NonInteractive', '-Command']);
        expect(options).toMatchObject({ windowsHide: true });
    });

    it('takes the next registered browser where the default one is gone or is not one it can start', async () => {
        const chrome = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
        // The portable Edge was moved away; Chrome is registered, at a place not looked at otherwise.
        expect(await finder('win32', { LOCALAPPDATA: 'C:\\Users\\某人\\AppData\\Local' }, [chrome], registered)).toBe(chrome);
        // Only Internet Explorer and Firefox are there.
        expect(await finder('win32', windows, ['C:\\Program Files\\Internet Explorer\\iexplore.exe', 'C:\\Program Files\\Mozilla Firefox\\firefox.exe'], registered)).toBeNull();
    });

    it('finds no browser, and says so, where the registry cannot be read', async () => {
        const lines: string[] = [];
        expect(await finder('win32', windows, [portableEdge], Object.assign(new Error('spawn'), { code: 'ENOENT' }), lines)).toBeNull();
        expect(lines).toEqual([
            '[Ytm] The browsers in the registry could not be read (ENOENT)',
            '[Ytm] No Chrome (of any channel), Edge, Chromium, Brave or Helium was found for the sign-in, installed or registered',
        ]);
    });

    it('still takes what the registry query printed before it failed', async () => {
        const lines: string[] = [];
        const execFile = registryOf(Object.assign(new Error('Command failed'), { code: 1 }), registered);
        const found = await createBrowserSignIn({
            platform: 'win32', env: windows, exists: (candidate: string) => candidate === portableEdge, execFile,
            log: (line: string) => lines.push(line), warn: (line: string) => lines.push(line),
        }).findBrowser();
        expect(found).toBe(portableEdge);
        expect(lines).toEqual(['[Ytm] The browsers in the registry could not be read (1)', '[Ytm] Sign-in can use a browser from the registry (msedge.exe)']);
    });

    it('reads the executable from a registry command, quoted or not', () => {
        expect(commandExecutable('"D:\\A B\\msedge.exe" --single-argument %1')).toBe('D:\\A B\\msedge.exe');
        expect(commandExecutable('C:\\Program Files\\Internet Explorer\\iexplore.exe')).toBe('C:\\Program Files\\Internet Explorer\\iexplore.exe');
        expect(commandExecutable('C:\\Tools\\Chrome.EXE -- %1')).toBe('C:\\Tools\\Chrome.EXE');
        expect(commandExecutable('  ')).toBeNull();
        expect(commandExecutable(undefined)).toBeNull();
    });

    it('keeps only absolute paths of chrome.exe, msedge.exe and brave.exe from the registry, each once', () => {
        expect(registeredPlaces([
            '"D:\\Edge\\MSEDGE.EXE" %1', '"d:\\edge\\msedge.exe"', 'msedge.exe', '"..\\chrome.exe"', '"D:\\Portable\\EdgePortable.exe"',
            '"C:\\Brave\\brave.exe"', '"C:\\Vivaldi\\vivaldi.exe"',
        ]).map((place: { file: string }) => place.file)).toEqual(['D:\\Edge\\MSEDGE.EXE', 'C:\\Brave\\brave.exe']);
    });

    it('skips a programs folder the computer does not name', () => {
        expect(browserCandidates({ platform: 'win32', env: { ProgramFiles: 'C:\\Program Files' } })).toHaveLength(7);
    });

    it('looks in the computer\'s applications folder on macOS, then in the person\'s own', async () => {
        const candidates = browserCandidates({ platform: 'darwin', env: { HOME: '/Users/someone' } });
        expect(candidates).toHaveLength(16);
        expect(candidates.slice(0, 4)).toEqual([
            '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
            '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
            '/Applications/Chromium.app/Contents/MacOS/Chromium',
            '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser',
        ]);
        expect(candidates[8]).toBe('/Users/someone/Applications/Google Chrome.app/Contents/MacOS/Google Chrome');
        expect(await finder('darwin', {}, ['/Applications/Brave Browser.app/Contents/MacOS/Brave Browser']))
            .toBe('/Applications/Brave Browser.app/Contents/MacOS/Brave Browser');
    });

    it('looks for Chrome\'s other channels and Helium on macOS after the four, under their own application names', async () => {
        const candidates = browserCandidates({ platform: 'darwin', env: { HOME: '/Users/someone' } });
        expect(candidates.slice(4, 8)).toEqual([
            '/Applications/Google Chrome Beta.app/Contents/MacOS/Google Chrome Beta',
            '/Applications/Google Chrome Dev.app/Contents/MacOS/Google Chrome Dev',
            '/Applications/Google Chrome Canary.app/Contents/MacOS/Google Chrome Canary',
            '/Applications/Helium.app/Contents/MacOS/Helium',
        ]);
        expect(candidates[15]).toBe('/Users/someone/Applications/Helium.app/Contents/MacOS/Helium');
        expect(await finder('darwin', { HOME: '/Users/someone' }, ['/Users/someone/Applications/Helium.app/Contents/MacOS/Helium', '/Applications/Google Chrome Canary.app/Contents/MacOS/Google Chrome Canary']))
            .toBe('/Applications/Google Chrome Canary.app/Contents/MacOS/Google Chrome Canary');
    });

    it('looks for the usual names on PATH on Linux, in its absolute folders only', async () => {
        const env = { PATH: '/usr/local/bin:/usr/bin' };
        expect(browserCandidates({ platform: 'linux', env }).slice(0, 4)).toEqual([
            '/usr/local/bin/google-chrome', '/usr/bin/google-chrome', '/usr/local/bin/google-chrome-stable', '/usr/bin/google-chrome-stable',
        ]);
        expect(await finder('linux', env, ['/usr/bin/chromium-browser', '/usr/bin/brave'])).toBe('/usr/bin/chromium-browser');
        expect(await finder('linux', {}, ['/usr/bin/chromium'])).toBeNull();
        // A folder named from wherever the app was started is not looked in.
        expect(browserCandidates({ platform: 'linux', env: { PATH: '.:bin::../tools:/usr/bin' } }).every((candidate: string) => candidate.startsWith('/usr/bin/'))).toBe(true);
        expect(await finder('linux', { PATH: '.:bin' }, ['google-chrome', 'bin/google-chrome'])).toBeNull();
    });

    it('looks for Chrome\'s other channels and Helium on Linux by their command names, after the stable four', async () => {
        const env = { PATH: '/usr/bin' };
        expect(browserCandidates({ platform: 'linux', env }).slice(8)).toEqual([
            '/usr/bin/google-chrome-beta', '/usr/bin/google-chrome-unstable', '/usr/bin/google-chrome-canary', '/usr/bin/helium', '/usr/bin/helium-browser',
        ]);
        // The reporter of issue 812: Chrome Beta and Dev from the AUR, and helium-browser-bin.
        expect(await finder('linux', env, ['/usr/bin/helium-browser', '/usr/bin/google-chrome-unstable', '/usr/bin/google-chrome-beta'])).toBe('/usr/bin/google-chrome-beta');
        expect(await finder('linux', env, ['/usr/bin/helium-browser', '/usr/bin/google-chrome-unstable'])).toBe('/usr/bin/google-chrome-unstable');
        expect(await finder('linux', env, ['/usr/bin/helium-browser'])).toBe('/usr/bin/helium-browser');
        expect(await finder('linux', env, ['/usr/bin/helium-browser', '/usr/bin/chromium'])).toBe('/usr/bin/chromium');
    });
});

// A stand-in for the browser process. `answer` is called with each message the module writes to
// the pipe and says what the browser does about it.
const fakeBrowser = (answer: (message: { id: number; method: string }, browser: any) => void = () => {}) => {
    const browser: any = new EventEmitter();
    const toBrowser = new PassThrough();
    const fromBrowser = new PassThrough();
    const read = createPipeReader();
    browser.pid = 4242;
    browser.stdio = [null, null, null, toBrowser, fromBrowser];
    browser.asked = [] as string[];
    browser.say = (value: unknown) => fromBrowser.write(typeof value === 'string' ? value : `${JSON.stringify(value)}\0`);
    browser.kill = vi.fn(() => { setImmediate(() => browser.emit('exit', null, 'SIGKILL')); return true; });
    toBrowser.on('data', chunk => {
        for (const text of read(chunk)) {
            const message = JSON.parse(text);
            browser.asked.push(message.method);
            answer(message, browser);
        }
    });
    const spawn = vi.fn((_path: string, _args: string[], _options: Record<string, unknown>) => browser);
    return { browser, spawn };
};

const BROWSER = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const PROFILE = 'C:\\Users\\某人\\AppData\\Roaming\\folia app\\ytm-browser';
const quiet = { log: () => {}, warn: () => {} };
const emptyProcessList = (_file: string, _args: string[], _options: unknown, done: (error: Error | null, stdout?: string) => void) => { done(null, ''); };
const instantWait = async () => {};

describe('openSignIn', () => {
    // The folder is not made here: `mark` is a stand-in.
    const open = (elapsed: { ms: number }, spawn: unknown, mark: unknown = () => {}, platform = 'win32') => createBrowserSignIn({
        spawn, mark, platform, now: () => elapsed.ms, execFile: emptyProcessList, wait: instantWait, ...quiet,
    }).openSignIn(BROWSER, PROFILE);

    it('puts the app\'s mark into the folder before the browser is started, and starts none on a folder it could not mark', async () => {
        const { spawn } = fakeBrowser();
        const mark = vi.fn();
        open({ ms: 0 }, spawn, mark);
        expect(mark).toHaveBeenCalledWith(PROFILE);
        expect(mark.mock.invocationCallOrder[0]).toBeLessThan(spawn.mock.invocationCallOrder[0]);

        const unmarked = fakeBrowser();
        const run = open({ ms: 0 }, unmarked.spawn, () => { throw Object.assign(new Error(`EPERM: operation not permitted, mkdir '${PROFILE}'`), { code: 'EPERM' }); });
        await expect(run.closed).resolves.toBe('at-once');
        expect(unmarked.spawn).not.toHaveBeenCalled();

        // The mark as it is really made: a file of the app's own in a folder that may not exist yet.
        const folder = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'folia-ytm-mark-')), 'ytm-sign-in');
        createBrowserSignIn({ spawn: fakeBrowser().spawn, execFile: emptyProcessList, wait: instantWait, ...quiet }).openSignIn(BROWSER, folder);
        expect(fs.readdirSync(folder)).toEqual([FOLDER_MARK]);
        fs.rmSync(path.dirname(folder), { recursive: true, force: true });
    });

    it('starts an ordinary browser: the folder as one argument, no shell, no debugging switch', () => {
        const { spawn } = fakeBrowser();
        open({ ms: 0 }, spawn);
        const [file, args, options] = spawn.mock.calls[0];
        expect(file).toBe(BROWSER);
        expect(args).toEqual([
            `--user-data-dir=${PROFILE}`, '--no-first-run', '--no-default-browser-check', '--portable', SKIP_COMPAT_RELAUNCH,
            'https://accounts.google.com/ServiceLogin?service=youtube&continue=https%3A%2F%2Fmusic.youtube.com%2F',
        ]);
        expect(args.some(arg => /debug|headless|automation|do-not-de-elevate/i.test(arg))).toBe(false);
        expect(options).toMatchObject({ shell: false, stdio: 'ignore', detached: true });
        // Windows-only switches (`--portable`, `--edge-skip-compat-layer-relaunch`) stay off on macOS and Linux.
        for (const platform of ['darwin', 'linux']) {
            const elsewhere = fakeBrowser();
            open({ ms: 0 }, elsewhere.spawn, () => {}, platform);
            const [, otherArgs, otherOptions] = elsewhere.spawn.mock.calls[0];
            expect(otherArgs).not.toContain('--portable');
            expect(otherArgs).not.toContain(SKIP_COMPAT_RELAUNCH);
            expect(otherArgs).not.toContain('--do-not-de-elevate');
            expect(otherOptions).not.toHaveProperty('env');
        }
    });

    it('strips __COMPAT_LAYER case-insensitively from the child env on Windows without mutating the parent env', () => {
        const parentEnv: Record<string, string> = {
            PATH: 'C:\\Windows\\System32',
            __COMPAT_LAYER: 'DetectorsAppHealth',
            __compat_layer: 'RunAsInvoker',
            __Compat_Layer: 'HighDpiAware',
            KEEP_ME: 'ok',
        };
        const { spawn } = fakeBrowser();
        createBrowserSignIn({ spawn, mark: () => {}, platform: 'win32', env: parentEnv, execFile: emptyProcessList, wait: instantWait, ...quiet }).openSignIn(EDGE, PROFILE);
        const [, args, options] = spawn.mock.calls[0];
        expect(args).toContain(SKIP_COMPAT_RELAUNCH);
        expect(args).not.toContain('--do-not-de-elevate');
        const childEnv = options.env as Record<string, string>;
        expect(childEnv).toEqual({ PATH: 'C:\\Windows\\System32', KEEP_ME: 'ok' });
        expect(Object.keys(childEnv).some(key => key.toLowerCase() === '__compat_layer')).toBe(false);
        // The parent environment object stays untouched.
        expect(parentEnv.__COMPAT_LAYER).toBe('DetectorsAppHealth');
        expect(parentEnv.__compat_layer).toBe('RunAsInvoker');
        expect(parentEnv.__Compat_Layer).toBe('HighDpiAware');

        // Helper function directly preserves unrelated variables and handles empty inputs.
        expect(withoutCompatLayer(parentEnv)).toEqual({ PATH: 'C:\\Windows\\System32', KEEP_ME: 'ok' });
        expect(withoutCompatLayer(undefined)).toEqual({});
    });

    it('reads an end after a while as the window being closed', async () => {
        const elapsed = { ms: 0 };
        const { browser, spawn } = fakeBrowser();
        const run = open(elapsed, spawn);
        elapsed.ms = 48_000;
        browser.emit('exit', 0, null);
        await expect(run.closed).resolves.toBe('closed');
    });

    it('never reads an end within two seconds as the window being closed', async () => {
        const elapsed = { ms: 0 };
        const { browser, spawn } = fakeBrowser();
        const run = open(elapsed, spawn);
        elapsed.ms = 380;
        browser.emit('exit', 0, null);
        await expect(run.closed).resolves.toBe('at-once');
    });

    it('reads a browser that never started as an end at once, whenever the news comes', async () => {
        const elapsed = { ms: 0 };
        const { browser, spawn } = fakeBrowser();
        browser.pid = undefined;
        const run = open(elapsed, spawn);
        elapsed.ms = 5000;
        browser.emit('error', Object.assign(new Error(`spawn ${BROWSER} ENOENT`), { code: 'ENOENT' }));
        await expect(run.closed).resolves.toBe('at-once');

        const refused = open({ ms: 0 }, () => { throw new Error('spawn UNKNOWN'); });
        await expect(refused.closed).resolves.toBe('at-once');
    });

    it('reads an end after stop() as stopped, also within two seconds', async () => {
        const { browser, spawn } = fakeBrowser();
        const run = open({ ms: 0 }, spawn);
        run.stop();
        run.stop();
        expect(browser.kill).toHaveBeenCalledTimes(1);
        await expect(run.closed).resolves.toBe('stopped');
    });
});

describe('readCookies', () => {
    const profileCookies = [
        { name: 'SAPISID', value: 'secret-value-1', domain: '.youtube.com', path: '/', expires: 1, secure: true },
        { name: 'SID', value: 'secret-value-2', domain: '.google.com', path: '/' },
    ];
    const reader = (spawn: unknown, lines: string[] = [], extra: Record<string, unknown> = {}) => createBrowserSignIn({
        spawn, platform: 'win32', execFile: emptyProcessList, wait: instantWait,
        log: (line: string) => lines.push(line), warn: (line: string) => lines.push(line), ...extra,
    });

    it('starts the browser headless on the pipe, with no page to open', async () => {
        const parentEnv: Record<string, string> = { PATH: 'C:\\Windows', __COMPAT_LAYER: 'DetectorsAppHealth', __compat_layer: 'ElevateCreateProcess' };
        const { spawn } = fakeBrowser((message, browser) => {
            if (message.method === 'Storage.getCookies') browser.say({ id: message.id, result: { cookies: [] } });
            else browser.emit('exit', 0, null);
        });
        await reader(spawn, [], { env: parentEnv }).readCookies(EDGE, PROFILE);
        const [file, args, options] = spawn.mock.calls[0];
        expect(file).toBe(EDGE);
        expect(args).toEqual(expect.arrayContaining([
            '--headless=new', '--remote-debugging-pipe', '--no-startup-window', `--user-data-dir=${PROFILE}`, '--portable', SKIP_COMPAT_RELAUNCH,
        ]));
        expect(args.some(arg => /^(https?:|about:)/.test(arg) || /debugging-port|do-not-de-elevate/.test(arg))).toBe(false);
        expect(options).toMatchObject({ shell: false, stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] });
        expect(options.env).toEqual({ PATH: 'C:\\Windows' });
        expect(parentEnv.__COMPAT_LAYER).toBe('DetectorsAppHealth');

        // macOS and Linux keep their flags and env unchanged.
        for (const platform of ['darwin', 'linux']) {
            const other = fakeBrowser((message, browser) => {
                if (message.method === 'Storage.getCookies') browser.say({ id: message.id, result: { cookies: [] } });
                else browser.emit('exit', 0, null);
            });
            await reader(other.spawn, [], { platform, env: parentEnv }).readCookies('/usr/bin/chromium', '/tmp/profile');
            expect(other.spawn.mock.calls[0][1]).not.toContain(SKIP_COMPAT_RELAUNCH);
            expect(other.spawn.mock.calls[0][1]).not.toContain('--portable');
            expect(other.spawn.mock.calls[0][2]).not.toHaveProperty('env');
        }
    });

    it('gives the cookies of YouTube after the browser has closed, and logs no value', async () => {
        const lines: string[] = [];
        const { browser, spawn } = fakeBrowser((message, self) => {
            if (message.method === 'Storage.getCookies') {
                // The browser's own news first, then the answer cut in two.
                self.say({ method: 'Target.targetCreated', params: {} });
                const answer = `${JSON.stringify({ id: message.id, result: { cookies: profileCookies } })}\0`;
                self.say(answer.slice(0, 30));
                self.say(answer.slice(30));
            } else {
                self.say({ id: message.id, result: {} });
                self.emit('exit', 0, null);
            }
        });
        const cookies = await reader(spawn, lines).readCookies(BROWSER, PROFILE);
        expect(cookies).toEqual([{ name: 'SAPISID', value: 'secret-value-1', domain: '.youtube.com', path: '/' }]);
        expect(browser.asked).toEqual(['Storage.getCookies', 'Browser.close']);
        expect(browser.kill).not.toHaveBeenCalled();
        expect(lines.join('\n')).toContain('2 cookies, 1 of YouTube, signed in: true');
        expect(lines.join('\n')).not.toContain('secret-value');
    });

    it('ends a browser that does not answer and fails with a fixed sentence', async () => {
        const { browser, spawn } = fakeBrowser();
        const failure = await reader(spawn).readCookies(BROWSER, PROFILE, { timeoutMs: 15 }).catch((error: unknown) => error);
        expect(failure).toBeInstanceOf(BrowserSignInError);
        expect(failure).toMatchObject({ code: 'timeout', message: 'The browser did not answer in time' });
        expect(browser.kill).toHaveBeenCalledWith('SIGKILL');
    });

    it('fails when the browser ends without an answer, as it does on a folder another browser holds', async () => {
        const { spawn } = fakeBrowser((_message, browser) => browser.emit('exit', 0, null));
        await expect(reader(spawn).readCookies(BROWSER, PROFILE)).rejects.toMatchObject({ name: 'BrowserSignInError', code: 'exited' });
    });

    it('puts nothing the pipe said into the error or the log', async () => {
        for (const said of ['SAPISID=secret-value-1 is not JSON\0', { id: 1, error: { message: 'secret-value-1' } }]) {
            const lines: string[] = [];
            const { browser, spawn } = fakeBrowser((_message, self) => self.say(said));
            const failure = await reader(spawn, lines).readCookies(BROWSER, PROFILE).catch((error: unknown) => error);
            expect(failure).toMatchObject({ name: 'BrowserSignInError', code: 'protocol' });
            expect(`${String(failure)} ${JSON.stringify(failure)} ${lines.join(' ')}`).not.toContain('secret-value');
            expect(browser.kill).toHaveBeenCalledTimes(1);
        }
    });

    it('fails as not started when the browser cannot be started', async () => {
        const { browser, spawn } = fakeBrowser();
        browser.pid = undefined;
        const reading = reader(spawn).readCookies(BROWSER, PROFILE);
        browser.emit('error', Object.assign(new Error(`spawn ${BROWSER} ENOENT`), { code: 'ENOENT' }));
        await expect(reading).rejects.toMatchObject({ code: 'not-started' });
        await expect(reader(() => { throw new Error('spawn UNKNOWN'); }).readCookies(BROWSER, PROFILE)).rejects.toMatchObject({ code: 'not-started' });
    });

    // Out of file handles, Node gives a child without pipes and reports the failure a moment
    // later; an 'error' event nobody listens to is an uncaught exception.
    it('listens for the failure of a browser that came without pipes', async () => {
        const { browser, spawn } = fakeBrowser();
        Object.assign(browser, { pid: undefined, stdio: undefined });
        const reading = reader(spawn).readCookies(BROWSER, PROFILE);
        expect(browser.listenerCount('error')).toBe(1);
        browser.emit('error', Object.assign(new Error(`spawn ${BROWSER} EMFILE`), { code: 'EMFILE' }));
        await expect(reading).rejects.toMatchObject({ code: 'not-started' });
    });
});

describe('removeProfile', () => {
    it('removes a profile folder with what is in it', async () => {
        const { removeProfile } = createBrowserSignIn(quiet);
        const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'folia-ytm-profile-'));
        fs.writeFileSync(path.join(folder, 'Local State'), '{}');
        fs.mkdirSync(path.join(folder, 'Default'));
        fs.writeFileSync(path.join(folder, 'Default', 'Cookies'), 'x');
        expect(await removeProfile(folder)).toBe(true);
        expect(fs.existsSync(folder)).toBe(false);
        expect(await removeProfile(folder)).toBe(true);
    });

    // The remover is a stand-in here: a guard that let one of these through must not reach a real folder.
    it('refuses, and removes nothing, when the path is not a profile folder of its own', async () => {
        const remove = vi.fn(async () => {});
        const { removeProfile } = createBrowserSignIn({ ...quiet, remove });
        const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'folia-ytm-other-'));
        const profile = path.join(folder, 'profile');
        fs.mkdirSync(profile);
        fs.writeFileSync(path.join(profile, 'Local State'), '{}');
        fs.writeFileSync(path.join(folder, 'notes.txt'), 'x');
        for (const refused of ['profile', '', path.parse(folder).root, folder, `${profile}${path.sep}..`, `${profile}/../profile`]) {
            expect(await removeProfile(refused)).toBe(false);
        }
        expect(remove).not.toHaveBeenCalled();
        expect(await removeProfile(profile)).toBe(true);
        expect(remove).toHaveBeenCalledWith(profile);
        // A folder with other content and neither the app's mark nor "Local State" is nobody's profile.
        fs.rmSync(path.join(profile, 'Local State'));
        fs.writeFileSync(path.join(profile, 'Preferences'), '{}');
        expect(await removeProfile(profile)).toBe(false);
        fs.writeFileSync(path.join(profile, FOLDER_MARK), '');
        expect(await removeProfile(profile)).toBe(true);
        expect(remove).toHaveBeenCalledTimes(2);
        fs.rmSync(folder, { recursive: true, force: true });
    });

    // A clock that only the waits of the removal move.
    const waited = () => {
        const clock = { ms: 0, waits: [] as number[] };
        return { clock, now: () => clock.ms, wait: async (ms: number) => { clock.waits.push(ms); clock.ms += ms; } };
    };

    it('still takes the folder for its own after a removal that failed half-way, and then removes it', async () => {
        // As a version that set no mark left it: the removal itself marks it before it deletes anything.
        const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'folia-ytm-half-'));
        fs.writeFileSync(path.join(folder, 'Local State'), '{}');
        fs.mkdirSync(path.join(folder, 'Default'));
        fs.writeFileSync(path.join(folder, 'Default', 'Cookies'), 'x');
        // A running browser holds its databases: here everything under Default.
        const rm = fs.promises.rm;
        const held = vi.spyOn(fs.promises, 'rm').mockImplementation(async (target, options) => {
            if (path.basename(String(target)) === 'Default') throw Object.assign(new Error('EBUSY: resource busy or locked'), { code: 'EBUSY' });
            return rm(target, options);
        });
        const warn = vi.fn();
        try {
            const { clock, now, wait } = waited();
            expect(await createBrowserSignIn({ log: () => {}, warn, now, wait }).removeProfile(folder)).toBe(false);
            expect(clock.ms).toBeLessThanOrEqual(4000);
        } finally {
            held.mockRestore();
        }
        // "Local State" went with the first pass; the mark is what is left to know the folder by.
        expect(fs.readdirSync(folder).sort()).toEqual(['Default', FOLDER_MARK].sort());
        expect(String(warn.mock.calls.at(-1))).toMatch(/could not be removed in \d+ pass\(es\) \(EBUSY\)/);
        expect(JSON.stringify(warn.mock.calls)).not.toContain(path.basename(folder));
        // The last step fails: the folder itself stays (a file was written into it meanwhile). The mark is put back.
        const stays = vi.spyOn(fs.promises, 'rmdir').mockRejectedValue(Object.assign(new Error('ENOTEMPTY: directory not empty'), { code: 'ENOTEMPTY' }));
        try {
            expect(await createBrowserSignIn({ ...quiet, ...waited() }).removeProfile(folder)).toBe(false);
        } finally {
            stays.mockRestore();
        }
        expect(fs.readdirSync(folder)).toEqual([FOLDER_MARK]);
        expect(await createBrowserSignIn(quiet).removeProfile(folder)).toBe(true);
        expect(fs.existsSync(folder)).toBe(false);
    });

    it('answers within its time limit while the folder is held, and tries nothing after it has answered', async () => {
        const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'folia-ytm-held-'));
        const { clock, now, wait } = waited();
        const remove = vi.fn(async (_dir: string): Promise<void> => { throw Object.assign(new Error('EBUSY'), { code: 'EBUSY' }); });
        expect(await createBrowserSignIn({ ...quiet, remove, now, wait }).removeProfile(folder)).toBe(false);
        expect(clock.ms).toBeLessThanOrEqual(4000);
        expect(clock.waits.every(ms => ms === clock.waits[0])).toBe(true);
        expect(remove).toHaveBeenCalledTimes(clock.waits.length + 1);
        const passes = remove.mock.calls.length;
        await new Promise(resolve => { setImmediate(resolve); });
        expect(remove).toHaveBeenCalledTimes(passes);

        // A pass that succeeds ends it at once.
        remove.mockReset();
        remove.mockRejectedValueOnce(Object.assign(new Error('EBUSY'), { code: 'EBUSY' })).mockResolvedValue(undefined);
        expect(await createBrowserSignIn({ ...quiet, remove, ...waited() }).removeProfile(folder)).toBe(true);
        expect(remove).toHaveBeenCalledTimes(2);
        fs.rmSync(folder, { recursive: true, force: true });
    });
});

describe('a browser an earlier run left on the folder', () => {
    const NODE_QUOTED = `"${BROWSER}" "--user-data-dir=${PROFILE}" --no-first-run`;
    const HELPER = `"${BROWSER}" --type=renderer --user-data-dir="${PROFILE}" --lang=en`;

    it('is known by its command line giving exactly this folder as its user data folder', () => {
        for (const own of [NODE_QUOTED, HELPER, `chrome --user-data-dir=${PROFILE}`, `/opt/chrome/chrome --headless=new --user-data-dir=/home/a b/ytm-sign-in --no-first-run`]) {
            expect(startedOn(own, own.includes('/home/') ? '/home/a b/ytm-sign-in' : PROFILE)).toBe(true);
        }
        for (const other of [
            `"${BROWSER}" "--user-data-dir=${PROFILE}-other" --no-first-run`, `"${BROWSER}" --user-data-dir="${PROFILE}\\Default"`,
            `"${BROWSER}" --user-data-dir="C:\\elsewhere" --disk-cache-dir="${PROFILE}"`, `notepad "${PROFILE}\\notes.txt"`, `"${BROWSER}"`, '',
            // A folder beside this one whose name goes on after a space, bare as `ps` prints it and in quotes.
            `chrome --user-data-dir=${PROFILE} - Copy --no-first-run`, `"${BROWSER}" "--user-data-dir=${PROFILE} - Copy" --no-first-run`,
        ]) {
            expect(startedOn(other, PROFILE)).toBe(false);
        }
    });

    // `listed` is what the system's list of processes prints; `running` the processes that are there.
    const leftBrowsers = (platform: string, listed: string | Error, running: number[], survives: number[] = []) => {
        const execFile = vi.fn((_file: string, _args: string[], _options: any, done: (error: Error | null, stdout?: string) => void) => {
            if (listed instanceof Error) done(listed);
            else done(null, listed);
        });
        const kill = vi.fn((pid: number, signal: string | number) => {
            if (!running.includes(pid)) throw Object.assign(new Error('kill ESRCH'), { code: 'ESRCH' });
            if (signal !== 0 && !survives.includes(pid)) running.splice(running.indexOf(pid), 1);
        });
        const clock = { ms: 0 };
        const lines: string[] = [];
        const browser = createBrowserSignIn({ platform, env: { SystemRoot: 'C:\\Windows', PATH: 'C:\\planted' }, execFile, kill, now: () => clock.ms,
            wait: async (ms: number) => { clock.ms += ms; }, log: (line: string) => lines.push(line), warn: (line: string) => lines.push(line) });
        return { browser, execFile, kill, clock, lines, ended: () => kill.mock.calls.filter(([, signal]) => signal !== 0).map(([pid]) => pid) };
    };

    it('ends the processes started on the folder and no other, on Windows through the system\'s own PowerShell', async () => {
        const listed = [`4242 ${NODE_QUOTED}`, `  4250 ${HELPER}`, `5000 "${BROWSER}" "--user-data-dir=${PROFILE}-other"`, `5001 notepad "${PROFILE}\\notes.txt"`, '', 'not a line'].join('\r\n');
        const { browser, execFile, ended, lines } = leftBrowsers('win32', listed, [4242, 4250, 5000, 5001]);
        expect(await browser.endLeftBrowsers(PROFILE)).toBe(true);
        expect(ended()).toEqual([4242, 4250]);
        const [file, args, options] = execFile.mock.calls[0];
        expect(file).toBe('C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe');
        // The folder reaches PowerShell in its environment and is no part of the command.
        expect(args.join(' ')).not.toContain(PROFILE);
        expect(args.join(' ')).toContain('$env:FOLIA_SIGN_IN_FOLDER');
        expect(options.env.FOLIA_SIGN_IN_FOLDER).toBe(PROFILE);
        expect(lines.join('\n')).toContain('was ended (2 process(es))');
        expect(lines.join('\n')).not.toContain(PROFILE);
    });

    it('reads the list of `ps` elsewhere, and ends nothing when no process is on the folder', async () => {
        const folder = '/home/someone/.config/folia app/ytm-sign-in';
        const mac = leftBrowsers('darwin', `  812 /Applications/Google Chrome.app/Contents/MacOS/Google Chrome --user-data-dir=${folder} --no-first-run\n  900 grep ${folder}\n`, [812, 900]);
        expect(await mac.browser.endLeftBrowsers(folder)).toBe(true);
        expect(mac.ended()).toEqual([812]);
        expect(mac.execFile.mock.calls[0].slice(0, 2)).toEqual(['/bin/ps', ['-axww', '-o', 'pid=,command=']]);

        const none = leftBrowsers('linux', `  1 /sbin/init\n  77 /usr/bin/chromium --user-data-dir=${folder}-2\n`, [1, 77]);
        expect(await none.browser.endLeftBrowsers(folder)).toBe(true);
        expect(none.kill).not.toHaveBeenCalled();
    });

    it('says so when a process on the folder is still there afterwards, and goes on when the processes cannot be listed', async () => {
        const stuck = leftBrowsers('win32', `4242 ${NODE_QUOTED}`, [4242], [4242]);
        expect(await stuck.browser.endLeftBrowsers(PROFILE)).toBe(false);
        expect(stuck.clock.ms).toBeLessThanOrEqual(2000);
        expect(stuck.lines.at(-1)).toContain('could not be ended');

        const unlisted = leftBrowsers('win32', Object.assign(new Error(`spawn powershell.exe ENOENT ${PROFILE}`), { code: 'ENOENT' }), [4242]);
        expect(await unlisted.browser.endLeftBrowsers(PROFILE)).toBe(true);
        expect(unlisted.kill).not.toHaveBeenCalled();
        expect(unlisted.lines.join('\n')).toContain('could not be listed (ENOENT)');
        expect(unlisted.lines.join('\n')).not.toContain(PROFILE);
    });
});

describe('Windows handoff tracking and diagnostics', () => {
    type FakeProc = { pid: number; createdAt: number | null; commandLine: string };
    const START_AT = 100_000;
    const OWN_CMD = `"${EDGE}" "--user-data-dir=${PROFILE}" --edge-skip-compat-layer-relaunch --no-first-run`;
    const OTHER_PROFILE_CMD = `"${EDGE}" "--user-data-dir=C:\\Users\\某人\\AppData\\Local\\Microsoft\\Edge\\User Data"`;
    const PREFIX_SIMILAR_CMD = `"${EDGE}" "--user-data-dir=${PROFILE}-other" --no-first-run`;
    const PREFIX_COPY_CMD = `"${EDGE}" "--user-data-dir=${PROFILE} - Copy" --no-first-run`;
    const SUBDIR_CMD = `"${EDGE}" "--user-data-dir=${PROFILE}\\Default" --no-first-run`;
    const OVERRIDDEN_CMD = `"${EDGE}" "--user-data-dir=${PROFILE}" "--user-data-dir=C:\\Users\\某人\\real-profile"`;

    const formatList = (procs: FakeProc[]) => procs
        .map(proc => `${proc.pid}\t${proc.createdAt ?? ''}\t${proc.commandLine}`)
        .join('\r\n');

    // A simulated Windows process table + advancing virtual clock.
    const createHandoffHarness = (initialProcs: FakeProc[] = [], platform = 'win32') => {
        const procs: FakeProc[] = initialProcs.map(proc => ({ ...proc }));
        const clock = { ms: START_AT };
        const lines: string[] = [];
        const killed: number[] = [];
        const execFile = vi.fn((_file: string, _args: string[], _options: unknown, done: (error: Error | null, stdout?: string) => void) => {
            done(null, formatList(procs));
        });
        const kill = vi.fn((pid: number, signal: string | number) => {
            const index = procs.findIndex(proc => proc.pid === pid);
            if (index === -1) throw Object.assign(new Error('kill ESRCH'), { code: 'ESRCH' });
            if (signal !== 0) {
                killed.push(pid);
                procs.splice(index, 1);
            }
        });
        // `onWait` lets a test react on each poll step (e.g. closing the window, calling stop, sending cookies).
        let onWait: ((step: number, clockMs: number) => void) | null = null;
        let waitStep = 0;
        const wait = vi.fn(async (ms: number) => {
            clock.ms += ms;
            waitStep += 1;
            onWait?.(waitStep, clock.ms);
            await new Promise<void>(resolve => { setImmediate(resolve); });
        });
        const make = (spawn: unknown) => createBrowserSignIn({
            spawn, mark: () => {}, platform, env: { SystemRoot: 'C:\\Windows' },
            execFile, kill, now: () => clock.ms, wait,
            log: (line: string) => lines.push(line), warn: (line: string) => lines.push(line),
        });
        return {
            procs, clock, lines, killed, execFile, kill, wait, make,
            setOnWait: (fn: ((step: number, clockMs: number) => void) | null) => { onWait = fn; },
        };
    };

    it('parses tabbed process rows with creation timestamps and keeps backward compatibility with space-separated rows', () => {
        expect(parseProcessList(`5001\t100025\t${OWN_CMD}\r\n5002\t\t${OTHER_PROFILE_CMD}\r\n  6000 /usr/bin/chrome --user-data-dir=/tmp/a\r\n`)).toEqual([
            { pid: 5001, createdAt: 100025, commandLine: OWN_CMD },
            { pid: 5002, createdAt: null, commandLine: OTHER_PROFILE_CMD },
            { pid: 6000, createdAt: null, commandLine: '/usr/bin/chrome --user-data-dir=/tmp/a' },
        ]);
        // Only the last --user-data-dir counts (Chromium's own rule).
        expect(startedOn(OVERRIDDEN_CMD, PROFILE)).toBe(false);
        expect(startedOn(`"${EDGE}" "--user-data-dir=C:\\other" "--user-data-dir=${PROFILE}"`, PROFILE)).toBe(true);
    });

    it('keeps waiting when the first process exits early and a matching handoff process takes over, then detects user close promptly', async () => {
        const harness = createHandoffHarness([
            { pid: 5001, createdAt: START_AT + 20, commandLine: OWN_CMD },
            { pid: 5002, createdAt: START_AT + 25, commandLine: `${OWN_CMD} --type=renderer` },
            { pid: 9001, createdAt: START_AT + 20, commandLine: OTHER_PROFILE_CMD },
        ]);
        const { browser, spawn } = fakeBrowser();
        const run = harness.make(spawn).openSignIn(EDGE, PROFILE);
        let settled = false;
        void run.closed.then(() => { settled = true; });

        // First process exits in 30ms (Edge compat-layer relaunch).
        harness.clock.ms = START_AT + 30;
        // Simulate user keeping the window open for several polls, then closing it after 4 seconds.
        harness.setOnWait((step, nowMs) => {
            if (step === 2) expect(settled).toBe(false);
            if (nowMs >= START_AT + 4000) {
                // Only our handed-off browser processes exit; the user's own browser (9001) keeps running.
                harness.procs.splice(0, harness.procs.length, { pid: 9001, createdAt: START_AT + 20, commandLine: OTHER_PROFILE_CMD });
            }
        });
        browser.emit('exit', 0, null);

        await expect(run.closed).resolves.toBe('closed');
        expect(harness.killed).toEqual([]);
        expect(run.diagnostics()).toEqual({ exitCode: 0, aliveMs: expect.any(Number), handoffCount: 2 });
        expect(run.diagnostics().aliveMs).toBeGreaterThanOrEqual(4000);
        // Prompt close detection: resolved right after the user closed the window, not stuck waiting for the 12-minute cap.
        expect(harness.clock.ms).toBeLessThan(START_AT + 5500);
    });

    it('reports at-once when the first process exits early and no matching handoff process exists', async () => {
        // Contains only unrelated, prefix-similar, older, or timestamp-less processes.
        const harness = createHandoffHarness([
            { pid: 9001, createdAt: START_AT + 20, commandLine: OTHER_PROFILE_CMD },
            { pid: 9002, createdAt: START_AT + 20, commandLine: PREFIX_SIMILAR_CMD },
            { pid: 9003, createdAt: START_AT + 20, commandLine: PREFIX_COPY_CMD },
            { pid: 9004, createdAt: START_AT + 20, commandLine: SUBDIR_CMD },
            { pid: 9005, createdAt: START_AT + 20, commandLine: OVERRIDDEN_CMD },
            { pid: 9006, createdAt: START_AT - 10_000, commandLine: OWN_CMD },
            { pid: 9007, createdAt: null, commandLine: OWN_CMD },
        ]);
        const { browser, spawn } = fakeBrowser();
        const run = harness.make(spawn).openSignIn(EDGE, PROFILE);
        harness.clock.ms = START_AT + 32;
        browser.emit('exit', 0, null);

        await expect(run.closed).resolves.toBe('at-once');
        expect(harness.killed).toEqual([]);
        expect(run.diagnostics()).toMatchObject({ exitCode: 0, handoffCount: 0 });
    });

    it('stops handed-off processes on stop() without touching other profiles, prefix-similar folders, older launches, or reused PIDs', async () => {
        const harness = createHandoffHarness([
            { pid: 5001, createdAt: START_AT + 20, commandLine: OWN_CMD },
            { pid: 5002, createdAt: START_AT + 25, commandLine: `${OWN_CMD} --type=gpu-process` },
            { pid: 9001, createdAt: START_AT + 20, commandLine: OTHER_PROFILE_CMD },
            { pid: 9002, createdAt: START_AT + 20, commandLine: PREFIX_SIMILAR_CMD },
            { pid: 9003, createdAt: START_AT + 20, commandLine: PREFIX_COPY_CMD },
            { pid: 9004, createdAt: START_AT + 20, commandLine: SUBDIR_CMD },
            { pid: 9005, createdAt: START_AT + 20, commandLine: OVERRIDDEN_CMD },
            { pid: 9006, createdAt: START_AT - 10_000, commandLine: OWN_CMD },
        ]);
        const { browser, spawn } = fakeBrowser();
        const run = harness.make(spawn).openSignIn(EDGE, PROFILE);

        harness.clock.ms = START_AT + 30;
        harness.setOnWait(step => {
            if (step === 2) {
                // Simulate PID 5002 exiting and the OS reusing PID 5002 for a brand-new process with a different CreationDate.
                const reused = harness.procs.find(proc => proc.pid === 5002)!;
                reused.createdAt = START_AT + 5000;
                run.stop();
            }
        });
        browser.emit('exit', 0, null);

        await expect(run.closed).resolves.toBe('stopped');
        // Only PID 5001 (exact profile + matching original CreationDate) was killed; PID 5002 (reused) and all 900x were spared.
        expect(harness.killed).toEqual([5001]);
        expect(harness.procs.map(proc => proc.pid)).toEqual([5002, 9001, 9002, 9003, 9004, 9005, 9006]);
    });

    it('ends handed-off processes when handoff tracking reaches its upper bound', async () => {
        const harness = createHandoffHarness([
            { pid: 5001, createdAt: START_AT + 20, commandLine: OWN_CMD },
            { pid: 9001, createdAt: START_AT + 20, commandLine: OTHER_PROFILE_CMD },
        ]);
        const { browser, spawn } = fakeBrowser();
        const run = harness.make(spawn).openSignIn(EDGE, PROFILE, { handoffTrackLimitMs: 1500, handoffPollMs: 500 });
        harness.clock.ms = START_AT + 30;
        browser.emit('exit', 0, null);

        await expect(run.closed).resolves.toBe('stopped');
        expect(harness.killed).toEqual([5001]);
        expect(harness.procs.map(proc => proc.pid)).toEqual([9001]);
    });

    it('keeps macOS and Linux unchanged when the first process exits early', async () => {
        for (const platform of ['darwin', 'linux']) {
            const harness = createHandoffHarness([{ pid: 5001, createdAt: START_AT + 20, commandLine: OWN_CMD }], platform);
            const { browser, spawn } = fakeBrowser();
            const run = harness.make(spawn).openSignIn('/usr/bin/chromium', PROFILE);
            harness.clock.ms = START_AT + 30;
            browser.emit('exit', 0, null);
            await expect(run.closed).resolves.toBe('at-once');
            expect(harness.execFile).not.toHaveBeenCalled();
        }
    });

    it('still reads cookies when readCookies hands off to a new process that keeps the debugging pipe', async () => {
        const harness = createHandoffHarness([
            { pid: 5001, createdAt: START_AT + 15, commandLine: OWN_CMD },
        ]);
        const { browser, spawn } = fakeBrowser();
        const reading = harness.make(spawn).readCookies(EDGE, PROFILE, { timeoutMs: 10_000 });

        harness.clock.ms = START_AT + 28;
        harness.setOnWait(step => {
            if (step === 2) {
                browser.say({
                    id: 1,
                    result: {
                        cookies: [
                            { name: 'SAPISID', value: 'handoff-secret', domain: '.youtube.com', path: '/' },
                            { name: 'SID', value: 'google-secret', domain: '.google.com', path: '/' },
                        ],
                    },
                });
            } else if (step === 3) {
                // Handed-off process finishes closing after Browser.close.
                harness.procs.length = 0;
            }
        });
        browser.emit('exit', 0, null);

        const cookies = await reading;
        expect(cookies).toEqual([{ name: 'SAPISID', value: 'handoff-secret', domain: '.youtube.com', path: '/' }]);
        expect(browser.asked).toEqual(['Storage.getCookies', 'Browser.close']);
        expect(harness.killed).toEqual([]);
        expect(harness.lines.join('\n')).not.toContain('handoff-secret');
        expect(harness.lines.join('\n')).not.toContain(PROFILE);
    });

    it('ends handed-off processes when readCookies times out or loses its pipe', async () => {
        // Case 1: handed-off process keeps pipe open but never answers -> timeout kills only the handed-off process.
        const timedOut = createHandoffHarness([
            { pid: 5001, createdAt: START_AT + 15, commandLine: OWN_CMD },
            { pid: 9001, createdAt: START_AT + 15, commandLine: PREFIX_SIMILAR_CMD },
        ]);
        const first = fakeBrowser();
        const readingTimeout = timedOut.make(first.spawn).readCookies(EDGE, PROFILE, { timeoutMs: 600, handoffPollMs: 200 });
        timedOut.clock.ms = START_AT + 25;
        first.browser.emit('exit', 0, null);
        const timeoutErr = await readingTimeout.catch((error: unknown) => error);
        expect(timeoutErr).toBeInstanceOf(BrowserSignInError);
        expect(timeoutErr).toMatchObject({ code: 'timeout', diagnostics: { exitCode: 0, handoffCount: 1 } });
        expect(timedOut.killed).toEqual([5001]);
        expect(timedOut.procs.map(proc => proc.pid)).toEqual([9001]);

        // Case 2: handed-off process did not inherit the pipe (fromBrowser closes) -> kills it promptly and rejects 'exited'.
        const brokenPipe = createHandoffHarness([
            { pid: 5001, createdAt: START_AT + 15, commandLine: OWN_CMD },
            { pid: 9001, createdAt: START_AT + 15, commandLine: OTHER_PROFILE_CMD },
        ]);
        const second = fakeBrowser();
        const readingBroken = brokenPipe.make(second.spawn).readCookies(EDGE, PROFILE, { timeoutMs: 15_000, handoffPollMs: 200 });
        brokenPipe.clock.ms = START_AT + 25;
        second.browser.stdio[4].end();
        second.browser.emit('exit', 0, null);
        const exitedErr = await readingBroken.catch((error: unknown) => error);
        expect(exitedErr).toBeInstanceOf(BrowserSignInError);
        expect(exitedErr).toMatchObject({ code: 'exited', diagnostics: { exitCode: 0, handoffCount: 1 } });
        expect(brokenPipe.killed).toEqual([5001]);
        expect(brokenPipe.procs.map(proc => proc.pid)).toEqual([9001]);
    });

    it('records only exit code, alive duration and handoff count in diagnostics and logs, never command lines, paths, cookies or accounts', async () => {
        // Whitelist strips any extra or sensitive fields even if passed in.
        const dirty = sanitizeDiagnostics({
            exitCode: 0,
            aliveMs: 32.4,
            handoffCount: 2,
            commandLine: OWN_CMD,
            profileDir: PROFILE,
            cookie: 'SAPISID=top-secret',
            account: 'private-user@example.test',
        });
        expect(dirty).toEqual({ exitCode: 0, aliveMs: 32, handoffCount: 2 });
        expect(formatBrowserDiagnostics(dirty)).toBe(' [exitCode=0, aliveMs=32, handoffCount=2]');

        const err = new BrowserSignInError('exited', {
            exitCode: 0,
            aliveMs: 32,
            handoffCount: 0,
            commandLine: OWN_CMD,
            cookie: 'SAPISID=top-secret',
        });
        const wire = toErrorResult(err);
        expect(wire).toEqual({
            ok: false,
            error: {
                code: 'unavailable',
                message: 'The browser for the YouTube Music sign-in ended without an answer [exitCode=0, aliveMs=32, handoffCount=0]',
                reason: 'exited',
            },
        });
        expect(describeError(err)).toContain('[exitCode=0, aliveMs=32, handoffCount=0]');

        // Full run: logs and error never leak profile path, command line, cookie or account.
        const harness = createHandoffHarness([{ pid: 5001, createdAt: START_AT + 15, commandLine: `${OWN_CMD} --account=private-user` }]);
        const { browser, spawn } = fakeBrowser();
        const reading = harness.make(spawn).readCookies(EDGE, PROFILE, { timeoutMs: 15_000, handoffPollMs: 200 });
        harness.clock.ms = START_AT + 28;
        browser.stdio[4].end();
        browser.emit('exit', 0, null);
        const failure = await reading.catch((error: unknown) => error);
        const combined = `${JSON.stringify(failure)} ${JSON.stringify(toErrorResult(failure))} ${harness.lines.join('\n')}`;
        expect(combined).toContain('exitCode=0');
        expect(combined).toContain('aliveMs=');
        expect(combined).toContain('handoffCount=1');
        for (const secret of [PROFILE, '--user-data-dir', 'private-user', 'SAPISID', 'top-secret']) {
            expect(combined).not.toContain(secret);
        }
    });

    it('uses its built-in default wait when no custom wait is passed and a killed handoff process exits asynchronously', async () => {
        const nowMs = Date.now();
        const procs: FakeProc[] = [{ pid: 5001, createdAt: nowMs + 10, commandLine: OWN_CMD }];
        const killed: number[] = [];
        const execFile = vi.fn((_file: string, _args: string[], _options: unknown, done: (error: Error | null, stdout?: string) => void) => {
            done(null, formatList(procs));
        });
        const kill = vi.fn((pid: number, signal: string | number) => {
            const index = procs.findIndex(proc => proc.pid === pid);
            if (index === -1) throw Object.assign(new Error('kill ESRCH'), { code: 'ESRCH' });
            if (signal !== 0) {
                killed.push(pid);
                // Process stays alive briefly after SIGKILL so endProcesses must wait using the default wait.
                setTimeout(() => {
                    const current = procs.findIndex(proc => proc.pid === pid);
                    if (current !== -1) procs.splice(current, 1);
                }, 40);
            }
        });

        // No `wait` option passed: exercises the production default path.
        const { browser, spawn } = fakeBrowser();
        const bsi = createBrowserSignIn({ spawn, mark: () => {}, platform: 'win32', env: { SystemRoot: 'C:\\Windows' }, execFile, kill, ...quiet });
        const run = bsi.openSignIn(EDGE, PROFILE, { handoffTrackLimitMs: 120, handoffPollMs: 40 });
        browser.emit('exit', 0, null);
        await expect(run.closed).resolves.toBe('stopped');
        expect(killed).toEqual([5001]);
        expect(procs).toEqual([]);

        // Same production default path when stop() is called on a handed-off process that exits asynchronously.
        procs.push({ pid: 5002, createdAt: Date.now() + 10, commandLine: OWN_CMD });
        killed.length = 0;
        const second = fakeBrowser();
        const bsi2 = createBrowserSignIn({ spawn: second.spawn, mark: () => {}, platform: 'win32', env: { SystemRoot: 'C:\\Windows' }, execFile, kill, ...quiet });
        const run2 = bsi2.openSignIn(EDGE, PROFILE, { handoffPollMs: 40 });
        second.browser.emit('exit', 0, null);
        await new Promise(resolve => { setTimeout(resolve, 60); });
        run2.stop();
        await expect(run2.closed).resolves.toBe('stopped');
        expect(killed).toEqual([5002]);
        expect(procs).toEqual([]);
    });

    it('finds and ends a late-appearing handoff process when stop() or readCookies timeout hits before the first process exits', async () => {
        // 1. openSignIn: stop() called while first process is still alive; first process exits early and handoff process appears on the 2nd listing.
        const openHarness = createHandoffHarness([{ pid: 9001, createdAt: START_AT + 10, commandLine: OTHER_PROFILE_CMD }]);
        let openLists = 0;
        openHarness.execFile.mockImplementation((_file: string, _args: string[], _options: unknown, done: (error: Error | null, stdout?: string) => void) => {
            openLists += 1;
            if (openLists === 2) openHarness.procs.push({ pid: 5001, createdAt: START_AT + 20, commandLine: OWN_CMD });
            done(null, formatList(openHarness.procs));
        });
        const first = fakeBrowser();
        first.browser.kill = vi.fn(() => {
            openHarness.clock.ms = START_AT + 25;
            setImmediate(() => first.browser.emit('exit', 0, null));
            return true;
        });
        const run = openHarness.make(first.spawn).openSignIn(EDGE, PROFILE);
        run.stop();
        await expect(run.closed).resolves.toBe('stopped');
        expect(openHarness.killed).toEqual([5001]);
        expect(openHarness.procs.map(proc => proc.pid)).toEqual([9001]);

        // 2. readCookies: timeout kills first process while it is still alive; it exits quickly and a handoff process appears shortly after.
        const readHarness = createHandoffHarness([{ pid: 9001, createdAt: START_AT + 10, commandLine: OTHER_PROFILE_CMD }]);
        let readLists = 0;
        readHarness.execFile.mockImplementation((_file: string, _args: string[], _options: unknown, done: (error: Error | null, stdout?: string) => void) => {
            readLists += 1;
            if (readLists === 2) readHarness.procs.push({ pid: 5002, createdAt: START_AT + 20, commandLine: OWN_CMD });
            done(null, formatList(readHarness.procs));
        });
        const second = fakeBrowser();
        second.browser.kill = vi.fn(() => {
            readHarness.clock.ms = START_AT + 25;
            setImmediate(() => second.browser.emit('exit', 0, null));
            return true;
        });
        const failure = await readHarness.make(second.spawn).readCookies(EDGE, PROFILE, { timeoutMs: 20 }).catch((error: unknown) => error);
        expect(failure).toMatchObject({ code: 'timeout' });
        expect(readHarness.killed).toEqual([5002]);
        expect(readHarness.procs.map(proc => proc.pid)).toEqual([9001]);
    });

    it('looks once, not repeatedly, for a handoff when stop() itself ended the first process', async () => {
        const harness = createHandoffHarness([]);
        const { browser, spawn } = fakeBrowser();
        browser.kill = vi.fn(() => {
            harness.clock.ms = START_AT + 500;
            setImmediate(() => browser.emit('exit', null, 'SIGTERM'));
            return true;
        });
        const run = harness.make(spawn).openSignIn(EDGE, PROFILE);
        run.stop();
        await expect(run.closed).resolves.toBe('stopped');
        expect(harness.execFile).toHaveBeenCalledTimes(1);
    });

    it('keeps tracking when process listing fails repeatedly while known handoff processes are still alive', async () => {
        // 1. openSignIn: listing fails 4 times while PID 5001 is still alive; must not report closed until 5001 actually exits.
        const openHarness = createHandoffHarness([{ pid: 5001, createdAt: START_AT + 20, commandLine: OWN_CMD }]);
        let listCalls = 0;
        openHarness.execFile.mockImplementation((_file: string, _args: string[], _options: unknown, done: (error: Error | null, stdout?: string) => void) => {
            listCalls += 1;
            if (listCalls === 1) done(null, formatList(openHarness.procs));
            else done(Object.assign(new Error(`failed ${PROFILE}`), { code: 'EACCES' }));
        });
        const first = fakeBrowser();
        const run = openHarness.make(first.spawn).openSignIn(EDGE, PROFILE, { handoffPollMs: 500, handoffRelistMs: 1000 });
        let settled = false;
        void run.closed.then(() => { settled = true; });
        openHarness.clock.ms = START_AT + 30;
        openHarness.setOnWait(step => {
            if (step === 10) {
                // Still alive after multiple failed relists: must still be waiting!
                expect(settled).toBe(false);
                openHarness.procs.length = 0;
            }
        });
        first.browser.emit('exit', 0, null);
        await expect(run.closed).resolves.toBe('closed');
        expect(listCalls).toBeGreaterThanOrEqual(5);
        expect(openHarness.lines.join('\n')).not.toContain(PROFILE);

        // 2. readCookies: listing fails while handed-off PID 5001 is alive, then cookies arrive and 5001 exits.
        const readHarness = createHandoffHarness([{ pid: 5001, createdAt: START_AT + 20, commandLine: OWN_CMD }]);
        let readCalls = 0;
        readHarness.execFile.mockImplementation((_file: string, _args: string[], _options: unknown, done: (error: Error | null, stdout?: string) => void) => {
            readCalls += 1;
            if (readCalls === 1) done(null, formatList(readHarness.procs));
            else done(Object.assign(new Error('list failed'), { code: 'EPERM' }));
        });
        const second = fakeBrowser();
        const reading = readHarness.make(second.spawn).readCookies(EDGE, PROFILE, { timeoutMs: 20_000, handoffPollMs: 200, handoffRelistMs: 400 });
        readHarness.clock.ms = START_AT + 30;
        readHarness.setOnWait(step => {
            if (step === 8) {
                second.browser.say({ id: 1, result: { cookies: [{ name: 'SAPISID', value: 'ok', domain: '.youtube.com', path: '/' }] } });
            } else if (step === 9) {
                readHarness.procs.length = 0;
            }
        });
        second.browser.emit('exit', 0, null);
        await expect(reading).resolves.toEqual([{ name: 'SAPISID', value: 'ok', domain: '.youtube.com', path: '/' }]);
    });

    it('relists infrequently (~30s) while all tracked PIDs stay alive, does not relist for a helper that exits, and detects close promptly', async () => {
        const harness = createHandoffHarness([
            { pid: 5001, createdAt: START_AT + 20, commandLine: OWN_CMD },
            { pid: 5002, createdAt: START_AT + 25, commandLine: `${OWN_CMD} --type=renderer` },
        ]);
        const { browser, spawn } = fakeBrowser();
        const run = harness.make(spawn).openSignIn(EDGE, PROFILE);
        let callsAt65s = 0;
        let callsBeforeOneExit = 0;
        let callsRightAfterOneExit = 0;
        let closeAt = 0;
        harness.clock.ms = START_AT + 30;
        harness.setOnWait((_step, nowMs) => {
            const elapsed = nowMs - START_AT;
            if (elapsed >= 65_000 && callsAt65s === 0) {
                callsAt65s = harness.execFile.mock.calls.length;
                // A helper process exits while the browser runs on: no listing of its own.
                callsBeforeOneExit = callsAt65s;
                harness.procs.splice(1, 1);
            } else if (callsBeforeOneExit > 0 && callsRightAfterOneExit === 0) {
                callsRightAfterOneExit = harness.execFile.mock.calls.length;
                // Now close the remaining window process.
                closeAt = nowMs;
                harness.procs.length = 0;
            }
        });
        browser.emit('exit', 0, null);
        await expect(run.closed).resolves.toBe('closed');
        // Initial discovery (1) + ~2 relists in 65s = at most 4 calls (not 32+).
        expect(callsAt65s).toBeLessThanOrEqual(4);
        // No listing for the helper that exited.
        expect(callsRightAfterOneExit).toBe(callsBeforeOneExit);
        // Prompt close detection (~0.5-1s after the last process exited).
        expect(harness.clock.ms - closeAt).toBeLessThanOrEqual(1000);
    });

    it('handles readCookies exit-then-pipe-end without concurrent listings and reports accurate handoffCount', async () => {
        const harness = createHandoffHarness([{ pid: 5001, createdAt: START_AT + 15, commandLine: OWN_CMD }]);
        let inFlight = 0;
        let maxInFlight = 0;
        let releaseFirst!: () => void;
        let callIndex = 0;
        harness.execFile.mockImplementation((_file: string, _args: string[], _options: unknown, done: (error: Error | null, stdout?: string) => void) => {
            callIndex += 1;
            inFlight += 1;
            maxInFlight = Math.max(maxInFlight, inFlight);
            const finish = () => {
                inFlight -= 1;
                done(null, formatList(harness.procs));
            };
            if (callIndex === 1) releaseFirst = finish;
            else setImmediate(finish);
        });
        const { browser, spawn } = fakeBrowser();
        const reading = harness.make(spawn).readCookies(EDGE, PROFILE, { timeoutMs: 15_000 });
        harness.clock.ms = START_AT + 25;
        browser.emit('exit', 0, null);
        await new Promise(resolve => { setImmediate(resolve); });
        // Pipe closes while the first discovery listing is still in flight.
        browser.stdio[4].end();
        await new Promise(resolve => { setImmediate(resolve); });
        releaseFirst();

        const failure = await reading.catch((error: unknown) => error);
        expect(maxInFlight).toBe(1);
        expect(harness.killed).toEqual([5001]);
        expect(failure).toMatchObject({ code: 'exited', diagnostics: { exitCode: 0, handoffCount: 1 } });
    });

    it('waits for a handed-off readCookies process to exit even if cookies arrive during discovery', async () => {
        const harness = createHandoffHarness([]);
        let callIndex = 0;
        harness.execFile.mockImplementation((_file: string, _args: string[], _options: unknown, done: (error: Error | null, stdout?: string) => void) => {
            callIndex += 1;
            if (callIndex === 1) {
                // First probe misses the freshly spawned handoff process; it appears by the second probe.
                done(null, '');
                return;
            }
            done(null, formatList(harness.procs));
        });
        const { browser, spawn } = fakeBrowser();
        const reading = harness.make(spawn).readCookies(EDGE, PROFILE, { timeoutMs: 15_000 });
        let settled = false;
        void reading.then(() => { settled = true; });

        harness.clock.ms = START_AT + 25;
        harness.setOnWait(step => {
            if (step === 1) {
                // Before the second discovery probe, the handoff process is alive and sends cookies.
                harness.procs.push({ pid: 5001, createdAt: START_AT + 20, commandLine: OWN_CMD });
                browser.say({ id: 1, result: { cookies: [{ name: 'SAPISID', value: 'early-cookie', domain: '.youtube.com', path: '/' }] } });
            } else if (step === 2) {
                expect(settled).toBe(false);
                harness.procs.length = 0;
            }
        });
        browser.emit('exit', 0, null);

        await expect(reading).resolves.toEqual([{ name: 'SAPISID', value: 'early-cookie', domain: '.youtube.com', path: '/' }]);
        expect(harness.procs).toEqual([]);
        expect(callIndex).toBeGreaterThanOrEqual(2);
    });

    it('keeps tracking and stopping registered handoff processes even if the system clock steps backward by more than 2 seconds', async () => {
        const harness = createHandoffHarness([
            { pid: 5001, createdAt: START_AT + 20, commandLine: OWN_CMD },
            { pid: 9001, createdAt: START_AT + 20, commandLine: OTHER_PROFILE_CMD },
            { pid: 9002, createdAt: START_AT - 10_000, commandLine: OWN_CMD },
        ]);
        const { browser, spawn } = fakeBrowser();
        const run = harness.make(spawn).openSignIn(EDGE, PROFILE);
        harness.clock.ms = START_AT + 30;
        harness.setOnWait(step => {
            if (step === 1) {
                // System clock jumps backward by 10 seconds after PID 5001 was registered.
                harness.clock.ms = START_AT - 10_000;
            } else if (step === 2) {
                run.stop();
            }
        });
        browser.emit('exit', 0, null);
        await expect(run.closed).resolves.toBe('stopped');
        expect(harness.killed).toEqual([5001]);
        expect(harness.procs.map(proc => proc.pid)).toEqual([9001, 9002]);
    });

    it('enforces left boundary on startedOn, logs error code when all discovery listings fail, and reports first-process aliveMs when no handoff occurred', async () => {
        expect(startedOn(`"${EDGE}" foo--user-data-dir="${PROFILE}"`, PROFILE)).toBe(false);
        expect(startedOn(`"${EDGE}" --other="--user-data-dir=${PROFILE}"`, PROFILE)).toBe(false);

        const harness = createHandoffHarness([]);
        harness.execFile.mockImplementation((_file: string, _args: string[], _options: unknown, done: (error: Error | null) => void) => {
            done(Object.assign(new Error(`powershell failed at ${PROFILE}`), { code: 'EIO' }));
        });
        const { browser, spawn } = fakeBrowser();
        const run = harness.make(spawn).openSignIn(EDGE, PROFILE);
        harness.clock.ms = START_AT + 32;
        browser.emit('exit', 0, null);
        await expect(run.closed).resolves.toBe('at-once');
        // No handoff occurred: aliveMs reflects the first process's real lifetime (32ms), not discovery wait time.
        expect(run.diagnostics()).toEqual({ exitCode: 0, aliveMs: 32, handoffCount: 0 });
        expect(harness.lines.join('\n')).toContain('(EIO)');
        expect(harness.lines.join('\n')).not.toContain(PROFILE);
    });
});
