#!/usr/bin/env node
// 1.2.12 维护专项：JSONC 字符串保护、配置写事务、并发唤醒与匿名只读 HTTP 契约。
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { pathToFileURL } = require('node:url');
const { setTimeout: delay } = require('node:timers/promises');
const deadline = require('./_deadline.cjs');
const done = require('./_done.cjs');

const root = path.join(__dirname, '..');
const { readJsonc, readAllConfig, saveUserConfig } = require('../lib/host/config.js');
const { createConfigRoute } = require('../lib/host/config-route.js');
const { atomicWriteConfig, withConfigFileLock } = require('../lib/host/config-io.js');
const { MenuRegistry } = require('../lib/host/menu.js');

let pass = 0;
let fail = 0;
function check(ok, name, detail = '') {
  if (ok) pass += 1;
  else fail += 1;
  console.log(`  ${ok ? 'ok  ' : 'FAIL'}  ${name}${detail ? ' :: ' + detail : ''}`);
}

const pet = (id, display) => ({
  id, name: id, size: 160, display, balanceEnabled: false,
  position: { corner: 'bottom-right', marginX: 10, marginY: 10 },
});

async function main() {
  deadline.arm(30000, '维护回归用例（await 未结算）');
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'columbina-maint-host-'));
  const pathsFor = (dir) => ({
    defaultFile: path.join(root, 'assets', 'config.jsonc'),
    userFile: path.join(dir, 'main-config.jsonc'),
    legacyUserFile: path.join(dir, 'main-config.json'),
    petDir: path.join(dir, 'pet'),
  });
  try {
    // 1) JSONC：字符串中的注释符是正文；真正的注释仍被剥掉；损坏文件保持不可解析。
    const dir = path.join(temp, 'jsonc');
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, 'sample.jsonc');
    fs.writeFileSync(file, [
      '\uFEFF{',
      '  // line comment',
      '  "whisperPrompt": "hello // world",',
      '  "literal": "keep /* literal */ text",',
      '  "escaped": "quote \\" // still text",',
      '  "url": "https://example.invalid/a/*b*/",',
      '  /* block comment',
      '     second line */',
      '  "n": 1 // trailing comment',
      '}',
    ].join('\n'), 'utf8');
    const parsed = readJsonc(file);
    check(parsed && parsed.whisperPrompt === 'hello // world', 'JSONC preserves // inside strings and strips BOM');
    check(parsed && parsed.literal === 'keep /* literal */ text', 'JSONC preserves /* */ inside strings');
    check(parsed && parsed.escaped === 'quote " // still text', 'JSONC handles escaped quotes before comment-like text');
    check(parsed && parsed.url === 'https://example.invalid/a/*b*/' && parsed.n === 1, 'JSONC still strips real line/block comments');
    fs.writeFileSync(file, '{"a":"unterminated', 'utf8');
    check(readJsonc(file) === undefined, 'unterminated string stays unparsable');
    fs.writeFileSync(file, '{"a":1, /* never closed', 'utf8');
    check(readJsonc(file) === undefined, 'unterminated block comment stays unparsable');
    fs.writeFileSync(file, '\uFEFF  {"value":{"name":"甲"}}\n');
    const firstRead = readJsonc(file);
    firstRead.value.name = '丙';
    check(readJsonc(file).value.name === '甲', 'plain JSON with BOM returns a fresh object');
    fs.writeFileSync(file, '\uFEFF  {"value":{"name":"乙"}}\n');
    check(readJsonc(file).value.name === '乙', 'same-size edits are visible on the next read');

    // 2) PUT /config：带人设文本的既有配置被透传，不被误判损坏。
    const putDir = path.join(temp, 'put');
    fs.mkdirSync(putDir, { recursive: true });
    const putPaths = pathsFor(putDir);
    fs.writeFileSync(putPaths.userFile, [
      '{',
      '  // user edits',
      '  "whisperPrompt": "hello // world",',
      '  "diagLog": "custom.log"',
      '}',
    ].join('\n'), 'utf8');
    let diagReloads = 0;
    const route = createConfigRoute({
      configPaths: putPaths, userRoot: putDir, userConfigPath: putPaths.userFile,
      recordDisplayChange() {}, syncDesktop() { diagReloads += 1; },
      applyDiagLogSetting() {},
    });
    const put = (payload, query = '') => route('PUT', payload, new URL('/config' + query, 'http://localhost'));
    const savedPut = await put(JSON.stringify({ pets: [pet('main', 'both')] }));
    const saved = JSON.parse(fs.readFileSync(putPaths.userFile, 'utf8'));
    check(savedPut.status === 200 && saved.whisperPrompt === 'hello // world' && saved.diagLog === 'custom.log',
      'PUT keeps custom prompt containing // and unknown keys', `status=${savedPut.status}`);
    check(saved.pets && saved.pets[0].display === 'both' && diagReloads === 1, 'PUT writes the edited pet and reloads desktop');
    const malformed = await put('{');
    check(malformed.status === 400 && malformed.obj.error === 'invalid JSON body', 'malformed request body stays HTTP 400');
    const savedBeforeCorrupt = fs.readFileSync(putPaths.userFile, 'utf8');
    fs.writeFileSync(putPaths.userFile, '{"broken":', 'utf8');
    const needsConfirm = await put(JSON.stringify({ pets: [pet('main', 'web')] }));
    check(needsConfirm.status === 409 && needsConfirm.obj.needConfirm === true &&
      fs.readFileSync(putPaths.userFile, 'utf8') === '{"broken":', 'corrupt user file rejects PUT until confirmed');
    const forced = await put(JSON.stringify({ pets: [pet('main', 'web')] }), '?force=1');
    check(forced.status === 200 && JSON.parse(fs.readFileSync(putPaths.userFile, 'utf8')).pets[0].display === 'web',
      'force=1 replaces corrupt config after validation');
    check(fs.readFileSync(putPaths.userFile, 'utf8') !== savedBeforeCorrupt, 'replacement actually writes new bytes');

    // 3) I/O 失败与请求体非法分层：目录被普通文件占用时返回 500 真错。
    const failDir = path.join(temp, 'io');
    fs.mkdirSync(failDir, { recursive: true });
    const blocker = path.join(failDir, 'blocker');
    fs.writeFileSync(blocker, 'not a directory', 'utf8');
    const ioPaths = pathsFor(failDir);
    ioPaths.userFile = path.join(blocker, 'main-config.jsonc');
    const ioRoute = createConfigRoute({
      configPaths: ioPaths, userRoot: failDir, userConfigPath: ioPaths.userFile,
      recordDisplayChange() {}, syncDesktop() {}, applyDiagLogSetting() {},
    });
    const ioResult = await ioRoute('PUT', JSON.stringify({ pets: [pet('main', 'web')] }), new URL('/config', 'http://localhost'));
    check(ioResult.status === 500 && ioResult.obj.error !== 'invalid JSON body',
      'filesystem write failure reports HTTP 500 with the real error', `status=${ioResult.status}`);

    // 4) 同进程串行、跨进程文件锁、原子替换清理临时文件。
    const lockDir = path.join(temp, 'lock');
    fs.mkdirSync(lockDir, { recursive: true });
    const lockFile = path.join(lockDir, 'main-config.jsonc');
    fs.writeFileSync(lockFile, '{"old":true}', 'utf8');
    const order = [];
    let active = 0;
    let maxActive = 0;
    const critical = (name, ms) => withConfigFileLock(lockFile, async () => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      order.push(name + '-start');
      await delay(ms);
      order.push(name + '-end');
      active -= 1;
      return name;
    });
    const [a, b] = await Promise.all([critical('a', 55), critical('b', 15)]);
    check(a === 'a' && b === 'b' && maxActive === 1 && order.join(',') === 'a-start,a-end,b-start,b-end',
      'withConfigFileLock serializes same-file read-modify-write transactions', order.join(','));

    const childCode = [
      "import { withPathLock } from " + JSON.stringify(pathToFileURL(path.join(root, 'lib', 'voice-prefs-lock.js')).href) + ";",
      "const r = await withPathLock(process.argv[1], async () => { console.log('LOCKED'); await new Promise(r => setTimeout(r, 450)); }, 1000);",
      "if (!r) process.exit(2);",
    ].join('\n');
    const child = spawn(process.execPath, ['--input-type=module', '-e', childCode, lockFile], {
      stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true,
    });
    let childErr = '';
    child.stderr.on('data', (chunk) => { childErr += chunk; });
    await new Promise((resolve, reject) => {
      let seen = '';
      const timer = setTimeout(() => reject(new Error('lock child did not acquire lock: ' + childErr)), 5000);
      child.stdout.on('data', (chunk) => {
        seen += chunk;
        if (seen.includes('LOCKED')) { clearTimeout(timer); resolve(); }
      });
      child.once('exit', (code) => { if (!seen.includes('LOCKED')) { clearTimeout(timer); reject(new Error('lock child exit ' + code + ': ' + childErr)); } });
    });
    let busyCode = '';
    try { await withConfigFileLock(lockFile, async () => 'should-not-run', 40); }
    catch (error) { busyCode = error && error.code; }
    check(busyCode === 'ECONFIGBUSY', 'another process holding the path lock produces ECONFIGBUSY', busyCode);
    await new Promise((resolve) => child.once('exit', resolve));
    const afterChild = await withConfigFileLock(lockFile, async () => 'ok', 1500);
    check(afterChild === 'ok', 'same lock is acquirable after the other process releases it');

    await atomicWriteConfig(lockFile, '{"new":true}');
    const leftovers = fs.readdirSync(lockDir).filter((name) => name.endsWith('.tmp'));
    check(JSON.parse(fs.readFileSync(lockFile, 'utf8')).new === true && leftovers.length === 0,
      'atomicWriteConfig replaces the destination and leaves no temp files', leftovers.join(','));

    // 5) 菜单覆盖唤醒长轮询，并返回覆盖后的全量映射。
    const menu = new MenuRegistry();
    menu.register({ owner: 'o', labels: ['old'] });
    const started = Date.now();
    const waiting = menu.poll('o', 1500);
    setTimeout(() => menu.register({ owner: 'o', labels: ['new-a', 'new-b'] }), 35);
    const polled = await waiting;
    const elapsed = Date.now() - started;
    check(elapsed < 600 && polled && polled['new-a'] === null && polled['new-b'] === null && !('old' in polled),
      'register() wakes a pending poll with the overwritten menu', `elapsed=${elapsed}ms`);
    check(JSON.stringify(menu.snapshot()) === JSON.stringify([{ owner: 'o', label: 'new-a' }, { owner: 'o', label: 'new-b' }]),
      'menu snapshot reflects the overwrite');

    // 6) RC2 匿名路由静态契约 + pet-display 写事务保护（运行时由隔离网关另行实测）。
    const source = fs.readFileSync(path.join(root, 'lib', 'index.js'), 'utf8');
    const registers = source.match(/ctx\.webServer\.register\(\{[\s\S]*?handler: assetRouteHandler/g) || [];
    check(registers.length === 2 && registers.every((block) => /auth:\s*["']anonymous["']/.test(block)),
      'main and legacy prefix routes opt in to anonymous auth for RC2', `routes=${registers.length}`);
    const start = source.indexOf('if (rest === "pet-display") {');
    const end = source.indexOf('if (rest === "reload") {', start);
    const petDisplay = start >= 0 && end > start ? source.slice(start, end) : '';
    check(/withConfigFileLock\(userConfigPath, async \(\) => \{[\s\S]*readAllConfig\(configPaths\)/.test(petDisplay),
      'pet-display re-reads merged config inside the config lock');
    check(/readUserConfig\(configPaths\)/.test(petDisplay) && /status: 409/.test(petDisplay) &&
      /unparsable && !force/.test(petDisplay), 'pet-display refuses to overwrite an unparsable user config without force');
    check(/atomicWriteConfig\(layerPath/.test(petDisplay) && /ECONFIGBUSY/.test(petDisplay) && /status: 503/.test(petDisplay),
      'pet-display writes atomically and maps lock contention to 503');

    // 7) 只用内置默认 + 两宠物保存一次，确认夹具本身合规。
    const sanity = saveUserConfig({ pets: [pet('main', 'desktop'), pet('second', 'web')] });
    check(sanity && sanity.pets.length === 2, 'fixture config with two pets is valid');
  } finally {
    deadline.disarm();
    fs.rmSync(temp, { recursive: true, force: true, maxRetries: 4, retryDelay: 100 });
  }
}

main().then(() => {
  done(pass, fail);
  console.log(`  ${pass} passed, ${fail} failed`);
  process.exit(fail === 0 ? 0 : 1);
}).catch((error) => {
  deadline.disarm();
  console.error(error && error.stack || error);
  done(pass, fail + 1);
  process.exit(1);
});
