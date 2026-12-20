// 按真实语音库校验选片，不启动播放、网络和持久化。
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const read = file => fs.readFileSync(path.join(__dirname, '../runtime/electron-helper/voice', file), 'utf8');
const ctx = { window: {}, document: {}, location: { href: 'file:///voice.js', search: '' }, URL, URLSearchParams };
vm.runInNewContext(read('voice-index.js'), ctx);
const voice = read('voice.js');
const boot = voice.indexOf('  // ---------- 启动 ----------');
if (boot < 0) throw Error('找不到语音初始化边界');
vm.runInNewContext(voice.slice(0, boot) + '})();', ctx);
let pass = 0, fail = 0;
function expect(text, ...ids) {
	const actual = ctx.window.__columbinaVoice.plan(text);
	if (actual.join() === ids.join()) pass++;
	else {
		fail++;
		console.error('FAIL', text, '期望', ids, '得到', actual);
	}
}

// 整段先于分句与通用问候。含标点的跨句感谢也只能选自己一次。
for (const [id, text] of ctx.window.__COLUMBINA_VOICE.clips) expect(text, id);
for (const text of [
	'我不放心。', '别去吧。', '我不想和你一起做坏事。', '我拒绝。', '不是我的错。',
	'我不是哥伦比娅。', '她说“谢谢你”。', '他说谢谢，我没听清。', '他问：“你好！谢谢你！再见！”',
	'这不是我的故事。', '我想听听你的故事。', '你想听我的故事吗？', '他说，我来讲讲我的故事。',
	'我忽然想起一首歌。', '谷歌浏览器开着。', '我昨晚做梦了。', '今晚有月亮吗？', '月光',
	'你在想什么呢？又在看什么呢？', '我在等你呢！', '你叫什么？', '你没事吧？', '没事？', '没问题？', '谢谢你？',
	'请放心？', '好棒呀！', '花真漂亮！', '你真厉害！', '杯子还不满。', '也许会下雨。', '稍等一下！', '正在下雨。',
	'还没完成。', '已经完成了。', '太好了！', '晚安', '你好好休息。', '行星好远。', '你好像见过我', '行',
	'你好！请看 https://example.invalid/', '这是命令。谢谢。', '你好！' + '甲'.repeat(277) + '命令',
	'甲'.repeat(275) + '。我的故事不是这样的', '他问“' + '甲'.repeat(260) + '。谢谢你。' + '乙'.repeat(50) + '”',
	'等候。无声。星空。小溪。欢迎回家。', 'Thank you!', 'おやすみ。',
]) expect(text);

for (const [text, id] of [
	['月亮今天也在听我们说话。', 'c1750'], ['月亮好漂亮呢！', 'c1750'], ['这是我的故事。', 'c1630'],
	['我来讲讲自己的故事。', 'c1630'], ['月亮真圆，我来讲讲我的故事。', 'c1630'],
	['没有关系。', 'c0720'], ['不要担心。', 'c1306'], ['当然不行。', 'c0475'],
	['要不要玩玩看呢？', 'c0128'], ['这样做对不对？', 'c0769'], ['对吗？', 'c0241'],
	['对不对？对不对？', 'c0769'], ['谢谢你。谢谢你！', 'c0061'], ['早安呀！', 'c0092'],
	['你好像卡住了。', 'c0233'], ['对不起。', 'c0776'], ['没问题！', 'c1188'],
	['请看 test.json。你好！', 'c0092'], ['我不放心。谢谢你！', 'c0061'],
	['稍等片刻，我这就去。今天真是谢谢你了。', 'c0061'], ['好。行。嗯。好。谢谢。', 'c0120'],
]) expect(text, id);
expect('你好！谢谢你！', 'c0092', 'c0061');
expect('还想再见一面。谢谢大家！', 'c0932', 'c0450');
expect('我想好了。谢谢你。再见！', 'c0436', 'c0061');
require('./_done.cjs')(pass, fail);
