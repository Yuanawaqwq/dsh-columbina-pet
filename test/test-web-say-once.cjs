'use strict';
// 计划 C：网页旧气泡只消费一次。真实 lib/client.js 跑在 _web-pet-cards.cjs 的 vm 夹具里，
// 观察点是真实副作用：whisper 日志、body 上的字幕浮层、PetCard 的挂载/卸载和根节点样式。
const assert = require('node:assert/strict');
const { fixture, config, pet, snapshot, sayLeaf, sayText, run, flush } = require('./_web-pet-cards.cjs');

function pendingReq(f, route) {
	const list = f.pending(route);
	assert.ok(list.length > 0, '应有挂起中的 ' + route + ' 请求');
	return list[list.length - 1];
}
async function replyConfig(f, ...pets) {
	const req = pendingReq(f, 'config');
	await req.reply(config(...pets));
	await f.settle();
}
async function boot(f, pets = [pet()], baseline = {}) {
	f.render();
	await replyConfig(f, ...pets);
	await pendingReq(f, 'state').reply(snapshot(1, baseline));
	await f.settle();
}
async function frame(f, counter, pets = {}, opts = {}) {
	await pendingReq(f, 'state').reply(snapshot(counter, pets, opts));
	await f.settle();
}
async function frameRaw(f, raw) {
	await pendingReq(f, 'state').reply(raw);
	await f.settle();
}
const whispers = f => f.whisperEvents().filter(e => e.petId);
const ofPet = (f, id) => whispers(f).filter(e => e.petId === id);
const noErrors = f => assert.equal(f.errors.length, 0, '不应有运行期错误：' + String(f.errors[0] ?? '').split('\n')[0]);
const overlayOn = f => { const o = f.overlay(); return !!(o && o.on); };

