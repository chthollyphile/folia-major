import fs from 'node:fs';
import path from 'node:path';
import { FORMAL_MODELS, FORMAL_MODEL_DIR, FORMAL_MODEL_SUFFIX } from '../formalModels.mjs';
import { DOC_REFERENCE_EXEMPTIONS, RULE_DOCS, SKILL_INDEX, SKILLS_DIR } from '../ruleDocs.mjs';
import { TEST_FILE_READS, TEST_READ_KINDS } from '../testFileReads.mjs';
// dev/dedicatus/checks/repoHygiene.mjs
// 7xx：测试、形式化模型和给代理看的规则文档自己的规矩。都只读工作区里的文件，不看模块图，也不进基线：
// 登记表就是例外的唯一入口，改登记表的 diff 审查时看得见。
//   D701 单测读文件要登记读的是什么（数据 / 拿来执行 / 契约），不许读源码文本去断言“代码是这样写的”；
//   D702 登记要有形式化模型的模块，模型文件在、而且真的引了那个模块；test/formal 下的模型都登记了；
//   D703 规则文档（AGENTS.md、skills、Dedicatus README）里提到的仓库路径和 npm 脚本都还在；
//   D704 AGENTS.md 的 skill 索引和 skills/ 目录一一对应，frontmatter 的 name 等于目录名。

const read = (root, file) => {
    try {
        return fs.readFileSync(path.join(root, file), 'utf8');
    } catch {
        return null;
    }
};
const exists = (root, file) => fs.existsSync(path.join(root, file));

/** 递归列出目录下的文件（仓库相对路径，正斜杠）。目录不存在时是空的。 */
function listFiles(root, dir) {
    const out = [];
    const walk = (relative) => {
        let entries;
        try {
            entries = fs.readdirSync(path.join(root, relative), { withFileTypes: true });
        } catch {
            return;
        }
        for (const entry of entries) {
            const child = `${relative}/${entry.name}`;
            if (entry.isDirectory()) walk(child);
            else out.push(child);
        }
    };
    walk(dir.replace(/\/$/, ''));
    return out.sort();
}

