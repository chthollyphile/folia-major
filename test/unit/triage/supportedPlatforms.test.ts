import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { loadPrompts } from '../../../.github/scripts/triage/io/context.mjs';
import { config } from './helpers';

// test/unit/triage/supportedPlatforms.test.ts
// issue 分类提示词里“已经支持的平台”来自 .github/triage/config.json 的 supportedPlatforms（triage 的 workflow 只检出
// .github，读不到 sources/）。这里核对那张表和仓库里的音源模组一致：少了一家，针对它的 bug 会被当成“请求接入新平台”。

const SOURCES_DIR = join(process.cwd(), 'sources');
/**
 * 不是内置音源模组、但同样算已支持的：Navidrome，和受信表里 external 的网易云（不随包，由外部音源模组接管；
 * 针对它的问题仍是 bug 或 feature，不是“请求接入新平台”）。
 */
const NOT_SOURCE_MODS = ['Navidrome', '网易云音乐'];

const builtinSourceNames = () => readdirSync(SOURCES_DIR)
    .map(id => join(SOURCES_DIR, id, 'mod.json'))
    .filter(existsSync)
    .map(file => (JSON.parse(readFileSync(file, 'utf8')) as { name: string }).name);

describe('triage supported platforms', () => {
    it('lists every built-in source mod, and nothing that is gone', () => {
        expect([...config.supportedPlatforms].sort()).toEqual([...builtinSourceNames(), ...NOT_SOURCE_MODS].sort());
    });

    it('asks for no platform that is already supported', () => {
        const supported = config.supportedPlatforms.map((name: string) => name.toLowerCase());
        const clash = config.providerRequest.platformNames.filter((name: string) => supported.some((have: string) => have.includes(name.toLowerCase())));
        expect(clash).toEqual([]);
    });

    it('fills the list into the classify prompt', () => {
        const prompt = loadPrompts(config).classify;
        expect(prompt).not.toContain('{{');
        for (const name of config.supportedPlatforms) expect(prompt).toContain(name);
    });
});
