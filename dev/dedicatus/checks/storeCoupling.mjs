import { edgeKey } from '../../mcp/ts-code-map/graph/modules.mjs';
import { libraryLayerOf } from '../../mcp/ts-code-map/libraryLayers.mjs';
import { ALLOWED_STORE_EDGES, STORE_INFRASTRUCTURE, TUNING_DIR, TUNING_FILE, TUNING_STORE } from '../storeEdges.mjs';
// dev/dedicatus/checks/storeCoupling.mjs
// D313：store 之间的依赖只限登记过的边（dev/dedicatus/storeEdges.mjs）。在模块图上查：一个 store 文件 import 另一个
// store 文件（连 `import type` 也算，类型上认识了也是耦合）。设置 store 另算一种间接的：它的字段由各样式、各背景的
// tuning.ts / settings.ts 拼出来，这些文件（和它们在同一个目录树里值导入的文件，一直跟到头）import 的 store 也算它的依赖。
// 登记了却已经不存在的边也报：表要和代码对得上。

const STORES_DIR = /^src\/stores\/[^/]+\.ts$/;
const TABLE = 'dev/dedicatus/storeEdges.mjs';

export const isStoreFile = file => STORES_DIR.test(file) || (file.endsWith('.ts') && libraryLayerOf(file) === 'state');
const storeName = file => file.slice(file.lastIndexOf('/') + 1).replace(/\.ts$/, '');

/** tuning / settings 文件背后的 store：沿值导入走，只穿过 TUNING_DIR 里的文件，碰到 store 就记下、不再往里走。 */
export function storesBehindTunings(graph, { dir = TUNING_DIR, pattern = TUNING_FILE } = {}) {
    const stores = new Set();
    const seen = new Set();
    const queue = graph.files.filter(file => file.startsWith(dir) && pattern.test(file));
    while (queue.length > 0) {
        const file = queue.pop();
        if (seen.has(file)) continue;
        seen.add(file);
        for (const target of graph.forward.get(file) ?? []) {
            if (graph.typeOnly.has(edgeKey(file, target))) continue;
            if (isStoreFile(target)) stores.add(target);
            else if (target.startsWith(dir)) queue.push(target);
        }
    }
    return [...stores].sort();
}

export function checkStoreCoupling(graph, {
    allowed = ALLOWED_STORE_EDGES, infrastructure = STORE_INFRASTRUCTURE, tuningStore = TUNING_STORE,
} = {}) {
    const findings = [];
    const infra = new Set(infrastructure);
    const allowedKeys = new Set(allowed.map(edge => `${edge.from}->${edge.to}`));
    const present = new Set();
    const behindTunings = storesBehindTunings(graph);
    for (const file of graph.files.filter(isStoreFile)) {
        const from = storeName(file);
        if (infra.has(from)) continue;
        const direct = [...graph.forward.get(file) ?? []].filter(isStoreFile);
        const targets = new Set(from === tuningStore ? [...direct, ...behindTunings] : direct);
        for (const target of targets) {
            const to = storeName(target);
            if (to === from || infra.has(to)) continue;
            present.add(`${from}->${to}`);
            if (allowedKeys.has(`${from}->${to}`)) continue;
            findings.push({
                code: 'D313',
                file,
                to: target,
                message: `store 之间多了一条没登记的依赖（${from} → ${to}）：能不依赖就不依赖；确实要的话在 ${TABLE} 登记并写明原因`,
                key: `D313:${file}->${target}`,
            });
        }
    }
    for (const edge of allowed) {
        if (present.has(`${edge.from}->${edge.to}`)) continue;
        findings.push({ code: 'D313', file: TABLE, message: `登记的边 ${edge.from} → ${edge.to} 已经不存在了：删掉这一条`, key: `D313:${edge.from}->${edge.to}:stale` });
    }
    return findings;
}
