'use strict';
const assert = require('node:assert/strict');
const path = require('node:path');
const { readVoiceIndex } = require('../lib/voice-pack.js');
const { run, pet, config, fixture } = require('./_web-pet-cards.cjs');

function freeze(value) {
	if (value && typeof value === 'object') {
		Object.freeze(value);
		for (const child of Object.values(value)) freeze(child);
	}
	return value;
}
const bank = freeze(readVoiceIndex(path.join(__dirname, '../runtime/electron-helper/voice/voice-index.js')));
const cards = ['web', 'both', 'web', 'both', 'desktop', 'none'].map((d, i) => pet('P' + i, d, 'p' + i));
const indexes = f => f.calls('voice-index.json');
const prefs = f => f.calls('voice-prefs-v2', 'GET');
const snapshot = (prefs, rev = 1) => ({ ok: true, status: 'ok', instanceId: 'i', storeEpoch: 's', rev, prefs });
async function finishPrefs(f, values) {
	// 首次绑定存储域后，其他卡片可能按原协议各重读一次。
	for (let pass = 0; pass < 2; pass++) {
		for (const r of f.pending('voice-prefs-v2')) {
			assert.equal(r.method, 'GET');
			await r.reply(snapshot(values));
		}
		await f.settle();
	}
	assert.equal(f.pending('voice-prefs-v2').length, 0);
}
async function start(f, ...pets) {
	f.render();
	await f.pending('config')[0].reply(config(...pets));
	await f.settle();
}
async function update(f, ...pets) {
	f.bridge.reload(config(...pets));
	await f.settle();
}
function clean(f) {
	assert.deepEqual(f.errors, []);
	assert.equal(f.calls('voice-prefs-v2', 'POST').length + f.calls('voice-prefs', 'POST').length, 0);
}

function menuFor(f, i = 0) {
	f.nodes().filter(n => n.onContextMenu)[i].onContextMenu({ clientX: 80, clientY: 90, preventDefault() {}, stopPropagation() {} });
	const root = f.body.children.find(n => n.className === 'dsh-pet-menu');
	const item = label => root.firstChild.children.find(n => n.firstChild.textContent === label);
	item('原声碎碎念').dispatch('mouseenter');
	const voice = root.children.flatMap(c => c.children).find(n => n.firstChild?.textContent.startsWith('原声碎碎念：'));
	return { item, voice, text: voice.firstChild.textContent };
}
async function showSettings(f, i = 0) {
	menuFor(f, i).item('设置面板').dispatch('click');
	await f.settle();
	return () => f.panelNodes(cards[i].id);
}
const posts = f => f.calls('voice-prefs-v2', 'POST');

// 与真实菜单一样沿着当前展开的列逐级定位，保留叶节点直到另一张卡完成操作。
function menuLeaf(f, ...labels) {
	const { item } = menuFor(f);
	let node = item(labels[0]);
	for (const label of labels.slice(1)) {
		node.dispatch('mouseenter');
		const root = node.parentNode.parentNode;
		const column = root.children.filter(n => n.style.display === 'block').at(-1);
		node = column.children.find(n => n.firstChild.textContent === label);
		assert(node, labels.join(' / '));
	}
	return node;
}
async function twoCards(f) {
	await start(f, cards[0], cards[1]);
	await indexes(f)[0].reply(bank);
	await finishPrefs(f, { enabled: false });
	return showSettings(f, 1);
}
const voiceMenu = ['语言', '配音', '日本語'];
const changedFields = [
	['voiceLang', voiceMenu, 'voiceLangen', 'en'],
	['subLang', ['语言', '字幕', '日本語'], 'subLangen', 'en'],
	['menuLang', ['语言', '菜单', '日本語'], 'menuLangen', 'en'],
	['intervalSec', ['原声碎碎念', '间隔', '75 秒'], null, 150],
	['scale', ['模型大小', 'x0.5'], 150, 1.5],
	['skin', ['2D live 形象', bank.skins[0].name], bank.skins[1].id, bank.skins[1].id],
];

