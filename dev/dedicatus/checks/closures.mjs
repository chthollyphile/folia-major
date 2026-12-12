import fs from 'node:fs';
import path from 'node:path';
import { edgeKey } from '../../mcp/ts-code-map/graph/modules.mjs';
import { CLOSURE_RULES } from '../closures.mjs';
import { readSpecifiers } from './importPins.mjs';
import { readText } from './sourceText.mjs';
import { startupClosure } from './startupWeight.mjs';
// dev/dedicatus/checks/closures.mjs
// D114：登记的入口（dev/dedicatus/closures.mjs）在运行时会加载到的文件里，不出现登记的文件和包。
// 闭包从模块图上走：只走值导入；`dynamic: false` 的不走动态 import()（和首屏闭包同一个走法）。
// 闭包悄悄变小的三种情形都要报，不然“不许出现”会一直通过：入口不在了、点名要有的文件没走到、
// 闭包里有解析不到的仓库内说明符。

const RESOLVE_SUFFIXES = ['', '.ts', '.tsx', '/index.ts', '/index.tsx'];

/** 入口的运行时闭包。dynamic 为 true 时连动态 import() 的边一起走；globs 为 false 时不走 import.meta.glob 收集来的边。 */
export function runtimeClosure(graph, entry, dynamic, globs = true) {
    if (!dynamic && globs) return startupClosure(graph, [entry]);
    const seen = new Set([entry]);
    const queue = [entry];
    while (queue.length > 0) {
        const current = queue.pop();
        for (const target of graph.forward.get(current) ?? []) {
            const key = edgeKey(current, target);
            if (seen.has(target) || graph.typeOnly.has(key)) continue;
            if ((!dynamic && graph.dynamic.has(key)) || (!globs && graph.globEdges.has(key))) continue;
            seen.add(target);
            queue.push(target);
        }
    }
    return seen;
}

/** 仓库内的说明符（相对路径或 @/）有没有对应的文件：先问模块图的文件清单，图里没有的（.json、样式、图片）再看磁盘。 */
const resolves = (root, fileSet, file, specifier) => {
    const clean = specifier.replace(/\?.*$/, '');
    const base = clean.startsWith('@/')
        ? `src/${clean.slice(2)}`
        : path.posix.normalize(path.posix.join(path.posix.dirname(file), clean));
    const bases = [base, base.replace(/\.(js|mjs|cjs)$/, '')];
    if (bases.some(candidate => RESOLVE_SUFFIXES.some(suffix => fileSet.has(candidate + suffix)))) return true;
    return bases.some(candidate => RESOLVE_SUFFIXES.some((suffix) => {
        try {
            return fs.statSync(path.join(root, candidate + suffix)).isFile();
        } catch {
            return false;
        }
    }));
};

const matches = (pattern, file) => (typeof pattern === 'string' ? pattern === file : pattern.test(file));
const TABLE = 'dev/dedicatus/closures.mjs';

/**
 * @param {string} root 代码目录
 * @param {object} graph 模块图
 * @param {{ rules?: typeof CLOSURE_RULES, read?: (file: string) => string | null }} [options]
 */
export function checkClosures(root, graph, { rules = CLOSURE_RULES, read = file => readText(root, file) } = {}) {
    const findings = [];
    const reported = new Set();
    const push = (finding) => {
        if (reported.has(finding.key)) return;
        reported.add(finding.key);
        findings.push(finding);
    };
    const closures = new Map();
    const closureOf = (entry, dynamic, globs) => {
        const id = `${entry}\u0000${dynamic}\u0000${globs}`;
        if (!closures.has(id)) closures.set(id, [...runtimeClosure(graph, entry, dynamic, globs)].sort());
        return closures.get(id);
    };
    const scanned = new Map();
    /** 一个文件在运行时的说明符：不含 import type；dynamic 为 false 时不含动态 import()。 */
    const runtimeSpecifiers = (file, dynamic) => {
        if (!scanned.has(file)) scanned.set(file, readSpecifiers(read, file) ?? []);
        return scanned.get(file).filter(entry => !entry.typeOnly && (dynamic || !entry.dynamic));
    };

    for (const rule of rules) {
        const mode = rule.dynamic ? '连动态 import() 一起走的闭包' : '随它一起加载的闭包';
        if (!graph.fileSet.has(rule.entry)) {
            push({ code: 'D114', file: TABLE, message: `登记的入口 ${rule.entry} 不在了：入口挪了就改登记`, key: `D114:${rule.entry}:missing` });
            continue;
        }
        const files = closureOf(rule.entry, rule.dynamic, rule.globs !== false);
        for (const file of files) {
            for (const { specifier } of runtimeSpecifiers(file, rule.dynamic)) {
                if (!(specifier.startsWith('.') || specifier.startsWith('@/')) || resolves(root, graph.fileSet, file, specifier)) continue;
                push({
                    code: 'D114',
                    file,
                    message: `${rule.entry} 的闭包里有解析不到的说明符 ${specifier}：闭包会悄悄变小，登记的规则就查不全了`,
                    key: `D114:${file}:unresolved:${specifier}`,
                });
            }
            if (rule.forbidden.some(pattern => matches(pattern, file))) {
                push({ code: 'D114', file: rule.entry, to: file, message: `${rule.why}（${mode}里出现了 ${file}）`, key: `D114:${rule.entry}->${file}:${rule.dynamic ? 'reachable' : 'loaded'}` });
            }
        }
        for (const file of rule.contains ?? []) {
            if (files.includes(file)) continue;
            push({ code: 'D114', file: TABLE, message: `${rule.entry} ${mode}里没有 ${file}：闭包变小了，这条规则查不到东西，改登记或者查查为什么走不到`, key: `D114:${rule.entry}:lost:${file}:${rule.dynamic ? 'reachable' : 'loaded'}` });
        }
        for (const { match, only } of rule.packages ?? []) {
            const importing = files.filter(file => runtimeSpecifiers(file, rule.dynamic).some(entry => match.test(entry.specifier)));
            for (const file of importing.filter(candidate => !only.includes(candidate))) {
                push({ code: 'D114', file: rule.entry, to: file, message: `${rule.why}（${mode}里的 ${file} import 了 ${match.source}，登记的只有 ${only.join('、')}）`, key: `D114:${rule.entry}->${file}:package:${match.source}` });
            }
            for (const file of only.filter(candidate => !importing.includes(candidate))) {
                push({ code: 'D114', file: TABLE, message: `登记的 ${file} 已经不 import ${match.source}（或者不在 ${rule.entry} 的闭包里了）：改登记`, key: `D114:${rule.entry}:stale-package:${file}:${match.source}` });
            }
        }
    }
    return findings;
}
