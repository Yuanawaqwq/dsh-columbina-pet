// 直接经过 apply 注册的路由，核对模型结果落到 /state 时的来源，覆盖网页和桌面共享的生产端。
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { join } = require('node:path');
const { tmpdir } = require('node:os');
const { pathToFileURL } = require('node:url');
const { createServer } = require('node:http');
const { once } = require('node:events');
const { register } = require('node:module');
const { readVoiceIndex, voiceManifest } = require('../lib/voice-pack.js');
const done = require('./_done.cjs');
const noop = () => {};
let pass = 0;

async function run() {
  const home = fs.mkdtempSync(join(tmpdir(), 'pet-publish-'));
  Object.assign(process.env, {
    DSH_HOME: home, DSH_PET_NO_HELPER: '1', DSH_VOICE_PACK_FILE: join(home, 'offline-only.tar.gz')
  });
  const root = join(home, 'columbina-pet');
  const cleanup = [];
  const server = createServer();
  let reply;
  try {
    const manifest = voiceManifest(readVoiceIndex(join(__dirname, '../runtime/electron-helper/voice/voice-index.js')));
    for (const dir of ['zh', 'ja', 'en']) fs.mkdirSync(join(root, 'voice/official', dir), { recursive: true });
    for (const file of manifest.paths) fs.writeFileSync(join(root, 'voice/official', file), 'fixture');
    const configure = image => fs.writeFileSync(join(root, 'main-config.jsonc'), JSON.stringify({
      pets: [{ id: 'main', name: 'QA', display: 'both', balanceEnabled: false, whisperEnabled: false }],
      whisperImageEnabled: image, chatImageEnabled: image, memes: { '出发': '出发' }
    }));
    configure(false);
    register(pathToFileURL(join(__dirname, '_host-stubs.mjs')));
    const { apply } = await import('../lib/index.js');
    const routes = new Map();
    apply({
      get: noop, on: () => noop, provide: noop, logger: { info: noop, warn: noop },
      effect(fn) { const off = fn(); if (typeof off === 'function') cleanup.push(off); },
      webServer: { register(route) { routes.set(route.path, route.handler); return noop; } },
      commands: { register: () => noop },
      agentDefaultModel: { currentSelection: () => ({ provider: 'fixture', model: 'mock' }) },
      llm: { async *stream() {
        yield { type: 'text-delta', text: reply };
        yield { type: 'finish', reason: { kind: 'stop' } };
      } }
    });
    const path = '/dsh-columbina-pet-7340';
    server.on('request', routes.get(path));
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    async function call(route, body) {
      const result = await fetch('http://127.0.0.1:' + server.address().port + path + '/' + route, {
        method: body ? 'POST' : 'GET', body: body && JSON.stringify(body), signal: AbortSignal.timeout(3500)
      });
      const json = await result.json();
      assert.equal(result.status, 200, JSON.stringify(json));
      return json;
    }
    let previous = 0;
    for (const image of [false, true]) {
      configure(image);
      for (const route of ['whisper', 'chat']) {
        const ai = route === 'whisper';
        reply = '谢谢你。' + (image && !ai ? '\n[图:出发]' : '');
        const sent = await call(route + '?pet=main&surface=desktop', { text: '你好' });
        assert.equal(sent.ok, true, JSON.stringify(sent));
        const say = (await call('state')).pets.main.say;
        assert.ok(say.counter > previous);
        previous = say.counter;
        assert.equal(say.data.text, '谢谢你。');
        assert.equal(say.data.source, ai ? 'ai-whisper' : undefined);
        assert.equal(Boolean(say.data.image), image);
        assert.equal(say.data.image, sent.image);
        pass++;
      }
    }
    const full = await call('state?compact=1');
    const same = 'state?since=' + full.counter + '&timeout=5';
    assert.deepEqual(await call(same), full, 'old clients keep full timeout responses');
    assert.deepEqual(await call(same + '&compact=1'), { counter: full.counter });
    assert.deepEqual(await call('state?since=0&timeout=5000&compact=1'), full);
    pass++;
    const wake = call('state?since=' + full.counter + '&timeout=5000&compact=1');
    await call('whisper?pet=main&surface=desktop', {});
    const changed = await wake;
    assert(changed.counter > full.counter);
    assert.equal(changed.pets.main.say.data.source, 'ai-whisper');
    assert.deepEqual(changed, await call('state'));
    pass++;
  } finally {
    for (const off of cleanup.reverse()) off();
    if (server.listening) await new Promise(resolve => server.close(resolve));
    fs.rmSync(home, { recursive: true, force: true, maxRetries: 3 });
  }
}
run().then(() => done(pass, 0), error => { console.error(error); process.exitCode = 1; });