run({
	async '点播失败后同一卡可立即再点，切回网页只重试普通首帧，不再发送旧回执'() {
		const fx = fixture({ videoRefs: true });
		try {
			const p = pet('A', 'web', 'p');
			await boot(fx, [p]);
			const media = () => fx.requests.filter(r => r.url.includes('/thumb/'));
			const reports = () => fx.calls('report', 'POST').map(r => [r.url.split('/').at(-2), JSON.parse(r.options.body).status]);
			const fail = async () => { await media().at(-1).reply(null, 503); await fx.settle(); };
			for (const i of [2, 3]) {
				const data = { name: '哥伦比娅-哼歌', playbackId: 'pb-' + i };
				const before = media().length;
				await pendingReq(fx, 'state').reply(snapshot(i, { p: { anim: { counter: i, data } } }));
				// 第一次收到请求就返回 503，第二次多等一轮渲染，分别覆盖快慢两种顺序。
				await fx.settle(i);
				assert(media().at(-1).url.includes(encodeURIComponent(data.name)));
				await fail();
				assert.equal(media().length, before + 1, '失败后不能把同一素材当成普通动作再请求');
				assert.deepEqual(reports().at(-1), [data.playbackId, 'failed']);
			}
			const completed = [['pb-2', 'failed'], ['pb-3', 'failed']];
			assert.deepEqual(reports(), completed);
			fx.bridge.reload(config({ ...p, display: 'desktop' })); await fx.settle();
			const before = media().length;
			fx.bridge.reload(config(p)); await fx.settle();
			await fail();
			assert.deepEqual(reports(), completed);
			assert.equal(media().length, before + 1);
			await fx.advance(500); await fx.settle();
			assert.equal(media().length, before + 2);
			assert.equal(media().at(-1).url, media().at(-2).url);
			noErrors(fx);
		} finally { fx.cleanup(); }
	},
	async 'A 的到期、主动收起及卸载都不打断 B 后来的字幕'(f) {
		const b = pet('B', 'web', 'b');
		await boot(f, [pet('A', 'web', 'a'), b]);
		await frame(f, 2, { a: sayText(2, '甲', { duration: 1000 }) });
		await frame(f, 3, { b: sayText(3, '乙', { duration: 5000 }) });
		await f.advance(1200);
		assert.equal(overlayOn(f), true);
		await frame(f, 4, { a: sayLeaf(4, { clear: true }) });
		assert.equal(overlayOn(f), true);
		f.bridge.reload(config(b));
		await f.settle();
		assert.deepEqual(f.cardKeys(), ['b']);
		assert.equal(f.overlay().text, '乙');
		assert.equal(overlayOn(f), true);
		assert.deepEqual(whispers(f).map(e => e.text), ['甲', '乙']);
		await f.advance(3800);
		assert.equal(overlayOn(f), false);
		noErrors(f);
	},
	async '首帧已有工作只恢复忙碌判断，不重放旧消息，状态清空后解除'(f) {
		f.render();
		await replyConfig(f, pet('月', 'web', 'p', { workStatusEnabled: true }));
		const current = () => f.children.get('p').inst.props;
		const working = { counter: 7, data: { state: 'working', task: '正在处理' } };
		await frame(f, 8, { p: sayText(8, '历史发言') }, { sections: { workStatus: working } });
		assert.equal(current().workStatus?.state, 'working');
		assert.equal(current().workStatusTick, 0, '旧进度不重新触发动作');
		assert.equal(whispers(f).length, 0);
		await frameRaw(f, { counter: 8 });
		assert.equal(current().workStatus?.state, 'working');
		await frame(f, 9, {}, { sections: { workStatus: { counter: 9, data: { state: null, task: null } } } });
		assert.equal(current().workStatus.state, null);
		assert.equal(current().workStatusTick, 1);
		noErrors(f);
	},
	async 'C01 首帧已带旧发言：只记基线，不补放'(f) {
		await boot(f, [pet()], { p: sayText(1, '旧发言') });
		assert.equal(whispers(f).length, 0, '首帧旧发言是新挂载的基线');
		assert.equal(f.overlay(), null);
		await frameRaw(f, { counter: 2 });
		assert.equal(whispers(f).length, 0, '空闲 compact 帧不带发言');
		noErrors(f);
	},

	async 'C02 一条发言：网页→桌面→网页来回五轮，总共只播一次，离开后浮层已清'(f) {
		const base = pet('A', 'web', 'p');
		await boot(f, [base]);
		await frame(f, 2, { p: sayText(10, '月色正好……') });
		assert.equal(whispers(f).length, 1);
		assert.equal(overlayOn(f), true);
		assert.equal(f.overlay().text, '月色正好……');
		for (let i = 0; i < 5; i++) {
			const cf = 20 + i * 2;
			await frame(f, 11 + i * 2, {}, { configCounter: cf });
			await replyConfig(f, { ...base, display: 'desktop' });
			assert.deepEqual(f.cardKeys(), [], '切到桌面应卸掉网页卡片');
			assert.equal(whispers(f).length, 1, '切到桌面不重播');
			assert.ok(!overlayOn(f), '离开网页后字幕浮层不该还亮着');
			await frame(f, 12 + i * 2, {}, { configCounter: cf + 1 });
			await replyConfig(f, { ...base, display: 'web' });
			assert.deepEqual(f.cardKeys(), ['p']);
			assert.equal(whispers(f).length, 1, '第 ' + (i + 1) + ' 轮返场不重播旧发言');
			assert.ok(!overlayOn(f), '返场后旧字幕不重新出现');
		}
		noErrors(f);
	},

	async 'C03 隐藏期间的新发言：不补放；回来之后同文案新序号照常展示一次'(f) {
		const base = pet('A', 'web', 'p');
		await boot(f, [base]);
		await frame(f, 2, { p: sayText(10, '先说一句') });
		assert.equal(whispers(f).length, 1);
		await frame(f, 3, {}, { configCounter: 20 });
		await replyConfig(f, { ...base, display: 'desktop' });
		assert.deepEqual(f.cardKeys(), []);
		await frame(f, 4, { p: sayText(11, '月色正好……') }, { configCounter: 20 });
		assert.equal(whispers(f).length, 1, '不在网页展示时不播');
		await frame(f, 5, {}, { configCounter: 21 });
		await replyConfig(f, { ...base, display: 'web' });
		assert.deepEqual(f.cardKeys(), ['p']);
		assert.equal(whispers(f).length, 1, '返场不补放隐藏期消息 11');
		assert.equal(f.overlay(), null);
		await frame(f, 6, { p: sayText(12, '月色正好……') }, { configCounter: 21 });
		assert.equal(whispers(f).length, 2, '同文案但序号更新的真实新发言仍要展示');
		assert.equal(whispers(f)[1].text, '月色正好……');
		assert.equal(f.overlay().text, '月色正好……');
		assert.equal(overlayOn(f), true);
		noErrors(f);
	},

	async 'C04 展示→清除→切换两端→新展示：清除一次，旧的不复活，新的正常'(f) {
		const base = pet('A', 'web', 'p');
		await boot(f, [base]);
		await frame(f, 2, { p: sayText(10, '第一句') });
		assert.equal(whispers(f).length, 1);
		await frame(f, 3, { p: sayLeaf(11, { clear: true }) });
		assert.equal(whispers(f).length, 1, '清除不是发言');
		assert.ok(!overlayOn(f), '清除后字幕不再亮');
		for (let i = 0; i < 2; i++) {
			const cf = 20 + i * 2;
			await frame(f, 10 + i * 2, {}, { configCounter: cf });
			await replyConfig(f, { ...base, display: 'desktop' });
			await frame(f, 11 + i * 2, {}, { configCounter: cf + 1 });
			await replyConfig(f, { ...base, display: 'web' });
			assert.equal(whispers(f).length, 1, '清除后来回切换不复活旧消息');
			assert.ok(!overlayOn(f), '清除后返场字幕不该亮');
		}
		await frame(f, 14, { p: sayText(12, '第二句') }, { configCounter: 23 });
		assert.equal(whispers(f).length, 2, '清除之后的新展示正常播放一次');
		assert.equal(whispers(f)[1].text, '第二句');
		assert.equal(overlayOn(f), true);
		assert.equal(f.overlay().text, '第二句');
		noErrors(f);
	},

	async 'C05 A、B 同时可见只有 A 离开：A 的旧领取/清理不影响 B 的新消息'(f) {
		const pa = pet('A', 'web', 'a');
		const pb = pet('B', 'web', 'b');
		await boot(f, [pa, pb]);
		await frame(f, 2, { a: sayText(10, '甲的第一句') });
		assert.deepEqual(ofPet(f, 'a').map(e => e.text), ['甲的第一句']);
		const mountsB = f.mounts.filter(k => k === 'b').length;
		await frame(f, 3, {}, { configCounter: 20 });
		await replyConfig(f, { ...pa, display: 'desktop' }, pb);
		assert.deepEqual(f.cardKeys(), ['b'], '只卸 A，B 的卡片应留着');
		await frame(f, 4, { b: sayText(12, '乙的新消息') }, { configCounter: 20 });
		assert.deepEqual(ofPet(f, 'b').map(e => e.text), ['乙的新消息']);
		assert.equal(ofPet(f, 'a').length, 1, 'A 不在网页以后不播');
		assert.equal(f.overlay().text, '乙的新消息');
		assert.equal(overlayOn(f), true);
		assert.equal(f.mounts.filter(k => k === 'b').length, mountsB, 'B 没有被重新挂载');
		await frame(f, 5, {}, { configCounter: 21 });
		await replyConfig(f, pa, pb);
		assert.deepEqual([...f.cardKeys()].sort(), ['a', 'b']);
		assert.deepEqual(ofPet(f, 'a').map(e => e.text), ['甲的第一句'], 'A 返场不重播自己的旧发言');
		assert.deepEqual(ofPet(f, 'b').map(e => e.text), ['乙的新消息'], 'B 的新消息不受 A 返场影响');
		assert.equal(f.overlay().text, '乙的新消息', 'B 正在显示的字幕不被 A 带走或顶掉');
		assert.equal(overlayOn(f), true);
		noErrors(f);
	},

	async 'C06 首帧/同快照重复/空闲 compact/同文案新序号：按序号而不是文案去重'(f) {
		await boot(f, [pet()], { p: sayText(1, '旧的第一句') });
		assert.equal(whispers(f).length, 0, '首帧记基线');
		await frame(f, 1, { p: sayText(1, '旧的第一句') });
		assert.equal(whispers(f).length, 0, '同一快照重复到达不重放');
		await frame(f, 10, { p: sayText(10, '同一句话') });
		assert.equal(whispers(f).length, 1);
		await frame(f, 10, { p: sayText(10, '同一句话') });
		assert.equal(whispers(f).length, 1, '同一序号重复不算新事件');
		await frameRaw(f, { counter: 11 });
		assert.equal(whispers(f).length, 1, '空闲 compact 帧没有发言');
		await frame(f, 12, { p: sayText(12, '同一句话') });
		assert.equal(whispers(f).length, 2, '文案相同但序号不同 = 新事件');
		assert.equal(whispers(f)[1].text, '同一句话');
		assert.equal(f.overlay().text, '同一句话');
		await frame(f, 12, { p: sayText(12, '同一句话') });
		assert.equal(whispers(f).length, 2);
		noErrors(f);
	},

	async 'C07a 同帧配置 20 与旧消息 19：延迟配置正文，返场不补放 19'(f) {
		const base = pet('A', 'desktop', 'p');
		await boot(f, [base]);
		assert.deepEqual(f.cardKeys(), []);
		await frame(f, 2, { p: sayText(19, '旧消息') }, { configCounter: 20 });
		assert.equal(f.pending('config').length, 1, '配置计数变了应发起 GET config');
		assert.equal(whispers(f).length, 0, '配置正文还没回来前不播');
		await replyConfig(f, { ...base, display: 'web' });
		assert.deepEqual(f.cardKeys(), ['p']);
		assert.equal(whispers(f).length, 0, '旧消息 19 早于返场配置 20，不补放');
		assert.equal(f.overlay(), null);
		await frame(f, 3, { p: sayText(21, '新消息') }, { configCounter: 20 });
		assert.deepEqual(whispers(f).map(e => e.text), ['新消息']);
		assert.equal(f.overlay().text, '新消息');
		noErrors(f);
	},

	async 'C07b 同帧配置 20 与新消息 21：等配置正文时轮询不受阻，回来只展示一次 21'(f) {
		const base = pet('A', 'desktop', 'p');
		await boot(f, [base]);
		await frame(f, 2, { p: sayText(21, '刚回来的一句') }, { configCounter: 20 });
		assert.equal(f.pending('config').length, 1);
		assert.ok(f.pending('state').length >= 1, '等配置正文时其它轮询与界面不应被阻塞');
		assert.equal(whispers(f).length, 0, '还没确认回到网页，不先播');
		assert.deepEqual(f.cardKeys(), []);
		await replyConfig(f, { ...base, display: 'web' });
		assert.deepEqual(f.cardKeys(), ['p']);
		assert.deepEqual(whispers(f).map(e => e.text), ['刚回来的一句']);
		assert.equal(f.overlay().text, '刚回来的一句');
		assert.equal(overlayOn(f), true);
		await frame(f, 3, {}, { configCounter: 21 });
		await replyConfig(f, { ...base, display: 'desktop' });
		assert.ok(!overlayOn(f));
		await frame(f, 4, {}, { configCounter: 22 });
		await replyConfig(f, { ...base, display: 'web' });
		assert.equal(whispers(f).length, 1, '再次返场不重播');
		assert.equal(f.overlay(), null);
		noErrors(f);
	},

	async 'C07c 延迟的旧配置响应不得提交，也不改变返场判定；只展示最新 23'(f) {
		const base = pet('A', 'desktop', 'p');
		await boot(f, [base]);
		await frame(f, 2, { p: sayText(21, '二十一的旧话') }, { configCounter: 20 });
		assert.equal(f.pending('config').length, 1);
		await frame(f, 3, { p: sayText(23, '新一句') }, { configCounter: 22 });
		assert.equal(f.pending('config').length, 1, '旧 GET 未回来前不并发读第二份配置');
		const first = pendingReq(f, 'config');
		await first.reply(config({ ...base, display: 'desktop' }));
		await f.settle();
		assert.deepEqual(f.cardKeys(), [], '过期配置响应不得提交');
		assert.equal(whispers(f).length, 0, '过期响应期间不展示任何暂存消息');
		assert.equal(f.pending('config').length, 1, '过期响应后必须按最新计数重读配置');
		await replyConfig(f, { ...base, display: 'web' });
		assert.deepEqual(f.cardKeys(), ['p']);
		assert.deepEqual(whispers(f).map(e => e.text), ['新一句'], '只展示明确晚于本次返回配置 22 的 23');
		assert.equal(f.overlay().text, '新一句');
		noErrors(f);
	},

	async 'C08 文字/带图/外链/0 时长/anim:false/AI 碎碎念：逐字段核对，AI 不触发播放请求'(f) {
		await boot(f, [pet()]);
		// 1) 0 时长：日志仍记一条（动画照旧联动），但不落字幕浮层
		await frame(f, 2, { p: sayText(10, '零时长', { duration: 0 }) });
		let ev = whispers(f);
		assert.equal(ev.length, 1);
		assert.equal(ev[0].text, '零时长');
		assert.ok(ev[0].play.startsWith('-> ['), '0 时长不是 anim:false，仍走动画联动');
		assert.equal(f.overlay(), null, '0 时长不出字幕');
		// 2) anim:false
		await frame(f, 3, { p: sayText(11, '不联动', { anim: false }) });
		ev = whispers(f);
		assert.equal(ev.length, 2);
		assert.equal(ev[1].play, '（不联动动画）');
		assert.equal(ev[1].text, '不联动');
		assert.equal(overlayOn(f), true);
		assert.equal(f.overlay().text, '不联动');
		assert.equal(f.overlay().image, null, '没图就没图');
		await f.advance(10500);
		await f.settle();
		assert.equal(f.overlay().on, false, '默认时长到点收起');
		// 3) 表情包键 image
		await frame(f, 4, { p: sayText(12, '带图', { image: '晚安' }) });
		let ov = f.overlay();
		assert.equal(ov.on, true);
		assert.equal(ov.text, '带图');
		assert.ok(ov.image && ov.image.endsWith('/' + encodeURIComponent('晚安') + '.png'), '表情包配图地址按名字拼：' + ov.image);
		assert.equal(ov.alt, '晚安');
		await f.advance(10500);
		await f.settle();
		// 4) 显式外链 url 优先作图片地址，image 名字仍留作 alt
		await frame(f, 5, { p: sayText(13, '外链', { image: '晚安', url: 'https://example.com/pic/x.png' }) });
		ov = f.overlay();
		assert.equal(ov.on, true);
		assert.equal(ov.text, '外链');
		assert.equal(ov.image, 'https://example.com/pic/x.png');
		assert.equal(ov.alt, '晚安');
		await f.advance(10500);
		await f.settle();
		// 5) 自定义时长 5000ms：4000ms 仍在，5100ms 已收
		await frame(f, 6, { p: sayText(14, '五秒', { duration: 5000 }) });
		ev = whispers(f);
		assert.equal(ev.length, 5);
		assert.equal(ev[4].text, '五秒');
		await f.advance(4000);
		await f.settle();
		assert.equal(f.overlay().on, true, 'duration=5000 在 4000ms 时字幕仍在');
		await f.advance(1100);
		await f.settle();
		assert.equal(f.overlay().on, false, 'duration=5000 到点收起');
		// 6) AI 碎碎念 与 普通聊天：走完全相同的字幕+动画联动，不新增任何播放/模型请求
		const before = f.requests.length;
		await frame(f, 7, { p: sayText(15, 'AI悄悄话', { source: 'ai-whisper', image: '晚安' }) });
		ev = whispers(f);
		assert.equal(ev.length, 6);
		assert.equal(ev[5].text, 'AI悄悄话');
		assert.ok(ev[5].play.startsWith('-> ['), 'AI 碎碎念保留原有动画联动');
		assert.equal(overlayOn(f), true);
		assert.equal(f.overlay().text, 'AI悄悄话');
		assert.equal(f.overlay().alt, '晚安');
		await frame(f, 8, { p: sayText(16, '普通聊天') });
		ev = whispers(f);
		assert.equal(ev.length, 7);
		assert.equal(ev[6].text, '普通聊天');
		assert.ok(ev[6].play.startsWith('-> ['));
		const extra = f.requests.slice(before).filter(r => r.method !== 'GET' || !['state', 'config'].includes(r.route));
		assert.deepEqual(extra.map(r => r.method + ' ' + r.route), [], 'AI 碎碎念不触发网页 TTS / 音频 / 模型调用');
		noErrors(f);
	},

	async 'C09 重复执行同一副作用、旧闭包、删除后重加同 ID：不重复领取、不丢新事件、不留旧内容'(f) {
		const base = pet('A', 'web', 'p');
		await boot(f, [base]);
		const inst = f.children.get('p').inst;
		const hooks0 = inst.hooks.slice();
		await frame(f, 2, { p: sayText(10, '第一句') });
		assert.deepEqual(whispers(f).map(e => e.text), ['第一句']);
		// 单数字依赖（sayTick）的副作用就是消费发言的那一个；动画切换副作用依赖的是动画名等其它值。
		const findSayHook = (inst, prev) => inst.hooks.filter((h, i) => h && h.isEffect && typeof h.fn === 'function' && h.fn !== prev[i]?.fn && Array.isArray(h.deps) && h.deps.length === 1 && typeof h.deps[0] === 'number');
		const ran1 = findSayHook(inst, hooks0);
		assert.equal(ran1.length, 1, '新发言应只重跑一个消费副作用');
		const oldHook = ran1[0];
		const hooks1 = inst.hooks.slice();
		await frame(f, 3, { p: sayText(11, '第二句') });
		assert.deepEqual(whispers(f).map(e => e.text), ['第一句', '第二句']);
		const ran2 = findSayHook(inst, hooks1);
		assert.equal(ran2.length, 1);
		const newHook = ran2[0];
		// 旧闭包（第一句那次渲染的副作用）再执行：不得重播，也不得删掉/顶掉第二句
		oldHook.fn();
		assert.deepEqual(whispers(f).map(e => e.text), ['第一句', '第二句'], '旧闭包重放不得再领取一次');
		assert.equal(overlayOn(f), true);
		assert.equal(f.overlay().text, '第二句', '旧闭包不得顶掉更新的字幕');
		// 同一副作用重复执行：不重复领取
		newHook.fn();
		assert.deepEqual(whispers(f).map(e => e.text), ['第一句', '第二句'], '同一副作用重复执行只领取一次');
		assert.equal(f.overlay().text, '第二句');
		// 删除该宠物（同一 ID 重新加入）不能复活旧内容
		await frame(f, 4, {}, { configCounter: 20 });
		await replyConfig(f);
		assert.deepEqual(f.cardKeys(), []);
		assert.equal(f.overlay(), null, '删除组件后字幕浮层一起撤掉');
		await frame(f, 5, {}, { configCounter: 21 });
		await replyConfig(f, base);
		assert.deepEqual(f.cardKeys(), ['p']);
		assert.equal(whispers(f).length, 2, '同 ID 重新挂载不重播删除前的旧发言');
		assert.equal(f.overlay(), null, '旧字幕不复活');
		await frame(f, 6, { p: sayText(12, '重加后的新话') }, { configCounter: 21 });
		assert.deepEqual(whispers(f).map(e => e.text), ['第一句', '第二句', '重加后的新话']);
		assert.equal(f.overlay().text, '重加后的新话');
		// 暂存中的待展示（31 > 20）遇到「本轮配置把该宠物删掉」必须丢弃，哪怕后来同 ID 又回来
		await frame(f, 7, { p: sayText(31, '旧消息三十一') }, { configCounter: 22 });
		await replyConfig(f);
		assert.deepEqual(f.cardKeys(), []);
		await frame(f, 8, {}, { configCounter: 23 });
		await replyConfig(f, base);
		assert.deepEqual(f.cardKeys(), ['p']);
		assert.equal(whispers(f).length, 3, '被本轮配置删除的宠物，暂存消息 31 不得复活');
		assert.equal(f.overlay(), null);
		noErrors(f);
	},

	async 'C10 重新挂载时还有动作/抛掷/定位/锁/工作状态：只有气泡不再重放，其余表现保留并留证'(f) {
		const self = f;
		void self;
		const scenes = {
			anim: { pets: { p: { say: sayText(10, '带动作的一句'), anim: { counter: 11, data: { name: '哥伦比娅-哼歌', playbackId: 'pb-1' } } } } },
			position: { pets: { p: { say: sayText(10, '带定位的一句'), position: { counter: 12, data: { x: 0.5, y: 0.4, mode: 'instant' } } } } },
			throw: { pets: { p: { say: sayText(10, '带抛掷的一句'), throw: { counter: 13, data: { angle: 45, power: 0.8 } } } } },
			lock: { pets: { p: { say: sayText(10, '带锁的一句'), lock: { counter: 14, data: { locked: true, expiresAt: Date.now() + 60000 } } } } },
			workStatus: { pets: { p: { say: sayText(10, '带工作状态的一句') } }, opts: { sections: { workStatus: { counter: 15, data: { state: 'thinking', task: '想一件小事' } } } } },
		};
		const sig = fx => {
			const ns = fx.nodes();
			const root = ns.find(n => n.className === 'dsh-pet-root');
			return JSON.stringify({
				root: root ? { corner: root['data-corner'], facing: root['data-facing'], left: root.style && root.style.left, top: root.style && root.style.top, bottom: root.style && root.style.bottom } : null,
				videos: ns.filter(n => n.tag === 'video').length,
				canvases: ns.filter(n => n.tag === 'canvas').length,
			});
		};
		const summary = {};
		for (const [name, sc] of Object.entries(scenes)) {
			const fx = fixture();
			try {
				const p = pet('A', 'web', 'p', { workStatusEnabled: true });
				await boot(fx, [p]);
				const mark0 = fx.logs.length;
				await frame(fx, 2, sc.pets, sc.opts || {});
				const firstLogs = fx.logs.slice(mark0);
				assert.equal(whispers(fx).length, 1, name + ': 首帧应展示一次');
				assert.equal(overlayOn(fx), true, name + ': 首帧字幕在');
				const firstSig = sig(fx);
				const mark1 = fx.logs.length;
				await frame(fx, 3, {}, { configCounter: 20 });
				await replyConfig(fx, { ...p, display: 'desktop' });
				assert.deepEqual(fx.cardKeys(), []);
				assert.equal(fx.overlay(), null, name + ': 离开网页后浮层撤掉');
				const mark2 = fx.logs.length;
				await frame(fx, 4, {}, { configCounter: 21 });
				await replyConfig(fx, { ...p, display: 'web' });
				assert.deepEqual(fx.cardKeys(), ['p']);
				const backLogs = fx.logs.slice(mark2);
				assert.equal(whispers(fx).length, 1, name + ': 返场不重播旧气泡');
				assert.equal(fx.overlay(), null, name + ': 返场旧字幕不复活');
				assert.equal(sig(fx), firstSig, name + ': 返场后的表现与首帧一致（持续状态保留）');
				const allLogs = fx.logs.join('\n');
				if (name === 'position') {
					assert.ok(firstSig.includes('"left":"560px"') && firstSig.includes('"top":"275px"'), '定位线索落到根节点：' + firstSig);
				}
				if (name === 'lock') {
					assert.ok(firstLogs.some(l => l.includes('占用锁生效')), '首帧应留下占用锁回执');
					assert.equal((allLogs.match(/占用锁生效/g) || []).length, 1, '返场不重复触发占用锁回执');
				}
				if (name === 'workStatus') {
					assert.ok(firstLogs.some(l => l.includes('null->thinking')), '首帧应留下工作状态动画回执');
				}
				summary[name] = { firstLogs: firstLogs.map(l => l.replace(/^\S+ \d\d:\d\d:\d\d /, '')), backLogs: backLogs.map(l => l.replace(/^\S+ \d\d:\d\d:\d\d /, '')), whispers: whispers(fx).length, firstSig: JSON.parse(firstSig) };
				noErrors(fx);
			} finally {
				fx.cleanup();
			}
		}
		console.log('[C10] ' + JSON.stringify(summary));
	},

	async 'F1 配置重读失败：等待中的旧消息作废，之后的新发言照常'(f) {
		const base = pet('A', 'web', 'p');
		await boot(f, [base]);
		await frame(f, 2, { p: sayText(10, '先说一句') });
		assert.equal(whispers(f).length, 1);
		await frame(f, 3, { p: sayText(21, '重读失败前的消息') }, { configCounter: 20 });
		assert.equal(whispers(f).length, 1, '等配置正文时不抢跑');
		const cfg = pendingReq(f, 'config');
		await cfg.reject();
		await f.settle();
		assert.equal(whispers(f).length, 1, '配置重读失败后旧消息不补放');
		assert.equal(f.errors.length, 1, '只应有一条配置读取失败日志');
		assert.ok(String(f.errors[0]).includes('配置读取失败'));
		await frame(f, 4, { p: sayText(22, '失败之后的新话') }, { configCounter: 20 });
		assert.equal(whispers(f).length, 2, '门已撤掉，新发言照常展示一次');
		assert.equal(whispers(f)[1].text, '失败之后的新话');
		await frame(f, 5, { p: sayText(21, '重读失败前的消息') }, { configCounter: 20 });
		assert.equal(whispers(f).length, 3, '同文案的新序号也算新事件');
		assert.equal(whispers(f)[2].text, '重读失败前的消息');
	},

	async 'F2 等配置时后来的清除覆盖同宠待显示发言：不播旧话，返场也不复活，新话照常'(f) {
		const base = pet('A', 'web', 'p');
		await boot(f, [base]);
		await frame(f, 2, { p: sayText(10, '最先一句') });
		assert.equal(whispers(f).length, 1);
		assert.equal(overlayOn(f), true);
		await frame(f, 3, { p: sayText(21, '会被清除覆盖') }, { configCounter: 20 });
		await frame(f, 4, { p: sayLeaf(22, { clear: true }) }, { configCounter: 20 });
		assert.equal(f.pending('config').length, 1, '配置还在取回');
		assert.equal(whispers(f).length, 1, '配置没回来之前两条都不抢跑');
		await replyConfig(f, { ...base, display: 'web' });
		assert.equal(whispers(f).length, 1, '待显示的发言被后来的清除覆盖，不补播');
		assert.ok(!overlayOn(f), '清除生效，第一句的字幕被收掉');
		await frame(f, 5, {}, { configCounter: 21 });
		await replyConfig(f, { ...base, display: 'desktop' });
		await frame(f, 6, {}, { configCounter: 22 });
		await replyConfig(f, { ...base, display: 'web' });
		assert.equal(whispers(f).length, 1, '来回切换也不复活');
		assert.ok(!overlayOn(f));
		await frame(f, 7, { p: sayText(23, '新的一句') }, { configCounter: 22 });
		assert.equal(whispers(f).length, 2, '之后的新发言照常展示');
		assert.equal(whispers(f)[1].text, '新的一句');
		assert.equal(f.overlay().text, '新的一句');
		noErrors(f);
	},

	async 'F3 等配置时其他宠物不被连累：一直可见的 B 照常消费新消息，轮询不停，离开的 A 被丢弃'(f) {
		const pa = pet('A', 'web', 'a'), pb = pet('B', 'web', 'b');
		await boot(f, [pa, pb]);
		await frame(f, 2, { b: sayText(10, 'B先一句') });
		assert.equal(ofPet(f, 'b').length, 1);
		assert.equal(f.overlay().text, 'B先一句');
		await frame(f, 3, { a: sayText(11, 'A将离开'), b: sayText(12, 'B在等配置时的新句') }, { configCounter: 20 });
		assert.equal(f.pending('config').length, 1, '配置正在取回');
		assert.equal(whispers(f).length, 1, '配置正文回来之前不抢跑');
		assert.ok(f.pending('state').length >= 1, '等配置的 GET 期间状态轮询仍在挂起等待，不被阻塞');
		await replyConfig(f, { ...pa, display: 'desktop' }, pb);
		assert.deepEqual(f.cardKeys().slice().sort(), ['b']);
		assert.equal(ofPet(f, 'b').length, 2, '一直可见的 B 在配置落地后照常消费新消息');
		assert.equal(ofPet(f, 'b')[1].text, 'B在等配置时的新句');
		assert.equal(ofPet(f, 'a').length, 0, '刚离开的 A 的待显示发言被丢弃');
		assert.equal(f.overlay().text, 'B在等配置时的新句');
		await frame(f, 4, {}, { configCounter: 21 });
		await replyConfig(f, pa, pb);
		assert.deepEqual(f.cardKeys().slice().sort(), ['a', 'b']);
		assert.equal(whispers(f).length, 2, 'A 返场后不补放离开前的那条');
		assert.equal(f.overlay().text, 'B在等配置时的新句', 'B 的字幕没被 A 的返场带走');
		noErrors(f);
	}
});
