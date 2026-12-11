import { Buffer } from 'buffer';

// worker/bufferGlobal.ts
// 打进 Worker 的音乐平台后端在请求里用 Buffer；Workers 不开 nodejs_compat 就没有这个全局。
// worker/index.ts 第一行 import 这个文件，所以它先于其余模块、fetch handler 和导出的 Durable Object 具现化执行 ——
// MQTT codec 也用 Buffer，DO 和入口在同一个 bundle、同一个 isolate 里。
(globalThis as typeof globalThis & { Buffer: typeof Buffer }).Buffer = Buffer;
