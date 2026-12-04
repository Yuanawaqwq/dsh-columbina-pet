const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const fs = require('node:fs');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const deadline = require('./_deadline.cjs');

async function waitFor(file, signal) {
  while (!fs.existsSync(file)) await delay(15, undefined, { signal });
}

async function expand() {
  const [extract, archive, to, dir] = process.argv.slice(3);
  assert.equal(extract, '-xzf');
  assert.equal(to, '-C');
  fs.writeFileSync(process.env.DSH_TEST_READY, '');
  if (process.env.DSH_TEST_GATE) await waitFor(process.env.DSH_TEST_GATE);
  if (process.env.DSH_TEST_TAR_FAIL) throw new Error('fixture extraction failed');

  const data = fs.readFileSync(archive);
  const zh = path.join(dir, 'official', 'zh');
  fs.mkdirSync(zh, { recursive: true });
  for (let i = 0; i < 70; i++) fs.writeFileSync(path.join(zh, i + '.ogg'), data);
}

async function run() {
  deadline.arm(20000, '并发语音包安装临时文件与清理');
  const root = fs.mkdtempSync(path.join(tmpdir(), 'dsh-voice-install-test-'));
  const temp = path.join(root, 'tmp');
  fs.mkdirSync(temp);
  const shim = path.join(root, 'shim.cjs');
  fs.writeFileSync(shim, `
    const childProcess = require('node:child_process');
    const spawn = childProcess.spawn;
    childProcess.spawn = (bin, args, opts) => {
      if (bin !== 'fixture-tar') return spawn(bin, args, opts);
      return spawn(process.execPath, [${JSON.stringify(__filename)}, '--expand', ...args], opts);
    };
    require('node:module').syncBuiltinESMExports();
  `);
  const installer = path.join(__dirname, '..', 'scripts', 'ensure-voice.mjs');
  const gate = path.join(root, 'continue-a');
  const readyWait = new AbortController();
  const children = [];
  const install = (name, hold = false, fail = false) => {
    const home = path.join(root, name);
    const input = path.join(root, name + '.archive');
    const ready = path.join(root, name + '.ready');
    const target = path.join(home, 'columbina-pet', 'voice', 'official');
    fs.writeFileSync(input, name);
    const child = spawn(process.execPath, ['--require', shim, installer], {
      env: {
        ...process.env, TMP: temp, TEMP: temp, TMPDIR: temp, DSH_HOME: home,
        DSH_VOICE_PACK_TARGET: target, DSH_VOICE_PACK_FILE: input, TAR_BIN: 'fixture-tar',
        DSH_TEST_READY: ready, DSH_TEST_GATE: hold ? gate : '', DSH_TEST_TAR_FAIL: fail ? '1' : '',
      },
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    children.push(child);
    let output = '';
    child.stdout.on('data', (chunk) => { output += chunk; });
    child.stderr.on('data', (chunk) => { output += chunk; });
    const closed = once(child, 'close').then(([code, signal]) => ({ code, signal, output }));
    return { target, ready, closed };
  };

  let pass = 0;
  try {
    const a = install('a', true);
    await Promise.race([
      waitFor(a.ready, readyWait.signal),
      a.closed.then(({ output }) => { throw new Error('installer A exited before the gate: ' + output); }),
    ]);
    const b = install('b');
    const bResult = await b.closed;
    assert.equal(bResult.code, 0, bResult.output);
    fs.writeFileSync(gate, '');
    const aResult = await a.closed;
    assert.equal(aResult.code, 0, aResult.output);
    assert.equal(fs.readFileSync(path.join(a.target, 'zh', '0.ogg'), 'utf8'), 'a');
    assert.equal(fs.readFileSync(path.join(b.target, 'zh', '0.ogg'), 'utf8'), 'b');
    console.log('PASS 两个独立语音库同时安装时，各自解包自己的字节');
    pass++;

    assert.deepEqual(fs.readdirSync(temp), []);
    console.log('PASS 两次成功安装都清理临时压缩包');
    pass++;

    const failed = await install('fail', false, true).closed;
    assert.equal(failed.code, 1, failed.output);
    assert.match(failed.output, /fixture extraction failed/);
    assert.deepEqual(fs.readdirSync(temp), []);
    console.log('PASS 解包失败时也清理临时压缩包并保留非零退出码');
    pass++;
  } finally {
    readyWait.abort();
    fs.writeFileSync(gate, '');
    for (const child of children) {
      if (child.exitCode !== null || child.signalCode !== null) continue;
      const closed = once(child, 'close');
      const settled = await Promise.race([closed.then(() => true), delay(1000, false, { ref: false })]);
      if (!settled) {
        child.kill();
        await closed;
      }
    }
    fs.rmSync(root, { recursive: true, force: true });
    deadline.disarm();
  }

  require('./_done.cjs')(pass, 0);
}

if (process.argv[2] === '--expand') {
  expand().catch((error) => { console.error(error); process.exitCode = 1; });
} else {
  run().catch((error) => {
    console.error(error);
    require('./_done.cjs')(0, 1);
    process.exitCode = 1;
  });
}
