import fs from 'node:fs';
import path from 'node:path';

// Keep desktop builds reproducible offline for known GitHub IDs. Only new accounts need the network.
async function fetchThumbnail(id) {
    const response = await fetch(`https://avatars.githubusercontent.com/u/${id}?size=256`, {
        redirect: 'error', signal: AbortSignal.timeout(10000),
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const data = Buffer.from(await response.arrayBuffer());
    if (data.readUInt16BE(0) === 0xffd8) return { data, extension: 'jpg' };
    if (data.readUInt32BE(0) === 0x89504e47) return { data, extension: 'png' };
    throw new Error('Unexpected GitHub thumbnail format');
}

export async function contributorAvatars(people, root, desktopBuild) {
    const assets = new Map();
    const contributors = [];
    for (const person of people) {
        const id = /^https:\/\/avatars\.githubusercontent\.com\/u\/(\d+)(?:\?|$)/.exec(person.avatar)?.[1];
        let localAvatar = null;
        if (id) {
            const relative = `dev/build/avatars/${id}.webp`;
            const file = path.resolve(root, relative);
            if (fs.existsSync(file)) {
                localAvatar = desktopBuild ? `./avatars/${id}.webp` : `/${relative}`;
                if (desktopBuild) assets.set(localAvatar.slice(2), fs.readFileSync(file));
            } else if (desktopBuild) {
                try {
                    const { data, extension } = await fetchThumbnail(id);
                    const name = `avatars/${id}.${extension}`;
                    assets.set(name, data);
                    localAvatar = `./${name}`;
                } catch (error) {
                    console.warn(`[Contributors] Missing offline avatar for GitHub ID ${id}`, error);
                }
            }
        }
        contributors.push({ ...person, localAvatar });
    }
    return {
        contributors,
        plugin: {
            name: 'folia-contributor-avatars',
            generateBundle() {
                for (const [fileName, source] of assets) this.emitFile({ type: 'asset', fileName, source });
            },
        },
    };
}
