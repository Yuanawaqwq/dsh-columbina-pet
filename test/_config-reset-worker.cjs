// 独立宿主进程。真实内核锁 / 真实 HTTP 路由；只在指定的原子改名前等待父进程放行。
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
  // 等到内核明确报告冲突才通知另一进程放行，不能靠延迟假设双方已经争锁。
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
  process.on('disconnect', () => {
    gate?.resolve();
    server.close();
    for (const off of cleanup.reverse()) off();
    net.createServer = makeLock;
    fs.rename = rename;
    PollStateStore.prototype.writeSection = writeSection;
    syncBuiltinESMExports();
  });
  process.on('message', async ({ route, method = 'POST', body, hold, release }) => {
    if (release) return gate.resolve();
    gate = hold ? Promise.withResolvers() : null;
    events = [];
    const result = await fetch(url + route, { method, body, signal: AbortSignal.timeout(15000) });
    const { main, side, pets, reason, ok } = await result.json();
    process.send({
      phase: 'done', status: result.status, events, reason, ok, locked: pets?.side?.lock?.data?.locked,
      main: main?.pets[0].id, display: main?.pets[0].display, side: side?.pets[0].display
    });
  });
  process.send({ phase: 'ready' });
}

run().catch(error => {
  console.error(error);
  process.exit(1);
});
