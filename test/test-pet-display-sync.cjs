// B2：/pet-display 同值不写文件但仍走锁与协调器通知；none 仍解锁；force 仍可修复；
// 主层、副宠条目、持久化、跨进程 busy 与损坏文件恢复。用真实 apply / 真实 HTTP / 真实临时文件。
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { fork } = require('node:child_process');
const { on, once } = require('node:events');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { readVoiceIndex, voiceManifest } = require('../lib/voice-pack.js');
const { readJsonc } = require('../lib/host/config.js');
const deadline = require('./_deadline.cjs');
let pass = 0;
let fail = 0;

function pet(id, display) {
  return {
    id, name: id, size: 160, display, balanceEnabled: false,
    position: { corner: 'bottom-right', marginX: 10, marginY: 10 }
  };
}

function host(home, label) {
  const proc = fork(join(__dirname, '_pet-display-sync-worker.cjs'), {
    windowsHide: true,
    env: {
      ...process.env, DSH_HOME: home, DSH_PET_NO_HELPER: '1', DSH_PET_DIAG_LOG: '',
      DSH_VOICE_PACK_FILE: join(home, 'offline-only.tar.gz')
    }
  });
  const messages = on(proc, 'message', { close: ['exit'] });
  const exit = once(proc, 'exit');
  let seq = 0;
  return {
    label,
    send(request) {
      if (!request.release) seq++;
      proc.send(request);
    },
    async next() {
      const msg = (await messages.next()).value?.[0];
      assert.ok(msg, `${label}: worker 提前退出`);
      return msg;
    },
    async ready() {
      const msg = await this.next();
      assert.equal(msg.phase, 'ready');
    },
    async done(status) {
      for (;;) {
        const msg = await this.next();
        if (msg.phase === 'busy') continue;
        assert.equal(msg.phase, 'done', `${label}: ${JSON.stringify(msg)}`);
        if (status !== undefined) assert.equal(msg.status, status, `${label}: ${JSON.stringify(msg)}`);
        return msg;
      }
    },
    async held() {
      const msg = await this.next();
      assert.equal(msg.phase, 'held', `${label}: ${JSON.stringify(msg)}`);
      return msg;
    },
    async busy() {
      const msg = await this.next();
      assert.equal(msg.phase, 'busy', `${label}: ${JSON.stringify(msg)}`);
    },
    async close(ok) {
      if (!ok) proc.kill();
      else proc.disconnect();
      const [code] = await exit;
      if (ok) assert.equal(code, 0, `${label}: worker exit ${code}`);
    }
  };
}

const WRITE = ['locked', 'rename:%FILE%', 'sync'];
const w = file => WRITE.map(e => e.replace('%FILE%', file));
const SYNC = ['locked', 'sync'];

