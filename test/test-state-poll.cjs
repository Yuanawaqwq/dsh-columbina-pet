// 长轮询维护版：挂起时长、取状态硬超时、桥接兜底定时器
const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8').replace(/\r\n/g, '\n');
const deadline = require('./_deadline.cjs');
const client = read('lib/client.js');
const constants = read('runtime/electron-helper/constants.js');
const events = read('runtime/electron-helper/events.js');
const { createBridgeClient, createCallbackBridge } = require('../runtime/electron-helper/bridge-request.js');

const results = [];
function check(name, cond, extra) {
	results.push({ name, ok: !!cond });
	console.log((cond ? 'PASS ' : 'FAIL ') + name + (extra ? ' — ' + extra : ''));
}

// 1. 两端挂起时长一致，先 5 秒；宿主上限仍是 10 秒
check('网页长轮询挂起 5 秒', /const STATE_WAIT_MS = 5e3;/.test(client));
check('桌面长轮询挂起 5 秒', /const STATE_WAIT_MS = 5000;/.test(constants));
const { parseStateWaitQuery, PollStateStore } = require('../lib/host/state.js');
check('宿主接受 10 秒，拒绝超过上限的等待',
  parseStateWaitQuery('0', '10000').timeoutMs === 10000 && parseStateWaitQuery('0', '10001').kind === 'error');
const store = new PollStateStore();
store.writePet('main', 'say', { text: '第一句', source: 'ai-whisper' });
const first = store.read();
store.writePet('main', 'say', { text: '第二句' });
store.writePet('main', 'anim', { name: 'new' });
check('尚未序列化的旧快照不混入后续正文或动作',
  first.counter === first.pets.main.say.counter && first.pets.main.say.data.text === '第一句' &&
  first.pets.main.anim.counter === 0 && store.read().pets.main.say.data.text === '第二句');

