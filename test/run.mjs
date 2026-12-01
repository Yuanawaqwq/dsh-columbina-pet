// 跑 test/ 下所有 test-*.cjs：零依赖、纯 node 内置模块、假 DOM。
// 用法：node test/run.mjs           全部
//       node test/run.mjs whisper   只跑名字含 whisper 的
//
// PASS 判定（缺一不可）：没有超时/信号、退出码 0、输出末尾有完成标记、标记里 fail 为 0。
// 完成标记由 test/_done.cjs 打印；只加 spawn 超时挡不住「事件循环排空后静默 exit 0」。
import { readdirSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { join, dirname } from 'node:path';
import { judgeCompletion, FILE_TIMEOUT_MS } from './_runner.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const filter = process.argv[2] || '';
const files = readdirSync(here)
  .filter((f) => /^test-.*\.cjs$/.test(f))
  .filter((f) => !filter || f.includes(filter))
  .sort();

if (files.length === 0) {
  console.error(`[test] 没有匹配的测试文件（filter=${filter || '无'}）`);
  process.exit(1);
}

let failed = 0;
let assertions = 0;
const rows = [];
for (const f of files) {
  const started = Date.now();
  const r = spawnSync(process.execPath, [join(here, f)], { encoding: 'utf8', timeout: FILE_TIMEOUT_MS });
  const ms = Date.now() - started;
  const verdict = judgeCompletion(r);
  if (!verdict.ok) failed += 1;
  else assertions += verdict.info.pass;
  rows.push({
    file: f,
    ok: verdict.ok,
    ms,
    line: verdict.ok ? `${verdict.info.pass} 断言` : verdict.why,
  });
  if (!verdict.ok) console.log(`${r.stdout || ''}${r.stderr || ''}`.trim());
}

console.log('');
for (const row of rows) {
  console.log(`${row.ok ? 'PASS' : 'FAIL'}  ${row.file.padEnd(28)} ${String(row.ms).padStart(5)} ms  ${row.line}`);
}
console.log(`\n[test] ${rows.length - failed}/${rows.length} 个测试文件通过，${assertions} 条断言`);
process.exit(failed === 0 ? 0 : 1);
