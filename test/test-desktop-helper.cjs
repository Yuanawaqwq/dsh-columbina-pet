// 真实子进程和回环 HTTP。小助手只接收控制消息，不需要安装 Electron。
const assert = require('node:assert/strict');
const { EventEmitter, once } = require('node:events');
const { createServer } = require('node:http');
const { tmpdir } = require('node:os');
const path = require('node:path');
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

  // A3：退出中复用同一停止任务，start 不复活。
  {
    const helper = make('normal');
    try {
      const child = await start(helper);
      assert.equal(helper.hasLiveChild(), true, '真实子进程存活时 hasLiveChild 为真');
      const p1 = helper.stopAndWait('first');
      const p2 = helper.stopAndWait('second');
      assert.equal(p1, p2, '退出中的实例复用同一停止任务');
      assert.equal(helper.start(), child, '退出中 start 只返回当前 child，不再拉起新进程');
      await p1;
      assert.equal(helper.child, undefined, '等到 exit 才放开 child');
      assert.equal(helper.hasLiveChild(), false, '退出后 hasLiveChild 为假');
      assert.equal(helper.start(), undefined, 'stopping 之后 start 不复活');
      assert.equal(helper.restartTimer, undefined, '主动停止不安排自动重启');
      pass++;
    } finally {
      helper.child?.kill();
    }
  }

  // A3：quit 同步抛错、回调报错都按当前 child 身份兜底 kill（卡死助手被强制结束，不必等满超时）。
  for (const fault of ['throw', 'callback']) {
    const helper = make('stuck');
    try {
      const child = await start(helper);
      child.send = fault === 'throw'
        ? () => { throw new Error('send boom'); }
        : (msg, cb) => { cb(new Error('cb boom')); return false; };
      const t0 = Date.now();
      await helper.stopAndWait('fault-' + fault, 2500);
      assert.equal(helper.child, undefined, `${fault} 兜底 kill 后确认退出`);
      assert.equal(helper.hasLiveChild(), false);
      assert.ok(Date.now() - t0 < 2000, '兜底 kill 不必等满超时');
      assert.equal(helper.restartTimer, undefined);
      pass++;
    } finally {
      helper.child?.kill();
    }
  }

  // A3：无 pid 的 spawn error 不会让 stopAndWait 永久卡住，错误后照常清 child 并安排退避重启。
  {
    const warningsBefore = warnings.length;
    const helper = new HelperProcess({
      command: path.join(tmpdir(), `dsh-pet-no-such-${process.pid}-${Date.now()}.exe`),
      args: [], cwd: tmpdir(),
    }, { warn: s => warnings.push(s), error: s => warnings.push(s), debug: () => {} });
    const child = helper.start();
    assert.equal(child.pid, undefined, '不存在的可执行文件不会拿到 pid');
    const [err] = await once(child, 'error');
    assert.equal(err.code, 'ENOENT');
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(helper.child, undefined, 'spawn error 同步清掉 child');
    assert.equal(helper.hasLiveChild(), false);
    assert.ok(helper.restartTimer, '异常退出后照常安排退避重启');
    assert.ok(warnings.slice(warningsBefore).some(w => w.includes('failed to start')), '错误被记录');
    const t0 = Date.now();
    await helper.stopAndWait('after-spawn-error', 3000);
    assert.ok(Date.now() - t0 < 1000, '无 pid error 后停止不永久卡住');
    assert.equal(helper.restartTimer, undefined, '停止时取消旧 restartTimer');
    assert.equal(helper.start(), undefined, '停止后不再复活');
    pass++;
  }

  const fakeChild = pid => {
    const child = new EventEmitter();
    child.pid = pid;
    child.exitCode = null;
    child.signalCode = null;
    child.connected = false;
    child.killed = false;
    child.signals = [];
    child.stdin = null;
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.kill = sig => { child.signals.push(sig || 'SIGTERM'); child.killed = true; return true; };
    return child;
  };
  const waitFor = async (check, label) => {
    const until = Date.now() + 2000;
    while (!check()) {
      if (Date.now() > until) throw new Error('等待超时：' + label);
      await new Promise(resolve => setTimeout(resolve, 5));
    }
  };

  // A3：强杀也不退出：宽限到期仍不放行新实例；只 close 不算退出；迟到 exit 才释放 retiring。
  {
    let exits = 0;
    const helper = new HelperProcess({ onExit: () => { exits++; } }, { warn: s => warnings.push(s), error: () => {}, debug: () => {} });
    const fake = fakeChild(424242);
    helper.adoptChild(fake, 'fake');
    let resolved = false;
    const p = helper.stopAndWait('fake-stuck', 20).then(() => { resolved = true; });
    await waitFor(() => fake.signals.includes('SIGKILL'), 'SIGKILL 升级');
    assert.deepEqual(fake.signals, ['SIGTERM', 'SIGKILL'], '非 IPC 先 TERM，超时升级 KILL');
    fake.emit('close', null, 'SIGKILL');
    await new Promise(resolve => setTimeout(resolve, 30));
    assert.equal(resolved, false, '只 close / 已发 SIGKILL 不得提前放行');
    await p;
    assert.equal(resolved, true, '宽限结束后本次等待可以返回，不无限挂住保存');
    assert.equal(helper.retiring, true, '仍存活的旧 child 必须留在 retiring');
    assert.equal(helper.retiringChild, fake);
    assert.equal(helper.hasLiveChild(), true, '实际仍存活时 hasLiveChild 为真');
    assert.equal(helper.child, fake, 'retiring 期间保留当前 child 以阻止新建');
    assert.equal(helper.start(), fake, 'retiring 期间 start 不拉起新进程');
    assert.equal(helper.restartTimer, undefined, '主动停止不安排自动重启');
    assert.ok(warnings.some(s => s.includes('保持 retiring')), '记录一次仍在 retiring 的警告');
    // 迟到 exit：释放 retiring、清 child、只通知一次 onExit。
    fake.signalCode = 'SIGKILL';
    fake.emit('exit', null, 'SIGKILL');
    assert.equal(helper.retiring, false, 'exit 按身份释放 retiring');
    assert.equal(helper.child, undefined);
    assert.equal(helper.hasLiveChild(), false);
    assert.equal(exits, 1, '当前 child 的 exit 只触发一次 onExit');
    assert.equal(helper.restartTimer, undefined, '退出后不因延迟回调安排重启');
    fake.emit('exit', null, 'SIGKILL');
    fake.emit('close', null, 'SIGKILL');
    assert.equal(exits, 1, '旧 exit/close 重入不重复通知');
    assert.equal(helper.start(), undefined, 'stopping 后 start 不复活');
    pass++;
  }

  // A3：exit 在宽限内到达 → 提前放行并释放 retiring。
  {
    const helper = new HelperProcess({}, { warn: s => warnings.push(s), error: () => {}, debug: () => {} });
    const fake = fakeChild(424243);
    helper.adoptChild(fake, 'fake');
    const t0 = Date.now();
    const p = helper.stopAndWait('fake-early-exit', 20);
    await waitFor(() => fake.signals.includes('SIGKILL'), 'SIGKILL');
    assert.equal(helper.retiring, true);
    fake.signalCode = 'SIGKILL';
    fake.emit('exit', null, 'SIGKILL');
    await p;
    assert.ok(Date.now() - t0 < 800, '宽限内 exit 立即放行，不等满宽限');
    assert.equal(helper.retiring, false);
    assert.equal(helper.retiringChild, undefined);
    assert.equal(helper.child, undefined);
    assert.equal(helper.hasLiveChild(), false);
    assert.equal(helper.restartTimer, undefined, '主动停止不安排重启');
    pass++;
  }

  // A3：exit 恰在宽限到点的同一刻到达 → 最终不残留 retiring。
  {
    const helper = new HelperProcess({}, { warn: s => warnings.push(s), error: () => {}, debug: () => {} });
    const fake = fakeChild(424244);
    helper.adoptChild(fake, 'fake');
    setTimeout(() => {
      fake.signalCode = 'SIGTERM';
      fake.emit('exit', null, 'SIGTERM');
    }, 1020);
    await helper.stopAndWait('fake-boundary', 20);
    await new Promise(resolve => setTimeout(resolve, 40));
    assert.equal(helper.retiring, false, '宽限边界 exit 后必须释放 retiring');
    assert.equal(helper.hasLiveChild(), false);
    assert.equal(helper.child, undefined);
    assert.equal(helper.restartTimer, undefined);
    pass++;
  }
  return pass;
}
