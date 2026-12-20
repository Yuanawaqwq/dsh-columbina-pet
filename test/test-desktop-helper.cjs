// 真实子进程和回环 HTTP。小助手只接收控制消息，不需要安装 Electron。
const assert = require('node:assert/strict');
const { once } = require('node:events');
const { createServer } = require('node:http');
const { tmpdir } = require('node:os');
const { HelperProcess } = require('../lib/host/desktop.js');
const deadline = require('./_deadline.cjs');
delete process.env.DSH_PET_DIAG_LOG;

if (process.argv[2] === 'helper') {
  process.on('disconnect', () => process.exit(0));
  process.on('message', msg => {
    if (msg.type === 'quit') {
      if (process.argv[3] !== 'stuck') process.exit(0);
    } else process.send(msg);
  });
  process.send('ready');
} else {
  deadline.arm(20000, '桌面退出与应答失败通知');
  run().then(pass => {
    deadline.disarm();
    require('./_done.cjs')(pass, 0);
  }).catch(error => {
    deadline.disarm();
    console.error(error);
    process.exitCode = 1;
  });
}

async function run() {
  let pass = 0;
  const warnings = [];
  const make = mode => new HelperProcess({
    command: process.execPath, args: [__filename, 'helper', mode], cwd: tmpdir(),
    bridgeHandler: async req => ({ id: req.id, status: 200, body: 'private-response' }),
  }, { warn: s => warnings.push(s) });
  const start = async helper => {
    const child = helper.start();
    const [ready] = await once(child, 'message');
    assert.equal(ready, 'ready');
    return child;
  };

  for (const mode of ['normal', 'stuck']) {
    const helper = make(mode);
    try {
      const child = await start(helper);
      await helper.stopAndWait('test', mode === 'stuck' ? 100 : 3000);
      assert.equal(helper.child, undefined, '等到 exit 才能启动下一只助手');
      assert.equal(helper.restartTimer, undefined);
      if (mode === 'normal') assert.equal(child.exitCode, 0, '先通知助手自行清理退出');
      else assert.equal(child.signalCode, 'SIGKILL', '卡住时仍有强制退出兜底');
      pass++;
    } finally {
      helper.child?.kill();
    }
  }

  const received = [];
  const server = createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    received.push(JSON.parse(raw).id);
    if (req.url.startsWith('/drop')) return req.socket.destroy();
    res.writeHead(req.url.startsWith('/ok') ? 200 : 503);
    res.end('private-callback');
  });
  const helper = make('normal');
  try {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const child = await start(helper);
    const send = (id, path) => helper.handleBridgeLine('dsh-columbina-pet-bridge:' + JSON.stringify({
      id, cb: 'http://127.0.0.1:' + server.address().port + path + '?token=private-query',
      method: 'POST', body: 'private-body',
    }));
    const failed = once(child, 'message');
    await send(1, '/error');
    assert.deepEqual((await failed)[0], { type: 'bridge-failed', id: 1 });
    assert.ok(warnings.some(w => w.includes('503')));
    assert.doesNotMatch(warnings.join(' '), /private-|127\.0\.0\.1/);
    await send(2, '/ok');
    assert.deepEqual(received, [1, 2], '失败不重发，下一条仍能成功');
    pass++;

    const dropped = once(child, 'message');
    await send(3, '/drop');
    assert.deepEqual((await dropped)[0], { type: 'bridge-failed', id: 3 });
    assert.ok(warnings.some(w => w.includes('transport')));
    assert.doesNotMatch(warnings.join(' '), /private-|127\.0\.0\.1/);
    assert.deepEqual(received, [1, 2, 3]);
    pass++;

    let release;
    helper.options.bridgeHandler = () => new Promise(resolve => { release = resolve; });
    const pending = send(4, '/old');
    const exited = once(child, 'exit');
    helper.stop();
    await exited;
    assert.equal(child.exitCode, 0);
    release({ id: 4, status: 200 });
    await pending;
    assert.deepEqual(received, [1, 2, 3], '旧助手退出后不投递迟到的应答');
    pass++;
  } finally {
    helper.child?.kill();
    await new Promise(resolve => server.close(resolve));
  }
  return pass;
}
