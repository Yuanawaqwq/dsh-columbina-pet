//#region pet/panel-theme
// 只为桌宠自己的卡片设色，不改变宿主主题。桌面和网页各用自己的本机偏好。
function petPanelColors(selector) {
	return `
	${selector}{color-scheme:light;--paper:#fff;--canvas:#f5f7fe;--field:#f6f8ff;--rail:#e8ecf8;--edge:#dde5f9;
		--ink:#212f54;--muted:#53658a;--link:#3e56b5;--hover:#e9edff;--select:#5067c9;--focus:#7d97fa;
		--thumb:#becbee;--off:#a7b4d1;--bar:#b4c4f7;--ok:#28736b;--warn:#92591a;--danger:#ab344a;--danger-bg:#fff0f1}
	${selector}[data-night]{color-scheme:dark;--paper:#1b2540;--canvas:#10182d;--field:#131d35;--rail:#10192f;--edge:#344364;
		--ink:#eff2ff;--muted:#b5c2e4;--link:#b3c4ff;--hover:#2b3b61;--select:#526bc6;--focus:#aabaff;
		--thumb:#475983;--off:#52617f;--bar:#566caf;--ok:#85d9c8;--warn:#efbe7d;--danger:#ffb6bf;--danger-bg:#482739}
	`;
}

let petThemeChoice;
function bindPetTheme(panel, button, language) {
	const key = "columbina-panel-theme";
	let night = petThemeChoice === "dark";
	try { night = localStorage.getItem(key) === "dark"; } catch { /* 存储不可用时仍可切换 */ }
	function update() {
		panel.toggleAttribute("data-night", night);
		const label = language === "ja" ? (night ? "ライトモードに切り替え" : "ダークモードに切り替え") :
			language === "en" ? (night ? "Switch to light mode" : "Switch to dark mode") : (night ? "切换到浅色" : "切换到深色");
		button.title = label;
		button.setAttribute("aria-label", label);
		button.innerHTML = '<svg viewBox="0 0 24 24" width="19" height="19" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">' +
			(night ? '<circle cx="12" cy="12" r="4"/><path d="M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M5 19l1.5-1.5m11-11L19 5"/>' :
				'<path d="M20.8 14A9 9 0 0 1 10 3.2 9 9 0 1 0 20.8 14Z"/><path d="m17 3 1.1 2.9L21 7l-2.9 1.1L17 11l-1.1-2.9L13 7l2.9-1.1Z" fill="currentColor" stroke="none"/>') + '</svg>';
	}
	button.onclick = () => {
		night = !night;
		petThemeChoice = night ? "dark" : "light";
		try { localStorage.setItem(key, petThemeChoice); } catch { /* 仅本次有效 */ }
		update();
	};
	update();
}

