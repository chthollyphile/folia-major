const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

// electron/updateCachedBlockmap.cjs
// Keeps the updater's differential download from patching the wrong file. On Windows the updater
// builds the new installer from the old one it keeps in its cache folder (installer.exe, written by
// the installer when it runs) and the old one's blockmap, which it takes from current.blockmap in the
// same folder before asking GitHub. current.blockmap is written when a download finishes, not when it
// is installed, so it describes another installer whenever the version installed is not the one last
// downloaded: a download left uninstalled before the next release, an installer run by hand, another
// channel. The patched file then fails its checksum and the whole installer is downloaded again.
// Removing a blockmap that does not describe installer.exe makes the updater fetch the one for the
// running version, which is installer.exe's when the official installer put it there. The rolling
// prerelease tags keep only their newest build, so a blockmap that does match is kept: for those
// channels it is the only one there is.

const BLOCKMAP_FILE_NAME = 'current.blockmap';
const INSTALLER_FILE_NAME = 'installer.exe';

// The cache folder's name from the packaged app-update.yml, as the updater reads it.
function readUpdaterCacheDirName(appUpdateYmlText) {
    if (typeof appUpdateYmlText !== 'string') return null;
    const match = /^updaterCacheDirName:\s*['"]?([^'"\r\n]+?)['"]?\s*$/m.exec(appUpdateYmlText);
    return match ? match[1] : null;
}

// The updater's cache folder on Windows: %LOCALAPPDATA%\<updaterCacheDirName>. Null when it cannot be told.
function getUpdaterCacheDir({ resourcesPath, localAppData, homeDir }) {
    let text;
    try {
        text = fs.readFileSync(path.join(resourcesPath, 'app-update.yml'), 'utf8');
    } catch {
        return null;
    }
    const dirName = readUpdaterCacheDirName(text);
    const base = localAppData || (homeDir ? path.join(homeDir, 'AppData', 'Local') : null);
    return dirName && base ? path.join(base, dirName) : null;
}

// The size of the file a blockmap describes, or null when it is not a blockmap.
function getBlockmapFileSize(blockmap) {
    const files = Array.isArray(blockmap?.files) ? blockmap.files : null;
    if (!files || files.length === 0) return null;
    let total = 0;
    for (const file of files) {
        if (!Array.isArray(file?.sizes)) return null;
        for (const size of file.sizes) {
            if (typeof size !== 'number' || !Number.isFinite(size) || size < 0) return null;
            total += size;
        }
    }
    return total;
}

// Removes current.blockmap from the cache folder when it does not describe installer.exe there.
// Blockmaps carry no checksum of the whole file, so the two are matched by size: two releases of
// the same size to the byte are not worth a heavier check. Never throws.
// Returns what it found: { result, blockmapSize?, installerSize? }, where result is
// 'no-blockmap', 'no-installer', 'kept', 'removed' or 'remove-failed'.
function removeStaleCachedBlockmap(cacheDir) {
    const blockmapPath = path.join(cacheDir, BLOCKMAP_FILE_NAME);
    if (!fs.existsSync(blockmapPath)) return { result: 'no-blockmap' };

    let installerSize;
    try {
        installerSize = fs.statSync(path.join(cacheDir, INSTALLER_FILE_NAME)).size;
    } catch {
        // No old installer: the differential download fails whichever blockmap it has.
        return { result: 'no-installer' };
    }

    let blockmapSize = null;
    try {
        blockmapSize = getBlockmapFileSize(JSON.parse(zlib.gunzipSync(fs.readFileSync(blockmapPath)).toString()));
    } catch {
        // Unreadable: the updater would skip it and fetch one anyway.
    }
    if (blockmapSize === installerSize) return { result: 'kept', blockmapSize, installerSize };

    try {
        fs.unlinkSync(blockmapPath);
    } catch {
        return { result: 'remove-failed', blockmapSize, installerSize };
    }
    return { result: 'removed', blockmapSize, installerSize };
}

/**
 * What removeStaleCachedBlockmap found, as one line for the updater log, or null for nothing to say.
 * `version` is the running version, whose blockmap the updater fetches after a removal.
 * @param {{ result: string, blockmapSize?: number | null, installerSize?: number }} check
 * @param {string} version
 * @returns {{ level: 'info' | 'warn', text: string } | null}
 */
function describeCachedBlockmapCheck({ result, blockmapSize, installerSize }, version) {
    const sizes = `blockmap describes ${blockmapSize ?? 'unreadable'} bytes, installer.exe is ${installerSize} bytes`;
    switch (result) {
        case 'removed':
            return { level: 'warn', text: `Removed the cached blockmap of another installer (${sizes}); the one for ${version} is fetched instead` };
        case 'remove-failed':
            return { level: 'warn', text: `Could not remove the cached blockmap of another installer (${sizes}); the differential download will fail` };
        case 'no-installer':
            return { level: 'warn', text: 'No installer.exe in the updater cache: the differential download will fail' };
        case 'kept':
            return { level: 'info', text: `Cached blockmap matches installer.exe (${installerSize} bytes)` };
        default:
            return null;
    }
}

module.exports = {
    describeCachedBlockmapCheck,
    getBlockmapFileSize,
    getUpdaterCacheDir,
    readUpdaterCacheDirName,
    removeStaleCachedBlockmap,
};
