// 恢复与保存共用同一把主配置锁。用实际改名作为屏障，不猜异步 I/O 的耗时。
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { fork } = require('node:child_process');
const { on, once } = require('node:events');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { syncBuiltinESMExports } = require('node:module');
const { setImmediate: nextTurn } = require('node:timers/promises');
const { createConfigRoute } = require('../lib/host/config-route.js');
const { applyDiagLogSetting, diagLogPath } = require('../lib/host/diagnostics.js');
const { readJsonc } = require('../lib/host/config.js');
const { readVoiceIndex, voiceManifest } = require('../lib/voice-pack.js');
const deadline = require('./_deadline.cjs');

const raw = '\uFEFF// 保留注释和换行\r\n{\r\n  "pets": [{"id":"main","name":"默认"}]\r\n}\r\n';
const body = JSON.stringify({ pets: [{
  id: 'custom', name: '保存', size: 160, display: 'web', balanceEnabled: false,
  position: { corner: 'bottom-right', marginX: 10, marginY: 10 }
}] });
let pass = 0;
let fail = 0;

async function sameProcess(home) {
  const userFile = join(home, 'main-config.jsonc');
  const defaultFile = join(home, 'default.jsonc');
  const legacyUserFile = join(home, 'main-config.json');
  const configPaths = { userFile, defaultFile, legacyUserFile, petDir: join(home, 'pet') };
  fs.writeFileSync(legacyUserFile, '{}');
  fs.writeFileSync(defaultFile, raw);
  const events = [];
  const syncArgs = [];
  const current = () => readJsonc(userFile).pets[0].id;
  const route = createConfigRoute({
    configPaths, userRoot: home, userConfigPath: userFile, recordDisplayChange() {},
    applyDiagLogSetting(file) {
      assert.equal(file, userFile);
      applyDiagLogSetting(file);
      events.push('diag:' + current());
    },
    syncDesktop(merged, options) { syncArgs.push([merged, options]); events.push('sync:' + current()); }
  });
  const put = () => route('PUT', body, new URL('http://localhost/config'));
  const reset = () => route('POST');
  const { rename, writeFile } = fs.promises;
  const { readFileSync } = fs;
  function restoreIO() {
    Object.assign(fs.promises, { rename, writeFile });
    fs.readFileSync = readFileSync;
    syncBuiltinESMExports();
  }
  try {
    for (const saveFirst of [true, false]) {
      const [first, second, a, b] = saveFirst
        ? [put, reset, 'custom', 'main'] : [reset, put, 'main', 'custom'];
      events.length = 0;
      fs.writeFileSync(userFile, '{"diagLog":"custom.log","pets":[{"id":"before"}]}');
      assert.ok(applyDiagLogSetting(userFile).endsWith('custom.log'));
      const entered = Promise.withResolvers();
      const release = Promise.withResolvers();
      fs.promises.rename = async (from, to) => {
        if (to === userFile) {
          events.push('before:' + readJsonc(from).pets[0].id);
          entered.resolve(true);
          await release.promise;
        }
        await rename(from, to);
        events.push('after:' + current());
      };
      syncBuiltinESMExports();
      const p = first();
      let q;
      try {
        assert.equal(await Promise.race([entered.promise, p]), true, '未经过原子改名');
        let early = false;
        q = second().finally(() => { early = true; });
        await nextTurn();
        assert.equal(early, false, '先前的请求尚未提交，后来的请求已返回');
        assert.equal(current(), 'before');
        assert.deepEqual(events, ['before:' + a]);
      } finally {
        release.resolve();
        await Promise.allSettled([p, q]);
        console.log(a, '→', b, events.join(' '), 'final:', current());
      }
      for (const [res, id] of [[await p, a], [await q, b]]) {
        assert.equal(res.status, 200);
        assert.equal(res.obj.main.pets[0].id, id);
      }
      assert.deepEqual(events, [a, b].flatMap(id => ['before:', 'after:', 'diag:', 'sync:'].map(k => k + id)));
      assert.equal(current(), b);
      if (saveFirst) assert.deepEqual(fs.readFileSync(userFile), Buffer.from(raw));
      assert.equal(diagLogPath({}), undefined);
      assert.equal(diagLogPath({ DSH_PET_DIAG_LOG: 'env.log' }), 'env.log');
      pass++;
    }
    // B1：PUT 写完后读回失败——文件已提交，仍只通知一次（invalid），原始读回错误作为主因返回 500。
    {
      restoreIO();
      syncBuiltinESMExports();
      events.length = 0;
      syncArgs.length = 0;
      fs.writeFileSync(userFile, '{"pets":[{"id":"old"}]}');
      fs.writeFileSync(defaultFile, raw);
      let reads = 0;
      fs.readFileSync = (path, ...args) => {
        if (path === defaultFile) {
          reads++;
          if (reads === 1) throw new Error('read failure');
        }
        return readFileSync(path, ...args);
      };
      syncBuiltinESMExports();
      try {
        const res = await put();
        assert.equal(res.status, 500);
        assert.match(res.obj.error, /默认配置缺失或解析失败/, '读回失败以真实的读回错误为主因返回');
        assert.equal(reads, 1, 'PUT 只在写入后读回一次');
        assert.equal(readJsonc(userFile).pets[0].id, 'custom', '读回失败时文件仍然已提交');
        assert.deepEqual(events, ['diag:custom', 'sync:custom'], '已提交仍须通知一次: ' + JSON.stringify(events));
        assert.equal(syncArgs.length, 1);
        assert.equal(syncArgs[0][0], undefined);
        assert.equal(syncArgs[0][1]?.reason, 'config-put');
        assert.equal(syncArgs[0][1]?.invalid, true);
      } finally {
        restoreIO();
      }
      fs.writeFileSync(defaultFile, raw);
      pass++;
    }
    // B1：正常 PUT 把读回的成品与原因传入通知；POST 传 config-reset 与同一份成品。
    {
      events.length = 0;
      syncArgs.length = 0;
      const saved = await put();
      assert.equal(saved.status, 200);
      assert.equal(syncArgs.length, 1);
      assert.equal(syncArgs[0][0]?.main?.pets?.[0]?.id, 'custom');
      assert.equal(syncArgs[0][0]?.main?.pets?.[0]?.display, 'web');
      assert.equal(syncArgs[0][1]?.reason, 'config-put');
      assert.equal(syncArgs[0][1]?.invalid, undefined);
      assert.equal(saved.obj, syncArgs[0][0], '响应体与通知的是同一份读回成品');
      syncArgs.length = 0;
      events.length = 0;
      const resetSaved = await reset();
      assert.equal(resetSaved.status, 200);
      assert.equal(syncArgs.length, 1);
      assert.equal(syncArgs[0][0]?.main?.pets?.[0]?.id, 'main');
      assert.equal(syncArgs[0][1]?.reason, 'config-reset');
      assert.equal(syncArgs[0][1]?.invalid, undefined);
      assert.equal(resetSaved.obj, syncArgs[0][0], '恢复接口响应体与通知的是同一份读回成品');
      assert.deepEqual(events, ['diag:main', 'sync:main']);
      pass++;
    }
    // 临时文件部分落盘和改名失败都必须清理；读回失败发生在提交之后。
    for (const fault of ['read', 'write', 'rename', 'readback', '{ "secret": PRIVATE }', 'null',
      '[]', '{}', '{"pets":[]}', '{"pets":[{},{"id":"a/b"}]}', raw + '/*']) {
      events.length = 0;
      const old = '{"diagLog":"custom.log","pets":[{"id":"old"}]}';
      fs.writeFileSync(userFile, old);
      const log = applyDiagLogSetting(userFile);
      const ioFault = fault === 'read' || fault === 'write' || fault === 'rename';
      const committed = fault === 'readback';
      fs.writeFileSync(defaultFile, ioFault || committed ? raw : fault);
      let reads = 0;
      let writeReads;
      fs.readFileSync = (path, ...args) => {
        if (path === defaultFile) {
          reads++;
          if (fault === 'read' || (committed && reads === 2)) throw new Error('read failure');
        }
        return readFileSync(path, ...args);
      };
      fs.promises.writeFile = async (path, data, options) => {
        writeReads = reads;
        await writeFile(path, fault === 'write' ? 'partial' : data, options);
        if (fault === 'write') throw new Error('write failure');
      };
      fs.promises.rename = async (from, to) => {
        if (fault === 'rename') throw new Error('rename failure');
        await rename(from, to);
      };
      syncBuiltinESMExports();
      const res = await reset();
      restoreIO();
      assert.equal(writeReads, ['write', 'rename', 'readback'].includes(fault) ? 1 : undefined);
      assert.equal(res.status, 500, fault);
      if (ioFault) assert.equal(res.obj.error, fault + ' failure');
      assert.doesNotMatch(res.obj.error, /PRIVATE/);
      if (committed) {
        assert.equal(res.obj.committed, true);
        assert.match(res.obj.error, /已写入.*读/);
      }
      assert.equal(reads, committed ? 2 : 1);
      assert.equal(fs.readFileSync(userFile, 'utf8'), committed ? raw : old);
      assert.equal(diagLogPath({}), committed ? undefined : log);
      assert.deepEqual(events, committed ? ['diag:main', 'sync:main'] : []);
      assert.ok(!fs.readdirSync(home).some(name => name.endsWith('.tmp')));
      fs.writeFileSync(defaultFile, raw);
      assert.equal((await put()).status, 200, '失败后必须释放队列和路径锁');
      pass++;
    }
    assert.equal(fs.readFileSync(legacyUserFile, 'utf8'), '{}');
  } finally {
    restoreIO();
  }
}