/** 测试文件里读文件内容的写法。只认调用，不认 import 行（很多测试 import 了 fs 只为建临时目录）。 */
const FILE_READ = /\b(readFileSync|readFile|createReadStream)\s*\(|\?raw['"]/;

/** D701 */
export function checkTestFileReads(root, registry = TEST_FILE_READS) {
    const findings = [];
    const registered = new Map(registry.map(entry => [entry.file, entry]));
    const reading = new Set();
    for (const file of listFiles(root, 'test/unit')) {
        if (!/\.(ts|tsx|mjs|cjs)$/.test(file)) continue;
        const text = read(root, file);
        if (text === null || !FILE_READ.test(text)) continue;
        reading.add(file);
        const entry = registered.get(file);
        if (!entry) {
            findings.push({
                code: 'D701',
                file,
                message: '这个单测读了文件但没登记：测行为就执行代码、不要读源码文本做断言；读的是数据（清单、语言表、夹具、生成物）或拿来执行的，登记在 dev/dedicatus/testFileReads.mjs 并写明读的是什么',
                key: `D701:${file}`,
            });
        } else if (!TEST_READ_KINDS.includes(entry.kind) || !entry.reads?.trim()) {
            findings.push({ code: 'D701', file: 'dev/dedicatus/testFileReads.mjs', message: `${file} 的登记不完整：kind 只能是 ${TEST_READ_KINDS.join(' / ')}，reads 写明读的是什么`, key: `D701:${file}:entry` });
        }
    }
    for (const file of registered.keys()) {
        if (!reading.has(file)) {
            findings.push({ code: 'D701', file: 'dev/dedicatus/testFileReads.mjs', message: `登记的 ${file} 已经不读文件（或不存在）了，删掉这一条`, key: `D701:${file}:stale` });
        }
    }
    return findings;
}

/** D702 */
export function checkFormalModels(root, registry = FORMAL_MODELS) {
    const findings = [];
    const table = 'dev/dedicatus/formalModels.mjs';
    const models = new Set();
    for (const { module, model, invariants } of registry) {
        models.add(model);
        if (!exists(root, module)) {
            findings.push({ code: 'D702', file: table, message: `登记的模块 ${module} 不存在了：挪了就改路径，删了就连模型一起删`, key: `D702:${module}:module` });
            continue;
        }
        const text = read(root, model);
        if (text === null) {
            findings.push({ code: 'D702', file: table, message: `${module} 登记的模型 ${model} 不存在`, key: `D702:${module}:model` });
            continue;
        }
        if (!model.startsWith(FORMAL_MODEL_DIR) || !model.endsWith(FORMAL_MODEL_SUFFIX)) {
            findings.push({ code: 'D702', file: table, message: `模型 ${model} 要放在 ${FORMAL_MODEL_DIR} 下、以 ${FORMAL_MODEL_SUFFIX} 结尾，否则单测不会跑它`, key: `D702:${module}:place` });
        }
        // 模型要检查真的代码：文件里得出现被检查模块的路径（去掉扩展名的末两段，import 和 vi.mock 都这样写）。
        const stem = module.replace(/\.[^./]+$/, '').split('/').slice(-2).join('/');
        if (!text.includes(stem) || !/\bexplore\s*[<(]/.test(text)) {
            findings.push({ code: 'D702', file: model, message: `这个模型没有用 explore() 检查 ${module}（文件里找不到 ${stem}）`, key: `D702:${module}:unused` });
        }
        if (!invariants?.trim()) {
            findings.push({ code: 'D702', file: table, message: `${module} 的登记没写模型保证了什么（invariants）`, key: `D702:${module}:invariants` });
        }
    }
    for (const file of listFiles(root, FORMAL_MODEL_DIR)) {
        if (file.endsWith(FORMAL_MODEL_SUFFIX) && !models.has(file)) {
            findings.push({ code: 'D702', file, message: `这个模型没登记在 ${table}`, key: `D702:${file}:unregistered` });
        }
    }
    return findings;
}

/** 文档里看起来像仓库路径的写法：反引号里、以仓库顶层目录或根文件开头。 */
const TOP_LEVEL = ['src', 'electron', 'dev', 'test', 'docs', 'sources', 'packages', 'skills', 'shared', 'mods', 'api-ts', 'api', 'worker', 'packaging', 'deploy', 'build', 'sync-server', '.github'];
const PATH_LIKE = new RegExp(`^(${TOP_LEVEL.map(name => name.replace('.', '\\.')).join('|')})/[\\w./@-]+$`);
/** 占位或通配：不是一个具体的路径，不查。 */
const PLACEHOLDER = /[*<>{}…]|\.\.\./;
/** 装出来的依赖目录：在不在看这台机器装没装，不进 git，查了本机和 CI 结论会不一样。 */
const INSTALLED = /(^|\/)node_modules(\/|$)/;

/** 一份文档里所有要核对的引用：`路径`（可带 :行号）和 `npm run 脚本`。 */
export function docReferences(text) {
    const references = [];
    const lines = text.split('\n');
    lines.forEach((line, index) => {
        for (const match of line.matchAll(/`([^`]+)`/g)) {
            const raw = match[1].trim();
            const script = /^npm run ([\w:.-]+)/.exec(raw);
            if (script) {
                // `npm run coven:*`、`npm run lint:fix -- <路径>` 的脚本名后面紧跟通配的不是一个具体脚本。
                if (/^[*<]/.test(raw.slice(script[0].length))) continue;
                references.push({ kind: 'script', value: script[1], line: index + 1 });
                continue;
            }
            if (PLACEHOLDER.test(raw)) continue;
            const candidate = raw.replace(/:\d+(-\d+)?$/, '').replace(/\/$/, '');
            if (INSTALLED.test(candidate)) continue;
            if (PATH_LIKE.test(candidate)) references.push({ kind: 'path', value: candidate, line: index + 1 });
        }
    });
    return references;
}

/** D703 */
export function checkDocReferences(root, docs = ruleDocFiles(root), exemptions = DOC_REFERENCE_EXEMPTIONS) {
    const findings = [];
    const scripts = JSON.parse(read(root, 'package.json') ?? '{}').scripts ?? {};
    const exempt = new Set(exemptions.map(entry => `${entry.doc}\u0000${entry.reference}`));
    const used = new Set();
    for (const doc of docs) {
        const text = read(root, doc);
        if (text === null) continue;
        for (const reference of docReferences(text)) {
            const ok = reference.kind === 'script' ? Object.hasOwn(scripts, reference.value) : exists(root, reference.value);
            if (ok) continue;
            const exemptKey = `${doc}\u0000${reference.value}`;
            if (exempt.has(exemptKey)) {
                used.add(exemptKey);
                continue;
            }
            findings.push({
                code: 'D703',
                file: doc,
                line: reference.line,
                message: reference.kind === 'script'
                    ? `提到的 npm run ${reference.value} 不在 package.json 里`
                    : `提到的 ${reference.value} 不存在：改成现在的路径，或者删掉这句`,
                key: `D703:${doc}:${reference.value}`,
            });
        }
    }
    for (const entry of exemptions) {
        if (!used.has(`${entry.doc}\u0000${entry.reference}`)) {
            findings.push({ code: 'D703', file: 'dev/dedicatus/ruleDocs.mjs', message: `例外 ${entry.doc} → ${entry.reference} 已经用不上了，删掉`, key: `D703:${entry.doc}:${entry.reference}:stale` });
        }
    }
    return findings;
}

/** 规则文档：登记的几份，加上每个 skill 的 SKILL.md。 */
export function ruleDocFiles(root) {
    const skills = listFiles(root, SKILLS_DIR).filter(file => file.endsWith('/SKILL.md'));
    return [...RULE_DOCS, ...skills].filter((file, index, all) => all.indexOf(file) === index);
}

/** D704 */
export function checkSkillIndex(root) {
    const findings = [];
    const index = read(root, SKILL_INDEX);
    if (index === null) return findings;
    const section = index.slice(index.indexOf('## 当前项目内 skills'));
    const listed = new Set([...section.matchAll(/^- `([\w-]+)`：/gm)].map(match => match[1]));
    const present = new Set();
    for (const file of listFiles(root, SKILLS_DIR)) {
        const match = /^skills\/([^/]+)\/SKILL\.md$/.exec(file);
        if (!match) continue;
        const [, dir] = match;
        present.add(dir);
        const text = read(root, file) ?? '';
        const frontmatter = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text)?.[1] ?? '';
        const name = /^name:\s*(.+)$/m.exec(frontmatter)?.[1].trim();
        if (name !== dir) findings.push({ code: 'D704', file, message: `frontmatter 的 name（${name ?? '没有'}）要等于目录名 ${dir}`, key: `D704:${dir}:name` });
        if (!/^description:\s*\S/m.test(frontmatter)) findings.push({ code: 'D704', file, message: 'frontmatter 缺 description：代理靠它决定要不要读这个 skill', key: `D704:${dir}:description` });
        if (!listed.has(dir)) findings.push({ code: 'D704', file: SKILL_INDEX, message: `skills/${dir} 没列在“当前项目内 skills”里`, key: `D704:${dir}:unlisted` });
    }
    for (const name of listed) {
        if (!present.has(name)) findings.push({ code: 'D704', file: SKILL_INDEX, message: `索引里的 skill ${name} 没有 skills/${name}/SKILL.md`, key: `D704:${name}:missing` });
    }
    return findings;
}

/** 7xx 的全部检查。 */
export const checkRepoHygiene = root => [
    ...checkTestFileReads(root),
    ...checkFormalModels(root),
    ...checkDocReferences(root),
    ...checkSkillIndex(root),
];
