// dev/dedicatus/ruleDocs.mjs
// D703 / D704 的登记表：给代理和贡献者看的规则文档。它们提到的仓库路径和 npm 脚本必须还在，
// 否则读的人（多半是代理）会照着一个已经不存在的东西去做。每个 skill 的 SKILL.md 自动算在内，不用登记。

/** skill 的目录，和列出它们的索引（“当前项目内 skills”一节）。 */
export const SKILLS_DIR = 'skills';
export const SKILL_INDEX = 'AGENTS.md';

/** skill 以外的规则文档。 */
export const RULE_DOCS = [
    'AGENTS.md',
    'CLAUDE.md',
    'CONTRIBUTING.md',
    'dev/dedicatus/README.md',
];

/**
 * 故意提到不存在的路径的地方（讲“这个旧名字已经没有了”的句子）。reference 是文档里反引号中的原文。
 * @type {{ doc: string, reference: string, why: string }[]}
 */
export const DOC_REFERENCE_EXEMPTIONS = [];
