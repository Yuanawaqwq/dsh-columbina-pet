'use strict';
// C 阶段专用夹具：把真实的 lib/client.js 放进 vm，配一个足够小的 DOM + 迷你 React 运行时，
// 让 PetMulti 真正渲染出 PetCard（B 的 _web-pet-fixture.cjs 只挂到 PetMulti，卡片副作用不会跑）。
// 这样「触发一次碎碎念」的观察点就是真实副作用：console.log 的 whisper 行 + body 上的字幕浮层。
// 环境变量 DSH_PET_WEB_CLIENT 可指向另一份 client.js（用来对旧实现做失败对照）。
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');

const sourcePath = process.env.DSH_PET_WEB_CLIENT || path.join(__dirname, '../lib/client.js');
const source = fs.readFileSync(sourcePath, 'utf8');
const flush = () => new Promise(resolve => setImmediate(resolve));

// 真配置的 main 段做底（动画池/字体/物理参数齐全），只替换 pets。
const baseMain = (() => {
	const raw = fs.readFileSync(path.join(__dirname, '../assets/config.jsonc'), 'utf8').replace(/^\s*\/\/.*$/gm, '');
	return JSON.parse(raw);
})();
function pet(name = 'A', display = 'web', id = 'p', extra = {}) {
	return { ...baseMain.pets[0], name, display, id, size: 160, balanceEnabled: false, whisperEnabled: true,
		position: { corner: 'bottom-right', marginX: 10, marginY: 10 }, ...extra };
}
const config = (...pets) => ({ main: { ...baseMain, pets } });
/** 一份状态帧。pets 条目可以是一条 say 叶子（{counter,data} 快捷写法，自动包成 {say:叶子}），
*  也可以是完整的 {say, anim, position, throw, lock} 叶子集合。opts.configCounter 默认 0（首帧不触发 reload）；
*  opts.sections 可附带 workStatus 等全局带计数叶子。 */
function snapshot(counter, pets = {}, opts = {}) {
	const configCounter = typeof opts === 'number' ? opts : (opts.configCounter ?? 0);
	const sectionsExtra = typeof opts === 'object' && opts !== null ? (opts.sections ?? {}) : {};
	const leaves = {};
	for (const [id, value] of Object.entries(pets)) {
		leaves[id] = value && typeof value === 'object' && ('counter' in value || 'data' in value) && !('say' in value) ? { say: value } : value;
	}
	return { counter, sections: { config: { counter: configCounter, data: {} }, ...sectionsExtra }, pets: leaves };
}
const sayLeaf = (counter, data) => ({ counter, data });
const sayText = (counter, text, extra = {}) => sayLeaf(counter, { text, ...extra });

