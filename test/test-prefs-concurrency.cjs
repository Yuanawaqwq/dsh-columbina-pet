const assert = require('node:assert/strict');
const { fork } = require('node:child_process');
const { createHash, randomUUID } = require('node:crypto');
const { once } = require('node:events');
const fs = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const deadline = require('./_deadline.cjs');

const root = join(__dirname, '..');
const v2 = 'voice-prefs-v2';
const legacy = 'voice-prefs';

async function worker(dir) {
  const { withVoicePrefsLock } = await import('../lib/voice-prefs-lock.js');
  const host = fs.readFileSync(join(root, 'lib', 'index.js'), 'utf8');
  const start = host.indexOf('const newStoreEpoch = () => {');
  const end = host.indexOf('const handlePetRoute = async', start);
  assert(start >= 0 && end > start);
  const route = new Function(
    'join', 'readFileSync', 'writeFileSync', 'renameSync', 'unlinkSync', 'randomUUID',
    'createHash', 'VOICE_EXTERNAL_DIR', 'normalizeVoiceLang', 'normalizePanelLang',
    host.slice(start, end) + '\nreturn handleVoicePrefsRoute;',
  )(join, fs.readFileSync, fs.writeFileSync, fs.renameSync, fs.unlinkSync, randomUUID,
    createHash, dir, (v) => v, (v) => v);
  const file = join(dir, 'prefs.json');
  const access = (rest, method, payload) => withVoicePrefsLock(file, () =>
    route(rest, method, payload == null ? null : JSON.stringify(payload), '/' + rest).obj);
  process.on('message', async ({ action, args }) => {
    try {
      if (action === 'hold') {
        await withVoicePrefsLock(file, () => {
          process.send({ acquired: true });
          return new Promise(() => {});
        });
      } else if (action === 'burst') {
        const [field, values] = args;
        const revs = [];
        let stale = 0;
        for (const value of values) {
          for (;;) {
            const state = await access(v2, 'GET');
            if (state === null) continue;
            assert(state.ok, JSON.stringify(state));
            const result = await access(v2, 'POST', {
              [field]: value,
              __prefsInstance: state.instanceId,
              __prefsStoreEpoch: state.storeEpoch,
              __prefsBaseRev: state.rev,
            });
            if (result === null) continue;
            if (result.stale) {
              stale++;
              continue;
            }
            assert(result.ok, JSON.stringify(result));
            revs.push(result.rev);
            assert.equal(typeof JSON.parse(fs.readFileSync(file, 'utf8')).__writer.rev, 'number');
            break;
          }
        }
        process.send({ value: { revs, stale } });
      } else {
        process.send({ value: await access(...args) });
      }
    } catch (error) {
      process.send({ error: error.stack });
    }
  });
  process.send({ ready: true });
}

