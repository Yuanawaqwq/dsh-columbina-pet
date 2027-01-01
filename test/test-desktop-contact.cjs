'use strict';
// 双窗口都按旧快照算出碰撞时，主进程只能采纳一组冲量。用真 preload 和两个独立 rAF 时钟。
const deadline = require('./_deadline.cjs');
const { loadHelper, loadPreload } = require('./_fixtures/electron-helper-harness.cjs');
const { loadSpriteEnv } = require('./_fixtures/desktop-sprite-harness.cjs');
deadline.arm(25000, 'desktop-contact');
let pass = 0, fail = 0;
function check(name, value) {
  if (value) pass++; else fail++;
  console.log((value ? 'PASS ' : 'FAIL ') + name);
}
const pets = ['A', 'B', 'C'].map((id, index) => ({ id, index, size: 200 }));
const hits = win => win.receive('pet:hit');
const place = (h, w, x, size = 200) => h.setBounds(w, { boxX: x, boxY: 250, size, bottomPad: 10 });
const offer = (h, w, targetId, vx = 88, token = 7) => h.emit('pet:collide-result', w, {
  targetId, vx, vy: 9, rebound: { vx: -vx, vy: -9, token },
});

async function pairs(h) {
  const { A, B, C } = h.pets();
  place(h, A, 200); place(h, B, 270); place(h, C, 170, 240);
  offer(h, A, 'B', 80, NaN);
  offer(h, A, 'B', Infinity);
  check('非法提案不锁定也不投递', hits(A).length + hits(B).length === 0);
  offer(h, A, 'B'); offer(h, B, 'A', 99); offer(h, A, 'B', 100);
  check('相向、同向重复只采纳第一组两端速度', hits(A).length === 1 && hits(B).length === 1 &&
    hits(A)[0].vx === -88 && hits(A)[0].token === 7 && hits(B)[0].vx === 88);
  h.reportFlight(A, { x: 202, y: 250, vx: 0, vy: 0, size: 200, bottomPad: 10 });
  h.clock.push(5000); offer(h, B, 'A');
  check('持续贴合并归零，时间流逝不解除接触', hits(A).length === 1 && hits(B).length === 1);
  offer(h, A, 'C');
  check('同帧不同大小的第三只仍能碰撞', hits(C).length === 1 && hits(A).length === 2);
  place(h, B, 800); offer(h, B, 'A');
  check('分离后迟到的旧碰撞不能命中', hits(A).length === 2 && hits(B).length === 1);
  place(h, B, 270); offer(h, B, 'A');
  check('再次接触立即生效，不受全局时间锁限制', hits(A).length === 3 && hits(B).length === 2);
  offer(h, C, 'A');
  check('AB 分开未误解除 AC', hits(C).length === 1);
  h.reportFlight(B, { x: 270, y: 650, vx: 5, vy: 7, size: 200, bottomPad: 10 });
  place(h, B, 270); offer(h, A, 'B');
  check('纵向分离只经 report-flight 也解除接触', hits(B).length === 3);
  B.close(); h.probe.data.createPetWindows();
  const now = h.pets();
  place(h, now.A, 200); place(h, now.B, 270);
  offer(h, A, 'B');
  check('同 ID 替换丢弃旧 sender', hits(now.B).length === 0);
  offer(h, now.A, 'B'); A.close(); offer(h, now.B, 'A');
  check('新窗口独立结算，旧窗关闭不重置新接触', hits(now.A).length === 1 && hits(now.B).length === 1);
}