class ClassList {
	constructor() { this.set = new Set(); }
	add(...names) { for (const n of names) this.set.add(n); }
	remove(...names) { for (const n of names) this.set.delete(n); }
	toggle(name, force) { const on = force === undefined ? !this.set.has(name) : !!force; if (on) this.set.add(name); else this.set.delete(name); return on; }
	contains(name) { return this.set.has(name); }
	toString() { return [...this.set].join(' '); }
}
class FakeEl {
	constructor(tag) {
		this.tagName = String(tag).toUpperCase(); this.nodeName = this.tagName; this.nodeType = 1;
		this.style = { setProperty(k, v) { this[k] = v; }, removeProperty(k) { delete this[k]; }, cssText: '' };
		this.classList = new ClassList(); this.children = []; this.parentNode = null; this.attributes = {};
		this.listeners = {}; this.textContent = ''; this.dataset = {}; this._className = '';
		this.hidden = false; this.open = false; this.duration = 0; this.currentTime = 0; this.paused = true;
		this.muted = true; this.loop = false; this.readyState = 0; this.videoWidth = 640; this.videoHeight = 360;
		this.width = 640; this.height = 360; this.error = null; this.src = ''; this.volume = 1;
	}
	get className() { return this._className; }
	set className(v) { this._className = String(v); this.classList = new ClassList(); for (const c of String(v).split(/\s+/)) if (c) this.classList.add(c); }
	appendChild(c) { if (c.parentNode) c.parentNode.removeChild(c); c.parentNode = this; this.children.push(c); return c; }
	removeChild(c) { const i = this.children.indexOf(c); if (i >= 0) this.children.splice(i, 1); c.parentNode = null; return c; }
	remove() { if (this.parentNode) this.parentNode.removeChild(this); }
	insertBefore(c, ref) { if (c.parentNode) c.parentNode.removeChild(c); const i = ref ? this.children.indexOf(ref) : -1; c.parentNode = this; if (i >= 0) this.children.splice(i, 0, c); else this.children.push(c); return c; }
	prepend(c) { return this.insertBefore(c, this.children[0] || null); }
	append(...cs) { for (const c of cs) if (c && typeof c === 'object') this.appendChild(c); }
	replaceChildren(...cs) { for (const c of [...this.children]) this.removeChild(c); this.append(...cs); }
	get firstChild() { return this.children[0] || null; }
	get lastChild() { return this.children[this.children.length - 1] || null; }
	get isConnected() { let p = this; while (p.parentNode) p = p.parentNode; return p === this._body; }
	setAttribute(k, v) { this.attributes[k] = String(v); if (k === 'src') this.src = String(v); if (k === 'class') this.className = String(v); }
	getAttribute(k) { return k in this.attributes ? this.attributes[k] : null; }
	removeAttribute(k) { delete this.attributes[k]; }
	hasAttribute(k) { return k in this.attributes; }
	addEventListener(t, fn) { (this.listeners[t] ||= []).push(fn); }
	removeEventListener(t, fn) { const a = this.listeners[t]; if (a) { const i = a.indexOf(fn); if (i >= 0) a.splice(i, 1); } }
	dispatch(t, ev = {}) { for (const fn of [...(this.listeners[t] || [])]) fn({ target: this, currentTarget: this, preventDefault() {}, stopPropagation() {}, ...ev }); }
	querySelector() { return null; }
	querySelectorAll() { return []; }
	getBoundingClientRect() { return { left: 100, top: 100, right: 260, bottom: 260, width: 160, height: 160, x: 100, y: 100 }; }
	getContext() { return new Proxy({}, { get: (t, k) => k === 'measureText' ? () => ({ width: 10 }) : k === 'createLinearGradient' || k === 'createRadialGradient' ? () => ({ addColorStop() {} }) : k === 'getImageData' ? () => ({ data: new Uint8ClampedArray(4) }) : () => {} }); }
	play() { this.paused = false; return Promise.resolve(); }
	pause() { this.paused = true; }
	load() {} focus() {} blur() {} click() {} showModal() { this.open = true; } close() { this.open = false; } showPopover() {} hidePopover() {}
	scrollIntoView() {} setPointerCapture() {} releasePointerCapture() {} animate() { return { cancel() {}, finished: Promise.resolve(), onfinish: null }; }
	get offsetWidth() { return 160; } get offsetHeight() { return 160; } get clientWidth() { return 160; } get clientHeight() { return 160; }
	get scrollHeight() { return 160; } get scrollTop() { return 0; } set scrollTop(_v) {}
}

