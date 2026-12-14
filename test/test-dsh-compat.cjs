// 兼容声明回归：DSH 0.3.0-rc.2 已在隔离宿主复核通过，声明不能落后于实测版本。
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.join(__dirname, '..');
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
let pass = 0;
let fail = 0;

const DSH = [
  '@deepseek-ai/dsh-agent-default-model',
  '@deepseek-ai/dsh-client-connection',
  '@deepseek-ai/dsh-client-ui-primitives',
  '@deepseek-ai/dsh-client-ui-slots',
  '@deepseek-ai/dsh-commands',
  '@deepseek-ai/dsh-credentials',
  '@deepseek-ai/dsh-home-paths',
  '@deepseek-ai/dsh-host-webserver',
  '@deepseek-ai/dsh-llm',
];

const checks = [
  ['dshReleases 标记 0.3.0-rc.2 兼容',
    pkg.dsh?.compatibility?.dshReleases?.['0.3.0-rc.2'] === 'compatible'],
  ['9 个 DSH peer 范围显式包含 0.3.0-rc.2',
    DSH.every((name) =>
      (pkg.peerDependencies?.[name] || '').split('||').map((part) => part.trim()).includes('0.3.0-rc.2'))],
  ['三语 README 的环境表都已写 0.3.0-rc.2',
    ['README.md', 'README.en.md', 'README.ja.md'].every((file) => {
      const line = fs.readFileSync(path.join(root, file), 'utf8')
        .split(/\r?\n/).find((row) => row.startsWith('| DSH |'));
      return Boolean(line && line.includes('0.3.0-rc.2'));
    })],
  ['三语 README 顶部的 DSH 徽章同步到 0.3.0-rc.2',
    ['README.md', 'README.en.md', 'README.ja.md'].every((file) => {
      const line = fs.readFileSync(path.join(root, file), 'utf8')
        .split(/\r?\n/).find((row) => row.startsWith('![DSH]('));
      return Boolean(line && line.includes('0.3.0--rc.2') && !line.includes('rc.1'));
    })],
];

for (const [name, ok] of checks) {
  if (ok) pass += 1;
  else fail += 1;
  console.log(`  ${ok ? 'ok' : 'FAIL'}  ${name}`);
}
assert.equal(fail, 0);
require('./_done.cjs')(pass, fail);
process.exit(fail === 0 ? 0 : 1);
