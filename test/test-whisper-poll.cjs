// 真实调度器 + 虚拟时间，不访问模型和用户配置。
const assert = require('node:assert/strict');
const { mock } = require('node:test');
const { startWhisperPoll } = require('../lib/host/whisper-poll.js');
const done = require('./_done.cjs');

const clock = mock.timers;
clock.enable({ apis: ['Date', 'setTimeout'], now: 1_800_000_000_000 });
const calls = [];
const pet = { id: 'main', whisperEnabled: false };
let busy = false;
const config = { main: { pets: [pet], eventsRefreshSec: { whisper: 125 } } };
const start = ctx => startWhisperPoll(ctx, () => config, { locked: () => busy },
  async id => { calls.push(id); }, { visible: () => true, dispose() {} });
const dsh = new Proxy({}, {
  get(target, key) {
    if (key === 'standaloneAi') throw Error('cannot get property "standaloneAi" without inject');
    return target[key];
  },
});
let pass = 0;
async function run() {
  const tick = async ms => { clock.tick(ms); await new Promise(resolve => setImmediate(resolve)); };
  const stop = start(dsh);
  assert.equal(calls.length, 0);
  pet.whisperEnabled = true;
  await tick(300000);
  assert.equal(calls.length, 0);
  await tick(125000);
  assert.deepEqual(calls, ['main'], '关闭时仍须重读配置，开启后能自动生成');
  await tick(124999);
  assert.equal(calls.length, 1);
  await tick(1);
  assert.equal(calls.length, 2, '下一周期继续运行');
  pass++;

  busy = true;
  await tick(125000);
  assert.equal(calls.length, 2);
  busy = false;
  await tick(125000);
  assert.equal(calls.length, 3);
  pet.whisperEnabled = false;
  await tick(125000);
  assert.equal(calls.length, 3);
  stop();
  pet.whisperEnabled = true;
  const again = start(dsh);
  for (let i = 0; i < 4; i++) await tick(125000);
  assert.equal(calls.length, 7, '重新启用只保留一个定时器');
  again();
  await tick(600000);
  assert.equal(calls.length, 7);
  pass++;

  calls.length = 0;
  let ready = false, allowed = false, interrupted = false;
  const dispose = start({ standaloneAi: {
    isReady() {
      if (interrupted) throw Error('temporary policy error');
      return ready;
    },
    canWhisper: () => allowed,
    whisperIntervalSec: () => 90,
  } });
  assert.equal(calls.length, 0);
  ready = true;
  await tick(300000);
  assert.equal(calls.length, 0);
  allowed = true;
  interrupted = true;
  await tick(300000);
  assert.equal(calls.length, 0, '策略读取失败时不能绕过授权');
  interrupted = false;
  await tick(300000);
  assert.equal(calls.length, 0);
  await tick(90000);
  assert.equal(calls.length, 1, '暂时失败后继续检查');
  await tick(90000);
  assert.equal(calls.length, 2);
  dispose();
  pass++;

  calls.length = 0;
  config.other = { pets: [{ id: 'two', whisperEnabled: true }], eventsRefreshSec: { whisper: 250 } };
  const stopBoth = start(dsh);
  await tick(125000);
  assert.deepEqual(calls, ['main']);
  await tick(125000);
  assert.deepEqual(calls, ['main', 'main', 'two']);
  stopBoth();
  pass++;
}
run().then(() => done(pass, 0)).catch(e => {
  console.error(e);
  process.exitCode = 1;
}).finally(() => clock.reset());
