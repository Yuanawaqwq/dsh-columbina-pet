// 真实 HTTP 路由。先等启动检查写完语音标记，再单独取样每次请求。
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { join } = require('node:path');
const { tmpdir } = require('node:os');
const { once } = require('node:events');
const { createServer } = require('node:http');
const { register, syncBuiltinESMExports } = require('node:module');
const { pathToFileURL } = require('node:url');
const { setTimeout: wait } = require('node:timers/promises');
const { readVoiceIndex, voiceManifest } = require('../lib/voice-pack.js');
const noop = () => {};
let pass = 0;

async function run() {
  const home = fs.mkdtempSync(join(tmpdir(), 'pet-identity-'));
  const root = join(home, 'columbina-pet');
  const voice = join(root, 'voice/official');
  const cleanup = [], server = createServer();
  const prefix = '/dsh-columbina-pet-7340';
  try {
    Object.assign(process.env, { DSH_HOME: home, DSH_PET_NO_HELPER: '1', DSH_VOICE_PACK_FILE: join(home, 'offline.tgz') });
    const manifest = voiceManifest(readVoiceIndex(join(__dirname, '../runtime/electron-helper/voice/voice-index.js')));
    for (const lang of ['zh', 'ja', 'en']) fs.mkdirSync(join(voice, lang), { recursive: true });
    for (const file of manifest.paths) fs.writeFileSync(join(voice, file), 'fixture');
    register(pathToFileURL(join(__dirname, '_host-stubs.mjs')));
    const { apply } = await import('../lib/index.js');
    let handle;
    apply({
      get: noop, on: () => noop, provide: noop, logger: { info: noop, warn: noop },
      effect(fn) { const off = fn(); if (typeof off === 'function') cleanup.push(off); },
      webServer: { register(route) { if (route.path === prefix) handle = route.handler; return noop; } },
      commands: { register: () => noop }
    });
    const deadline = Date.now() + 3000;
    while (!fs.existsSync(join(root, 'voice-pack.json'))) {
      assert(Date.now() < deadline, 'voice startup timed out');
      await wait(10);
    }
    const { activatedBuildSha256 } = JSON.parse(fs.readFileSync(join(root, 'activation.json')));
    assert.match(activatedBuildSha256, /^[0-9a-f]{64}$/);
    let calls;
    server.on('request', async (req, res) => {
      const originals = {};
      calls = {};
      try {
        for (const key of ['statSync', 'lstatSync', 'readdirSync', 'readFileSync', 'existsSync']) {
          originals[key] = fs[key];
          fs[key] = (...args) => {
            calls[key] = (calls[key] || 0) + 1;
            return originals[key](...args);
          };
        }
        syncBuiltinESMExports();
        await handle(req, res);
      } finally {
        Object.assign(fs, originals);
        syncBuiltinESMExports();
      }
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    async function call(route, method = 'GET') {
      const res = await fetch('http://127.0.0.1:' + server.address().port + prefix + '/' + route,
        { method, signal: AbortSignal.timeout(3500) });
      const obj = await res.json();
      assert.equal(res.status, 200);
      console.log(method, route, res.status, res.headers.get('cache-control'), Object.keys(obj).join(','), JSON.stringify(calls));
      return { obj, headers: res.headers, calls };
    }
    async function checkIdentity() {
      const result = await call('healthz?identity=1');
      assert.deepEqual(result.obj, { activatedBuildSha256 });
      assert.equal(result.headers.get('cache-control'), 'no-store');
      assert.deepEqual(result.calls, {});
      pass++;
    }
    await checkIdentity();
    for (const [route, method] of [['healthz'], ['healthz?identity=0'], ['healthz?extra=1'], ['healthz?identity=1', 'POST']]) {
      const { obj, calls } = await call(route, method);
      assert.equal(obj.activatedBuildSha256, activatedBuildSha256);
      assert.equal(obj.voicePack.active, true);
      assert.equal(obj.helperDisabled, true);
      assert(calls.lstatSync >= manifest.paths.length && calls.readdirSync >= 3);
      pass++;
    }
    fs.unlinkSync(join(voice, manifest.paths[0]));
    await checkIdentity();
    assert.equal((await call('healthz')).obj.voicePack.active, false);
    assert.equal((await call('voice/health')).obj.voice.ready, false);
    pass++;
  } finally {
    if (server.listening) await new Promise(resolve => server.close(resolve));
    for (const off of cleanup.reverse()) off();
    fs.rmSync(home, { recursive: true, force: true, maxRetries: 3 });
  }
}
run().then(() => require('./_done.cjs')(pass, 0), error => { console.error(error); process.exitCode = 1; });