function fixture({ videoRefs = false } = {}) {
	const logs = [], warnings = [], errors = [], requests = [], timers = new Set(), views = [];
	let timerSeq = 0, now = Date.now();
	function setTimer(fn, ms) { const id = ++timerSeq; timers.add({ id, at: now + Math.max(0, Number(ms) || 0), fn }); return id; }
	function clearTimer(id) { for (const t of timers) if (t.id === id) timers.delete(t); }
	async function advance(ms) {
		const end = now + ms;
		for (;;) {
			const task = [...timers].sort((a, b) => a.at - b.at)[0];
			if (!task || task.at > end) break;
			timers.delete(task);
			now = task.at;
			try { task.fn(); } catch (e) { errors.push(e); }
			await flush();
		}
		now = end;
	}
	const audioPlays = [];
	class FakeAudio extends FakeEl {
		constructor(src) { super('audio'); this.src = src; }
		play() { audioPlays.push(this); return super.play(); }
	}
	const body = new FakeEl('body');
	const rootEl = new FakeEl('div'); rootEl.className = 'dsh-pet-root'; rootEl.setAttribute('data-dsh-pet-root', '1'); body.appendChild(rootEl);
	const htmlEl = new FakeEl('html'), headEl = new FakeEl('head');
	for (const el of [body, rootEl, htmlEl, headEl]) el._body = body;
	const storageData = new Map();
	const localStorage = { getItem: k => storageData.has(String(k)) ? storageData.get(String(k)) : null, setItem: (k, v) => { storageData.set(String(k), String(v)); }, removeItem: k => { storageData.delete(String(k)); }, clear: () => storageData.clear(), key: i => [...storageData.keys()][i] ?? null, get length() { return storageData.size; } };
	const winListeners = {}, docListeners = {};
	const getComputedStyle = () => ({ getPropertyValue: () => '', width: '160px', height: '90px' });
	const windowStub = {
		innerWidth: 1280, innerHeight: 800, devicePixelRatio: 1, location: { href: 'http://127.0.0.1/', protocol: 'http:', hostname: '127.0.0.1', origin: 'http://127.0.0.1' },
		setTimeout: (fn, ms) => setTimer(fn, ms), clearTimeout: clearTimer, setInterval: (fn, ms) => setTimer(fn, ms), clearInterval: clearTimer,
		requestAnimationFrame: fn => setTimer(fn, 16), cancelAnimationFrame: clearTimer,
		addEventListener(t, fn) { (winListeners[t] ||= []).push(fn); }, removeEventListener(t, fn) { const a = winListeners[t]; if (a) { const i = a.indexOf(fn); if (i >= 0) a.splice(i, 1); } },
		dispatchEvent() { return true; }, matchMedia: () => ({ matches: false, media: '', addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} }),
		getComputedStyle, localStorage, navigator: { userAgent: 'node-card-fixture', language: 'zh-CN', languages: ['zh-CN'], onLine: true, platform: 'Win32', hardwareConcurrency: 4, sendBeacon: () => true },
		performance: { now: () => now }, isSecureContext: true, Audio: FakeAudio, Image: FakeEl,
		AudioContext: class { createGain() { return { connect() {}, gain: { value: 1, setValueAtTime() {}, linearRampToValueAtTime() {} } }; } createOscillator() { return { connect() {}, start() {}, stop() {}, type: '', frequency: { value: 440, setValueAtTime() {} } }; } get destination() { return {}; } get currentTime() { return 0; } close() {} resume() {} },
		speechSynthesis: { speak() {}, cancel() {}, getVoices: () => [], addEventListener() {} }, SpeechSynthesisUtterance: class {},
	};
	const documentStub = {
		body, documentElement: htmlEl, head: headEl, hidden: false, visibilityState: 'visible', readyState: 'complete', hasFocus: () => true, activeElement: body,
		createElement: tag => Object.assign(new FakeEl(tag), { _body: body }), createElementNS: (_ns, tag) => Object.assign(new FakeEl(tag), { _body: body }), createTextNode: t => Object.assign(new FakeEl('#text'), { textContent: String(t), _body: body }),
		querySelector: sel => (sel === '.dsh-pet-root' || sel === '[data-dsh-pet-root]') ? rootEl : null, querySelectorAll: () => [], getElementById: () => null,
		addEventListener(t, fn) { (docListeners[t] ||= []).push(fn); }, removeEventListener(t, fn) { const a = docListeners[t]; if (a) { const i = a.indexOf(fn); if (i >= 0) a.splice(i, 1); } },
		dispatchEvent() { return true; },
	};
	windowStub.window = windowStub; windowStub.document = documentStub; windowStub.self = windowStub;

	function fetch(url, options = {}) {
		const route = String(url).split('?')[0].split('/').at(-1);
		if (route === 'meta' || route === 'models') return Promise.resolve({ ok: true, status: 200, json: async () => null, text: async () => '' });
		if (route === 'healthz') return Promise.resolve({ ok: true, status: 200, json: async () => ({ ok: true }) });
		const head = Promise.withResolvers(), bodyP = Promise.withResolvers();
		const req = { url: String(url), route, method: options.method || 'GET', options, done: false, aborted: false, signal: options.signal,
			async headers(status = 200) { req.done = true; head.resolve({ status, ok: status >= 200 && status < 300, json: () => bodyP.promise, text: async () => '' }); await flush(); },
			async body(value) { bodyP.resolve(value); await flush(); },
			async rejectBody() { bodyP.reject(new SyntaxError('坏 JSON')); await flush(); },
			async reply(value, status) { await this.headers(status); await this.body(value); },
			async reject() { req.done = true; head.reject(new Error('断连')); await flush(); },
		};
		requests.push(req); // 与 B 夹具一致：故意无视 abort，检验失效结果不能提交。
		return head.promise;
	}
	const calls = (route, method) => requests.filter(r => (route === undefined || r.route === route) && (method === undefined || r.method === method));
	const pending = route => requests.filter(r => r.route === route && !r.done);
	const context = vm.createContext({
		AbortController, AbortSignal, fetch, views, console: {
			log: (...args) => { logs.push(args.map(String).join(' ')); },
			info: (...args) => { logs.push(args.map(String).join(' ')); },
			warn: (...args) => { warnings.push(args.map(String).join(' ')); },
			error: (...args) => { errors.push(args.map(a => a && a.stack ? a.stack : String(a)).join(' ')); },
		},
		document: documentStub, window: windowStub, navigator: windowStub.navigator, localStorage, location: windowStub.location,
		setTimeout: windowStub.setTimeout, clearTimeout: clearTimer, setInterval: windowStub.setInterval, clearInterval: clearTimer,
		requestAnimationFrame: windowStub.requestAnimationFrame, cancelAnimationFrame: clearTimer, performance: windowStub.performance,
		getComputedStyle, Audio: FakeAudio, Image: FakeEl, crypto: globalThis.crypto,
	});
	context.globalThis = context;
	const end = source.indexOf('function makeFactory()');
	assert.ok(end > 0, '找不到网页实现');
	vm.runInContext(source.slice(0, end) + [
		'watchWhisperView = (_, ids) => { views.push(ids); };',
		'globalThis.api = { makePetUI, makePetConfigSection, petBridge };',
		'})();',
	].join('\n'), context);
	const { makePetUI, petBridge } = context.api;

	// 迷你 React：每个函数组件一个实例，hooks 槽独立，effect 按 deps 比较，卸载跑 cleanup。
	function makeInstance(renderFn, key) { return { renderFn, key, hooks: [], pending: [], index: 0, mounted: true, tree: null }; }
	let currentInst = null;
	const rt = {
		h(tag, props) {
			if (videoRefs && tag === 'video' && props.ref && !props.ref.current) props.ref.current = new FakeEl(tag);
			return { tag, ...props };
		}, t: k => k,
		useState(init) { const inst = currentInst, i = inst.index++; if (!(i in inst.hooks)) inst.hooks[i] = typeof init === 'function' ? init() : init; return [inst.hooks[i], v => { inst.hooks[i] = typeof v === 'function' ? v(inst.hooks[i]) : v; }]; },
		useRef(init) { const inst = currentInst, i = inst.index++; if (!(i in inst.hooks)) inst.hooks[i] = { current: init }; return inst.hooks[i]; },
		useCallback(fn, deps) { const slot = rt.useRef(null); if (!slot.current || !deps || deps.some((x, j) => !Object.is(slot.current.deps[j], x))) slot.current = { fn, deps }; return slot.current.fn; },
		useEffect(fn, deps) { const inst = currentInst, i = inst.index++; inst.pending.push({ i, fn, deps }); },
	};
	function renderInst(inst, props) {
		currentInst = inst; inst.index = 0; inst.pending = [];
		let tree = null;
		try { tree = inst.renderFn(props); } catch (e) { errors.push(e && e.stack ? e.stack : String(e)); }
		currentInst = null; inst.tree = tree;
		for (const fx of inst.pending) {
			const prev = inst.hooks[fx.i];
			const changed = !prev || !prev.isEffect || !fx.deps || !prev.deps || fx.deps.some((x, j) => !Object.is(prev.deps[j], x));
			if (!changed) continue;
			if (prev && prev.isEffect && typeof prev.cleanup === 'function') { try { prev.cleanup(); } catch (e) { errors.push(e && e.stack ? e.stack : String(e)); } }
			const slot = { isEffect: true, deps: fx.deps, fn: fx.fn };
			inst.hooks[fx.i] = slot;
			try { const c = fx.fn(); if (typeof c === 'function') slot.cleanup = c; } catch (e) { errors.push(e && e.stack ? e.stack : String(e)); }
		}
		inst.pending = [];
		return tree;
	}
	function unmountInst(inst) {
		if (!inst || !inst.mounted) return;
		if (inst.panel) unmountInst(inst.panel);
		inst.mounted = false;
		const cleanups = inst.hooks.filter(h => h && h.isEffect && typeof h.cleanup === 'function').map(h => h.cleanup);
		for (const c of cleanups.reverse()) { try { c(); } catch (e) { errors.push(e && e.stack ? e.stack : String(e)); } }
	}
	const root = makeInstance(makePetUI(rt), 'root');
	const children = new Map();
	const mounts = [], unmounts = [];
	function render() {
		const tree = renderInst(root, {});
		// 只把顶层函数组件（PetCard）实例化；组件内部由它自己执行、返回普通元素。
		const flat = [];
		(function walk(t) { if (Array.isArray(t)) for (const x of t) walk(x); else if (t && typeof t === 'object' && typeof t.tag === 'function') flat.push(t); })(tree);
		const seen = new Set();
		for (let idx = 0; idx < flat.length; idx++) {
			const d = flat[idx]; const key = d.key ?? idx; seen.add(key);
			let c = children.get(key);
			if (c && c.tag === d.tag) { c.inst.props = d; renderInst(c.inst, d); continue; }
			if (c) { unmountInst(c.inst); unmounts.push(key); }
			c = { tag: d.tag, inst: makeInstance(d.tag, key) }; c.inst.props = d; children.set(key, c); mounts.push(key);
			renderInst(c.inst, d);
		}
		for (const [key, c] of [...children]) if (!seen.has(key)) { unmountInst(c.inst); children.delete(key); unmounts.push(key); }
		return tree;
	}
	function unmountAll() { unmountInst(root); for (const c of children.values()) unmountInst(c.inst); children.clear(); }

	function overlay() {
		for (const host of body.children) {
			if (host.attributes['data-dsh-pet-subtitle'] !== '1') continue;
			const el = host.children.find(c => c.classList.contains('dsh-pet-whisper'));
			if (el) { const img = el.children.find(c => c.tagName === 'IMG'); return { on: el.classList.contains('is-on'), text: el.textContent, image: img ? img.src : null, alt: img ? img.alt : null }; }
		}
		return null;
	}
	/** 卡片真实渲染树里的元素节点（PetCard 是函数组件，它返回的树在 children 实例里，不在 root.tree 里）。 */
	function nodes(tree = [...children.values()].map(c => c.inst.tree)) {
		const out = [];
		(function walk(n) {
			if (Array.isArray(n)) { for (const x of n) walk(x); return; }
			if (!n || typeof n !== 'object' || typeof n.then === 'function') return;
			if (typeof n.tag === 'string') out.push(n);
			if (n.children !== undefined) walk(n.children);
		})(tree);
		return out;
	}
	// 按需渲染实际设置面板。与 PetCard 一样保留自己的 hooks，随卡片清理。
	function panelNodes(id) {
		const card = children.get(id).inst;
		const node = card.tree.children.find(n => n?.onPreviewLine);
		assert.ok(node, '设置面板已打开 ' + id);
		card.panel ??= makeInstance(node.tag, id);
		return nodes(renderInst(card.panel, node));
	}
	function whisperEvents() {
		return logs.filter(l => / whisper pet=/.test(l)).map(l => {
			const m = l.match(/ whisper pet=(\S+) (.*?) 「([\s\S]*)」$/);
			return m ? { petId: m[1], play: m[2], text: m[3] } : { raw: l };
		});
	}
	return {
		render, calls, pending, requests, logs, warnings, errors, timers, advance, overlay, whisperEvents, audioPlays, bridge: petBridge,
		cardKeys: () => [...children.keys()], mounts, unmounts, rootEl, body, root, children, nodes, panelNodes,
		async settle(n = 3) { for (let i = 0; i < n; i++) { await flush(); try { render(); } catch (e) { errors.push(String(e)); } } await flush(); },
		cleanup() { try { unmountAll(); } catch (e) { errors.push(String(e)); } },
	};
}

async function run(cases) {
	let pass = 0, fail = 0;
	for (const [name, test] of Object.entries(cases)) {
		const f = fixture();
		try {
			await test(f);
			pass++;
			console.log('ok', name);
		} catch (error) {
			fail++;
			console.error('FAIL', name, error);
		} finally {
			f.cleanup();
			await flush();
		}
	}
	let _done = null;
	try { _done = require('./_done.cjs'); } catch {}
	if (_done) _done(pass, fail);
	else if (fail > 0) process.exitCode = 1;
}

module.exports = { fixture, config, pet, snapshot, sayLeaf, sayText, run, flush, sourcePath, source };
