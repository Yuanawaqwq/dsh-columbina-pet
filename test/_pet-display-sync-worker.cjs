// B2 独立宿主进程：真实 apply / 路由 / 配置锁 / 临时文件 / 回环 HTTP。
// 只在改名与状态段写入处记账，不替换任何业务实现；可选 gate 把改名卡住以制造跨进程抢锁。
const fs = require('node:fs/promises');
const net = require('node:net');
const { createServer } = require('node:http');
const { once } = require('node:events');
const { join, basename } = require('node:path');
const { pathToFileURL } = require('node:url');
const { register, syncBuiltinESMExports } = require('node:module');
const { PollStateStore } = require('../lib/host/state.js');
const noop = () => {};

async function run() {
  const cleanup = [];
  const routes = new Map();
  register(pathToFileURL(join(__dirname, '_host-stubs.mjs')));
  const { apply } = await import('../lib/index.js');
  apply({
    get: noop, on: () => noop, provide: noop, logger: { info: noop, warn: noop },
    effect(fn) { const off = fn(); if (typeof off === 'function') cleanup.push(off); },
    webServer: { register(route) { routes.set(route.path, route.handler); return noop; } },
    commands: { register: () => noop },
    agentDefaultModel: { currentSelection: () => ({ provider: 'fixture', model: 'mock' }) }
  });
  const path = '/dsh-columbina-pet-7340';
  const server = createServer(routes.get(path));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const url = 'http://127.0.0.1:' + server.address().port + path + '/';

  let gate;
  let events = [];
  const { rename } = fs;
  const { createServer: makeLock } = net;
  const { writeSection } = PollStateStore.prototype;
  net.createServer = (...args) => {
    const lock = makeLock(...args);
    lock.once('error', e => {
      if (e.code === 'EADDRINUSE') {
        events.push('busy');
        process.send({ phase: 'busy' });
      }
    });
    lock.once('listening', () => events.push('locked'));
    return lock;
  };
  fs.rename = async (from, to) => {
    if (gate) {
      process.send({ phase: 'held', file: basename(to) });
      await gate.promise;
    }
    await rename(from, to);
    events.push('rename:' + basename(to));
  };
  PollStateStore.prototype.writeSection = function (name, data) {
    if (name === 'config') events.push('sync');
    return writeSection.call(this, name, data);
  };
  syncBuiltinESMExports();
  function restore() {
    net.createServer = makeLock;
    fs.rename = rename;
    PollStateStore.prototype.writeSection = writeSection;
    syncBuiltinESMExports();
  }
  process.on('disconnect', () => {
    gate?.resolve();
    server.close();
    for (const off of cleanup.reverse()) off();
    restore();
    process.exit(0);
  });
  process.on('message', async ({ route, method = 'GET', body, hold, release }) => {
    if (release) return gate?.resolve();
    gate = hold ? Promise.withResolvers() : null;
    events = [];
    try {
      const res = await fetch(url + route, {
        method,
        body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
        signal: AbortSignal.timeout(15000)
      });
      const text = await res.text();
      let json;
      try { json = JSON.parse(text); } catch { json = text; }
      const locks = json && json.pets ? {
        main: json.pets.main?.lock?.data?.locked,
        side: json.pets.side?.lock?.data?.locked
      } : undefined;
      process.send({
        phase: 'done', status: res.status, events, body: json, locks,
        mainDisplay: json?.main?.pets?.[0]?.display, sideDisplay: json?.side?.pets?.[0]?.display,
        ok: json?.ok, reason: json?.reason
      });
    } catch (error) {
      process.send({ phase: 'error', message: error instanceof Error ? error.message : String(error), events });
    }
  });
  process.send({ phase: 'ready' });
}

run().catch(error => {
  console.error(error);
  process.exit(1);
});