async function proposals(h) {
  const { A, B, C } = h.pets();
  const page = loadPreload({ onSend: (channel, ...args) => h.emit(channel, A, ...args) });
  let cursor = 0;
  const pump = () => {
    while (cursor < A.sent.length) {
      const m = A.sent[cursor++];
      page.dispatch(m.channel, m.payload);
    }
  };
  const send = id => page.bridge.reportCollide(id, 220, 0, { vx: -220, vy: 0, token: 1 });
  const count = () => page.sent('pet:collide-result').length;
  place(h, A, 100); place(h, B, 150); place(h, C, 80);
  page.failNextSend('pet:collide-result');
  let threw = false;
  try { send('B'); } catch { threw = true; }
  send('B');
  check('发送失败不占位', threw && count() === 1 && hits(B).length === 1);
  const skipped = send('B');
  for (let i = 0; i < 20; i++) send('B');
  check('在途同伴只发一次，允许继续检查其他目标', skipped === false && count() === 1);
  send('C'); pump();
  check('第三只独立上报', count() === 2 && hits(C).length === 1);
  send('B');
  check('确认后仍贴合，继续抑制', count() === 2);
  place(h, B, 740); pump();
  send('B'); pump();
  check('分离时拒绝过期提案', count() === 3 && hits(B).length === 1);
  place(h, B, 150); send('B'); pump();
  check('被拒后可以重新发起', count() === 4 && hits(B).length === 2);
  C.close(); pump();
  check('关窗释放对应槽位', A.receive('pet:contact-end').includes('C'));
}

async function flight(h) {
  const { A, B } = h.pets();
  function make(win, id) {
    const page = loadPreload({ onSend: (channel, ...args) => h.emit(channel, win, ...args) });
    const env = loadSpriteEnv({ bridge: page.bridge });
    const actor = env.createSprite({ id, size: 200 });
    actor.physics = { ...actor.physics, petCollision: true };
    let cursor = 0;
    const pump = () => {
      while (cursor < win.sent.length) {
        const msg = win.sent[cursor++];
        page.dispatch(msg.channel, msg.payload);
      }
    };
    return { env, actor, page, pump };
  }
  const left = make(A, 'A'), right = make(B, 'B');
  const x = left.actor, y = right.actor;
  const tick = () => { left.env.stepFrame(6); right.env.stepFrame(6); };
  x.sendBounds(350, 250); y.sendBounds(426, 250);
  x.startThrow(350, 250, 575, -90); y.startThrow(426, 250, -575, -90);
  left.pump(); right.pump();
  // 两个窗口都先收到对方飞向自己的快照，再延迟一帧投递命中。
  tick(); left.pump(); right.pump();
  tick(); tick(); left.pump(); right.pump();
  check('同时飞行只收到一对冲量', hits(A).length === 1 && hits(B).length === 1);
  check('两只确实朝相反方向弹开', x.throwState?.vx < 0 && y.throwState?.vx > 0);
  const before = x.throwState;
  const oldToken = x.throwToken;
  x.stopThrow(); x.startThrow(150, 300, 31, -100); left.env.stepFrame(6);
  left.page.dispatch('pet:hit', { vx: 500, vy: 200, token: oldToken });
  check('上次飞行的迟到回弹不能抢走新飞行', before && x.throwState?.vx === 31);
  x.stopThrow();
  x.startThrow(100, 950, 10, 0);
  for (let i = 0; i < 600 && x.throwRef !== null; i++) left.env.stepFrame(16);
  check('自然落地完成', !x.throwState && x.throwRef === null);
  left.page.dispatch('pet:hit', { vx: 200, vy: -100, token: x.throwToken });
  check('飞行方自然落地后过期的确认不重新抛出', !x.throwState && x.throwRef === null);
  y.stopThrow(); y.dragState.active = true;
  right.page.dispatch('pet:hit', { vx: 100, vy: -100 });
  check('按住期间迟到的命中不抢走宠物', !y.throwState && y.throwRef === null);
  check('没有帧回调异常', !left.env.clock.errors.length && !right.env.clock.errors.length);
  x.dispose(); y.dispose();
}

(async () => {
  for (const fn of [pairs, proposals, flight]) {
    const h = await loadHelper({ pets });
    try { await fn(h); } finally { h.cleanup(); }
  }
  deadline.disarm();
  require('./_done.cjs')(pass, fail);
})();