async function run() {
  deadline.arm(60000, 'pet-display sync');
  const home = fs.mkdtempSync(join(tmpdir(), 'pet-display-sync-'));
  const root = join(home, 'columbina-pet');
  const main = 'main-config.jsonc';
  const side = 'side-config.jsonc';
  const user = join(root, main);
  const extra = join(root, 'pet', side);
  const changes = join(root, 'display-changes.ndjson');
  fs.mkdirSync(join(root, 'pet'), { recursive: true });
  fs.writeFileSync(user, fs.readFileSync(join(__dirname, '../assets/config.jsonc')));
  fs.writeFileSync(extra, '{"pets":[{"id":"side","display":"web"}]}');
  const manifest = voiceManifest(readVoiceIndex(join(__dirname, '../runtime/electron-helper/voice/voice-index.js')));
  for (const lang of ['zh', 'ja', 'en']) fs.mkdirSync(join(root, 'voice/official', lang), { recursive: true });
  for (const file of manifest.paths) fs.writeFileSync(join(root, 'voice/official', file), 'fixture');

  const auditCount = () => fs.existsSync(changes)
    ? fs.readFileSync(changes, 'utf8').split('\n').filter(line => line.trim()).length : 0;
  const auditLast = () => JSON.parse(fs.readFileSync(changes, 'utf8').trim().split('\n').at(-1));
  const a = host(home, 'A');
  const b = host(home, 'B');
  let ok = false;
  try {
    await Promise.all([a.ready(), b.ready()]);
    let logLen = 0;

    // 0) 建立基准：主层 main 设为 both（真实写入，作为旧行为对照组）
    a.send({ route: 'config', method: 'PUT', body: { pets: [pet('main', 'both')] } });
    let r = await a.done(200);
    assert.deepEqual(r.events, w(main), 'PUT 应写文件并通知一次');
    assert.equal(r.mainDisplay, 'both');
    assert.equal(readJsonc(user).pets[0].display, 'both');
    logLen = auditCount();

    // 1) 主层同值重复选择：不写临时文件 / 不改名 / 不记审计，但仍拿锁并通知协调器一次
    // 先让网页占住 main 的显示锁（桌面助手运行时通常已持锁），同值 both 不得把它解开。
    a.send({ route: 'lock?pet=main&surface=web', method: 'POST', body: {} });
    r = await a.done(200);
    assert.equal(r.ok, true, 'fixture: 同值用例前应能锁上 main');
    const bytesBefore = fs.readFileSync(user);
    a.send({ route: 'pet-display', method: 'POST', body: { id: 'main', display: 'both', source: 'web-menu' } });
    r = await a.done(200);
    assert.deepEqual(r.events, ['locked'], '同值重复选择只能取配置锁一次：不得写文件、rename、记审计或推进 config 计数');
    assert.equal(r.mainDisplay, 'both');
    assert.deepEqual(fs.readFileSync(user), bytesBefore, '同值不得改文件字节');
    assert.equal(auditCount(), logLen, '同值不得推进显示变化记录');
    a.send({ route: 'state', method: 'GET' });
    r = await a.done(200);
    assert.equal(r.locks?.main, true, '同值桌面显示应保持 lock');

    // 1b) 外部改过文件（merged 漂移）：同值选择仍不写文件，但必须补发一次网页配置通知。
    {
      const drifted = JSON.parse(fs.readFileSync(user, 'utf8'));
      assert.equal(drifted.notificationsEnabled, true, 'fixture: 默认 notificationsEnabled=true');
      drifted.notificationsEnabled = false;
      fs.writeFileSync(user, JSON.stringify(drifted, null, 2));
      const driftBytes = fs.readFileSync(user);
      a.send({ route: 'pet-display', method: 'POST', body: { id: 'main', display: 'both', source: 'web-menu' } });
      r = await a.done(200);
      assert.deepEqual(r.events, SYNC, '外部漂移时同值必须通知网页一次（锁 + config 信号）');
      assert.equal(r.mainDisplay, 'both');
      assert.equal(r.body?.main?.notificationsEnabled, false, '响应须反映锁内读到的外部变化');
      assert.deepEqual(fs.readFileSync(user), driftBytes, '漂移后的同值仍不得重写用户文件');
      assert.equal(auditCount(), logLen, '漂移后的同值不得追加显示变化记录');
    }

    // 2) both → none：旧路径照旧写文件、记审计、并解锁
    a.send({ route: 'pet-display', method: 'POST', body: { id: 'main', display: 'none', source: 'web-menu' } });
    r = await a.done(200);
    assert.deepEqual(r.events, w(main), '换值应写主文件一次并通知一次');
    assert.equal(r.mainDisplay, 'none');
    assert.equal(auditCount(), logLen + 1);
    assert.equal(auditLast().from, 'both');
    assert.equal(auditLast().to, 'none');
    logLen = auditCount();
    a.send({ route: 'state', method: 'GET' });
    r = await a.done(200);
    assert.equal(r.locks?.main, false, 'none 必须释放 lock');

    // 3) 已经是 none 再选 none：不写文件，但仍须解锁并通知一次。
    // /lock 会被 surface 校验挡住（none 不覆盖任何面），所以用 PUT 制造「已隐藏但仍留着旧锁」的现场：
    // 先 web 显示并锁上，再由 PUT 直接改成 none（PUT 不解锁）。
    a.send({ route: 'config', method: 'PUT', body: { pets: [pet('main', 'both')] } });
    r = await a.done(200);
    assert.equal(r.mainDisplay, 'both', 'fixture: 先恢复 both');
    a.send({ route: 'lock?pet=main&surface=web', method: 'POST', body: {} });
    r = await a.done(200);
    assert.equal(r.ok, true, 'fixture: 应能先锁上 main');
    a.send({ route: 'config', method: 'PUT', body: { pets: [pet('main', 'none')] } });
    r = await a.done(200);
    assert.equal(r.mainDisplay, 'none', 'fixture: PUT 隐藏 main');
    a.send({ route: 'state', method: 'GET' });
    assert.equal((await a.done(200)).locks?.main, true, 'fixture: 隐藏后旧锁仍在');
    logLen = auditCount();
    const noneBytes = fs.readFileSync(user);
    a.send({ route: 'pet-display', method: 'POST', body: { id: 'main', display: 'none', source: 'tray' } });
    r = await a.done(200);
    assert.deepEqual(r.events, ['locked'], '同值 none 只应拿配置锁：不写文件、不推进 config 计数');
    assert.deepEqual(fs.readFileSync(user), noneBytes);
    assert.equal(auditCount(), logLen, '同值 none 不得追加审计');
    a.send({ route: 'state', method: 'GET' });
    r = await a.done(200);
    assert.equal(r.locks?.main, false, '同值 none 仍必须释放 lock');

    // 4) none → desktop：写入并把真实显示更新为 desktop
    a.send({ route: 'pet-display', method: 'POST', body: { id: 'main', display: 'desktop', source: 'settings-panel' } });
    r = await a.done(200);
    assert.deepEqual(r.events, w(main));
    assert.equal(r.mainDisplay, 'desktop');
    assert.equal(readJsonc(user).pets[0].display, 'desktop');
    logLen = auditCount();
    assert.equal(auditLast().from, 'none');
    assert.equal(auditLast().to, 'desktop');
    assert.equal(auditLast().source, 'settings-panel');

    // 5) force 同值：绕过捷径，确实重写文件（可用于修复手改/非规范内容），但不记审计
    const canonical = fs.readFileSync(user, 'utf8');
    const nonCanonical = canonical.replace('"display": "desktop"', '"display":"desktop"');
    assert.notEqual(nonCanonical, canonical, 'fixture: 应能制造非规范空白');
    fs.writeFileSync(user, nonCanonical);
    a.send({ route: 'pet-display?force=1', method: 'POST', body: { id: 'main', display: 'desktop', force: true, source: 'settings-panel' } });
    r = await a.done(200);
    assert.deepEqual(r.events, w(main), 'force 同值应真实重写');
    assert.equal(fs.readFileSync(user, 'utf8'), canonical, 'force 重写应恢复规范 JSON');
    assert.equal(auditCount(), logLen, 'force 同值仍不得追加审计');

    // 6) 参数校验：坏 display / 未知宠物不因同值判断被放行
    a.send({ route: 'pet-display', method: 'POST', body: { id: 'main', display: 'bogus' } });
    r = await a.done(200);
    assert.equal(r.ok, false);
    assert.equal(r.reason, 'bad-request');
    assert.deepEqual(r.events, [], '非法 display 不应进入锁');
    a.send({ route: 'pet-display', method: 'POST', body: '{' });
    r = await a.done(400);
    a.send({ route: 'pet-display', method: 'POST', body: { id: 'nobody', display: 'desktop' } });
    r = await a.done(200);
    assert.equal(r.ok, false);
    assert.equal(r.reason, 'unknown-pet');
    assert.ok(!r.events.includes('sync'), '未知宠物不应通知或写文件');

    // 7) 主配置损坏：无 force 返回 409；force 可修复并保存新值
    fs.writeFileSync(user, '{"pets":[{"id":"main"');
    a.send({ route: 'pet-display', method: 'POST', body: { id: 'main', display: 'web' } });
    r = await a.done(409);
    assert.equal(r.body?.needConfirm, true);
    assert.equal(fs.readFileSync(user, 'utf8'), '{"pets":[{"id":"main"');
    a.send({ route: 'pet-display?force=1', method: 'POST', body: { id: 'main', display: 'web', force: true, source: 'web-menu' } });
    r = await a.done(200);
    assert.deepEqual(r.events, w(main));
    assert.equal(r.mainDisplay, 'web');
    assert.equal(readJsonc(user).pets[0].display, 'web');
    assert.ok(!fs.readdirSync(root).some(name => name.endsWith('.tmp')), '不得残留临时文件');
    const mainAfterRepair = fs.readFileSync(user);

    // 8) 副宠条目：真实读写 pet/side-config.jsonc；同值不写；换值写副文件并解锁
    const sideBytes = fs.readFileSync(extra);
    a.send({ route: 'pet-display', method: 'POST', body: { id: 'side', display: 'web', source: 'desktop-menu' } });
    r = await a.done(200);
    assert.deepEqual(r.events, ['locked'], '副宠同值只能取配置锁：不写文件、不推进 config 计数');
    assert.equal(r.sideDisplay, 'web');
    assert.deepEqual(fs.readFileSync(extra), sideBytes, '副宠同值不得改副文件');
    assert.deepEqual(fs.readFileSync(user), mainAfterRepair, '副宠同值不得改主文件');
    a.send({ route: 'lock?pet=side&surface=web', method: 'POST', body: {} });
    r = await a.done(200);
    assert.equal(r.ok, true, 'fixture: 应能先锁上 side');
    a.send({ route: 'pet-display', method: 'POST', body: { id: 'side', display: 'none', source: 'web-menu' } });
    r = await a.done(200);
    assert.deepEqual(r.events, w(side), '副宠换值应写 side-config.jsonc 一次并通知一次');
    assert.equal(readJsonc(extra).pets[0].display, 'none');
    assert.equal(readJsonc(user).pets[0].display, 'web', '改副宠不得写主文件');
    a.send({ route: 'state', method: 'GET' });
    r = await a.done(200);
    assert.equal(r.locks?.side, false, '副宠 none 必须释放 lock');

    // 9) 跨进程 busy：同值请求也必须等锁，拿不到锁返回 503，不能绕过锁直接成功
    a.send({ route: 'config', method: 'PUT', body: { pets: [pet('main', 'desktop')] }, hold: true });
    assert.equal((await a.held()).file, main);
    b.send({ route: 'pet-display', method: 'POST', body: { id: 'main', display: 'desktop' } });
    await b.busy();
    r = await b.done(503);
    assert.equal(r.reason, 'busy');
    assert.deepEqual(r.events, ['busy'], 'busy 时不应发生写入或通知');
    a.send({ release: true });
    r = await a.done(200);
    assert.deepEqual(r.events, w(main));
    b.send({ route: 'pet-display', method: 'POST', body: { id: 'main', display: 'desktop' } });
    r = await b.done(200);
    assert.deepEqual(r.events, SYNC, '锁释放后同值应成功且不写文件');
    assert.equal(r.mainDisplay, 'desktop');
    // 10) 仅切显示，保留当前及其它角色未被本版识别的字段。
    const raw = { pets: [{ id: 'main', display: 'desktop', future: { keep: 42 } }, { id: 'friend', display: 'web', extra: 3 }] };
    fs.writeFileSync(user, JSON.stringify(raw));
    a.send({ route: 'pet-display', method: 'POST', body: { id: 'main', display: 'both' } });
    r = await a.done(200);
    assert.equal(r.mainDisplay, 'both');
    raw.pets[0].display = 'both';
    assert.deepEqual(readJsonc(user), raw, '只改显示，不重建用户的 pets');
    // 11) 读取时会 trim 且同层同名只取首个有效项。显示写入不能落在被跳过的重复项上。
    const duplicate = { pets: [
      { id: ' main ', display: 'desktop', future: 17 },
      { id: 'main', display: 'web', inactive: true },
      { id: 'friend', display: 'web', custom: { n: 4 } }
    ] };
    fs.writeFileSync(user, JSON.stringify(duplicate));
    a.send({ route: 'pet-display', method: 'POST', body: { id: 'main', display: 'both' } });
    r = await a.done(200);
    assert.equal(r.mainDisplay, 'both', '响应必须显示生效的第一项已切换');
    duplicate.pets[0].display = 'both';
    assert.deepEqual(readJsonc(user), duplicate, '只改命中项，其余原始项原样保留');
    a.send({ route: 'pet-display', method: 'POST', body: { id: 'main', display: 'both' } });
    r = await a.done(200);
    assert.deepEqual(r.events, w(main), '重复 ID 不走唯一匹配的同值捷径');
    assert.deepEqual(readJsonc(user), duplicate);
    const unchanged = fs.readFileSync(user);

    // 12) 分宠文件使用相同 ID 规则，不能丢失稀疏配置。
    const sparse = { pets: [{ id: ' side ', display: 'web', keep: 77 }], other: 4 };
    fs.writeFileSync(extra, JSON.stringify(sparse));
    a.send({ route: 'pet-display', method: 'POST', body: { id: 'side', display: 'both' } });
    r = await a.done(200);
    assert.equal(r.sideDisplay, 'both');
    sparse.pets[0].display = 'both';
    assert.deepEqual(readJsonc(extra), sparse, '副宠仅更新显示');
    assert.deepEqual(fs.readFileSync(user), unchanged, '分宠修改不触及主文件');
    const sideSaved = fs.readFileSync(extra);
    a.send({ route: 'pet-display', method: 'POST', body: { id: 'side', display: 'both' } });
    r = await a.done(200);
    assert.deepEqual(r.events, ['locked'], '带空格但唯一的 ID 仍能走同值捷径');
    assert.deepEqual(fs.readFileSync(extra), sideSaved);

    // 13) 只在明确要求修复时去掉同名重复项。
    a.send({ route: 'pet-display?force=1', method: 'POST', body: { id: 'main', display: 'desktop' } });
    r = await a.done(200);
    assert.equal(r.mainDisplay, 'desktop');
    assert.deepEqual(readJsonc(user).pets.map(p => p.id), ['main', 'friend']);
    ok = true;
  } finally {
    await Promise.all([a.close(ok), b.close(ok)]);
    fs.rmSync(home, { recursive: true, force: true, maxRetries: 3 });
    deadline.disarm();
  }
  pass = 13;
  console.log(`ok - ${pass} pet-display sync groups, ${fail} failed`);
}

run().catch(error => {
  fail++;
  console.error(error);
}).finally(() => {
  require('./_done.cjs')(pass, fail);
  process.exitCode = fail ? 1 : 0;
});