// 设置和用量面板共用。移出窗口后系统可能吃掉 pointerup，回到窗口时再检查左键。
function bindPanelDrag(card, head, onChange) {
	if (!head) return () => {};
	const abort = new AbortController();
	const options = { signal: abort.signal, capture: true };
	let drag, moved = false;
	function place(x, y) {
		card.style.margin = "0";
		card.style.right = card.style.bottom = "auto";
		card.style.left = Math.round(Math.max(8, Math.min(x, window.innerWidth - card.offsetWidth - 8))) + "px";
		card.style.top = Math.round(Math.max(8, Math.min(y, window.innerHeight - card.offsetHeight - 8))) + "px";
		onChange?.(!!drag);
	}
	function fit() {
		const r = card.getBoundingClientRect();
		if (moved) place(r.left, r.top);
		else onChange?.(!!drag);
	}
	function stop(e) {
		if (!drag || (e?.pointerId != null && e.pointerId !== drag.id)) return;
		const { id } = drag;
		drag = null;
		if (head.hasPointerCapture(id)) head.releasePointerCapture(id);
		onChange?.(false);
	}
	head.addEventListener("pointerdown", e => {
		if (drag || e.button !== 0 || !e.isPrimary || e.target.closest("button,input,select,a")) return;
		const r = card.getBoundingClientRect();
		drag = { id: e.pointerId, dx: e.clientX - r.left, dy: e.clientY - r.top };
		try { head.setPointerCapture(drag.id); } catch { /* 窗口监听仍可收尾 */ }
		e.preventDefault();
		onChange?.(true);
	}, options);
	window.addEventListener("pointermove", e => {
		if (!drag || e.pointerId !== drag.id) return;
		if (!(e.buttons & 1)) return stop(e);
		moved = true;
		place(e.clientX - drag.dx, e.clientY - drag.dy);
	}, options);
	for (const type of ["pointerup", "pointercancel", "blur"]) window.addEventListener(type, stop, { signal: abort.signal, capture: type !== "blur" });
	head.addEventListener("lostpointercapture", stop, options);
	document.addEventListener("visibilitychange", stop, options);
	window.addEventListener("resize", fit, options);
	const observer = new ResizeObserver(fit);
	observer.observe(card);
	return () => {
		stop();
		abort.abort();
		observer.disconnect();
	};
}
//#endregion
//#region pet/usage
// 用量中心只在打开和操作时读取宿主。桌面和网页复用同一套视图与交互。
function openColumbinaUsage({ base, language, onOpen }) {
	document.getElementById("columbina-usage")?.close();
	const t = (zh, en, ja) => language === "ja" ? ja : language === "en" ? en : zh;
	const title = t("用量中心", "Usage center", "使用量センター");
	const overview = t("用户总览", "Overview", "概要");
	const ledger = t("用量账本", "Ledger", "利用履歴");
	const options = t("统计设置", "Settings", "集計設定");
	const rates = t("计价设置", "Pricing", "単価設定");
	const unknown = t("未上报", "Not reported", "未報告");
	const noPrice = t("未计价", "Unpriced", "未計算");
	const sourceNames = {
		session: t("DSH 会话", "DSH sessions", "DSH 会話"),
		chat: t("桌宠对话", "Pet chat", "マスコット会話"),
		whisper: t("AI 碎碎念", "AI whispers", "AI のつぶやき")
	};
	const statusNames = { ok: t("完成", "Completed", "完了"), failed: t("失败", "Failed", "失敗"), aborted: t("中断", "Interrupted", "中断") };
	const fields = {
		input: t("普通输入", "Input", "通常入力"), read: t("缓存读取", "Cache read", "キャッシュ読取"),
		write: t("缓存写入", "Cache write", "キャッシュ書込"), output: t("输出", "Output", "出力")
	};
	const periods = { today: t("今天", "Today", "今日"), week: t("近 7 天", "7 days", "7 日間"), month: t("本月", "Month", "今月"), all: t("全部", "All", "全期間") };
	const fmt = value => value == null ? unknown : value.toLocaleString("en-US");
	const compact = new Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 1 });
	const cost = value => value == null ? noPrice : value > 0 && value < 0.000001 ? "<¥0.000001" :
		"¥" + value.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 6 });
	const calls = n => t(fmt(n) + " 次", fmt(n) + (n === 1 ? " call" : " calls"), fmt(n) + " 回");
	const modelName = m => [m.provider, m.model].filter(Boolean).join(" / ") || t("未知模型", "Unknown model", "モデル不明");
	const date = at => new Date(at).toLocaleDateString(t("zh-CN", "en-CA", "ja-JP"));
	const oldFocus = document.activeElement;
	const shell = document.createElement("div");
	shell.id = "columbina-usage";
	shell.setAttribute("role", "dialog");
	shell.setAttribute("aria-label", title);
	shell.lang = language || "zh";
	shell.tabIndex = -1;
	shell.style.cssText = "position:fixed;z-index:2147483646;pointer-events:auto;outline:none;width:min(464px,100vw - 16px);height:min(672px,100vh - 16px);inset:0;margin:auto";
	const root = shell.attachShadow({ mode: "open" });
	const style = document.createElement("style");
	style.textContent = `
	${petPanelColors("article")}
	*{box-sizing:border-box}
	article{height:100%;display:flex;flex-direction:column;overflow:hidden;border:1px solid var(--edge);border-radius:22px;background:var(--canvas);
		color:var(--ink);box-shadow:0 12px 40px #13255438,0 3px 9px #22345a1a;font:13px/1.5 system-ui,"Microsoft YaHei UI",sans-serif;
		text-align:left;font-variant-numeric:tabular-nums;letter-spacing:normal;user-select:text;container-type:inline-size}
	button,select,input{font:inherit;line-height:1.4;color:inherit;border:0;min-width:0;border-radius:9px;background:transparent;padding:7px 10px}
	button,select,summary{cursor:pointer}button,summary{touch-action:manipulation}button{font-weight:550}
	button:hover,summary:hover{background:var(--hover)}button:disabled{opacity:.45;cursor:default}
	button:focus-visible,summary:focus-visible,select:focus,input:focus{outline:2px solid var(--focus);outline-offset:-1px}
	header,.row,.tabs,.toolbar,.stat,.item,summary{display:flex;align-items:center;gap:8px}
	header{cursor:move;user-select:none;touch-action:none;padding:14px 17px 11px;background:var(--paper);gap:5px}
	.logo{width:30px;height:30px;flex-shrink:0;color:var(--link)}
	.heading{font-size:17px;letter-spacing:.01em;white-space:nowrap;font-weight:680}
	.chip{font-size:11px;margin-left:3px;max-width:28%;border-radius:6px;padding:2px 6px;color:var(--muted);background:var(--rail)}
	.ellipsis{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0}
	.end{margin-left:auto}.grow{flex:1;min-width:0}
	.icon{padding:6px;color:var(--muted);line-height:0;flex:none}
	svg{display:block}
	.tabs{background:var(--paper);border-bottom:1px solid var(--edge);padding:0 16px;gap:18px}
	.tabs button{border-radius:0;border-bottom:2px solid transparent;padding:7px 1px 10px;color:var(--muted);white-space:nowrap}
	.tabs .active{border-bottom-color:var(--link);color:var(--link);font-weight:700}
	.tabs .state{margin-left:auto;font-size:11px;color:var(--ok);display:flex;align-items:center;gap:5px;padding-bottom:3px}
	.state:before{content:"";display:inline-block;border-radius:50%;height:6px;width:6px;background:currentColor}
	.tabs .off,.warn{color:var(--warn)}
	main{overflow-y:auto;overscroll-behavior:contain;scrollbar-width:thin;scrollbar-color:var(--thumb) transparent;padding:14px 16px 20px;min-height:0;flex:1}
	.account{display:flex;align-items:center;flex-wrap:wrap;gap:4px 10px;margin-bottom:10px;color:var(--muted);font-size:12px}
	.account b{color:var(--ink);font-size:14px;font-variant-numeric:tabular-nums;overflow-wrap:anywhere}
	.account button{padding:4px 6px}.history{width:100%;font-size:12px;line-height:1.5}
	.toolbar{margin-bottom:12px;flex-wrap:wrap;gap:5px}
	.segment{background:var(--rail);display:flex;gap:2px;padding:3px;border-radius:11px}
	.segment button{font-size:12px;color:var(--muted);padding:5px 9px}
	.segment .active{box-shadow:0 2px 4px #28448018;background:var(--paper);color:var(--link)}
	.link{color:var(--link);font-size:12px}.hero{position:relative;overflow:hidden;padding:17px 18px 15px;border-radius:17px;color:#fff;
		background:radial-gradient(ellipse at 92% 5%,#706cc2 0,transparent 51%),linear-gradient(117deg,#1e2c55,#354a89 74%,#4859a1)}
	.orbit{position:absolute;right:-10px;top:-8px;width:146px;pointer-events:none}
	.hero .caption{color:#dbe5ff;font-size:12px}.hero strong{position:relative;display:block;font-size:clamp(21px,8cqw,35px);line-height:1.25;letter-spacing:-.025em;margin:3px 0 8px;overflow-wrap:anywhere}
	.hero .row{position:relative;flex-wrap:wrap;gap:6px 14px}
	.hero .foot{border-top:1px solid #ffffff28;padding-top:10px;margin-top:12px;font-size:12px}
	.hero button{padding:3px 7px;color:white;background:#ffffff1a;font-size:12px}.hero button:hover{background:#ffffff33}
	.stat{padding:13px 2px 2px;display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px 17px}
	.stat .row{gap:6px;font-size:12px;justify-content:space-between;flex-wrap:wrap}
	.dot{display:inline-block;width:7px;height:7px;border-radius:2px;margin-right:5px}
	.stat b{font-weight:650}
	.block{border-radius:15px;background:var(--paper);border:1px solid var(--edge);padding:12px 14px;margin-top:11px}
	.block:first-child{margin-top:0}
	h3,h4,p{margin:0}h3{font-size:14px}h4{font-size:13px}p,.muted{font-size:12px;color:var(--muted);line-height:1.65}
	p{margin-top:7px;overflow-wrap:anywhere}.small{font-size:11px}
	.chart{height:97px;display:flex;gap:3px;margin-top:9px}
	.chart button{flex:1;display:flex;flex-direction:column;align-items:center;justify-content:end;padding:0;gap:5px;font-size:11px;color:var(--muted)}
	.chart .value{font-size:10px;line-height:1;color:var(--muted)}
	.chart i{display:block;max-width:30px;width:74%;border-radius:5px 5px 2px 2px;background:var(--bar)}
	.chart:not(.hourly) button:last-child:not(.blank) i,.chart button:not(.blank):hover i{background:var(--link)}
	.chart .blank i{background:var(--rail)}
	.insights{display:grid;grid-template-columns:1fr 1fr;gap:9px;margin-top:11px}
	.insight{border-radius:14px;text-align:left;background:var(--paper);border:1px solid var(--edge);padding:10px 13px;min-width:0;font-weight:400}
	.insight strong{display:block;font-size:22px;letter-spacing:-.02em;line-height:1.4}
	.insight .meter{max-width:none}.insight .meter i{background:#33a399}
	.insight .small{overflow-wrap:anywhere}.insight .row{justify-content:space-between;color:var(--link)}
	.rhythm .segment button{padding:4px 8px}
	.rhythm .small{font-size:11px}.rhythm .stat{border-top:1px solid var(--edge);margin-top:9px;padding-top:9px}
	.rhythm .hint{display:block;font-size:11px;margin:6px 0 0;min-height:17px}
	.chart.hourly{gap:1px;position:relative;margin-bottom:20px;height:77px}
	.hourly span{position:absolute;bottom:-19px}
	.calendar{display:grid;grid-template-columns:15px;grid-auto-flow:column;grid-template-rows:repeat(7,16px);grid-auto-columns:minmax(0,1fr);gap:4px;margin-top:6px}
	.calendar button,.legend i{border-radius:4px;padding:0;background:var(--rail)}
	.calendar button:hover{outline:2px solid var(--link);outline-offset:0}
	.legend{display:flex;gap:3px;align-items:center;font-size:10px}
	.legend i{width:11px;height:11px;border-radius:3px}
	[data-heat="1"]{background:color-mix(in srgb,var(--rail),#6484ed 24%)!important}
	[data-heat="2"]{background:color-mix(in srgb,var(--rail),#6385e6 52%)!important}
	[data-heat="3"]{background:#6183d6!important}
	[data-heat="4"]{background:#4252ac!important}
	[data-night] [data-heat="4"]{background:#b4c6ff!important}
	.calendar-nav{justify-content:space-between;color:var(--muted);margin-top:6px}
	.calendar-nav button{padding:2px 6px}.calendar-nav{flex-wrap:wrap;gap:4px}
	.calendar-nav .row{gap:4px}
	.trace{border-top:1px dashed var(--edge);padding:8px 0;margin-top:6px;overflow-wrap:anywhere}
	.trace .row{flex-wrap:wrap;gap:3px 8px;font-size:12px}.trace .stat{padding-top:5px}
	.filters .segment button{flex:1}
	.item{width:100%;justify-content:space-between;text-align:left;padding:9px 4px;font-size:12px}
	.item+.item,details+details{border-top:1px solid var(--edge)}
	.meter{height:4px;display:block;background:var(--rail);border-radius:6px;margin-top:5px;max-width:90%}
	.meter i{display:block;height:100%;border-radius:6px;background:#849ae8}
	.item b{display:block;font-weight:650}.right{text-align:right}
	.actions{flex-wrap:wrap;gap:5px;margin-top:12px}
	.primary{color:white;background:#475fba;padding:9px 14px}.primary:hover{background:#354ea9}
	.danger{color:var(--danger);background:var(--danger-bg)}.danger:hover{box-shadow:inset 0 0 0 1px currentColor}
	select,input{background:var(--paper);border:1px solid var(--edge);padding:8px;max-width:100%;width:100%;font-size:12px}
	label{display:flex;flex-direction:column;gap:4px;font-size:12px;color:var(--muted);min-width:0}
	.subtotal{padding:11px 14px;border-radius:12px;background:linear-gradient(120deg,#233664,#4c5899);color:white;flex-wrap:wrap}
	.subtotal b{font-size:15px}.subtotal .small{color:#e0e8ff}
	.filters{display:grid;grid-template-columns:2fr 3fr;gap:7px;margin-bottom:11px}
	summary{list-style:none;padding:11px 0;font-size:12px}summary::-webkit-details-marker{display:none}
	summary b{display:block}summary .right{padding-left:7px;max-width:48%;overflow-wrap:anywhere}
	details[open] .more{transform:rotate(90deg)}details[open]{padding-bottom:12px}
	.meta{overflow-wrap:anywhere;white-space:normal}
	.empty{text-align:center;padding:32px 9px 20px}
	.empty .logo{margin:0 auto 12px;width:48px;height:48px}
	.entry{padding:20px;margin:6px 0 14px}.entry h3{font-size:19px;position:relative;margin-top:18px}
	.entry p{color:#e0e9ff;position:relative;max-width:80%}
	@container(max-width:370px){header{padding:10px 9px;gap:2px}.heading{font-size:15px}.chip{display:none}.icon{padding:5px}.heading{overflow:hidden;text-overflow:ellipsis}.tabs{padding:0 10px;gap:10px}.tabs .state{font-size:10px}
	main{padding:10px}.segment button{padding:5px 8px}.stat{gap:7px}.block{padding:10px}.orbit{width:110px}.hero{padding:14px}.caption{position:relative}}
	@container(max-width:290px){header .logo{display:none}.icon{padding:4px}.tabs .state,.chip,.orbit,.chart .value{display:none}.tabs{gap:8px}.stat,.filters{grid-template-columns:1fr}.hero strong{font-size:21px}.entry p{max-width:100%}}
	`;
	const panel = document.createElement("article");
	root.append(style, panel);
	const el = (tag, cls, text) => {
		const node = document.createElement(tag);
		if (cls) node.className = cls;
		if (text != null) node.textContent = text;
		return node;
	};
	function box(cls, ...children) {
		const n = el("div", cls);
		n.append(...children);
		return n;
	}
	function button(text, click, cls = "") {
		const b = el("button", cls, text);
		b.type = "button";
		b.onclick = click;
		return b;
	}
	const icons = {
		refresh: '<path d="M20 11a8 8 0 1 0-1.8 6M20 4v7h-7"/>',
		settings: '<path d="M4 7h9m4 0h3M4 17h3m4 0h9"/><circle cx="15" cy="7" r="2.4"/><circle cx="9" cy="17" r="2.4"/>',
		close: '<path d="m6 6 12 12M18 6 6 18"/>'
	};
	function icon(key, name, click, cls = "") {
		const b = button("", click, "icon " + cls);
		b.title = name;
		b.setAttribute("aria-label", name);
		b.innerHTML = '<svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + icons[key] + '</svg>';
		return b;
	}
	function moon(large = false) {
		const n = el("div", large ? "orbit" : "logo");
		n.setAttribute("aria-hidden", "true");
		n.innerHTML = large ? '<svg viewBox="0 0 146 117" fill="none"><ellipse cx="80" cy="48" rx="75" ry="31" transform="rotate(-31 80 48)" stroke="#c3ccff" stroke-opacity=".31"/><circle cx="84" cy="48" r="40" stroke="#ccdfff" stroke-opacity=".22"/><path fill="#fff2c4" d="M92 24a24 24 0 1 0 15 37 26 26 0 0 1-15-37Z"/><g fill="#fff9db"><path d="m111 27 2 6 6 2-6 2-2 6-2-6-6-2 6-2zM49 69l1.5 4.5L55 75l-4.5 1.5L49 81l-1.5-4.5L43 75l4.5-1.5z"/><circle cx="98" cy="15" r="1.5"/><circle cx="35" cy="48" r="2"/></g></svg>' :
			'<svg viewBox="0 0 32 32" fill="currentColor"><path d="M17 2a14 14 0 1 0 13 18A14 14 0 0 1 17 2Z"/><path d="m23 4 1.8 5.2L30 11l-5.2 1.8L23 18l-1.8-5.2L16 11l5.2-1.8z" fill="#b08a4d"/></svg>';
		return n;
	}
	function select(label, items, value, change) {
		const s = el("select");
		s.setAttribute("aria-label", label);
		for (const [key, text] of items) s.add(new Option(text, key));
		s.value = value;
		s.onchange = () => change(s.value);
		return s;
	}
	const query = { range: "today", source: "", model: "", day: "", hour: "", group: "turn", page: 1 };
	let hourly = false;
	let data, active = "overview", sub = "", priceKey = "", clearing = false;
	let closed = false;
	const abort = new AbortController();
	let unbindDrag, progressTimer;
	function close() {
		if (closed) return;
		closed = true;
		clearTimeout(progressTimer);
		unbindDrag?.();
		abort.abort();
		shell.remove();
		onOpen?.(false);
		if (oldFocus?.isConnected) oldFocus.focus({ preventScroll: true });
	}
	shell.close = close;
	document.addEventListener("pointerdown", e => {
		if (!e.composedPath().includes(shell)) close();
	}, { capture: true, signal: abort.signal });
	if (onOpen) {
		window.petBridge?.focusWindow?.();
		window.addEventListener("blur", close, { signal: abort.signal });
	}
	window.addEventListener("keydown", event => {
		if (event.key === "Escape") {
			event.stopPropagation();
			if (sub && data) show(""); else close();
		}
	}, { capture: true, signal: abort.signal });
	for (const type of ["keydown", "pointerdown", "mousedown", "wheel", "contextmenu"]) {
		shell.addEventListener(type, e => e.stopPropagation());
	}
	document.body.append(shell);
	onOpen?.(true);
	shell.focus();
	const head = el("header");
	const tabs = box("tabs");
	const main = el("main");
	panel.append(head, tabs, main);
	unbindDrag = bindPanelDrag(shell, head, dragging => onOpen?.(true, dragging));
	const closeBtn = icon("close", t("关闭", "Close", "閉じる"), close);
	const themeBtn = el("button", "icon theme");
	themeBtn.type = "button";
	bindPetTheme(panel, themeBtn, language);
	head.append(moon(), el("span", "heading grow", title), themeBtn, closeBtn);
	main.append(el("p", "empty", t("正在读取本地账本…", "Loading local ledger…", "読み込み中…")));
	async function request(params, action) {
		const response = await fetch(base + "/usage?" + new URLSearchParams(params), {
			method: action ? "POST" : "GET", cache: "no-store",
			headers: action && !base.startsWith("dsh-columbina-pet-bridge:") ? { "content-type": "application/json" } : {},
			body: action ? JSON.stringify(action) : undefined,
			signal: AbortSignal.any([abort.signal, AbortSignal.timeout(12000)])
		});
		if (!response.ok) throw new Error();
		return response.json();
	}
	const wallet = el("b");
	wallet.setAttribute("aria-live", "polite");
	let balanceRequest;
	async function refreshBalance() {
		wallet.textContent = "…";
		const current = balanceRequest = request({}, { type: "balance" });
		const result = await current.catch(() => null);
		if (closed || current !== balanceRequest) return;
		wallet.textContent = result?.wallets?.map(w => w.currency + " " + w.total).join(" · ") ||
			t("暂不可用", "Unavailable", "取得できません");
	}
	function refresh() {
		refreshBalance();
		load(data?.history ? { type: "history" } : undefined);
	}
	async function load(action) {
		clearTimeout(progressTimer);
		main.inert = tabs.inert = true;
		head.querySelectorAll("button").forEach(b => { if (b !== closeBtn && b !== themeBtn) b.disabled = true; });
		try {
			const next = await request(query, action);
			if (closed) return;
			data = next;
			query.page = next.page;
			show("");
			if (action?.type === "rates") {
				const done = el("p", "state", t("单价已保存，估算已更新", "Rates saved and estimates updated", "単価を保存し、概算を更新しました"));
				done.setAttribute("role", "status");
				main.prepend(done);
			}
		} catch {
			if (closed) return;
			sub = "";
			tabs.replaceChildren();
			head.replaceChildren(moon(), el("span", "heading grow", title), themeBtn, closeBtn);
			main.replaceChildren(box("empty", moon(), el("h3", "", t("暂时无法核对账本", "Ledger unavailable", "履歴を確認できません")),
				el("p", "", t("请检查宿主版本与存储权限。若刚刚更改了设置，请重新读取确认。", "Check the host and storage permissions. Reload to verify any changes.", "ホストと保存先の権限を確認し、再読み込みしてください。")),
				button(t("重新读取", "Reload", "再読み込み"), () => load(), "link")));
		} finally {
			main.inert = tabs.inert = false;
		}
	}
	function navigate(view, filters = {}) {
		active = view;
		Object.assign(query, { day: "", hour: "", source: "", model: "", page: 1 }, filters);
		load();
	}
	function renderAccount() {
		const history = data.history;
		const label = history?.running ? t("停止统计", "Stop scan", "中止") : history ?
			t("移除历史统计", "Hide history", "集計を解除") : t("统计本地历史", "Include history", "過去分を集計");
		const action = button(label, () => {
			Object.assign(query, { range: history ? "today" : "all", day: "", hour: "", source: "", model: "", page: 1 });
			load({ type: "history", enabled: !history });
		}, "link end");
		const account = box("account", el("span", "", t("DeepSeek 余额", "DeepSeek balance", "DeepSeek 残高")), wallet, action);
		main.append(account);
		if (!history) {
			const note = t("按需读取 DSH 可见会话的用量，仅在内存中合并去重。", "Merge usage from sessions visible to DSH in memory, without duplicates.", "DSH で表示可能な会話の使用量をメモリ上で重複なく集計します。");
			action.title = note;
			if (!data.since) account.append(el("span", "history", note));
			return;
		}
		const status = el("span", "history");
		status.setAttribute("role", "status");
		account.append(status);
		function update(p) {
			if (p.unavailable) {
				status.textContent = t("无法访问会话历史，请检查宿主后刷新。", "Session history unavailable. Check the host and refresh.", "会話履歴を取得できません。ホストを確認して更新してください。");
				return;
			}
			status.textContent = (p.running ? t("正在统计 ", "Reading ", "集計中 ") : t("已读取 ", "Read ", "読込済み ")) +
				(p.done - p.failed) + "/" + p.total + t(" 个会话", " sessions", " 件の会話") +
				(p.failed ? t("，部分会话读取失败", " · Some sessions unavailable", "（一部取得失敗）") : "");
			if (!p.running) return;
			progressTimer = setTimeout(async () => {
				const result = await request({ progress: 1 }).catch(() => null);
				if (!status.isConnected || main.inert || closed) return;
				if (!result) status.textContent = t("进度读取失败，请刷新", "Refresh to check progress", "更新して進捗を確認してください");
				else if (result.history?.running) update(result.history);
				else load();
			}, 800);
		}
		update(history);
	}
	function show(view) {
		clearTimeout(progressTimer);
		sub = view;
		clearing = false;
		const profile = el("span", "chip ellipsis", data.profile);
		profile.title = data.profile;
		head.replaceChildren(moon(), el("span", "heading", title), profile,
			icon("refresh", t("刷新", "Refresh", "更新"), refresh, "end"),
			themeBtn, icon("settings", options, () => show(sub === "settings" ? "" : "settings")), closeBtn);
		tabs.replaceChildren(
			button(overview, () => navigate("overview"), active === "overview" && !sub ? "active" : ""),
			button(ledger, () => navigate("ledger"), active === "ledger" && !sub ? "active" : ""),
			el("span", "state" + (data.enabled ? "" : " off"), data.enabled ? t("记录中", "Recording", "記録中") :
				data.since ? t("已暂停", "Paused", "一時停止") : t("实时未开", "Live off", "記録オフ"))
		);
		main.replaceChildren();
		main.scrollTop = 0;
		if (sub) {
			main.append(box("row", el("h3", "grow", sub === "rates" ? rates : options), button(t("返回", "Back", "戻る"), () => show(""), "link")));
			if (sub === "rates") renderRates(); else renderSettings();
			return;
		}
		renderAccount();
		if (!data.since && data.first == null) {
			if (data.history?.running) return;
			if (data.history && !data.history.unavailable) {
				main.append(el("p", "muted", t("这些会话里没有可统计的模型调用。", "No model calls found in these sessions.", "集計できる呼び出しがありません。")));
			}
			main.append(box("hero entry", moon(true), el("span", "caption", "TOKEN  /  " + data.profile),
				el("h3", "", t("从下一次对话开始", "Start with the next call", "次の会話から記録")),
				el("p", "", t("看看每天用了多少 Token，哪些模型用得最多。", "Track daily tokens and see which models you use most.", "毎日のトークン数とモデル別の利用状況を確認できます。"))));
			renderSettings();
			return;
		}
		if (data.since && !data.enabled) main.append(box("row toolbar", el("span", "muted grow", t("已暂停新增记录", "Recording paused", "記録を一時停止中")), button(t("继续记录", "Resume", "再開"), () => load({ type: "recording", enabled: true }), "link")));
		if (data.missed) main.append(el("p", "warn", t("本次启动有记录保存失败，统计可能不完整。", "Some entries could not be saved.", "保存に失敗した記録があります。")));
		const segment = box("segment");
		for (const [key, name] of Object.entries(periods)) {
			segment.append(button(name, () => navigate(active, { ...query, range: key, page: 1, day: "", hour: "" }), key === query.range && !query.day ? "active" : ""));
		}
		main.append(box("toolbar", segment, button(rates + " ›", () => { priceKey = query.model; show("rates"); }, "end link")));
		if (active === "overview") renderOverview();
		else renderLedger();
		const partial = data.trimmed ? t("早期记录已轮换", "Older entries rotated out", "古い記録は整理済み") : "";
		main.append(el("p", "small", [t("起算于 ", "Since ", "集計開始 ") + date(data.history ? data.first ?? data.since : data.since), partial,
			t("仅本地 · 金额为估算值", "Local only · Estimated costs", "ローカルのみ · 金額は概算")].filter(Boolean).join("  ·  ")));
	}
	function details(row) {
		const grid = box("stat");
		const colors = ["#576ed0", "#348f94", "#ab7eba", "#c68743"];
		for (const [key, name] of Object.entries(fields)) {
			const dot = el("i", "dot");
			dot.style.background = colors.shift();
			const label = el("span", "muted", name);
			label.prepend(dot);
			grid.append(box("row", label, el("b", "", fmt(row[key]))));
		}
		return grid;
	}
	const tokens = summary => summary.reported ? fmt(summary.total) : summary.calls ? "—" : "0";
	const priced = summary => summary.priced ? cost(summary.cost) : noPrice;
	function missingTurns() {
		if (data.total.ungrouped) main.append(el("p", "warn", t(
			"部分请求缺少轮次，已单列。可点「统计本地历史」或刷新补齐旧记录。",
			"Some calls have no turn and are listed separately. Include or refresh history to recover old records.",
			"ターン不明のリクエストは個別表示します。過去分の集計または更新で補える場合があります。")));
	}
	function renderSummary() {
		missingTurns();
		const s = data.total;
		if (active === "ledger") {
			const coverage = t("已上报 ", "Reported ", "報告済み ") + s.reported + "/" + s.calls;
			const currency = t("估算 ", "Est. ", "概算 ") + s.priced + "/" + s.calls;
			main.append(box("row subtotal",
				box("grow", el("b", "", tokens(s) + " Token"), el("div", "small", coverage)),
				box("right", el("b", "", priced(s)), el("div", "small", currency))));
			return;
		}
		const hitRate = s.cacheHitRate == null ? "—" : (s.cacheHitRate * 100).toFixed(1) + "%";
		const hero = box("hero", moon(true), el("div", "caption", periods[query.range] + "  /  " + t("总 Token", "Total tokens", "合計トークン")),
			el("strong", "", tokens(s)),
			box("row", box("row", el("span", "caption", t("API 请求", "API requests", "API リクエスト")), el("b", "", fmt(s.calls))),
				el("span", "caption", t("用量已上报 ", "Usage reported ", "使用量報告済み ") + s.reported + "/" + s.calls)));
		if (s.detailed && s.detailed === s.reported) hero.append(el("div", "caption",
			t("不含缓存读取 ", "Excluding cache reads ", "キャッシュ読取を除く ") + fmt(s.total - s.read) + " Token"));
		hero.append(box("row foot", el("span", "caption", t("费用估算", "Estimated cost", "概算額")), el("b", "", priced(s)),
			button(t("计价 ", "Priced ", "計算済み ") + s.priced + "/" + s.calls + "  ›", () => { priceKey = query.model; show("rates"); }, "end")));
		main.append(hero);
		const cache = box("insight", el("span", "muted", t("缓存命中率", "Cache hit rate", "キャッシュヒット率")),
			el("strong", "", hitRate), el("div", "muted small", fields.read + " · " + (s.detailed ? fmt(s.read) : "—")));
		cache.title = t("缓存读取 ÷ 全部输入，按有明细的 Token 加权", "Cache reads ÷ all input tokens with a breakdown", "内訳のある入力トークンに占めるキャッシュ読取の割合");
		const fill = el("i");
		fill.style.width = hitRate === "—" ? "0" : hitRate;
		cache.append(box("meter", fill));
		const sessions = button("", () => navigate("ledger", { source: "session", group: "turn" }), "insight");
		sessions.append(box("row", el("span", "muted", t("活跃会话", "Active sessions", "アクティブな会話")), "›"),
			el("strong", "", s.sessions == null || (!s.sessions && s.ungrouped) ? "—" : fmt(s.sessions)),
			el("div", "muted small", t("对话轮次", "Turns", "ターン数") + " · " + (s.turns == null || (!s.turns && s.ungrouped) ? "—" : fmt(s.turns))));
		sessions.title = t("所选时段内有请求的 DSH 会话，点击看轮次", "DSH sessions with requests in this period. View turns", "期間中にリクエストのあった DSH 会話。クリックしてターンを表示");
		main.append(box("insights", sessions, cache));
		if (s.detailed) main.append(details(s));
		if (s.reported > s.detailed) main.append(el("p", "warn", t("部分记录只有总量，未计入分项。", "Some reports have totals only.", "内訳のない記録は合計にのみ含まれます。")));
		if (s.reported < s.calls) main.append(el("p", "", t("未上报的调用只计次数。", "Unreported calls count as calls only.", "未報告分は回数のみ集計します。")));
	}
	const hourLabel = h => String(h).padStart(2, "0") + ":00";
	function renderRhythm() {
		const r = data.rhythm;
		if (!r) return;
		const card = box("block rhythm");
		main.append(card);
		const dailyLabel = t("按天", "Daily", "日別");
		const hourlyLabel = t("按小时", "Hourly", "時間別");
		const period = el("span", "muted small");
		const hint = el("span", "muted hint");
		const guide = t("悬停看用量，点击查账本", "Hover for usage, click for the ledger", "ホバーで使用量、クリックで明細を表示");
		const controls = box("segment");
		function cell(d, label, filter) {
			const b = button("", () => navigate("ledger", filter), d.calls ? "" : "blank");
			const text = label + "  ·  " + tokens(d) + " Token  ·  " + calls(d.calls);
			b.title = text;
			b.setAttribute("aria-label", text);
			b.onmouseenter = b.onfocus = () => { hint.textContent = text; };
			b.onmouseleave = b.onblur = () => { hint.textContent = guide; };
			return b;
		}

		function bars() {
			const chart = box(hourly ? "chart hourly" : "chart");
			const series = hourly ? r.hours : data.days;
			const max = Math.max(1, ...series.map(d => d.total));
			series.forEach((d, i) => {
				const b = cell(d, hourly ? hourLabel(i) : d.date, hourly ? { hour: String(i) } : { day: d.date });
				const fill = el("i");
				fill.style.height = Math.max(4, Math.round(66 * d.total / max)) + "px";
				if (!hourly && d.calls) b.append(el("span", "value", d.reported ? compact.format(d.total) : "—"));
				b.append(fill);
				if (!hourly || i % 4 === 0) b.append(el("span", "", hourly ? i : d.date.slice(-2)));
				chart.append(b);
			});
			card.append(chart);
		}
		function calendar() {
			const map = new Map(r.days.map(d => [d.date, d]));
			const first = Date.parse(query.range === "month" ? data.from : r.days[0].date);
			const last = Date.parse(data.today);
			const day = 86400000;
			const grid = box("calendar");
			const label = el("span", "small");
			const legend = el("span", "legend", t("少", "Low", "少"));
			for (let level = 0; level <= 4; level++) {
				const dot = el("i");
				dot.dataset.heat = level;
				legend.append(dot);
			}
			legend.append(t("多", "High", "多"));
			const prev = button("‹", () => draw(end - 112 * day));
			const next = button("›", () => draw(end + 112 * day));
			prev.title = t("更早", "Earlier", "前へ");
			next.title = t("后一段", "Later", "次へ");
			const iso = at => new Date(at).toISOString().slice(0, 10);
			// 周一在上，每列一周。日期键已按宿主本地时间生成，UTC 这里只用于日历运算。
			const until = last + (7 - (new Date(last).getUTCDay() || 7)) * day;
			let end = until;
			function draw(to) {
				end = to;
				const start = Math.max(first, end - 111 * day);
				prev.disabled = start <= first;
				next.disabled = end >= until;
				label.textContent = iso(start).slice(2).replaceAll("-", "/") + " – " + iso(Math.min(end, last)).slice(2).replaceAll("-", "/");
				label.title = iso(start) + " – " + iso(Math.min(end, last));
				grid.replaceChildren();
				for (let i = 0; i < 7; i++) grid.append(el("span", "muted small", i % 2 ? "" : t("一三五日", "MWFS", "月水金日")[i / 2]));
				for (let at = start; at <= Math.min(end, last); at += day) {
					const date = iso(at);
					const d = map.get(date) ?? { calls: 0 };
					const b = cell(d, date, { day: date });
					b.dataset.heat = d.calls ? Math.max(1, Math.ceil(4 * Math.sqrt((d.total || 0) / (r.peak?.total || 1)))) : 0;
					if (at === start) b.style.gridRowStart = new Date(at).getUTCDay() || 7;
					grid.append(b);
				}
			}
			draw(until);
			card.append(box("row calendar-nav", box("row", prev, label, next), legend), grid);
		}
		function draw() {
			controls.replaceChildren(...[dailyLabel, hourlyLabel].map((label, i) =>
				button(label, () => { hourly = !!i; draw(); }, hourly === !!i ? "active" : "")));
			period.textContent = !hourly && query.range === "today" ? periods.week : periods[query.range];
			hint.textContent = guide;
			card.replaceChildren(box("row", el("h3", "grow", t("使用节奏", "Activity", "利用リズム")), period, controls));
			if (!hourly && (data.days.length > 7 || (query.range === "all" && r.days[0]?.date < data.days[0].date))) calendar();
			else bars();
			card.append(hint);
			const metric = (name, value) => box("row", el("span", "muted", name), el("b", "", value));
			if (query.range !== "today" && r.days.length) {
				const peak = metric(t("最高日", "Peak day", "最多日"), r.peak ? r.peak.date.slice(5) + " · " + compact.format(r.peak.total) : "—");
				if (r.peak) peak.title = r.peak.date + " · " + fmt(r.peak.total) + " Token";
				card.append(box("stat",
					metric(t("活跃天数", "Active days", "利用日数"), fmt(r.days.length)),
					metric(t("活跃日均", "Avg / day", "利用日平均"), r.average == null ? "—" : compact.format(r.average)),
					peak, metric(t("连续 / 最长", "Streak / best", "連続 / 最長"), r.streak + " / " + r.best)));
			}
		}
		draw();
	}
	function renderOverview() {
		renderSummary();
		renderRhythm();
		if (!data.total.calls) {
			main.append(box("empty", el("h3", "", t("这段时间还没有记录", "No calls in this period", "この期間の記録はありません")),
				el("p", "", t("对话或 AI 碎碎念后，点右上角刷新。", "Refresh after a chat or AI whisper.", "会話や AI のつぶやきの後に更新してください。"))));
			return;
		}
		function group(name, rows, key) {
			const list = box("block", el("h3", "", name));
			for (const [id, text, s] of rows) {
				const item = button("", () => navigate("ledger", { [key]: id }), "item");
				const fill = el("i");
				fill.style.width = (data.total.total ? Math.min(100, s.total * 100 / data.total.total) : 0) + "%";
				const label = el("b", "ellipsis", text);
				label.title = text;
				item.append(box("grow", label, box("meter", fill)), box("right", el("b", "", tokens(s) + " Token"),
					el("span", "muted small", calls(s.calls) + "  ·  " + priced(s))), el("span", "muted", "›"));
				list.append(item);
			}
			main.append(list);
		}
		group(t("模型用量", "By model", "モデル別"), data.models.filter(m => m.calls).map(m => [m.key, modelName(m), m]), "model");
		group(t("调用来源", "By source", "呼び出し元"), Object.entries(data.sources).map(([k, s]) => [k, sourceNames[k], s]), "source");
	}
	function renderLedger() {
		const all = t("全部模型", "All models", "全モデル");
		const any = t("全部来源", "All sources", "すべての提供元");
		function filter(key, value) { navigate("ledger", { ...query, [key]: value, page: 1 }); }
		const filters = box("filters",
			select(any, [["", any], ...Object.entries(sourceNames)], query.source, v => filter("source", v)),
			select(all, [["", all], ...data.models.map(m => [m.key, modelName(m)])], query.model, v => filter("model", v)));
		const day = el("input");
		day.type = "date";
		day.max = data.today;
		day.value = query.day;
		day.setAttribute("aria-label", t("指定日期", "Choose date", "日付指定"));
		day.onchange = () => { if (day.validity.valid) filter("day", day.value); };
		const hour = t("全部时段", "All hours", "全時間帯");
		filters.append(day, select(hour, [["", hour], ...Array.from({ length: 24 }, (_, i) => [String(i), hourLabel(i) + " – " + String(i).padStart(2, "0") + ":59"])],
			query.hour, v => filter("hour", v)));
		const mode = box("segment");
		for (const [key, text] of [["turn", t("按轮次", "Turns", "ターン別")], ["call", t("按请求", "Calls", "リクエスト別")]]) {
			mode.append(button(text, () => filter("group", key), query.group === key ? "active" : ""));
		}
		main.append(filters, box("toolbar", mode, button(t("清除筛选", "Reset filters", "条件を解除"), () => navigate("ledger"), "link end")));
		renderSummary();
		if (query.group === "turn" && data.total.turns) main.append(el("p", "small", t(
			"仅合并筛选范围内同一轮的请求。会话按本次结果中的最近活动编号。",
			"Turns include matching calls only. Sessions are numbered by recency in this view.",
			"条件に合うリクエストを同じターンにまとめ、会話は表示範囲の新着順に番号を付けます。")));
		if (!data.rows.length) {
			main.append(el("div", "empty muted", t("没有符合条件的调用", "No matching calls", "該当する記録はありません")));
			return;
		}
		const list = box("block");
		const clock = at => new Date(at).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", second: "2-digit" });
		function requestDetails(row) {
			const section = box("trace", box("row", el("b", "meta", modelName(row)), el("span", "end muted", clock(row.at))),
				box("row", el("span", "muted", statusNames[row.status]), el("b", "", row.total == null ? unknown : fmt(row.total) + " Token"),
					el("span", "end", cost(row.cost))));
			if (row.input != null) section.append(details(row));
			else if (row.total != null) section.append(el("p", "", t("只有总量可核实，未参与估价。", "Only the total is verifiable. Excluded from cost.", "合計のみ確認できるため、概算の対象外です。")));

			return section;
		}
		for (const row of data.rows) {
			const item = el("details");
			const stamp = new Date(row.at);
			const time = (stamp.getMonth() + 1) + "/" + stamp.getDate() + " " + clock(row.at);
			const heading = el("summary");
			const turn = row.requests;
			const title = turn ? t("会话 " + row.session + " · 第 " + row.turn + " 轮", "Session " + row.session + " · Turn " + row.turn,
				"会話 " + row.session + " · " + row.turn + " ターン目") : row.model || modelName(row);
			const name = el("b", "ellipsis", title);
			const models = turn ? [...new Set(turn.map(r => r.model || modelName(r)))].join(" + ") : modelName(row);
			name.title = models;
			const caption = box("grow", name, el("div", "muted small", time + " · " + (turn ? calls(row.calls) : sourceNames[row.source])));
			if (turn) caption.append(el("div", "muted small ellipsis", models));
			const amount = turn ? priced(row) : cost(row.cost);
			const count = turn ? tokens(row) + " Token" : row.total === null ? unknown : fmt(row.total) + " Token";
			const value = box("right", el("b", "", count), el("span", "muted small", amount));
			if (turn && (row.priced < row.calls || row.reported < row.calls)) {
				value.append(el("div", "muted small", t("上报 ", "Reported ", "報告 ") + row.reported + "/" + row.calls +
					" · " + t("计价 ", "Priced ", "計算 ") + row.priced + "/" + row.calls));
			}
			heading.append(caption, value, el("span", "more", "›"));
			item.append(heading);
			// 长轮次仅在展开时创建逐次请求的 DOM。
			item.ontoggle = () => {
				if (!item.open || item.children.length > 1) return;
				if (row.detailed && row.calls > 1) item.append(details(row));
				const entries = turn || [row];
				for (const request of entries) item.append(requestDetails(request));
				const first = entries.find(request => request.key);
				if (first) item.append(button(rates + " ›", () => { priceKey = first.key; show("rates"); }, "link"));
			};
			list.append(item);
		}
		main.append(list);
		if (data.pages > 1) {
			const page = delta => navigate("ledger", { ...query, page: data.page + delta });
			const prev = button(t("上一页", "Previous", "前へ"), () => page(-1), "link");
			const next = button(t("下一页", "Next", "次へ"), () => page(1), "link");
			prev.disabled = data.page <= 1;
			next.disabled = data.page >= data.pages;
			main.append(box("row actions", prev, el("span", "muted", data.page + " / " + data.pages), next));
		}
	}
	function renderRates() {
		const models = data.models.filter(m => m.key !== "unknown");
		if (!models.length) {
			main.append(el("p", "block", t("收到带服务商和模型的记录后，就能在这里设置单价。", "Prices become available after a provider and model are reported.", "提供元とモデルの記録が届くと単価を設定できます。")));
			return;
		}
		const model = models.find(m => m.key === priceKey) || models[0];
		const form = el("form", "block");
		form.append(select(rates, models.map(m => [m.key, modelName(m)]), model.key, v => { priceKey = v; show("rates"); }),
			el("p", "", t("人民币 / 每百万 Token。普通输入不含缓存，输出包含已上报的推理用量。", "CNY per million tokens. Input excludes cache. Output includes reported reasoning.", "100 万トークンあたりの人民元。通常入力はキャッシュを除き、出力には報告された推論分を含みます。")));
		if (model.preset) {
			const { input, read, output } = model.preset;
			form.append(el("p", "meta", (model.manual ? t("已按手动单价计价", "Manual rates active", "手動単価を適用中") :
				t("内置估算 · DeepSeek", "Built-in estimate · DeepSeek", "標準の概算 · DeepSeek"))),
				el("p", "", t("空闲档 · 输入 / 缓存读写 / 输出", "Off-peak · Input / cache / output", "通常時 · 入力 / キャッシュ / 出力") +
					"  " + [input, read, output].join(" / ")),
				el("p", "", t("北京时间周一至周五 9–12、14–18 时双倍，周末及已收录的节假日除外。按记录时间估算，实际扣费以账单为准。",
					"Double on weekdays 09–12 and 14–18 Beijing time, excluding known holidays. Estimated per request, not actual charges.",
					"北京時間の平日 9–12 時、14–18 時は 2 倍。登録済みの祝日を除きます。リクエストごとの概算です。")),
				el("h4", "actions", t("手动覆盖", "Override rates", "単価を指定")));
			if (model.manual) form.append(button(t("恢复内置估算", "Restore automatic pricing", "標準の概算に戻す"),
				() => load({ type: "rates", key: model.key, rates: {} }), "link"));
		}
		const grid = box("stat");
		for (const [k, name] of Object.entries(fields)) {
			const input = el("input");
			input.name = k;
			input.type = "number";
			input.min = "0";
			input.max = "100000000";
			input.step = "any";
			input.placeholder = model.preset && !model.manual ? t("自动", "Auto", "自動") : noPrice;
			input.value = model.rates[k] ?? "";
			const label = el("label", "", name);
			label.append(input);
			grid.append(label);
		}
		if (model.preset && !model.manual) form.oninput = () => {
			const inputs = [...grid.querySelectorAll("input")];
			const editing = inputs.some(input => input.value !== "");
			for (const input of inputs) input.placeholder = editing ? noPrice : t("自动", "Auto", "自動");
		};
		const save = button(t("保存单价", "Save rates", "保存"), null, "primary");
		save.type = "submit";
		form.onsubmit = e => {
			e.preventDefault();
			const values = Object.fromEntries([...new FormData(form)].map(([k, v]) => [k, v === "" ? null : Number(v)]));
			load({ type: "rates", key: model.key, rates: values });
		};
		form.append(grid, el("p", "", t("手动价不分时段，留空表示未知，填 0 表示免费。全部留空撤销手动价。保存后重算历史，非零分项缺价时整笔不计入金额。", "Manual rates are flat and reprice history. Zero is free. Missing rates exclude a call. Clear all fields to remove the override.", "手動単価は一律で履歴に適用されます。0 は無料です。必要な単価が欠けた明細は金額から除外します。全欄を空にすると手動設定を解除します。")),
			box("row actions", save, button(t("取消", "Cancel", "キャンセル"), () => show(""))));
		main.append(form);
	}
	function renderSettings() {
		const label = data.enabled ? t("暂停记录", "Pause", "一時停止") : data.since ? t("继续记录", "Resume", "再開") : t("开启本地统计", "Start recording", "記録を開始");
		const config = box("block", el("h3", "meta", data.profile + " · " + t("本地账本", "Local ledger", "ローカル履歴")),
			el("p", "", t("记录当前配置下的 DSH 会话、桌宠对话和 AI 碎碎念。实时账本从开启时算起，历史统计可在总览中单独选择。", "Count DSH sessions, pet chat and AI whispers in this profile from now on. History is optional in Overview.", "この設定の会話、マスコット会話、AI のつぶやきを開始時点から記録します。過去分は概要で別途集計できます。")),
			el("p", "", t("最多保留最近 5,000 笔调用的时间、来源、模型、结果、数值、轮号、会话摘要标识与去重标识。不保存聊天内容或密钥。", "Keep up to 5,000 calls with time, source, model, outcome, counts, turn, hashed session ID and a deduplication ID. No messages or API keys.", "直近 5,000 件の日時、提供元、モデル、結果、数値、ターン、ハッシュ化した会話 ID、重複防止用 ID のみを保存します。会話やキーは保存しません。")),
			box("row actions", button(label, () => load({ type: "recording", enabled: !data.enabled }), "primary")));
		main.append(config);
		if (!data.since) return;
		main.append(box("block", el("h3", "", rates), el("p", "", t("已识别的 DeepSeek 模型可自动估算，手动单价优先。用量只统计收到的报告，无法推算订阅额度或剩余余额。", "Manual rates override built-in DeepSeek estimates. Reported tokens cannot determine a subscription quota or balance.", "対応する DeepSeek モデルの概算より手動設定を優先します。トークン数から契約の残り利用枠や残高は算出しません。")),
			button(rates + " ›", () => show("rates"), "link")));
		const clear = t("清除记录", "Clear entries", "履歴を消去");
		const actions = box("row actions");
		const confirm = button(clear, () => {
			if (clearing) {
				Object.assign(query, { range: "today", model: "", source: "", day: "", hour: "", page: 1 });
				active = "overview";
				load({ type: "clear", confirm: true });
			} else {
				clearing = true;
				confirm.textContent = t("确认永久清除", "Delete permanently", "完全に削除");
				actions.append(button(t("取消", "Cancel", "キャンセル"), () => show("settings")));
			}
		}, "danger");
		actions.append(confirm);
		main.append(box("block", el("h3", "", clear), el("p", "", t("只清除本配置的用量记录，保留单价和原始聊天。无法撤销。", "Only this profile’s entries are deleted. Rates and chats stay. This cannot be undone.", "この設定の履歴だけを消去します。単価と会話は残ります。元に戻せません。")), actions));
	}
	refresh();
	return close;
}
//#endregion
