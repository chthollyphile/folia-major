import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { checkDocReferences, checkFormalModels, checkSkillIndex, checkTestFileReads, docReferences } from '../../../dev/dedicatus/checks/repoHygiene.mjs';

// 每条用例在临时目录里现写一个小仓库，不看真仓库的内容。
const roots: string[] = [];
const repo = (files: Record<string, string>) => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dedicatus-hygiene-'));
    roots.push(root);
    for (const [file, text] of Object.entries(files)) {
        fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
        fs.writeFileSync(path.join(root, file), text);
    }
    return root;
};
afterEach(() => {
    for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});
const keys = (findings: Array<{ key: string }>) => findings.map(finding => finding.key).sort();

// 拼出来，免得这个文件自己被 D701 当成读文件的测试。
const READ_CALL = ['readFile', 'Sync('].join('');
const RAW_IMPORT = ['?', "raw'"].join('');

describe('D701: tests that read files are registered', () => {
    const files = {
        'test/unit/a/reads.test.ts': `const text = fs.${READ_CALL}'x', 'utf8');`,
        'test/unit/a/raw.test.ts': `import text from './x.txt${RAW_IMPORT};`,
        'test/unit/a/plain.test.ts': "import fs from 'node:fs'; fs.mkdtempSync('x');",
    };

    it('reports an unregistered reader, and not a test that only imports fs', () => {
        expect(keys(checkTestFileReads(repo(files), []))).toEqual(['D701:test/unit/a/raw.test.ts', 'D701:test/unit/a/reads.test.ts']);
    });

    it('accepts a complete entry, and reports an incomplete or a stale one', () => {
        const registry = [
            { file: 'test/unit/a/reads.test.ts', kind: 'data', reads: '清单' },
            { file: 'test/unit/a/raw.test.ts', kind: 'source', reads: '源码' },
            { file: 'test/unit/a/plain.test.ts', kind: 'data', reads: '夹具' },
        ];
        expect(keys(checkTestFileReads(repo(files), registry as never))).toEqual([
            'D701:test/unit/a/plain.test.ts:stale',
            'D701:test/unit/a/raw.test.ts:entry',
        ]);
    });
});

describe('D702: registered modules have a model that explores them', () => {
    const entry = { module: 'src/machines/thing.ts', model: 'test/formal/thing.model.test.ts', invariants: '阶段只往前' };
    const model = "import { explore } from './explorer';\nimport '../../src/machines/thing';\nawait explore(model);";

    it('passes when the model imports the module and calls explore', () => {
        expect(checkFormalModels(repo({ [entry.module]: '', [entry.model]: model }), [entry])).toEqual([]);
    });

    it('reports a missing module, a missing model, a model that does not use the module, and empty invariants', () => {
        expect(keys(checkFormalModels(repo({ [entry.model]: model }), [entry]))).toEqual([`D702:${entry.module}:module`]);
        expect(keys(checkFormalModels(repo({ [entry.module]: '' }), [entry]))).toEqual([`D702:${entry.module}:model`]);
        expect(keys(checkFormalModels(repo({ [entry.module]: '', [entry.model]: 'await explore(model);' }), [{ ...entry, invariants: ' ' }]))).toEqual([
            `D702:${entry.module}:invariants`,
            `D702:${entry.module}:unused`,
        ]);
    });

    it('reports a model file nobody registered', () => {
        expect(keys(checkFormalModels(repo({ 'test/formal/other.model.test.ts': model, 'test/formal/explorer.ts': '' }), []))).toEqual(['D702:test/formal/other.model.test.ts:unregistered']);
    });
});

describe('D703: rule docs name paths and scripts that exist', () => {
    it('reads paths (with a line number) and scripts out of backticks, and skips placeholders', () => {
        const text = '看 `src/a.ts:12` 和 `npm run lint`，不是 `src/<名字>.ts`、`npm run coven:*`、`useThing`、`dev/x/node_modules`。';
        expect(docReferences(text)).toEqual([
            { kind: 'path', value: 'src/a.ts', line: 1 },
            { kind: 'script', value: 'lint', line: 1 },
        ]);
    });

    it('reports what is gone, honours an exemption, and reports an exemption nothing uses', () => {
        const root = repo({
            'package.json': JSON.stringify({ scripts: { lint: 'x' } }),
            'src/a.ts': '',
            'DOC.md': '`src/a.ts` `src/gone.ts` `src/planned.ts` `npm run lint` `npm run gone`',
        });
        const exemptions = [
            { doc: 'DOC.md', reference: 'src/planned.ts', why: '计划里的文件' },
            { doc: 'DOC.md', reference: 'src/a.ts', why: '用不上' },
        ];
        expect(keys(checkDocReferences(root, ['DOC.md'], exemptions))).toEqual([
            'D703:DOC.md:gone',
            'D703:DOC.md:src/a.ts:stale',
            'D703:DOC.md:src/gone.ts',
        ]);
    });
});

describe('D704: the skill index matches skills/', () => {
    const skill = (name: string, description = 'description: 什么时候读') => `---\nname: ${name}\n${description}\n---\n正文`;
    const index = (...names: string[]) => `# 规则\n\n## 当前项目内 skills\n\n${names.map(name => `- \`${name}\`：什么时候读`).join('\n')}\n`;

    it('passes when every skill is listed under its directory name', () => {
        expect(checkSkillIndex(repo({ 'AGENTS.md': index('one', 'two'), 'skills/one/SKILL.md': skill('one'), 'skills/two/SKILL.md': skill('two') }))).toEqual([]);
    });

    it('reports an unlisted skill, a listed one that is gone, a wrong name and a missing description', () => {
        const root = repo({
            'AGENTS.md': index('one', 'gone'),
            'skills/one/SKILL.md': skill('uno', 'license: x'),
            'skills/two/SKILL.md': skill('two'),
        });
        expect(keys(checkSkillIndex(root))).toEqual(['D704:gone:missing', 'D704:one:description', 'D704:one:name', 'D704:two:unlisted']);
    });
});
