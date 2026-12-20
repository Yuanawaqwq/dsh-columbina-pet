// 同一份素材索引，在两个点击入口逐张核对动作、配文和气泡图，不让切形象后沿用旧池。
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const read = rel => fs.readFileSync(path.join(__dirname, '..', rel), 'utf8').replace(/\r\n/g, '\n');
const voice = read('runtime/electron-helper/voice/voice.js');
const client = read('lib/client.js');
const bank = require('../lib/voice-pack.js').readVoiceIndex(path.join(__dirname, '../runtime/electron-helper/voice/voice-index.js'));
const draws = [];
let random = 0;
const math = Object.create(Math);
math.random = () => random;
const sprite = {
	showWhisper(text, image, url, ms, anim, preview) {
		assert(!image && !url && anim === false);
		draws.push({ text, preview });
	},
	playOnce(clip) { if (draws.length) draws.at(-1).clip = clip; },
	renderBubble() {}
};
const ctx = {
	window: { __COLUMBINA_VOICE: bank }, Math: math, sprites: [sprite], URL, URLSearchParams,
	location: { search: '' }, document: { getElementById: () => ({}), querySelector: () => null },
	setInterval() {}, clearInterval() {}, setTimeout() {}, clearTimeout() {}
};
vm.runInNewContext(voice.slice(0, voice.indexOf('  // ---------- 启动 ----------')) +
	'window.selectSkin = id => applySkin(id, {persist:false}); })();', ctx);
const desktop = ctx.window.__columbinaVoice;
const web = {
	wvIndexRef: { current: bank }, wvRecentRef: { current: [] }, Math: math,
	triggerWhisper: sprite.showWhisper
};
const start = client.indexOf('//#region pet/stickers');
const code = (start < 0 ? '' : client.slice(start, client.indexOf('//#endregion', start))) +
	client.slice(client.indexOf('const playWebSticker ='), client.indexOf('const playManualWebLine =')) +
	'\nthis.click = playWebSticker;';
vm.runInNewContext(code, web);
let pass = 0;
for (const skin of [...bank.skins, bank.skins[0]]) {
	draws.length = 0;
	assert(ctx.window.selectSkin(skin.id));
	web.skinId = skin.id;
	const expected = bank.stickers.filter(it => skin.pool.includes(it.clip));
	assert.equal(expected.length, skin.pool.length);
	assert.equal(desktop.stickerPool(), expected.length, skin.id);
	for (const [i, { clip, text }] of expected.entries()) {
		random = (i + 0.5) / expected.length;
		web.wvRecentRef.current = [];
		draws.length = 0;
		assert(desktop.idleTime());
		web.click();
		assert.deepEqual(draws, [{ clip, text, preview: clip }, { text, preview: clip }], skin.id + ' ' + i);
		pass++;
	}
	web.wvRecentRef.current = expected.map(it => 'sticker:' + it.clip);
	web.click();
	assert(skin.pool.includes(draws.at(-1).preview), '去重耗尽也不跨形象');
	pass++;
}
const empty = { id: 'empty', tree: { idle: ['missing'] }, pool: ['missing'] };
bank.skins.push(empty);
draws.length = 0;
assert(ctx.window.selectSkin(empty.id));
web.skinId = empty.id;
assert.equal(desktop.idleTime(), false);
web.click();
assert.deepEqual(draws, []);
require('./_done.cjs')(pass + 1, 0);
