// 桌面气泡收尾：旧尾巴不能收新气泡；留尾要接管本句自己的隐藏定时器
const fs = require('fs');
const path = require('path');
const deadline = require('./_deadline.cjs');
deadline.arm(20000, 'bubble-lifecycle 用例（有 Promise 没结算）');

const root = path.join(__dirname, '..');
const src = fs.readFileSync(path.join(root, 'runtime/electron-helper/voice/voice.js'), 'utf8').replace(/\r\n/g, '\n');
const start = src.indexOf('  /**\n   * 播完了把「我这口气泡」收掉。');
const end = src.indexOf('  // ---------- 设置：来自 DSH 设置页');
const results = [];
function check(name, cond, extra) {
	results.push({ name, ok: !!cond });
	console.log((cond ? 'PASS ' : 'FAIL ') + name + (extra ? ' — ' + extra : ''));
}
check('能切出气泡收尾实现', start > 0 && end > start);

const timers = [];
let nextId = 0;
const fakeSetTimeout = (fn, ms) => {
	const id = ++nextId;
	timers.push({ id, fn, ms, cleared: false });
	return id;
};
const fakeWindow = {
	clearTimeout: (id) => {
		const t = timers.find((x) => x.id === id);
		if (t) t.cleared = true;
	},
};
const sprite = {
	whisperOn: true,
	whisperView: { v: 1 },
	whisperTimer: null,
	renders: 0,
	renderBubble() { this.renders += 1; },
};
const getSprite = () => sprite;

const api = new Function('getSprite', 'window', 'setTimeout',
	'var ownBubbleText = ""; var ownBubbleTake = 0; var ownBubbleView = null;\n' +
	src.slice(start, end) +
	'\nreturn {\n' +
	'  claim: function (take, text, view) { ownBubbleTake = take; ownBubbleText = text; ownBubbleView = view; },\n' +
	'  end: endOwnBubble, tail: holdBubbleTail,\n' +
	'};\n'
)(getSprite, fakeWindow, fakeSetTimeout);

// 1. 旧原声留尾期间，宿主弹了新气泡：认 view，不许收
sprite.whisperView = { v: 1 };
api.claim(1, '旧原声', sprite.whisperView);
sprite.whisperView = { v: 2 }; // 宿主 showWhisper 新建了 view
check('旧尾巴不收新到的宿主气泡', api.end(1) === false && sprite.whisperOn === true);

// 2. 留尾接管本句隐藏定时器：清掉旧 3000ms，重排 900ms
api.claim(2, '这句', sprite.whisperView);
sprite.whisperOn = true;
sprite.whisperTimer = fakeSetTimeout(() => {}, 3000);
const oldId = sprite.whisperTimer;
const before = timers.length;
check('留尾排得进', api.tail(2) === true);
check('留尾清掉旧的隐藏定时器', timers.find((t) => t.id === oldId).cleared === true && sprite.whisperTimer === null);
const tail = timers[timers.length - 1];
check('留尾按 900ms 从结束时刻重排', timers.length === before + 1 && tail.ms === 900, `ms=${tail && tail.ms}`);
check('留尾不立即收气泡', sprite.whisperOn === true);
tail.fn();
check('留尾到点收起自己的气泡', sprite.whisperOn === false);
check('收起时走 renderBubble', sprite.renders === 1, `renders=${sprite.renders}`);

// 3. 留尾已排定、到点前宿主换了新 view：到点也不收
sprite.whisperOn = true;
sprite.whisperView = { v: 3 };
api.claim(3, '再说一句', sprite.whisperView);
api.tail(3);
const lateTail = timers[timers.length - 1];
sprite.whisperView = { v: 4 };
lateTail.fn();
check('到点前换了 view 就不收别人的气泡', sprite.whisperOn === true && sprite.renders === 1);

deadline.disarm();
const bad = results.filter((r) => !r.ok);
require('./_done.cjs')(results.length - bad.length, bad.length);