async function run() {
  deadline.arm(20000, 'prefs 多进程争用与异常退出');
  const dir = fs.mkdtempSync(join(tmpdir(), 'dsh-prefs-concurrency-'));
  const child = () => fork(__filename, ['--worker', dir], { windowsHide: true });
  const children = [child(), child()];
  const [a, b] = children;
  const ask = async (proc, action, ...args) => {
    const response = once(proc, 'message');
    proc.send({ action, args });
    const [message] = await response;
    assert(!message.error, message.error);
    return Object.hasOwn(message, 'value') ? message.value : message;
  };
  const get = (proc) => ask(proc, 'request', v2, 'GET');
  const post = (proc, state, prefs) => ask(proc, 'request', v2, 'POST', {
    ...prefs,
    __prefsInstance: state.instanceId,
    __prefsStoreEpoch: state.storeEpoch,
    __prefsBaseRev: state.rev,
  });
  let pass = 0;
  const check = (label) => { console.log('PASS ' + label); pass++; };
  try {
    await Promise.all(children.map((proc) => once(proc, 'message')));
    const [emptyA, emptyB] = await Promise.all([get(a), get(b)]);
    assert.notEqual(emptyA.instanceId, emptyB.instanceId);
    assert.equal(emptyA.storeEpoch, emptyB.storeEpoch);
    assert(!fs.existsSync(join(dir, 'prefs.json')));
    check('两个宿主共享空库代次，各有独立实例号');

    const [writeA, writeB] = await Promise.all([
      post(a, emptyA, { enabled: false }), post(b, emptyB, { intervalSec: 91 }),
    ]);
    assert.equal([writeA, writeB].filter((r) => r.ok && r.rev === 1).length, 1);
    assert.equal([writeA, writeB].filter((r) => r.stale && r.rev === 1).length, 1);
    assert.equal((await get(b)).storeEpoch, emptyA.storeEpoch);
    check('同一 baseRev 的两笔写入只允许一笔提交，并保留首写代次');

    const [burstA, burstB] = await Promise.all([
      ask(a, 'burst', 'scale', Array.from({ length: 100 }, (_, i) => 1 + i / 100)),
      ask(b, 'burst', 'intervalSec', Array.from({ length: 100 }, (_, i) => 60 + i)),
    ]);
    const revs = [...burstA.revs, ...burstB.revs].sort((x, y) => x - y);
    assert.deepEqual(revs, Array.from({ length: 200 }, (_, i) => i + 2));
    const final = await get(b);
    assert.equal(final.rev, 201);
    assert.equal(final.prefs.scale, 1.99);
    assert.equal(final.prefs.intervalSec, 159);
    assert(!fs.readdirSync(dir).some((name) => name.includes('.tmp-')));
    check('两进程各 100 笔变更，版本连续、字段都保留、文件始终可读');

    assert.equal((await ask(a, 'hold')).acquired, true);
    assert.equal(await get(b), null);
    assert.equal(await ask(b, 'request', legacy, 'POST', { enabled: true }), null);
    check('持锁进程仍活着时，有界等待并拒绝新旧路由进入');

    const exited = once(a, 'exit');
    a.kill('SIGKILL');
    await exited;
    assert.equal((await ask(b, 'request', legacy, 'POST', { enabled: true })).rev, 202);
    check('终止持锁进程后，另一个进程立即通过旧路由继续写');

    // 目录占位在 Windows 上不能用 unlink 删除，与 EPERM 诊断验收走同一条路径。
    const seed = join(dir, 'prefs.json.epoch');
    fs.mkdirSync(seed);
    const mature = await get(b);
    assert.equal(mature.rev, 202);
    assert.equal(mature.storeEpoch, emptyA.storeEpoch);
    assert.equal((await post(b, mature, { enabled: false })).rev, 203);
    assert.equal((await ask(b, 'request', legacy, 'POST', { enabled: true })).rev, 204);
    assert(fs.statSync(seed).isDirectory());
    assert(fs.existsSync(seed + '.retired'));
    fs.rmdirSync(seed);
    check('真实文件系统拒绝清理种子，已有代次的 GET 和两条 POST 都能完成');

    fs.unlinkSync(join(dir, 'prefs.json'));
    const replacement = await get(b);
    assert.notEqual(replacement.storeEpoch, emptyA.storeEpoch);
    assert(!fs.existsSync(seed + '.retired'));
    assert.equal((await post(b, { ...replacement, storeEpoch: emptyA.storeEpoch }, { enabled: false })).storeChanged, true);
    assert(!fs.existsSync(join(dir, 'prefs.json')));
    check('删库后拒绝旧代次请求，文件未被迟到请求重建');
  } finally {
    for (const proc of children) {
      if (proc.exitCode !== null || proc.signalCode !== null) continue;
      const exited = once(proc, 'exit');
      proc.kill();
      await exited;
    }
    fs.rmSync(dir, { recursive: true, force: true });
    deadline.disarm();
  }
  require('./_done.cjs')(pass, 0);
}

if (process.argv[2] === '--worker') {
  worker(process.argv[3]).catch((error) => { console.error(error); process.exitCode = 1; });
} else {
  run().catch((error) => {
    console.error(error);
    require('./_done.cjs')(0, 1);
    process.exitCode = 1;
  });
}
