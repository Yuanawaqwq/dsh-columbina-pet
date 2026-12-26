// 固定已经隔离验证过的 RC。新增一组时同时核对兼容表、peer 范围和三语说明。
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.join(__dirname, '..');
const pkg = require('../package.json');
const releases = pkg.dsh.compatibility.dshReleases;
const series = [['0.2.0', 2], ['0.2.1', 5], ['0.2.2', 5], ['0.3.0', 5]];
const tested = series.flatMap(([base, count]) =>
  Array.from({ length: count }, (_, i) => base + '-rc.' + (i + 1)));
let pass = 0;

assert.equal(releases['0.1.7-rc.2'], 'incompatible');
assert.deepEqual(Object.keys(releases).filter(v => releases[v] === 'compatible').sort(), tested);
pass++;

// 默认 semver 需要为各组 RC 分别写出范围。DSH 另启用 includePrerelease。
const ranges = ['>=0.2.0-rc.1 <0.3.0', ...series.slice(1).map(([base, last]) =>
  '>=' + base + '-rc.1 <=' + base + '-rc.' + last)];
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

const declared = Object.keys(pkg.peerDependencies).filter(name =>
  name === '@deepseek-ai/dsh' || name.startsWith('@deepseek-ai/dsh-'));
assert.deepEqual(declared.sort(), [...DSH].sort(), 'DSH peer 清单');
pass++;

for (const name of DSH) {
  assert.deepEqual(pkg.peerDependencies[name].split('||').map(s => s.trim()), ranges, name);
  pass++;
}

for (const file of ['README.md', 'README.en.md', 'README.ja.md']) {
  const lines = fs.readFileSync(path.join(root, file), 'utf8').split(/\r?\n/);
  const table = lines.find(line => line.startsWith('| DSH |'));
  const badge = lines.find(line => line.startsWith('![DSH]('));
  for (const [base, last] of series) {
    assert(table?.includes(base + '-rc.1–rc.' + last), file + ' ' + base);
  }
  assert(badge?.includes(tested.at(-1).replace('-', '--')), file + ' badge');
  pass++;
}
require('./_done.cjs')(pass, 0);
