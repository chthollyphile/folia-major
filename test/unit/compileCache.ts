import { flushCompileCache } from 'node:module';
import { afterAll } from 'vitest';
// Vitest 用 SIGTERM 结束隔离进程，Node 来不及在正常退出时把编译缓存写给下一个进程。
if (process.env.NODE_COMPILE_CACHE) afterAll(() => { flushCompileCache(); });
