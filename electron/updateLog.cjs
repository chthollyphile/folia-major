const fs = require('fs');
const path = require('path');

// electron/updateLog.cjs
// The updater's own log: what electron-updater says about checks and downloads, among them why a
// differential download fell back to the whole installer, which it otherwise only prints to the
// console. Lines go to the console with an [Updater] tag (the in-app log panel and the developer
// runtime log take them from there) and are also appended to logs/updater.log, which is written
// whether or not the developer log is on: a failed update is reported after the fact, by people who
// never opened the Developer section. Updates are rare, so the file grows by a few lines a day; past
// MAX_BYTES it is moved to updater.old.log and started again.

const MAX_BYTES = 256 * 1024;

// Signed download addresses carry their signature in the query: kept out of the file and the console.
function stripUrlQueries(text) {
    return text.replace(/(https?:\/\/[^\s?#"'<>]+)\?[^\s"'<>]*/g, '$1?…');
}

function messageText(message) {
    if (message instanceof Error) return message.stack || message.message;
    return typeof message === 'string' ? message : String(message);
}

/**
 * A logger in the shape electron-updater takes (info, warn, error; no debug, so it skips the one
 * line per downloaded range). `filePath` is logs/updater.log; `now` and `consoleLike` are for tests.
 * @param {{ filePath: string, consoleLike?: Pick<Console, 'info' | 'warn' | 'error'>, now?: () => Date }} options
 */
function createUpdateLog({ filePath, consoleLike = console, now = () => new Date() }) {
    const write = (level, message) => {
        const text = stripUrlQueries(messageText(message));
        consoleLike[level](`[Updater] ${text}`);
        try {
            fs.mkdirSync(path.dirname(filePath), { recursive: true });
            let size = 0;
            try {
                size = fs.statSync(filePath).size;
            } catch {
                // Not written yet.
            }
            if (size > MAX_BYTES) {
                const { dir, name, ext } = path.parse(filePath);
                fs.renameSync(filePath, path.join(dir, `${name}.old${ext}`));
            }
            fs.appendFileSync(filePath, `${now().toISOString()} ${level.toUpperCase()} ${text}\n`);
        } catch {
            // The log must never stop an update.
        }
    };
    return {
        info: (message) => write('info', message),
        warn: (message) => write('warn', message),
        error: (message) => write('error', message),
    };
}

module.exports = { MAX_BYTES, createUpdateLog, stripUrlQueries };