// 2. 桌面单拍有硬预算，桥接回调丢失时不干等 45 秒
check('桌面单拍硬预算 = 挂起 + 5 秒', /const STATE_POLL_HARD_MS = STATE_WAIT_MS \+ 5000;/.test(constants));
check('桌面取状态用 Promise.race 限时', /Promise\.race\(\[\s*\n\s*S\.fetchState\(\s*\n\s*STATE_URL,/.test(events));
check('硬预算真的进了 race 的第二路', /const hard = new Promise\(\(resolve\) => \{ guard = setTimeout\(\(\) => resolve\(null\), STATE_POLL_HARD_MS\); \}\);/.test(events) && /\n\s*hard,\n/.test(events));
check('race 结算后清掉兜底定时器', /finally \{[\s\S]{0,200}if \(guard\) clearTimeout\(guard\);/.test(events));

async function checkBridge() {
	const timers = new Set();
	const clock = {
		setTimeout(fn, ms) {
			const timer = { fn, ms };
			timers.add(timer);
			return timer;
		},
		clearTimeout(timer) { timers.delete(timer); },
	};
	const sent = [];
	const bridge = createBridgeClient(req => sent.push(req), clock);
	const first = bridge.request('GET', '/state');
	const second = bridge.request('POST', '/config', '{}').catch(e => e.message);
	const [a, b] = sent;
	const [timer] = timers;
	check('每次请求各有 45 秒兜底', timers.size === 2 && [...timers].every(t => t.ms === 45000));
	bridge.failed(b.id);
	bridge.respond({ id: b.id, status: 200 });
	check('只清失败请求，迟到的回包无效', (await second) === 'bridge response delivery failed' &&
		timers.size === 1 && timers.has(timer));
	bridge.respond({ id: a.id, status: 200 });
	bridge.failed(a.id);
	check('正常应答清掉定时器，迟到的失败通知无效', (await first).status === 200 && !timers.size);
	const lost = bridge.request('GET', '/state').catch(e => e.message);
	[...timers][0].fn();
	check('两种通知都丢失时仍能超时收尾', (await lost) === 'bridge request timeout' && !timers.size);
	const broken = createBridgeClient(() => { throw new Error('broken'); }, clock);
	check('同步写失败不遗留定时器', await broken.request('GET', '/state').catch(e => e.message) === 'broken' && !timers.size);
}

// 用可控的监听事件驱动真实主进程的请求入口，不建 Electron 窗口或占用端口。
async function checkCallbackBoot() {
	function setup() {
		const sent = [];
		let tray = 0, deadline, listen, error;
		const server = {
			once(name, fn) { if (name === 'error') error = fn; },
			listen(port, address, fn) { listen = fn; },
			address: () => ({ port: 3456 })
		};
		const bridge = createCallbackBridge(req => {
			sent.push(req);
			bridge.respond({ id: req.id, status: 200 });
		}, {
			setTimeout(fn, ms) { if (ms === 2000) deadline = fn; return fn; },
			clearTimeout(timer) { if (timer === deadline) deadline = null; }
		});
		bridge.listen(server, () => tray++);
		return { sent, request: bridge.request, listen, error, expire: () => deadline(), done: () => !deadline && tray === 1 };
	}
	const boot = setup();
	const pending = [boot.request('GET', '/config'), boot.request('POST', '/chat', 'once')];
	await Promise.resolve();
	check('监听前不发送无回调地址的首帧或写请求', !boot.sent.length);
	boot.listen();
	await Promise.all(pending);
	check('开始监听后托盘只建一次，每条请求只发一次且带正确地址', boot.done() && boot.sent.length === 2 &&
		boot.sent.every(row => row.cb === 'http://127.0.0.1:3456/respond') && boot.sent[1].body === 'once');
	for (const event of ['expire', 'error']) {
		const late = setup();
		const write = late.request('POST', '/chat', 'discard').catch(e => e.message);
		late[event]();
		if (event === 'expire') late.listen(); // 超时与就绪在同一轮事件中到达也不重试写入。
		check('监听失败及时结束，业务请求未发出 ' + event, (await write) === 'bridge callback is not ready' && !late.sent.length);
		if (event === 'expire') {
			await late.request('GET', '/config');
			check('迟到的端口能用，不重放已失败的写请求', late.done() && late.sent.length === 1 && late.sent[0].url === '/config');
		}
	}
}

// 3. 网页 fetchState 的硬超时：切出来当场跑
const start = client.indexOf('function normLeaf(');
const end = client.indexOf('/** 遍历 S 的所有叶子');
check('能切出取状态实现', start > 0 && end > start);
const stateSrc = client.slice(start, end);

let abortCount = 0;
let hardTimer = null;
let cleared = 0;
let sawSignal = false;
const FakeAC = function () {
	const signal = { aborted: false, onabort: null };
	this.signal = signal;
	this.abort = () => {
		if (signal.aborted) return;
		signal.aborted = true;
		abortCount += 1;
		if (typeof signal.onabort === "function") signal.onabort(new Error("aborted"));
	};
};
const fakeSetTimeout = (fn, ms) => { hardTimer = { fn, ms }; return 7; };
const fakeClearTimeout = () => { cleared += 1; hardTimer = null; };
function makeFetchState(fetchImpl) {
	return new Function('fetch', 'AbortController', 'setTimeout', 'clearTimeout',
		stateSrc + '\nreturn fetchState;')(fetchImpl, FakeAC, fakeSetTimeout, fakeClearTimeout);
}

(async function run() {
	deadline.arm(20000, 'state-poll 用例（有 Promise 没结算）');
	await checkBridge();
	await checkCallbackBoot();
	const hangFetch = (url, init) => new Promise((resolve, reject) => {
		/* 只认自己收到的 init.signal：代码里漏传 signal 时必须真的挂死，而不是被假 abort 顺手 reject */
		if (init && init.signal) {
			sawSignal = true;
			init.signal.onabort = () => reject(new Error("aborted"));
		}
	});
	const fetchState = makeFetchState(hangFetch);
	const pending = fetchState('/state', { since: 3, timeoutMs: 5000 });
	check('取状态把中止信号传给 fetch', sawSignal === true);
	check('取状态按挂起时长 + 8 秒设硬预算', hardTimer !== null && hardTimer.ms === 13000, hardTimer && String(hardTimer.ms));
	hardTimer.fn();
	const failed = await pending;
	check('连接不结算时按失败返回', failed === null && abortCount === 1, `abort=${abortCount}`);
	check('超时后清掉预算定时器', cleared === 1, `cleared=${cleared}`);

	rejectFn = null;
	hardTimer = null;
	cleared = 0;
	const okFetch = (url, init) => {
		if (init && init.signal) sawSignal = true;
		return Promise.resolve({
		ok: true,
		json: async () => ({
			counter: 9,
			sections: { balance: { counter: 1, data: { x: 1 } } },
			pets: { main: { say: { counter: 2, data: { text: 'hi' } } } },
			}),
		});
	};
	const fetchOk = makeFetchState(okFetch);
	const s = await fetchOk('/state');
	check('正常回包仍按叶子规范化', !!s && s.counter === 9 && s.pets.main.say.data.text === 'hi');
	check('正常回包也清掉预算定时器', cleared === 1 && hardTimer === null, `cleared=${cleared}`);

	for (const [side, source] of [['网页', client], ['桌面', read('runtime/electron-helper/shared-core.js')]]) {
		const code = source.slice(source.indexOf('function normLeaf('), source.indexOf('function readBalance('));
		const urls = [];
		const fetch = async url => {
			urls.push(url);
			return { ok: true, json: async () => ({ counter: 9 }) };
		};
		const { fetchState, takeChanged } = new Function('fetch', code + '\nreturn {fetchState, takeChanged}')(fetch);
		const baseline = { 'pets.main.say': 2 };
		const quiet = await fetchState('/state', { since: 9, timeoutMs: 5000 });
		check(side + ' 空闲只收版本号，不重放或抹掉基线', urls[0].includes('compact=1') &&
			quiet.counter === 9 && takeChanged(quiet, baseline).length === 0 && baseline['pets.main.say'] === 2);
		const changed = { counter: 10, sections: {}, pets: { main: { say: { counter: 3, data: { text: 'hi' } } } } };
		check(side + ' 空闲之后同一句有新版本仍派发一次', takeChanged(changed, baseline).filter(x => x.path === 'pets.main.say').length === 1 &&
			takeChanged(changed, baseline).length === 0);
	}

	deadline.disarm();
	const bad = results.filter((r) => !r.ok);
	require('./_done.cjs')(results.length - bad.length, bad.length);
})();
