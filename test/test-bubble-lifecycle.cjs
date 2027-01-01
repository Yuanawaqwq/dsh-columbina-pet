// 桌面气泡收尾：旧尾巴不能收新气泡；留尾要接管本句自己的隐藏定时器
const fs = require('fs');
const path = require('path');
const deadline = require('./_deadline.cjs');
deadline.arm(20000, 'bubble-lifecycle 用例（有 Promise 没结算）');

const root = path.join(__dirname, '..');
const src = fs.readFileSync(path.join(root, 'runtime/electron-helper/voice/voice.js'), 'utf8').replace(/\r\n/g, '\n');
// 用实际函数边界定位，设置说明改写或翻译后仍能测试同一段收尾逻辑。
const start = src.indexOf('  function endOwnBubble(');
const retract = src.indexOf('  function retractBubble(', start);
const end = src.indexOf('\n  }', retract) + 4;
const results = [];
function check(name, cond, extra) {
	results.push({ name, ok: !!cond });
	console.log((cond ? 'PASS ' : 'FAIL ') + name + (extra ? ' — ' + extra : ''));
}
check('能切出气泡收尾实现', start > 0 && retract > start && end > retract);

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

// 用真实的窗口与工作区交集，重放桌面实测的排版尺寸（均为 CSS 像素）。
const helper = name => fs.readFileSync(path.join(root, 'runtime/electron-helper', name), 'utf8');
const PetSprite = require('node:vm').runInNewContext(helper('shared-core.js') +
	'\nconst S = PetShared;\n' + helper('sprite.js') + '\nPetSprite;', {
	navigator: {}, VIEW: { x: -2048, y: 0 }, WORK_AREAS: [{ x: 0, y: 0, width: 2048, height: 1223 }],
});
const pet = Object.assign(Object.create(PetSprite.prototype), {
	size: 462, halfW: 231, halfH: 130, winH: 282, margin: { l: 231, t: 231, r: 231, b: 231 },
	pos: { x: 320, y: 470 },
});
function placement(w, h, tail = 8) {
	const area = pet.visibleClampRect();
	const { x, y, below, scale } = pet.bubblePlacement(area, { w, h, tail });
	const fits = x - w * scale / 2 >= area.x && x + w * scale / 2 <= area.x + area.w &&
		y - (h + (below ? tail : 0)) * scale >= area.y && y + (below ? 0 : tail) * scale <= area.y + area.h;
	return { fits, below, scale };
}
const tall = placement(258, 297);
check('169 字气泡原先顶边为 -16，调整后在窗口内并保持字号', tall.fits && tall.scale === 1);
pet.pos = { x: -120, y: 0 };
const top = placement(258, 71);
check('贴顶并靠左时避开工作区外的透明余量，含尾巴完整', top.fits && top.below && top.scale === 1);
pet.pos = { x: 1554, y: 931 };
const home = placement(258, 71);
check('回到角落后恢复头顶位置', home.fits && !home.below && home.scale === 1);
Object.assign(pet, { size: 180, halfW: 90, halfH: 51, winH: 110, pos: { x: 320, y: 0 },
	margin: { l: 90, t: 354, r: 90, b: 354 } });
const small = placement(348, 260, 12);
check('小宠物固定大字号时优先在下方显示', small.fits && small.below && small.scale === 1);
const oversized = placement(440, 820, 12);
check('可见空间仍不足时只缩放该气泡', oversized.fits && oversized.scale > 0 && oversized.scale < 1);

// 余额说明、余额读数和点击展开共用一个消失计时，独立于淡出重绘和碎碎念。
{
	const events = fs.readFileSync(path.join(root, 'runtime/electron-helper/events.js'), 'utf8');
	class Sprite {}
	new Function('PetSprite', 'window', 'BUBBLE_DURATION_MS', 'BALANCE_FADE_MS', 'S', events)(
		Sprite, { ...fakeWindow, setTimeout: fakeSetTimeout }, 10000, 250,
		{ balancePercent: () => undefined, balanceBubbleView: state => state.label });
	const s = Object.assign(new Sprite(), { pet: { balanceEnabled: false }, bubbleTimer: null,
		balanceFadeTimer: null, balanceClickable: () => true, renderBubble() {}, bubble: { classList: { add() {}, remove() {} } } });
	s.showBalanceNotice({ ok: false, label: '提示' }, true);
	const first = timers.at(-1);
	check('不可用时给手动查询紧凑气泡', s.bubbleOn && s.balanceWrap && s.balanceView === '提示' && first.ms === 10000);
	s.showBalanceNow({ ok: true, label: '金额' }, true);
	const normal = timers.at(-1);
	check('手动余额恢复常规气泡并重置显示时间', first.cleared && s.bubbleOn && !s.balanceWrap && !s.balanceExpanded &&
		s.balanceView === '金额' && s.balanceState.label === '金额' && normal.ms === 10000);
	s.toggleBalanceDetail();
	const expanded = timers.at(-1);
	check('展开后另有十秒阅读时间', normal.cleared && s.balanceExpanded && expanded.ms === 10000);
	timers.at(-2).fn();
	check('淡出重绘不收起余额', s.bubbleOn && !expanded.cleared);
	expanded.fn();
	check('阅读时间用完收起余额', !s.bubbleOn);
}

deadline.disarm();
const bad = results.filter((r) => !r.ok);
require('./_done.cjs')(results.length - bad.length, bad.length);