run({
	...Object.fromEntries(changedFields.map(([field, path, key, value]) => [
		'跨卡保存后旧菜单不覆盖 ' + field, async f => {
			const panel = await twoCards(f);
			const old = menuLeaf(f, ...path);
			if (key === null) panel().find(n => n['aria-label'] === '间隔').onChange({ target: { value } });
			else panel().find(n => n.key === key).onClick();
			await f.settle();
			assert.equal(JSON.parse(posts(f)[0].options.body)[field], value);
			await posts(f)[0].reply(snapshot({ enabled: false, [field]: value }, 2));
			await f.settle();
			assert(old.parentNode.parentNode.parentNode === f.body);
			old.dispatch('click'); await f.settle();
			assert.equal(posts(f).length, 1);
			assert.equal(f.audioPlays.length, 0);
			assert.deepEqual(f.errors, []);
		}
	])),
	async '跨卡在途写入前后打开的菜单都不能排队覆盖，重开仍可保存'(f) {
		const panel = await twoCards(f);
		const old = menuLeaf(f, ...voiceMenu);
		panel().find(n => n.key === 'voiceLangen').onClick();
		await f.settle();
		old.dispatch('click'); await f.settle();
		menuLeaf(f, ...voiceMenu).dispatch('click'); await f.settle();
		await posts(f)[0].reply(snapshot({ enabled: false, voiceLang: 'en' }, 2)); await f.settle();
		assert.equal(posts(f).length, 1);
		menuLeaf(f, ...voiceMenu).dispatch('click'); await f.settle();
		assert.equal(posts(f).length, 2);
		assert.equal(JSON.parse(posts(f)[1].options.body).voiceLang, 'ja');
		assert.deepEqual(f.errors, []);
	},
	async '换存储后原值和版本完全相同，旧菜单仍失效，新菜单写入新域'(f) {
		await start(f, cards[0]);
		await indexes(f)[0].reply(bank);
		await finishPrefs(f, { enabled: false });
		const old = menuLeaf(f, ...voiceMenu);
		await update(f, cards[0], cards[1]);
		await indexes(f)[1].reply(bank);
		await f.pending('voice-prefs-v2')[0].reply({ ...snapshot({ enabled: false }), storeEpoch: 'second' });
		await f.settle();
		old.dispatch('click'); await f.settle();
		clean(f);
		menuLeaf(f, ...voiceMenu).dispatch('click'); await f.settle();
		assert.equal(posts(f).length, 1);
		assert.equal(JSON.parse(posts(f)[0].options.body).__prefsStoreEpoch, 'second');
	},
	async '跨卡改大小不影响仍有效的配音选择，已关闭的菜单不能二次提交'(f) {
		const panel = await twoCards(f);
		const held = menuLeaf(f, ...voiceMenu);
		panel().find(n => n.key === 150).onClick(); await f.settle();
		await posts(f)[0].reply(snapshot({ enabled: false, scale: 1.5 }, 2)); await f.settle();
		held.dispatch('click'); await f.settle();
		assert.equal(posts(f).length, 2);
		await posts(f)[1].reply(snapshot({ enabled: false, scale: 1.5, voiceLang: 'ja' }, 3)); await f.settle();
		held.dispatch('click'); await f.settle();
		assert.equal(posts(f).length, 2);
		assert.deepEqual(f.errors, []);
	},
	async '刷新首读中打开菜单，读回关后点旧项不能反向写开，重开才允许切换'(f) {
		await start(f, cards[0]);
		await indexes(f)[0].reply(bank);
		const held = menuFor(f);
		await f.advance(1400);
		await prefs(f)[0].reply(snapshot({ enabled: false }));
		await f.settle();
		held.voice.dispatch('click'); await f.settle();
		clean(f);
		assert.equal(held.text, '原声碎碎念：读取中');
		const fresh = menuFor(f);
		assert.equal(fresh.text, '原声碎碎念：关');
		fresh.voice.dispatch('click'); await f.settle();
		assert.equal(posts(f).length, 1);
		assert.equal(JSON.parse(posts(f)[0].options.body).enabled, true);
		await posts(f)[0].reply(snapshot({ enabled: true }, 2)); await f.settle();
		const second = menuFor(f);
		assert.equal(second.text, '原声碎碎念：开');
		second.voice.dispatch('click'); await f.settle();
		assert.equal(posts(f).length, 2);
		assert.equal(JSON.parse(posts(f)[1].options.body).enabled, false);
		assert.deepEqual(f.errors, []);
	},
	async '索引失败可以从面板重新读取，连点一次发起，空库可用默认值'(f) {
		await start(f, cards[0]);
		await indexes(f)[0].headers(503); await f.settle();
		assert.equal(prefs(f).length, 0);
		assert.equal(menuFor(f).text, '原声碎碎念：未确认');
		const panel = await showSettings(f);
		const retry = panel().find(n => n.children === '重新读取' && n.onClick);
		assert(retry); retry.onClick(); retry.onClick(); await f.settle();
		assert.equal(indexes(f).length, 2);
		assert.equal(menuFor(f).text, '原声碎碎念：读取中');
		await indexes(f)[1].reply(bank);
		assert.equal(prefs(f).length, 1);
		await prefs(f)[0].reply({ ok: true, status: 'missing', rev: 0, instanceId: 'i', storeEpoch: 's' });
		await f.settle();
		assert.equal(menuFor(f).text, '原声碎碎念：开');
		assert(panel().some(n => n['aria-label'] === '定时播放' && n['aria-checked'] === true));
		clean(f);
	},
	async '另一张卡改了开关，旧菜单不能把已关闭的开关重新打开'(f) {
		await start(f, cards[0], cards[1]);
		await indexes(f)[0].reply(bank);
		await finishPrefs(f, { enabled: true });
		const other = await showSettings(f, 1);
		const held = menuFor(f);
		assert.equal(held.text, '原声碎碎念：开');
		other().find(n => n['aria-label'] === '定时播放').onClick();
		await f.settle(); assert.equal(posts(f).length, 1);
		await posts(f)[0].reply(snapshot({ enabled: false }, 2)); await f.settle();
		held.voice.dispatch('click'); await f.settle();
		assert.equal(posts(f).length, 1);
		assert.equal(menuFor(f).text, '原声碎碎念：关');
		assert.deepEqual(f.errors, []);
	},
	async '首读和双超时期间锁定远端编辑，保留音量与静音，手动恢复后可编辑'(f) {
		await start(f, cards[0]);
		const panel = await showSettings(f);
		const field = label => panel().find(n => n['aria-label'] === label);
		const slide = () => field('间隔');
		const chip = () => panel().find(n => n.children === '日本語' && n.onClick);
		assert.equal(slide().disabled, true);
		assert.equal(chip().disabled, true);
		assert(panel().some(n => n.children === '读取中'));
		await indexes(f)[0].reply(bank);
		for (const ms of [2000, 2000]) { await f.advance(ms); await f.settle(); }
		assert.equal(slide().disabled, true);
		assert.equal(chip().disabled, true);
		assert(panel().some(n => n.type === 'checkbox' && n.disabled === true));
		assert(panel().some(n => n.type === 'range' && !n.disabled && n !== slide()));
		assert(panel().some(n => n.role === 'switch' && !n.disabled));
		slide().onChange({ target: { value: '120' } }); chip().onClick(); await f.settle();
		assert.equal(slide().value, 90); assert.equal(prefs(f).length, 2);
		const m = menuFor(f);
		assert.equal(m.text, '原声碎碎念：未确认');
		m.voice.dispatch('click'); await f.settle();
		assert.equal(prefs(f).length, 3);
		await prefs(f)[2].reply(snapshot({ enabled: false, intervalSec: 105 })); await f.settle();
		assert.equal(slide().value, 105); assert(!slide().disabled && !chip().disabled);
		clean(f);
	},
	async '首读 v2 挂起 2 秒只补读一次，迟到的旧响应不能覆盖已确认的关'(f) {
		await start(f, cards[0]);
		await indexes(f)[0].reply(bank);
		const first = prefs(f)[0];
		await first.headers();
		await f.advance(1999);
		assert.equal(prefs(f).length, 1);
		await f.advance(1); await f.settle();
		assert.equal(first.signal.aborted, true);
		assert.equal(prefs(f).length, 2);
		await prefs(f)[1].reply(snapshot({ enabled: false, lines: [0] }));
		await first.body(snapshot({ enabled: true, lines: [0] }));
		await f.settle(); await f.advance(15000);
		assert.equal(prefs(f).length, 2);
		assert.equal(f.audioPlays.length, 0);
		clean(f);
	},
	async '首读两次超时后开关改为重新读取，不写默认值，手动读回后恢复关闭状态'(f) {
		await start(f, cards[0]);
		await indexes(f)[0].reply(bank);
		for (const ms of [2000, 2000, 15000]) { await f.advance(ms); await f.settle(); }
		assert.equal(prefs(f).length, 2);
		assert.equal(f.audioPlays.length, 0);
		const hit = f.nodes().find(n => n.onContextMenu);
		hit.onContextMenu({ clientX: 80, clientY: 90, preventDefault() {}, stopPropagation() {} });
		const menu = f.body.children.find(n => n.className === 'dsh-pet-menu');
		menu.firstChild.children.find(n => n.firstChild.textContent === '设置面板').dispatch('click');
		await f.settle();
		const panel = () => f.panelNodes(cards[0].id);
		const action = panel().find(n => n.children === '重新读取' && n.onClick);
		assert(action, '不能把默认的开当作读取结果');
		action.onClick(); action.onClick(); await f.settle();
		assert.equal(prefs(f).length, 3);
		await prefs(f)[2].reply(snapshot({ enabled: false }));
		await f.settle();
		assert(panel().some(n => n['aria-label'] === '定时播放' && n['aria-checked'] === false));
		clean(f);
	},
	async '卸载和宿主明确拒绝时不追加超时补读'(f) {
		await start(f, cards[0]);
		await indexes(f)[0].reply(bank);
		await update(f);
		await f.advance(2000); await f.settle();
		assert.equal(prefs(f).length, 1);
		await update(f, cards[0]);
		await indexes(f)[1].reply(bank);
		await prefs(f)[1].headers(503);
		await f.settle(); await f.advance(5000);
		assert.equal(prefs(f).length, 2);
		clean(f);
	},
	async '四张网页卡共读索引，正文完成后分别读偏好'(f) {
		await start(f, ...cards);
		assert.equal(f.cardKeys().length, 4);
		assert.equal(indexes(f).length, 1);
		const req = indexes(f)[0];
		assert.equal(req.options.cache, 'no-store');
		await req.headers();
		assert.equal(prefs(f).length, 0);
		await req.body(bank);
		assert.equal(prefs(f).length, 4);
		await finishPrefs(f, { enabled: true, skin: 'official', lines: [0], voiceLang: 'ja' });
		await f.advance(12000);
		assert.deepEqual(f.audioPlays.map(a => a.src.split('/official/')[1]), [bank.lines[0].f.ja, bank.lines[0].f.ja]);
		clean(f);
	},
	async '头与正文之间新增、移除卡片，不取消其他卡的读取'(f) {
		await start(f, cards[0], cards[1]);
		const r = indexes(f)[0];
		await r.headers();
		await update(f, ...cards.slice(0, 3));
		await update(f, cards[1], cards[2]);
		assert.equal(indexes(f).length, 1);
		assert.equal(r.signal.aborted, false);
		await r.body(bank);
		assert.equal(prefs(f).length, 2);
		clean(f);
	},
	async '另一页面独立读取，成功后重挂不缓存结果'(f) {
		const other = fixture();
		try {
			await start(f, cards[0]);
			await start(other, cards[0]);
			assert.equal(indexes(f).length, 1);
			assert.equal(indexes(other).length, 1);
			await indexes(f)[0].reply(bank);
			assert.equal(prefs(f).length, 1);
			assert.equal(prefs(other).length, 0);
			await update(f);
			await update(f, cards[0]);
			assert.equal(indexes(f).length, 2);
			await indexes(other)[0].reply(bank);
			assert.equal(prefs(other).length, 1);
			clean(f);
			clean(other);
		} finally {
			other.cleanup();
		}
	},
	async '失败后重挂可重试，空数组有效，错误内容不写入日志'(f) {
		const failures = [
			r => r.reject(),
			r => r.headers(500),
			async r => { await r.headers(); await r.rejectBody(); },
			r => r.reply({ error: 'private-detail' }),
			r => r.reply({ lines: {} })
		];
		await start(f, cards[0], cards[1]);
		for (const [i, fail] of failures.entries()) {
			assert.equal(indexes(f).length, i + 1);
			await fail(indexes(f)[i]);
			assert.equal(prefs(f).length, 0);
			await update(f);
			await update(f, cards[0], cards[1]);
		}
		assert.ok(!f.warnings.some(line => line.includes('private-detail')));
		assert.equal(indexes(f).length, failures.length + 1);
		await indexes(f).at(-1).reply({ lines: [] });
		assert.equal(prefs(f).length, 2);
		clean(f);
	},
	async '头和正文分别挂起至八秒，忽略取消的旧响应不会占用或清空新槽'(f) {
		await start(f, cards[0]);
		for (const headerReceived of [false, true]) {
			const before = prefs(f).length;
			const old = indexes(f).at(-1);
			if (headerReceived) await old.headers();
			await f.advance(7999);
			assert.equal(old.signal.aborted, false);
			await f.advance(1);
			assert.equal(old.signal.aborted, true);
			const n = indexes(f).length;
			await update(f, cards[0], cards[1]);
			assert.equal(indexes(f).length, n + 1);
			if (!headerReceived) await old.headers();
			await old.body(bank);
			assert.equal(prefs(f).length, before, '原卡仍在，但旧响应已经过期');
			await update(f, cards[0], cards[1], cards[2]);
			assert.equal(indexes(f).length, n + 1);
			await indexes(f).at(-1).reply(bank);
			assert.equal(prefs(f).length, before + 2);
			await finishPrefs(f, { enabled: false });
			await update(f);
			if (!headerReceived) await update(f, cards[0]);
		}
		clean(f);
	},
	async '全部卸载后旧请求正常结算，切双端、桌面、网页不恢复旧热身'(f) {
		const web = cards[0];
		await start(f, web);
		await update(f);
		await indexes(f)[0].reply(bank);
		assert.equal(prefs(f).length, 0);
		for (const display of ['web', 'both', 'desktop', 'web']) {
			await update(f, { ...web, display });
			if (display !== 'desktop') {
				await indexes(f).at(-1).reply(bank);
				await finishPrefs(f, { enabled: true, lines: [1], voiceLang: 'en' });
			}
			if (display !== 'web') await f.advance(12000);
			assert.equal(f.audioPlays.length, 0);
		}
		assert.equal(indexes(f).length, 4);
		await f.advance(12000);
		assert.equal(f.audioPlays.length, 1);
		assert.ok(f.audioPlays[0].src.endsWith(bank.lines[1].f.en));
		clean(f);
	},
	async '两卡设置面板共用冻结索引，切语言与形象、勾选和试听保持台词编号'(f) {
		await start(f, cards[0], cards[1]);
		await indexes(f)[0].reply(bank);
		const values = { enabled: false, skin: 'official', lines: null };
		await finishPrefs(f, values);
		clean(f);
		for (const hit of f.nodes().filter(n => n.onContextMenu)) {
			hit.onContextMenu({ clientX: 80, clientY: 90, preventDefault() {}, stopPropagation() {} });
			const menu = f.body.children.find(n => n.className === 'dsh-pet-menu');
			const item = menu.firstChild.children.find(n => n.firstChild.textContent === '设置面板');
			item.dispatch('click');
			await f.settle();
		}
		const panel = i => f.panelNodes(cards[i].id);
		// 面板中闲暇动画也使用 cv-lines。按带试听按钮的原声行定位。
		const rows = i => panel(i).find(n => n.className === 'cv-lines' && n.children[0]?.className === 'cv-row').children;
		for (const i of [0, 1]) {
			assert.deepEqual(Array.from(rows(i).slice(31, 35), row => row.key), [31, 32, 76, 33]);
		}
		let rev = 1;
		async function save(patch) {
			await f.settle();
			const posts = f.calls('voice-prefs-v2', 'POST');
			assert.equal(posts.length, rev);
			const body = JSON.parse(posts.at(-1).options.body);
			for (const [key, value] of Object.entries(patch)) assert.deepEqual(body[key], value);
			await posts.at(-1).reply(snapshot(Object.assign(values, patch), ++rev));
			await f.settle();
		}
		panel(0).find(n => n.key === 'voiceLangja').onClick();
		await save({ voiceLang: 'ja' });
		const skin = bank.skins.find(s => s.id !== 'official');
		panel(1).find(n => n.key === skin.id).onClick();
		await save({ skin: skin.id });
		const line = i => rows(i).find(row => row.key === 76);
		line(0).children[0].children[0].onChange();
		await save({ lines: bank.lines.map((_, i) => i).filter(i => i !== 76) });
		assert.equal(line(1).children[0].children[0].checked, false);
		line(1).children[1].onClick();
		assert.equal(f.audioPlays.length, 1);
		assert.ok(f.audioPlays[0].src.endsWith(bank.lines[76].f.ja));
		assert.equal(indexes(f).length, 1);
		assert.deepEqual(f.errors, []);
	},
});
