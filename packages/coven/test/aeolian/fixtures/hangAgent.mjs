import fs from 'node:fs';

// packages/coven/test/aeolian/fixtures/hangAgent.mjs
// 一直不回话、也不退出的代理：把自己的 pid 写进第一个参数指的文件，测试据此确认超时后它被一起杀掉了。
if (process.argv[2]) fs.writeFileSync(process.argv[2], String(process.pid));
setInterval(() => {}, 1000);