function host(home) {
  const proc = fork(join(__dirname, '_config-reset-worker.cjs'), {
    windowsHide: true, env: {
      ...process.env, DSH_HOME: home, DSH_PET_NO_HELPER: '1', DSH_PET_DIAG_LOG: '',
      DSH_VOICE_PACK_FILE: join(home, 'offline-only.tar.gz')
    }
  });
  const messages = on(proc, 'message', { close: ['exit'] });
  const exit = once(proc, 'exit');
  let seq = 0;
  return {
    send(request) {
      if (!request.release) seq++;
      console.log(proc.pid, seq, request.route || 'release');
      proc.send(request);
    },
    async expect(phase, status = 200) {
      const msg = (await messages.next()).value?.[0];
      console.log(proc.pid, seq, msg);
      assert.equal(msg?.phase, phase);
      if (phase === 'done') assert.equal(msg.status, status);
      return msg;
    },
    async close(ok) {
      if (!ok) proc.kill();
      else proc.disconnect();
      const [code] = await exit;
      if (ok) assert.equal(code, 0);
    }
  };
}

async function crossProcess(home) {
  const root = join(home, 'columbina-pet');
  const main = 'main-config.jsonc';
  const side = 'side-config.jsonc';
  const user = join(root, main);
  const extra = join(root, 'pet', side);
  const defaults = fs.readFileSync(join(__dirname, '../assets/config.jsonc'));
  fs.mkdirSync(join(root, 'pet'), { recursive: true });
  fs.writeFileSync(user, defaults);
  fs.writeFileSync(extra, '{"pets":[{"id":"side","display":"web"}]}');
  const manifest = voiceManifest(readVoiceIndex(join(__dirname, '../runtime/electron-helper/voice/voice-index.js')));
  for (const lang of ['zh', 'ja', 'en']) fs.mkdirSync(join(root, 'voice/official', lang), { recursive: true });
  for (const file of manifest.paths) fs.writeFileSync(join(root, 'voice/official', file), 'fixture');

  const put = { route: 'config', method: 'PUT', body };
  const reset = { route: 'config' };
  const display = id => ({ route: 'pet-display', body: JSON.stringify({ id, display: 'none' }) });
  const a = host(home);
  const b = host(home);
  const committed = file => ['locked', 'rename:' + file, 'sync'];
  async function race(first, file, second, busy = false) {
    a.send({ ...first, hold: true });
    assert.equal((await a.expect('held')).file, file);
    b.send(second);
    await b.expect('busy');
    if (busy) assert.deepEqual((await b.expect('done', 503)).events, ['busy']);
    a.send({ release: true });
    const before = await a.expect('done');
    assert.deepEqual(before.events, committed(file));
    if (busy) b.send(second);
    const after = await b.expect('done');
    const written = second === reset ? committed(main) : ['locked'];
    assert.deepEqual(after.events, busy ? written : ['busy', ...written]);
    assert.deepEqual(fs.readFileSync(user), defaults);
    return { before, after };
  }
  let ok = false;
  try {
    await Promise.all([a.expect('ready'), b.expect('ready')]);
    for (const busy of [false, true]) {
      const { before, after } = await race(put, main, reset, busy);
      assert.equal(before.main, 'custom');
      assert.equal(after.main, 'main');
      pass++;
    }
    assert.equal((await race(display('main'), main, reset)).before.display, 'none');
    pass++;
    a.send({ route: 'lock?pet=side&surface=web', body: '{}' });
    assert.equal((await a.expect('done')).ok, true);
    const hidden = await race(display('side'), side, reset);
    assert.equal(hidden.before.side, 'none');
    assert.equal(hidden.after.side, 'none');
    assert.equal(readJsonc(extra).pets[0].display, 'none');
    a.send({ route: 'state', method: 'GET' });
    assert.equal((await a.expect('done')).locked, false);
    pass++;
    a.send(put);
    assert.equal((await a.expect('done')).main, 'custom');
    const gone = await race(reset, main, display('custom'));
    assert.equal(gone.after.ok, false);
    assert.equal(gone.after.reason, 'unknown-pet');
    pass++;
    ok = true;
  } finally {
    await Promise.all([a.close(ok), b.close(ok)]);
  }
}

async function run() {
  deadline.arm(60000, 'config reset');
  const home = fs.mkdtempSync(join(tmpdir(), 'pet-config-reset-'));
  try {
    await sameProcess(home);
    await crossProcess(home);
  } finally {
    fs.rmSync(home, { recursive: true, force: true, maxRetries: 3 });
    deadline.disarm();
  }
}

run().catch(error => {
  fail++;
  console.error(error);
}).finally(() => {
  require('./_done.cjs')(pass, fail);
  process.exitCode = fail ? 1 : 0;
});
