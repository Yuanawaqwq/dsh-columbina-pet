// 第十九批：偏好读侧契约、保存截止（连响应体）、契约协商与迟到拒绝（6.2sol 第十八批复核）
const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8').replace(/\r\n/g, '\n');
const deadline = require('./_deadline.cjs');
const client = read('lib/client.js');

const results = [];
function check(name, cond, extra) {
	results.push({ name, ok: !!cond });
	console.log((cond ? 'PASS ' : 'FAIL ') + name + (extra ? ' — ' + extra : ''));
}

// ---------- 切出模块级偏好读写实现 ----------
const modStart = client.indexOf('const WEB_PREFS_SAVE_TIMEOUT_MS = 8000;');
const modEnd = client.indexOf('/** 素材自检（宿主 /voice/health）');
check('能切出偏好读写的模块级实现', modStart > 0 && modEnd > modStart, `${modStart}/${modEnd}`);
const modSrc = client.slice(modStart, modEnd);
const DEFAULTS = { enabled: true, intervalSec: 90, voiceLang: 'zh', subLang: 'zh', menuLang: 'zh', panelLang: 'zh', scale: 1, skin: 'official', lines: null };
const makeMod = (fetchImpl, windowImpl) => new Function('fetch', 'WEB_VOICE_API', 'WEB_VOICE_DEFAULT', 'window',
	modSrc + `
async function readAndCommit() {
	const res = await webFetchPrefs();
	const out = webCommitPrefsSnapshot(res);
	return out.retry ? res : { ...res, genAtFetch: webPrefsShared.hostGen, storeEpoch: webPrefsShared.storeEpoch };
}
function applyNegotiatedForTest(res, genAt) {
	return webCommitPrefsSnapshot({ ...res, genAtFetch: genAt ?? res.genAtFetch }, { source: "background" }).accepted === true;
}
return { webHostIdentity, webProbePrefsHost, webFetchPrefs: readAndCommit, webFetchPrefsRaw: webFetchPrefs, webCommitPrefsSnapshot, webSavePrefs, webNegotiatePrefs,
	webApplyNegotiatedSnapshot: applyNegotiatedForTest, webCommitEmptyStore, webRestoreArchivedDrafts, webArchivedDraftCount,
	webRestoredPendingPatch, webRestoredPendingCount, webPrefsShared, webPrefsStatusText, webPrefsNotify, webSetNegotiated,
	webPrefsAdoptIdentity, webPrefsListeners, WEB_PREFS_SAVE_TIMEOUT_MS };`)(
	fetchImpl, '/api', DEFAULTS, windowImpl || { setTimeout: (fn, ms) => setTimeout(fn, ms), clearTimeout: (id) => clearTimeout(id) });

const reply = (obj) => async (u) => (String(u).includes('/voice-prefs-v2')
	? { ok: false, status: 404, json: async () => ({}) }
	: { ok: true, json: async () => obj });
const httpReply = (obj, ok) => async (u) => (String(u).includes('/voice-prefs-v2')
	? { ok: false, status: 404, json: async () => ({}) }
	: { ok: ok !== false, json: async () => obj });

deadline.arm(20000, 'prefs-contract 用例（有 Promise 没结算）');
(async () => {
	try {
		// 只对当前 v2 的明确锁拒绝提供重试，其他失败仍是待确认。
		const busyReply = (status, body) => makeMod(async () => ({
			ok: false, status, text: async () => JSON.stringify(body),
		}));
		const readyForWrite = (m) => {
			Object.assign(m.webPrefsShared, {
				instanceId: 'pi-a', storeEpoch: 'store-a', lastSavedStore: 'store-a',
			});
			m.webSetNegotiated('v2');
			return m;
		};
		const busyMod = readyForWrite(busyReply(503, { ok: false, status: 'busy' }));
		check('v2 503 busy 独立交给写队列', (await busyMod.webSavePrefs({ intervalSec: 105 }, 1, 7, true))?.busy === true);
		const diskError = readyForWrite(busyReply(503, { ok: false, status: 'write_error' }));
		check('其他 503 写入失败不提供忙重试', await diskError.webSavePrefs({ intervalSec: 105 }, 1, 7, true) === null);
		const wrongHttpCode = readyForWrite(busyReply(500, { ok: false, status: 'busy' }));
		check('非 503 的 busy 文案不算锁拒绝', await wrongHttpCode.webSavePrefs({ intervalSec: 105 }, 1, 7, true) === null);

		// ---------- 1. 读侧：missing / ok / read_error / parse_error / unknown ----------
		const cases = [
			['网络失败按 read_error', async () => { throw new Error('ECONNREFUSED'); }, 'read_error'],
			['HTTP 失败按 read_error', httpReply({}, false), 'read_error'],
			['宿主 read_error', reply({ ok: false, status: 'read_error', error: 'EACCES' }), 'read_error'],
			['宿主 parse_error', reply({ ok: false, status: 'parse_error', error: 'Unexpected token' }), 'parse_error'],
			['ENOENT 按 missing', reply({ ok: true, status: 'missing', prefs: {}, rev: 0 }), 'missing'],
			['读到有效偏好按 ok', reply({ ok: true, status: 'ok', prefs: { enabled: false }, rev: 3 }), 'ok'],
			['旧宿主裸对象按 ok', reply({ enabled: false }), 'ok'],
			['旧宿主空对象按 unknown（首次与读失败分不清）', reply({}), 'unknown'],
			['null 按 parse_error', reply(null), 'parse_error'],
			['数组按 parse_error', reply([1, 2]), 'parse_error'],
			['新宿主 prefs 为 null 按 parse_error', reply({ ok: true, status: 'ok', prefs: null }), 'parse_error'],
			['认不出的包装状态按 read_error', reply({ ok: true, status: 'unexpected', prefs: {} }), 'read_error']
		];
		for (const [name, impl, want] of cases) {
			const res = await makeMod(impl).webFetchPrefs();
			check(name, res.status === want, `${res.status}`);
		}
		let askedUrl = '';
		const okRes = await makeMod(async (u) => {
			if (String(u).includes('/voice-prefs-v2')) return { ok: false, status: 404, json: async () => ({}) };
			askedUrl = u;
			return { ok: true, json: async () => ({ ok: true, status: 'ok', prefs: { enabled: false }, rev: 5 }) };
		}).webFetchPrefs();
		check('读偏好带 contract=2 协商版本', /\/voice-prefs\?contract=2$/.test(askedUrl), askedUrl);
		check('读到的偏好会与默认值补齐', okRes.prefs.enabled === false && okRes.prefs.intervalSec === 90, JSON.stringify(okRes.prefs));
		check('读到宿主版本号', okRes.rev === 5, String(okRes.rev));
		const revShared = makeMod(reply({ ok: true, status: 'ok', prefs: {}, rev: 7 }));
		const revRes = await revShared.webFetchPrefs();
		check('认得到信封就拿到契约能力', revRes.contract === true, `contract=${revRes.contract}`);
		check('信封里的版本号透传给装载方', revRes.rev === 7, String(revRes.rev));
		/* 版本证明只认显式非负安全整数：缺 rev 不能补成 0 再声称带版本（6.2sol 第二十九批复核 1） */
		const noRev = await makeMod(reply({ ok: true, status: 'ok', prefs: { enabled: true } })).webFetchPrefs();
		check('缺 rev 的 v2 回包不算版本证明', noRev.versioned === false && noRev.rev === null, JSON.stringify({ v: noRev.versioned, rev: noRev.rev }));
		const revZero = await makeMod(reply({ ok: true, status: 'ok', prefs: { enabled: true }, rev: 0 })).webFetchPrefs();
		check('rev 0 是合法版本', revZero.versioned === true && revZero.rev === 0, JSON.stringify({ v: revZero.versioned, rev: revZero.rev }));
		for (const [name, bad] of [['小数', 1.5], ['负数', -1], ['超安全整数', Number.MAX_SAFE_INTEGER + 2]]) {
			const r = await makeMod(reply({ ok: true, status: 'ok', prefs: { enabled: true }, rev: bad })).webFetchPrefs();
			check('非法 rev 不算版本证明（' + name + '）', r.versioned === false && r.rev === null, JSON.stringify({ v: r.versioned, rev: r.rev }));
		}
		const failRev = await makeMod(reply({ ok: false, status: 'read_error', rev: 9 })).webFetchPrefs();
		check('读失败回包里的合法 rev 仍交给装载方', failRev.versioned === true && failRev.rev === 9, JSON.stringify({ v: failRev.versioned, rev: failRev.rev }));
		/* 能力判定（6.2sol 第十九批复核 P2-3）：旧格式必须撤销严格模式，未知状态不能顺带打开 */
		const bareShared2 = makeMod(reply({ enabled: false }));
		const bareRes2 = await bareShared2.webFetchPrefs();
		check('旧宿主裸对象不给契约能力', bareRes2.contract === false, `contract=${bareRes2.contract}`);
		let flip = 0;
		const flipShared = makeMod(async (u) => {
			if (String(u).includes('/voice-prefs-v2')) {
				if (flip++ === 0) return { ok: true, json: async () => ({ ok: true, status: 'ok', prefs: {}, rev: 1 }) };
				return { ok: false, status: 404, json: async () => ({}) };
			}
			return { ok: true, json: async () => ({ enabled: false }) };
		});
		const flipContract1 = (await flipShared.webFetchPrefs()).contract;
		const flipContract2 = (await flipShared.webFetchPrefs()).contract;
		check('先认到有效信封、随后收到旧格式就丢掉契约能力', flipContract1 === true && flipContract2 === false,
			`first=${flipContract1} second=${flipContract2}`);
		const unknownMod = makeMod(reply({ ok: true, status: 'unexpected', prefs: {} }));
		await unknownMod.webFetchPrefs();
		check('未知包装状态不进入严格模式', unknownMod.webPrefsShared.strict === false, `strict=${unknownMod.webPrefsShared.strict}`);
		const badJson = await makeMod(async () => ({ ok: true, json: async () => { throw new SyntaxError('bad'); } })).webFetchPrefs();
		check('回包不是 JSON 按 parse_error', badJson.status === 'parse_error', badJson.status);

		// ---------- 2. 保存：成功 / 失败 / 迟到 / 版本 ----------
		const asLegacy = (mod) => { mod.webPrefsShared.negotiated = 'legacy'; mod.webPrefsShared.v2Known = true; mod.webPrefsShared.v2 = false; return mod; };

		const failMod = asLegacy(makeMod(reply({ ok: false, error: 'EACCES', prefs: { enabled: true } })));
		check('写盘失败即使带回偏好也返回 null', (await failMod.webSavePrefs({ enabled: false }, 1)) === null);
		const staleMod = asLegacy(makeMod(reply({ ok: false, stale: true, rev: 6, error: 'stale prefs seq' })));
		const staleRes = await staleMod.webSavePrefs({ enabled: false }, 1);
		check('被宿主判迟到时把标记和版本交给调用方', staleRes?.stale === true && staleRes.rev === 6, JSON.stringify(staleRes));
		/* 迟到回包的小数版本同样不算版本证明（6.2sol 第三十批复核 1） */
		const staleBadRev = await asLegacy(makeMod(reply({ ok: false, stale: true, rev: 1.5 }))).webSavePrefs({ enabled: false }, 1);
		check('迟到回包的小数版本不算版本', !!staleBadRev && staleBadRev.rev === null, JSON.stringify(staleBadRev));
		const okMod = asLegacy(makeMod(reply({ ok: true, prefs: { enabled: false }, rev: 4 })));
		const saved = await okMod.webSavePrefs({ enabled: false }, 1);
		check('确认成功带回宿主偏好与版本', saved?.prefs?.enabled === false && saved.rev === 4, JSON.stringify(saved));
		const savedPrefs = { enabled: true };
		// 发送时明确要求版本证明，即使共享协商状态后来退回旧协议。
		for (const [name, payload, rev, hasPrefs] of [
			['缺版本', { prefs: savedPrefs }, null, true],
			['只回版本', { rev: 2 }, 2, false],
			['数组偏好', { prefs: [], rev: 1 }, 1, false],
			['负版本号', { prefs: savedPrefs, rev: -1 }, null, true],
			['非整数版本号', { prefs: savedPrefs, rev: 1.5 }, null, true],
		]) {
			const pinned = asLegacy(makeMod(reply({ ok: true, ...payload })));
			const result = await pinned.webSavePrefs({ voiceLang: 'ja' }, 1, 0, true);
			check('严格保存回包按未知处理：' + name, result?.unknown === true &&
				result.rev === rev && Boolean(result.prefs) === hasPrefs, JSON.stringify(result));
		}
		const legacyAck = asLegacy(makeMod(reply({ ok: true, prefs: savedPrefs })));
		const ack = await legacyAck.webSavePrefs({ voiceLang: 'ja' }, 1, 0, false);
		check('旧宿主缺版本仍按成功接队', ack?.prefs?.enabled === true && !ack.unknown && ack.rev === null, JSON.stringify(ack));
		let bodySent = '';
		const bodyMod = asLegacy(makeMod(async (u, init) => { bodySent = init.body; return { ok: true, json: async () => ({ ok: true, prefs: {}, rev: 1 }) }; }));
		bodyMod.webPrefsShared.rev = 2;
		await bodyMod.webSavePrefs({ enabled: false }, 9);
		check('保存请求带上代次 / 序号 / 基线版本 / 契约号',
			/"__prefsContract":2/.test(bodySent) && /"__prefsSeq":9/.test(bodySent) && /"__prefsBaseRev":2/.test(bodySent) && /"__prefsEpoch":"p/.test(bodySent),
			bodySent);
		await bodyMod.webSavePrefs({ enabled: false }, 10, 7);
		check('显式指定的基准版本优先于共享版本', JSON.parse(bodySent).__prefsBaseRev === 7, bodySent);

		// ---------- 3. 截止：旧宿主不设、严格宿主连响应体一起包 ----------
		const oldTimers = [];
		const oldMod = asLegacy(makeMod(() => new Promise(() => {}), {
			setTimeout: (fn, ms) => { oldTimers.push({ fn, ms }); return oldTimers.length; },
			clearTimeout: () => {}
		}));
		oldMod.webPrefsShared.strict = false;
		oldMod.webSavePrefs({ enabled: false }, 1, 0, false);
		await new Promise((r) => setTimeout(r, 0));
		check('旧宿主（没有拒绝能力）不设截止', oldTimers.length === 0, `timers=${oldTimers.length}`);

		const timers = [];
		let resolveBody = null;
		const strictMod = makeMod(async () => ({
			ok: true,
			json: () => new Promise((res) => { resolveBody = res; })
		}), {
			setTimeout: (fn, ms) => { timers.push({ fn, ms }); return timers.length; },
			clearTimeout: () => {}
		});
		strictMod.webPrefsShared.strict = true;
		strictMod.webPrefsShared.negotiated = 'v2';
		/* 第四十二批 Q2：v2 写入必须带齐已确认身份，纯计时用例也要把夹具补齐 */
		strictMod.webPrefsShared.instanceId = 'pi-a';
		strictMod.webPrefsShared.storeEpoch = 'se-1';
		strictMod.webPrefsShared.lastSavedStore = 'se-1';
		let outcome = 'pending';
		const p = strictMod.webSavePrefs({ enabled: false }, 2, 0, true).then((v) => { outcome = v; });
		await new Promise((r) => setTimeout(r, 0));
		check('响应头到了、响应体挂着时仍不结算', outcome === 'pending' && timers.length === 1, `outcome=${outcome} timers=${timers.length}`);
		check('截止时长是 8 秒', timers.length === 1 && timers[0].ms === 8000 && strictMod.WEB_PREFS_SAVE_TIMEOUT_MS === 8000,
			String(timers[0] && timers[0].ms));
		timers[0].fn();
		await p;
		check('响应体挂住时到点按未确认放行', outcome === null, String(outcome));
		if (typeof resolveBody === 'function') resolveBody({ ok: true });

		// ---------- 4. 页脚四态 ----------
		const st = makeMod(reply({}));
		const S = st.webPrefsShared;
		S.autoPaused = false; S.saving = 0; S.unsaved = false; S.pending = 0; S.readFailed = false;
		check('默认页脚只说本机保存', /只记在本机偏好里/.test(st.webPrefsStatusText('zh')), st.webPrefsStatusText('zh'));
		S.saving = 1;
		check('在途时说明正在保存', /正在保存/.test(st.webPrefsStatusText('zh')), st.webPrefsStatusText('zh'));
		S.saving = 0; S.unsaved = true;
		check('未确认改动时明说尚未保存', /尚未保存/.test(st.webPrefsStatusText('zh')), st.webPrefsStatusText('zh'));
		S.unsaved = false; S.readFailed = true; S.lastSaved = { enabled: false };
		check('读失败但有上次确认值时说明沿用', /沿用上次确认/.test(st.webPrefsStatusText('zh')), st.webPrefsStatusText('zh'));
		S.autoPaused = true;
		check('读失败且没有上次值时说明暂停', /自动播报已暂停/.test(st.webPrefsStatusText('zh')), st.webPrefsStatusText('zh'));
		check('英文页脚也有对应文案', /auto voice paused/.test(st.webPrefsStatusText('en')), st.webPrefsStatusText('en'));
		S.autoPaused = false; S.saving = 0; S.readFailed = false; S.unsaved = false; S.pending = 0; S.conflict = true;
		check('冲突状态提示重新确认偏好', st.webPrefsStatusText('zh') === '有改动尚未保存 · 需重新确认偏好', st.webPrefsStatusText('zh'));
		S.conflict = false;

		// 宿主协议的协商、迁移和原子写入由 test-prefs-route.cjs 直接调用正式处理器验证。

		// ---------- 6. v2 协商：404 回退 / 缺版本 / 实例切换（6.2sol 第三十三批复核） ----------
		{
			const v2Urls = [];
			const fbMod = makeMod(async (u) => {
				v2Urls.push(String(u));
				if (String(u).includes('/voice-prefs-v2')) return { ok: false, status: 404, json: async () => ({}) };
				return { ok: true, json: async () => ({ ok: true, status: 'ok', prefs: { enabled: false }, rev: 3 }) };
			});
			const fb1 = await fbMod.webFetchPrefs();
			const fb2 = await fbMod.webFetchPrefs();
			check('v2 404 时用旧协议并拿到 rev', fb1.status === 'ok' && fb1.rev === 3, JSON.stringify({ s: fb1.status, rev: fb1.rev }));
			check('问过一次 404 后不再探 v2', v2Urls.filter((u) => u.includes('/voice-prefs-v2')).length === 1 && fb2.rev === 3,
				v2Urls.join(','));

			let v2N = 0;
			const noRevMod = makeMod(async (u) => {
				if (String(u).includes('/voice-prefs-v2')) return {
					ok: true,
					json: async () => ({ ok: true, status: 'ok', prefs: { enabled: true }, rev: null, instanceId: 'pi-' + (++v2N), storeEpoch: 'se-x' })
				};
				return { ok: true, json: async () => ({}) };
			});
			const noRevRes = await noRevMod.webFetchPrefs();
			check('v2 回包缺 rev 不算版本证明', noRevRes.versioned === false && noRevRes.rev === null,
				JSON.stringify({ v: noRevRes.versioned, rev: noRevRes.rev }));

			let n = 0;
			const swMod = makeMod(async (u) => {
				if (String(u).includes('/voice-prefs-v2')) return {
					ok: true,
					json: async () => ({ ok: true, status: 'ok', prefs: { enabled: true }, rev: 1, instanceId: n++ === 0 ? 'pi-a' : 'pi-b', storeEpoch: 'se-1' })
				};
				return { ok: true, json: async () => ({}) };
			});
			await swMod.webFetchPrefs();
			check('v2 首轮绑定实例时也推进代次', swMod.webPrefsShared.v2 === true && swMod.webPrefsShared.instanceId === 'pi-a' &&
				swMod.webPrefsShared.hostGen === 1, JSON.stringify({ v2: swMod.webPrefsShared.v2, inst: swMod.webPrefsShared.instanceId, gen: swMod.webPrefsShared.hostGen }));
			await swMod.webFetchPrefs();
			check('实例变化与新快照在一次提交中生效',
				swMod.webPrefsShared.hostGen === 2 && swMod.webPrefsShared.rev === 1 && swMod.webPrefsShared.strict === true &&
				swMod.webPrefsShared.instanceId === 'pi-b' && swMod.webPrefsShared.autoPaused === false,
				JSON.stringify({ gen: swMod.webPrefsShared.hostGen, rev: swMod.webPrefsShared.rev, strict: swMod.webPrefsShared.strict, paused: swMod.webPrefsShared.autoPaused }));
		}

		// ---------- 7. 第三十四批回归：400 回退 / 超时不降级 / 身份不回写 / 换库草稿 ----------
		{
			/* 7.1 旧宿主把未知路径当坏请求回 400（实测），也要认成「没有 v2 路由」 */
			const p400 = makeMod(async (u) => (String(u).includes('/voice-prefs-v2')
				/* 旧宿主对未知路径回 400 + 固定文案（实测），这是唯一可识别的旧宿主 400 */
				? { ok: false, status: 400, text: async () => 'dsh-columbina-pet: expected /dsh-columbina-pet-7340/thumb/<petId>/<file>', json: async () => ({}) }
				: { ok: true, json: async () => ({ ok: true, status: 'ok', prefs: { enabled: false }, rev: 5 }) }));
			const p400res = await p400.webFetchPrefs();
			check('v2 返回 400 时也回退旧协议',
				p400res.status === 'ok' && p400res.rev === 5 && p400.webPrefsShared.negotiated === 'legacy',
				JSON.stringify({ s: p400res.status, rev: p400res.rev, n: p400.webPrefsShared.negotiated }));
			check('回退后 strict 不上报', p400.webPrefsShared.strict === false, String(p400.webPrefsShared.strict));

			/* 7.1b 普通 400 / 405 是协商失败，不能降级，也不能当成旧宿主 */
			const plain400 = await makeMod(async (u) => (String(u).includes('/voice-prefs-v2')
				? { ok: false, status: 400, text: async () => 'bad request', json: async () => ({}) }
				: { ok: true, json: async () => ({ ok: true, status: 'ok', prefs: { enabled: false }, rev: 5 }) })).webFetchPrefs();
			check('普通 400 不降级、按读失败处理', plain400.status === 'read_error' && plain400.contract === false,
				JSON.stringify({ s: plain400.status, c: plain400.contract }));
			const p405 = await makeMod(async (u) => (String(u).includes('/voice-prefs-v2')
				? { ok: false, status: 405 }
				: { ok: true, json: async () => ({ ok: true, status: 'ok', prefs: { enabled: false }, rev: 5 }) })).webFetchPrefs();
			check('405 不降级、按读失败处理', p405.status === 'read_error', p405.status);

			/* 7.1c 迟到回包（成功/404）都不许在验代次前改身份或协商状态（P2#4） */
			let release404;
			const lateMod = makeMod(async (u) => (String(u).includes('/voice-prefs-v2')
				? new Promise((res) => { release404 = res; })
				: { ok: false, status: 404 }));
			const lateP = lateMod.webFetchPrefs();
			lateMod.webPrefsShared.hostGen = 3;
			release404({ ok: false, status: 404 });
			const lateRes = await lateP;
			check('迟到 404 不把新宿主降回旧路由',
				lateRes.hostChanged === true && lateMod.webPrefsShared.negotiated !== 'legacy',
				JSON.stringify({ h: lateRes.hostChanged, n: lateMod.webPrefsShared.negotiated }));
			let releaseOk;
			const lateOkMod = makeMod(async (u) => (String(u).includes('/voice-prefs-v2')
				? new Promise((res) => { releaseOk = res; })
				: { ok: true, json: async () => ({}) }));
			const lateOkP = lateOkMod.webFetchPrefs();
			lateOkMod.webPrefsShared.hostGen = 2;
			releaseOk({ ok: true, json: async () => ({ ok: true, status: 'ok', prefs: {}, rev: 1, instanceId: 'pi-b', storeEpoch: 'se-2' }) });
			const lateOkRes = await lateOkP;
			check('迟到的成功包不写身份与协商状态',
				lateOkRes.hostChanged === true && lateOkMod.webPrefsShared.instanceId !== 'pi-b' && lateOkMod.webPrefsShared.negotiated === 'unknown',
				JSON.stringify({ h: lateOkRes.hostChanged, inst: lateOkMod.webPrefsShared.instanceId, n: lateOkMod.webPrefsShared.negotiated }));

			/* 7.1e 后台协商自身也要验代次：探测挂住期间换了宿主，迟到的 404/成功都不能提交（P2#4） */
			let releaseNeg404;
			const negLateMod = makeMod(async (u) => (String(u).includes('/voice-prefs-v2')
				? new Promise((res) => { releaseNeg404 = res; })
				: { ok: false, status: 404 }));
			const negLateShared = negLateMod.webPrefsShared;
			const negLateP = negLateMod.webNegotiatePrefs({ force: true });
			negLateShared.hostGen = 5;
			releaseNeg404({ ok: false, status: 404 });
			const negLateOut = await negLateP;
			check('迟到 404 不让后台协商降级',
				negLateOut === 'stale' && negLateShared.negotiated !== 'legacy' && negLateShared.v2Known === false,
				JSON.stringify({ out: negLateOut, n: negLateShared.negotiated }));
			let releaseNegOk;
			const negLateOkMod = makeMod(async (u) => (String(u).includes('/voice-prefs-v2')
				? new Promise((res) => { releaseNegOk = res; })
				: { ok: true, json: async () => ({}) }));
			const negLateOkShared = negLateOkMod.webPrefsShared;
			const negLateOkP = negLateOkMod.webNegotiatePrefs({ force: true });
			negLateOkShared.hostGen = 6;
			releaseNegOk({ ok: true, json: async () => ({ ok: true, status: 'ok', prefs: {}, rev: 3, instanceId: 'pi-late', storeEpoch: 'se-late' }) });
			const negLateOkOut = await negLateOkP;
			check('迟到的成功包不让后台协商提交身份',
				negLateOkOut === 'stale' && negLateOkShared.instanceId !== 'pi-late' && negLateOkShared.storeEpoch !== 'se-late',
				JSON.stringify({ out: negLateOkOut, inst: negLateOkShared.instanceId, se: negLateOkShared.storeEpoch }));

			/* 7.1d 保存收到 instanceChanged 后，后台协商要把新快照提交进来（P2#3） */
			let negLastBody = null;
			const negMod = makeMod(async (u, opt) => {
				if (String(u).includes('/voice-prefs-v2')) {
					if (opt && opt.method === 'POST') {
						negLastBody = JSON.parse(opt.body);
						return { ok: true, json: async () => ({ ok: false, instanceChanged: true, rev: 0, instanceId: 'pi-a', storeEpoch: 'se-1' }) };
					}
					return {
						ok: true,
						json: async () => ({ ok: true, status: 'ok', prefs: { enabled: true, autoVoice: false }, rev: 1, instanceId: 'pi-b', storeEpoch: 'se-2' })
					};
				}
				return { ok: true, json: async () => ({}) };
			});
			const negShared = negMod.webPrefsShared;
			negShared.negotiated = 'v2';
			negShared.v2 = true;
			negShared.v2Known = true;
			negShared.instanceId = 'pi-a';
			negShared.storeEpoch = 'se-1';
			negShared.rev = 0;
			const negRes = await negMod.webSavePrefs({ enabled: false }, 1, 0, true);
			check('instanceChanged 交给调用方保留草稿', !!negRes && negRes.hostChanged === true, JSON.stringify(negRes));
			await new Promise((r) => setTimeout(r, 50));
			check('后台协商提交新快照、版本与播报资格',
				negShared.rev === 1 && !!negShared.lastSaved && negShared.lastSaved.autoVoice === false &&
				negShared.autoPaused === false && negShared.negotiated === 'v2',
				JSON.stringify({ rev: negShared.rev, ap: negShared.autoPaused, n: negShared.negotiated, av: negShared.lastSaved && negShared.lastSaved.autoVoice }));
			await negMod.webSavePrefs({ enabled: false }, 2, negShared.rev, true);
			check('重试带新基准版本', !!negLastBody && negLastBody.__prefsBaseRev === 1, JSON.stringify(negLastBody && negLastBody.__prefsBaseRev));

			/* 7.2 探测超时：不落旧协议，保存也不许借旧路由发出 */
			let legacyHits = 0;
			const tmoMod = makeMod(async (u) => {
				if (String(u).includes('/voice-prefs-v2')) return new Promise(() => {});
				legacyHits += 1;
				return { ok: true, json: async () => ({}) };
			}, { setTimeout: (fn) => setTimeout(fn, 0), clearTimeout: (id) => clearTimeout(id) });
			const tmoRes = await tmoMod.webFetchPrefs();
			check('v2 探测超时按 read_error，不落旧协议', tmoRes.status === 'read_error' && legacyHits === 0,
				JSON.stringify({ s: tmoRes.status, legacy: legacyHits }));
			const tmoSave = await tmoMod.webSavePrefs({ enabled: false }, 1);
			check('未协商出路由前保存被拦住、不发旧路由', !!tmoSave && tmoSave.blocked === true && legacyHits === 0,
				JSON.stringify({ save: tmoSave, legacy: legacyHits }));

			/* 7.3 保存回包不得回写身份（P2#3 的根因） */
			const idMod = makeMod(reply({ ok: true, prefs: { enabled: false }, rev: 6, instanceId: 'pi-z', storeEpoch: 'se-z' }));
			idMod.webPrefsShared.negotiated = 'v2';
			idMod.webPrefsShared.v2Known = true;
			idMod.webPrefsShared.v2 = true;
			idMod.webPrefsShared.instanceId = 'pi-a';
			idMod.webPrefsShared.storeEpoch = 'se-1';
			await idMod.webSavePrefs({ enabled: false }, 1);
			check('保存回包不会把身份写回共享状态',
				idMod.webPrefsShared.instanceId === 'pi-a' && idMod.webPrefsShared.storeEpoch === 'se-1',
				JSON.stringify({ i: idMod.webPrefsShared.instanceId, se: idMod.webPrefsShared.storeEpoch }));

			/* 7.4 换库后旧库草稿移出生效范围，但按存储域另存（P2#4 + 第三十九批复核 Q2） */
			const draftStores = ['se-1', 'se-2', 'se-1'];
			let dn = 0;
			const draftMod = makeMod(async (u) => (String(u).includes('/voice-prefs-v2')
				? {
					ok: true,
					json: async () => ({
						ok: true, status: 'ok', prefs: { enabled: true }, rev: 1,
						instanceId: 'pi-a', storeEpoch: draftStores[dn++]
					})
				}
				: { ok: true, json: async () => ({}) }));
			await draftMod.webFetchPrefs();
			draftMod.webPrefsShared.pendingValues = { enabled: false };
			draftMod.webPrefsShared.pendingStore = { enabled: 'se-1' };
			await draftMod.webFetchPrefs();
			check('换库后旧库草稿不再生效', draftMod.webPrefsShared.pendingValues.enabled === undefined,
				JSON.stringify(draftMod.webPrefsShared.pendingValues));
			const keptDraft = draftMod.webPrefsShared.pendingArchived && draftMod.webPrefsShared.pendingArchived['se-1'];
			check('旧库草稿按存储域另存', !!keptDraft && keptDraft.values.enabled === false,
				JSON.stringify(keptDraft && keptDraft.values));
			await draftMod.webFetchPrefs();
			check('切回旧库时草稿不自动复活',
				draftMod.webPrefsShared.pendingValues.enabled === undefined &&
				!!draftMod.webPrefsShared.pendingArchived['se-1'],
				JSON.stringify({ v: draftMod.webPrefsShared.pendingValues, arch: !!draftMod.webPrefsShared.pendingArchived['se-1'] }));
			draftMod.webApplyNegotiatedSnapshot({ status: 'ok', prefs: { enabled: true }, rev: 2, instanceId: 'pi-a', storeEpoch: 'se-1', versioned: true, contract: true }, draftMod.webPrefsShared.hostGen);
			check('旧库快照确认后不清该存储域的归档（等用户显式恢复）',
				!!draftMod.webPrefsShared.pendingArchived['se-1'] &&
				draftMod.webPrefsShared.pendingArchived['se-1'].values.enabled === false,
				JSON.stringify(draftMod.webPrefsShared.pendingArchived));
		}

		// ---------- 8. 第三十六批回归：真实前缀文案 / 同库迟到 GET 不回滚 / 超时后迟到 404 不改状态 ----------
		{
			/* 8.1 旧宿主真实文案带挂载前缀（第三十六批 P1#1） */
			const prefixed = makeMod(async (u) => (String(u).includes('/voice-prefs-v2')
				? { ok: false, status: 400, text: async () => 'dsh-columbina-pet: expected /dsh-columbina-pet-7340/thumb/<petId>/<file>', json: async () => ({}) }
				: { ok: true, json: async () => ({ ok: true, status: 'ok', prefs: { enabled: false }, rev: 5 }) }));
			const prefixedRes = await prefixed.webFetchPrefs();
			check('带挂载前缀的真实 400 文案也回退旧协议',
				prefixedRes.status === 'ok' && prefixedRes.rev === 5 && prefixed.webPrefsShared.negotiated === 'legacy',
				JSON.stringify({ s: prefixedRes.status, rev: prefixedRes.rev, n: prefixed.webPrefsShared.negotiated }));

			/* 8.2 同库迟到的后台 GET 不能回滚已确认快照（第三十六批 P2#3） */
			const staleGet = makeMod(async (u) => (String(u).includes('/voice-prefs-v2')
				? { ok: true, json: async () => ({ ok: true, status: 'ok', prefs: { enabled: true }, rev: 5, instanceId: 'pi-a', storeEpoch: 'se-1' }) }
				: { ok: true, json: async () => ({}) }));
			const staleShared = staleGet.webPrefsShared;
			staleShared.negotiated = 'v2';
			staleShared.v2 = true;
			staleShared.v2Known = true;
			staleShared.strict = true;
			staleShared.instanceId = 'pi-a';
			staleShared.storeEpoch = 'se-1';
			staleShared.rev = 6;
			staleShared.lastSaved = Object.assign({}, DEFAULTS, { enabled: false });
			staleShared.lastSavedRev = 6;
			staleShared.snapshotVersioned = true;
			const staleOut = await staleGet.webNegotiatePrefs({ force: true, commit: true });
			check('同库迟到的后台 GET 不回滚已确认快照',
				staleOut === 'v2' && staleShared.rev === 6 && staleShared.lastSavedRev === 6 && staleShared.lastSaved.enabled === false,
				JSON.stringify({ out: staleOut, rev: staleShared.rev, lsr: staleShared.lastSavedRev, en: staleShared.lastSaved && staleShared.lastSaved.enabled }));

			/* 8.3 已超时的旧 POST 迟到 404 不能改掉新宿主的协商状态（第三十六批 P2#4） */
			let releasePost;
			const lateTimers = [];
			const latePostMod = makeMod(async (u, opt) => {
				if (String(u).includes('/voice-prefs-v2') && opt && opt.method === 'POST') {
					return new Promise((res) => { releasePost = res; });
				}
				return { ok: true, json: async () => ({ ok: true, status: 'ok', prefs: { enabled: false }, rev: 5 }) };
			}, {
				setTimeout: (fn, ms) => { lateTimers.push({ fn, ms }); return lateTimers.length; },
				clearTimeout: () => {}
			});
			const lateShared = latePostMod.webPrefsShared;
			lateShared.negotiated = 'v2';
			lateShared.v2 = true;
			lateShared.v2Known = true;
			lateShared.strict = true;
			lateShared.instanceId = 'pi-a';
			lateShared.storeEpoch = 'se-1';
			lateShared.lastSavedStore = 'se-1';
			let lateOutcome = 'pending';
			latePostMod.webSavePrefs({ enabled: false }, 1, 0, true).then((v) => { lateOutcome = v; });
			await new Promise((r) => setTimeout(r, 0));
			if (lateTimers[0]) lateTimers[0].fn();
			await new Promise((r) => setTimeout(r, 0));
			if (typeof releasePost === 'function') releasePost({ ok: false, status: 404 });
			await new Promise((r) => setTimeout(r, 30));
			check('超时后迟到的 404 不改协商状态、不再发起协商',
				lateOutcome === null && lateShared.negotiated === 'v2' && lateShared.strict === true,
				JSON.stringify({ out: lateOutcome, n: lateShared.negotiated, strict: lateShared.strict }));
		}

		// ---------- 9. 第三十七批回归：后台缺版本拒绝 / 未协商协商提交 / 并发共用请求仍提交 ----------
		{
			/* 9.1 后台成功信封缺 rev：不能替换已确认快照（第三十七批 P2#2） */
			const noRevMod = makeMod(async (u) => (String(u).includes('/voice-prefs-v2')
				? { ok: true, json: async () => ({ ok: true, status: 'ok', prefs: { enabled: false }, instanceId: 'pi-a', storeEpoch: 'se-1' }) }
				: { ok: true, json: async () => ({}) }));
			const noRevShared = noRevMod.webPrefsShared;
			noRevShared.negotiated = 'v2';
			noRevShared.v2 = true;
			noRevShared.v2Known = true;
			noRevShared.strict = true;
			noRevShared.instanceId = 'pi-a';
			noRevShared.storeEpoch = 'se-1';
			noRevShared.rev = 2;
			noRevShared.lastSaved = Object.assign({}, DEFAULTS, { enabled: true });
			noRevShared.lastSavedRev = 2;
			noRevShared.lastSavedStore = 'se-1';
			noRevShared.snapshotVersioned = true;
			noRevShared.autoPaused = false;
			const noRevOut = await noRevMod.webNegotiatePrefs({ force: true, commit: true });
			check('后台缺 rev 的成功信封不替换已确认快照',
				noRevOut === 'v2' && noRevShared.rev === 2 && noRevShared.lastSaved.enabled === true && noRevShared.autoPaused === false,
				JSON.stringify({ out: noRevOut, rev: noRevShared.rev, en: noRevShared.lastSaved && noRevShared.lastSaved.enabled, paused: noRevShared.autoPaused }));

			/* 9.2 未协商时被挡住的保存，会顺带提交只读协商快照（第三十七批 P2#3） */
			const posts = [];
			const commitMod = makeMod(async (u, opt) => {
				if (String(u).includes('/voice-prefs-v2') && !(opt && opt.method === 'POST')) {
					return { ok: true, json: async () => ({ ok: true, status: 'ok', prefs: { enabled: false }, rev: 2, instanceId: 'pi-a', storeEpoch: 'se-1' }) };
				}
				posts.push(JSON.parse(opt.body));
				return { ok: true, json: async () => ({ ok: true, status: 'ok', prefs: { enabled: true }, rev: 3, instanceId: 'pi-a', storeEpoch: 'se-1' }) };
			});
			const cm = commitMod.webPrefsShared;
			cm.negotiated = 'unknown';
			cm.v2 = false;
			cm.v2Known = false;
			cm.strict = false;
			const blocked = await commitMod.webSavePrefs({ enabled: true }, 1, 0, false);
			await new Promise((r) => setTimeout(r, 10));
			check('未协商时的保存被挡住', blocked && blocked.blocked === true, JSON.stringify(blocked));
			check('被挡住的保存顺带提交只读协商快照',
				cm.negotiated === 'v2' && cm.rev === 2 && cm.lastSavedRev === 2 && cm.lastSaved && cm.lastSaved.enabled === false,
				JSON.stringify({ n: cm.negotiated, rev: cm.rev, lsr: cm.lastSavedRev, en: cm.lastSaved && cm.lastSaved.enabled }));
			cm.negotiated = 'v2';
			cm.v2 = true;
			cm.v2Known = true;
			cm.strict = true;
			await commitMod.webSavePrefs({ enabled: true }, 2, cm.rev || 0, true);
			check('协商提交后重试带新 baseRev', posts.length === 1 && posts[0].__prefsBaseRev === 2, JSON.stringify(posts));

			/* 9.3 并发被挡住的保存共用同一次协商，提交要求不丢（第三十七批 P2#3） */
			let probeCount = 0;
			const sharedProbe = makeMod(async (u) => {
				if (String(u).includes('/voice-prefs-v2')) {
					probeCount += 1;
					return { ok: true, json: async () => ({ ok: true, status: 'ok', prefs: { enabled: false }, rev: 2, instanceId: 'pi-a', storeEpoch: 'se-1' }) };
				}
				return { ok: true, json: async () => ({}) };
			});
			const sp = sharedProbe.webPrefsShared;
			sp.negotiated = 'unknown';
			sp.v2 = false;
			sp.v2Known = false;
			sp.strict = false;
			await Promise.all([
				sharedProbe.webSavePrefs({ enabled: true }, 1, 0, false),
				sharedProbe.webSavePrefs({ enabled: true }, 2, 0, false)
			]);
			await new Promise((r) => setTimeout(r, 10));
			check('并发被挡住的保存只探测一次且仍提交快照',
				probeCount === 1 && sp.rev === 2 && sp.lastSavedRev === 2 && sp.negotiated === 'v2',
				JSON.stringify({ probes: probeCount, rev: sp.rev, lsr: sp.lastSavedRev, n: sp.negotiated }));
		}

		// ---------- 8. 第三十七批复核：missing 只认 rev 0 / 协商统一提交 ----------
		{
			let mode = 'ok';
			const m = makeMod(async (u) => (String(u).includes('/voice-prefs-v2')
				? { ok: true, json: async () => (mode === 'ok'
					? { ok: true, status: 'ok', prefs: { enabled: false, intervalSec: 60 }, rev: 3, instanceId: 'pi-m', storeEpoch: 'se-m' }
					: { ok: true, status: 'missing', prefs: {}, rev: mode === 'bad' ? 12 : 0, instanceId: 'pi-m', storeEpoch: mode === 'bad' ? 'se-m' : 'se-m2' }) }
				: { ok: false, status: 404 }));
			await m.webNegotiatePrefs({ force: true });
			check('协商成功会直接提交 ok 快照',
				m.webPrefsShared.lastSavedRev === 3 && m.webPrefsShared.lastSaved && m.webPrefsShared.lastSaved.intervalSec === 60,
				JSON.stringify({ lsr: m.webPrefsShared.lastSavedRev }));
			mode = 'bad';
			await m.webNegotiatePrefs({ force: true });
			check('missing 带更高版本按读失败、不清旧快照',
				m.webPrefsShared.lastSavedRev === 3 && m.webPrefsShared.lastSaved !== null,
				JSON.stringify({ lsr: m.webPrefsShared.lastSavedRev, ls: !!m.webPrefsShared.lastSaved }));
			mode = 'missing';
			await m.webNegotiatePrefs({ force: true });
			check('missing rev 0 清掉旧快照并回到版本 0',
				m.webPrefsShared.lastSaved === null && m.webPrefsShared.rev === 0 &&
				m.webPrefsShared.lastSavedRev === 0 && m.webPrefsShared.autoPaused === true,
				JSON.stringify({ ls: m.webPrefsShared.lastSaved, rev: m.webPrefsShared.rev, paused: m.webPrefsShared.autoPaused }));
		}
		{
			/* apply 层自己的 missing rev 校验：fetch 层会先挡一次，这里直接驱动后台提交（M188 回归） */
			const m = makeMod(async (u) => (String(u).includes('/voice-prefs-v2')
				? { ok: true, json: async () => ({ ok: true, status: 'ok', prefs: { enabled: true }, rev: 4, instanceId: 'pi-d', storeEpoch: 'se-d' }) }
				: { ok: false, status: 404 }));
			await m.webNegotiatePrefs({ force: true });
			const rejected = m.webApplyNegotiatedSnapshot(
				{ status: 'missing', rev: 12, prefs: null, versioned: true, genAtFetch: m.webPrefsShared.hostGen },
				m.webPrefsShared.hostGen
			);
			check('后台提交也拒绝带更高版本的 missing',
				rejected === false && m.webPrefsShared.lastSavedRev === 4,
				JSON.stringify({ ok: rejected, lsr: m.webPrefsShared.lastSavedRev }));
		}
		{
			let gets = 0;
			let rev = 1;
			const m = makeMod(async (u) => {
				if (!String(u).includes('/voice-prefs-v2')) return { ok: false, status: 404 };
				gets += 1;
				return { ok: true, json: async () => ({ ok: true, status: 'ok', prefs: { enabled: true }, rev: rev++, instanceId: 'pi-c', storeEpoch: 'se-c' }) };
			});
			await m.webNegotiatePrefs({ force: true });
			const before = gets;
			await m.webNegotiatePrefs({ commit: true });
			check('已有路由结论+要求同步快照时仍取一趟并提交',
				gets === before + 1 && m.webPrefsShared.rev === 2,
				JSON.stringify({ gets: gets - before, rev: m.webPrefsShared.rev }));
		}

		{
			/* 9. 空库/rev:0 的存储域收尾（6.2sol 第三十八批复核 P2-2/3/4） */
			const badMissing = await makeMod(async (u) => (String(u).includes('/voice-prefs-v2')
				? { ok: true, json: async () => ({ ok: true, status: 'missing', prefs: {}, rev: 12, instanceId: 'pi-x', storeEpoch: 'se-x' }) }
				: { ok: false, status: 404 })).webFetchPrefs();
			check('非法 missing 的版本不进结果也不抬共享 rev',
				badMissing.status === 'read_error' && badMissing.rev === null && badMissing.versioned === false,
				JSON.stringify({ status: badMissing.status, rev: badMissing.rev, versioned: badMissing.versioned }));
		}
		{
			const m = makeMod(async () => ({ ok: false, status: 404 }));
			const sh = m.webPrefsShared;
			sh.negotiated = 'v2';
			sh.storeEpoch = 'se-same';
			sh.rev = 1;
			sh.lastSavedRev = 1;
			sh.lastSaved = m.webPrefsShared.lastSaved;
			sh.snapshotVersioned = true;
			const applied = m.webApplyNegotiatedSnapshot(
				{ status: 'missing', rev: 0, prefs: null, versioned: true, storeEpoch: 'se-same', genAtFetch: sh.hostGen },
				sh.hostGen
			);
			check('同库迟到的 missing rev:0 不清已确认写入',
				applied === false && sh.rev === 1,
				JSON.stringify({ applied, rev: sh.rev }));
		}
		{
			const m = makeMod(async () => ({ ok: false, status: 404 }));
			const sh = m.webPrefsShared;
			sh.negotiated = 'v2';
			sh.storeEpoch = 'se-new';
			sh.rev = 0;
			sh.lastSaved = null;
			sh.lastSavedRev = 0;
			sh.snapshotVersioned = false;
			sh.strict = false;
			sh.autoPaused = true;
			const applied = m.webApplyNegotiatedSnapshot(
				{ status: 'ok', prefs: { enabled: true, intervalSec: 180, voiceLang: 'en' }, rev: 0, versioned: true, storeEpoch: 'se-new', genAtFetch: sh.hostGen },
				sh.hostGen
			);
			check('新库 rev:0 快照能落地且带存储归属',
				applied === true && sh.lastSavedStore === 'se-new' && sh.lastSaved && sh.lastSaved.intervalSec === 180 && sh.autoPaused === false,
				JSON.stringify({ applied, store: sh.lastSavedStore, interval: sh.lastSaved && sh.lastSaved.intervalSec, paused: sh.autoPaused }));
		}
		{
			const m = makeMod(async (u) => (String(u).includes('/voice-prefs-v2')
				? { ok: true, json: async () => ({ ok: true, status: 'missing', prefs: {}, rev: 0, instanceId: 'pi-e', storeEpoch: 'se-empty' }) }
				: { ok: false, status: 404 }));
			const sh = m.webPrefsShared;
			sh.storeEpoch = 'se-old';
			sh.lastSaved = { enabled: true, voiceLang: 'ja' };
			sh.lastSavedStore = 'se-old';
			sh.lastSavedRev = 2;
			sh.rev = 2;
			sh.snapshotVersioned = true;
			sh.strict = true;
			await m.webNegotiatePrefs({ force: true });
			check('空库确认清掉旧快照并记住空库归属',
				sh.lastSaved === null && sh.rev === 0 && sh.lastSavedRev === 0 && sh.autoPaused === true &&
				sh.lastSavedStore === 'se-empty',
				JSON.stringify({ rev: sh.rev, lsr: sh.lastSavedRev, paused: sh.autoPaused, store: sh.lastSavedStore }));
		}
		// ---------- 10. 第四十批回归：legacy 独立作用域 / 归档草稿不复活 ----------
		{
			const m = makeMod(async (u) => (String(u).includes('/voice-prefs-v2')
				? { ok: false, status: 400, text: async () => 'dsh-columbina-pet: expected /dsh-columbina-pet-7340/thumb/pet/0.webp' }
				: { ok: true, json: async () => ({ enabled: true, intervalSec: 180, voiceLang: 'en' }) }));
			const S = m.webPrefsShared;
			S.hostGen = 3;
			S.instanceId = 'pi-a';
			S.storeEpoch = 'se-a';
			S.rev = 2;
			S.lastSavedRev = 2;
			S.snapshotVersioned = true;
			S.lastSaved = { enabled: false, voiceLang: 'ja' };
			S.lastSavedStore = 'se-a';
			S.pendingValues = { enabled: false };
			S.pendingStore = { enabled: 'se-a' };
			const res = await m.webFetchPrefs();
			check('回退 legacy 时开新宿主代次与独立作用域',
				S.negotiated === 'legacy' && S.hostGen === 4 && S.storeEpoch === 'legacy@4' && S.instanceId === '' && S.strict === false,
				JSON.stringify({ neg: S.negotiated, gen: S.hostGen, store: S.storeEpoch, inst: S.instanceId }));
			check('legacy 回包按发出时的作用域交付，旧 v2 草稿不压它',
				res.status === 'ok' && res.storeEpoch === 'legacy@4' && res.genAtFetch === 4 &&
				S.pendingStore.enabled === undefined && S.storeEpoch !== 'se-a' && !!S.pendingArchived['se-a'],
				JSON.stringify({ store: res.storeEpoch, gen: res.genAtFetch, draft: S.pendingStore.enabled }));
		}
		{
			const m = makeMod(async () => ({ ok: false, status: 404 }));
			const S = m.webPrefsShared;
			S.instanceId = 'pi-a';
			S.storeEpoch = 'se-1';
			S.pendingValues = { enabled: false };
			S.pendingStore = { enabled: 'se-1' };
			S.pendingArchived = Object.create(null);
			const a = m.webPrefsAdoptIdentity('pi-a', 'se-2', 0);
			const moved = !!S.pendingArchived['se-1'] && S.pendingValues.enabled === undefined;
			const b = m.webPrefsAdoptIdentity('pi-a', 'se-1', S.hostGen);
			check('换库时旧草稿归档，切回不自动复活且归档保留',
				a === 'switched' && moved && b === 'switched' && S.pendingValues.enabled === undefined &&
				!!S.pendingArchived['se-1'],
				JSON.stringify({ a, moved, b, val: S.pendingValues.enabled, arch: !!S.pendingArchived['se-1'] }));
			m.webApplyNegotiatedSnapshot({ status: 'ok', prefs: { enabled: true }, rev: 2, instanceId: 'pi-a', storeEpoch: 'se-1', versioned: true, contract: true }, S.hostGen);
			check('确认新快照后归档桶仍在（快照确认不搬草稿）', !!S.pendingArchived['se-1'],
				JSON.stringify(S.pendingArchived));
		}
		// ---------- 10. 第四十一批复核 P2#1：旧协议临时作用域不得冒充 v2 身份 ----------
		{
			let posts = 0;
			const m = makeMod(async (u, opt) => {
				if (opt && opt.method === 'POST') posts += 1;
				if (String(u).includes('/voice-prefs-v2')) {
					return { ok: true, json: async () => ({ ok: true, status: 'ok', prefs: { enabled: true, intervalSec: 180, voiceLang: 'en' }, rev: 3, instanceId: 'pi-b', storeEpoch: 'se-b' }) };
				}
				return { ok: true, json: async () => ({}) };
			});
			const S = m.webPrefsShared;
			S.negotiated = 'legacy';
			S.v2 = false;
			S.v2Known = true;
			S.strict = false;
			S.hostGen = 2;
			S.instanceId = '';
			S.storeEpoch = 'legacy';
			S.lastSaved = { enabled: true, intervalSec: 60, voiceLang: 'ja' };
			S.lastSavedRev = 0;
			S.lastSavedStore = 'legacy';
			S.pendingValues = { enabled: false };
			S.pendingStore = { enabled: 'legacy' };
			const observed = [];
			m.webPrefsListeners.add(() => observed.push([S.storeEpoch, S.lastSavedStore, S.rev, S.autoPaused]));
			const r = await m.webNegotiatePrefs({ force: true, commit: true });
			check('后台协商只通知一次完整的新域快照', JSON.stringify(observed) === JSON.stringify([['se-b', 'se-b', 3, false]]), JSON.stringify(observed));
			check('legacy→v2 后旧协议快照被 v2 新快照替换',
				r === 'v2' && S.storeEpoch === 'se-b' && S.lastSavedStore === 'se-b' &&
				S.lastSaved && S.lastSaved.intervalSec === 180 && S.lastSaved.voiceLang === 'en' && S.autoPaused === false,
				JSON.stringify({ r, store: S.storeEpoch, ls: S.lastSaved && S.lastSaved.intervalSec, lss: S.lastSavedStore, ap: S.autoPaused }));
			S.negotiated = 'v2';
			S.storeEpoch = 'legacy';
			const g = await m.webSavePrefs({ enabled: true }, 3, 0, true);
			check('v2 已确认但身份仍是 legacy 时不发写入', !!g && g.hostChanged === true && posts === 0,
				JSON.stringify({ g, posts }));
		}
		// ---------- 11. 第四十三批：legacy→v2 不吞草稿 / 身份守卫 / 空库恢复归档 ----------
		{
			let posts = 0;
			const m = makeMod(async (u, opt) => {
				if (String(u).includes('/voice-prefs-v2') && opt && opt.method === 'POST') posts += 1;
				return { ok: true, json: async () => ({}) };
			});
			const S = m.webPrefsShared;
			S.negotiated = 'v2';
			S.v2 = true;
			S.v2Known = true;
			S.strict = true;
			S.storeEpoch = 'se-b';
			S.instanceId = 'pi-b';
			S.lastSavedStore = '';
			const g = await m.webSavePrefs({ enabled: true }, 1, 0, true);
			check('v2 身份未确认（lastSavedStore 空）时保存先重协商、不发写入',
				!!g && g.hostChanged === true && posts === 0,
				JSON.stringify({ g, posts }));
		}
		{
			const m = makeMod(async () => ({ ok: true, json: async () => ({ ok: true, status: 'ok', prefs: { enabled: true, intervalSec: 180, voiceLang: 'en' }, rev: 3, instanceId: 'pi-b', storeEpoch: 'se-b' }) }));
			const S = m.webPrefsShared;
			S.negotiated = 'legacy';
			S.v2 = false;
			S.v2Known = true;
			S.strict = false;
			S.hostGen = 2;
			S.instanceId = '';
			S.storeEpoch = 'legacy';
			S.lastSaved = { enabled: true, intervalSec: 60, voiceLang: 'ja' };
			S.lastSavedRev = 0;
			S.lastSavedStore = 'legacy';
			S.pendingValues = { enabled: false };
			S.pendingStore = { enabled: 'legacy' };
			S.pendingArchived = Object.create(null);
			const out = await m.webNegotiatePrefs({ force: true, commit: true });
			check('legacy→v2 时 legacy 草稿按原作用域归档、不自动改记到新库',
				out === 'v2' && S.pendingValues.enabled === undefined &&
				!!S.pendingArchived['legacy'] && S.pendingArchived['legacy'].values.enabled === false,
				JSON.stringify({ out, val: S.pendingValues.enabled, arch: S.pendingArchived['legacy'] && S.pendingArchived['legacy'].values }));
		}
		{
			const m = makeMod(async () => ({ ok: true, json: async () => ({}) }));
			const S = m.webPrefsShared;
			S.storeEpoch = 'se-empty-2';
			S.pendingArchived = {
				'se-a': { values: { enabled: false }, stores: { enabled: 'se-a' }, rev: 1 },
				'se-b': { values: { voiceLang: 'ja' }, stores: { voiceLang: 'se-b' }, rev: 3 }
			};
			S.pendingValues = Object.create(null);
			S.pendingStore = Object.create(null);
			const applied = m.webApplyNegotiatedSnapshot({ status: 'missing', rev: 0, storeEpoch: 'se-empty-2', versioned: true }, S.hostGen);
			check('空库确认不搬运其他库的归档草稿',
				applied === true && S.pendingValues.enabled === undefined && S.pendingValues.voiceLang === undefined &&
				!!S.pendingArchived['se-a'] && S.pendingArchived['se-a'].values.enabled === false &&
				!!S.pendingArchived['se-b'] && S.pendingArchived['se-b'].values.voiceLang === 'ja',
				JSON.stringify({ applied, vals: Object.keys(S.pendingValues), arch: Object.keys(S.pendingArchived) }));
		{
			const m = makeMod(async () => ({ ok: true, json: async () => ({}) }));
			const S = m.webPrefsShared;
			S.rev = 28;
			S.lastSavedRev = 28;
			S.lastSaved = { enabled: true };
			S.lastSavedStore = 'se-x';
			S.snapshotVersioned = true;
			m.webCommitEmptyStore('se-x');
			check('空库提交把版本下限也归零（下一笔 baseRev 从 0 起）',
				S.rev === 0 && S.lastSavedRev === 0 && S.lastSaved === null,
				JSON.stringify({ rev: S.rev, lsr: S.lastSavedRev, ls: S.lastSaved }));
		}
		}
		// ---------- 12. 第四十二批：空身份硬挡 / 归档 rev / 显式恢复 ----------
		{
			let posts = 0;
			const m = makeMod(async (u, opt) => {
				if (opt && opt.method === 'POST') { posts += 1; return { ok: true, json: async () => ({ ok: true, prefs: {}, rev: 0 }) }; }
				if (String(u).includes('/voice-prefs-v2')) return { ok: false, status: 404, json: async () => ({}) };
				return { ok: true, json: async () => ({}) };
			});
			const S = m.webPrefsShared;
			S.negotiated = 'v2'; S.v2 = true; S.v2Known = true; S.strict = true;
			S.instanceId = 'pi-a'; S.storeEpoch = ''; S.lastSavedStore = '';
			const g1 = await m.webSavePrefs({ enabled: true }, 1, 0, true);
			S.negotiated = 'v2'; S.instanceId = ''; S.storeEpoch = 'se-1'; S.lastSavedStore = 'se-1';
			const g2 = await m.webSavePrefs({ enabled: true }, 2, 0, true);
			S.negotiated = 'v2'; S.instanceId = 'pi-a'; S.storeEpoch = 'se-1'; S.lastSavedStore = 'se-1';
			const g3 = await m.webSavePrefs({ enabled: true }, 3, 0, true);
			check('v2 写入硬挡空存储代次与空实例号，身份齐全才发 POST',
				!!g1 && g1.hostChanged === true && !!g2 && g2.hostChanged === true && posts === 1,
				JSON.stringify({ g1, g2, posts, g3 }));
		}
		{
			const m = makeMod(async () => ({ ok: true, json: async () => ({}) }));
			const S = m.webPrefsShared;
			S.hostGen = 0; S.instanceId = 'pi-a'; S.storeEpoch = 'se-a';
			S.lastSavedStore = 'se-a'; S.lastSavedRev = 5; S.rev = 5;
			S.pendingValues = { enabled: false }; S.pendingStore = { enabled: 'se-a' };
			S.pendingArchived = Object.create(null);
			m.webPrefsAdoptIdentity('pi-a', 'se-b', 0);
			const bucket = S.pendingArchived['se-a'];
			check('归档桶记源库归零前的确认版本（rev 5 不被记成 0）',
				!!bucket && bucket.rev === 5 && bucket.values.enabled === false, JSON.stringify(bucket));
		}
		{
			const m = makeMod(async () => ({ ok: true, json: async () => ({}) }));
			const S = m.webPrefsShared;
			S.storeEpoch = 'se-a';
			S.pendingValues = Object.create(null); S.pendingStore = Object.create(null);
			S.pendingArchived = {
				'se-a': { values: { enabled: false }, stores: { enabled: 'se-a' }, rev: 2 },
				'se-b': { values: { voiceLang: 'ja' }, stores: { voiceLang: 'se-b' }, rev: 3 }
			};
			const wrong = m.webRestoreArchivedDrafts('se-b');
			const ok = m.webRestoreArchivedDrafts('se-a');
			check('显式恢复只搬当前存储域的归档',
				wrong === 0 && ok === 1 && S.pendingValues.enabled === false &&
				S.pendingStore.enabled === 'se-a' && S.pendingArchived['se-a'] === undefined &&
				!!S.pendingArchived['se-b'],
				JSON.stringify({ wrong, ok, vals: S.pendingValues, arch: Object.keys(S.pendingArchived) }));
		}
		// ---------- 13. 第四十三批：部分恢复 / 归档按条目基准 / legacy 临时域身份 ----------
		{
			const m = makeMod(async () => ({ ok: true, json: async () => ({}) }));
			const S = m.webPrefsShared;
			S.storeEpoch = 'se-a';
			S.pendingValues = { voiceLang: 'en' };
			S.pendingStore = { voiceLang: 'se-a' };
			S.pendingArchived = { 'se-a': { values: { voiceLang: 'ja', enabled: false }, stores: { voiceLang: 'se-a', enabled: 'se-a' }, rev: 5, revs: { voiceLang: 4, enabled: 5 } } };
			const n = m.webRestoreArchivedDrafts();
			check('显式恢复只搬没被活动草稿挡住的条目',
				n === 1 && S.pendingValues.enabled === false && S.pendingValues.voiceLang === 'en' &&
				!!S.pendingArchived['se-a'] && S.pendingArchived['se-a'].values.voiceLang === 'ja' &&
				S.pendingArchived['se-a'].values.enabled === undefined,
				JSON.stringify({ n, vals: S.pendingValues, arch: S.pendingArchived }));
			check('被挡住的旧草稿留在桶里并保留自己的基准版本',
				!!S.pendingArchived['se-a'] && !!S.pendingArchived['se-a'].revs && S.pendingArchived['se-a'].revs.voiceLang === 4,
				JSON.stringify(S.pendingArchived['se-a']));
			check('恢复条目带回自己的基准版本', !!(S.pendingRev && S.pendingRev.enabled === 5),
				JSON.stringify({ rev: S.pendingRev }));
		}
		{
			const m = makeMod(async () => ({ ok: true, json: async () => ({}) }));
			const S = m.webPrefsShared;
			S.hostGen = 0; S.instanceId = 'pi-a'; S.storeEpoch = 'se-a';
			S.lastSavedStore = 'se-a'; S.lastSavedRev = 5; S.rev = 5;
			S.pendingValues = { voiceLang: 'ja' };
			S.pendingStore = { voiceLang: 'se-a' };
			S.pendingRev = { voiceLang: 5 };
			S.pendingArchived = Object.create(null);
			m.webPrefsAdoptIdentity('pi-a', 'se-b', 0);
			const b1 = S.pendingArchived['se-a'];
			/* 切回 se-a 时库已 rev:6，没编辑又切走：原草稿的基准版本不能被改写成 6 */
			S.lastSavedStore = 'se-a'; S.lastSavedRev = 6; S.rev = 6;
			m.webPrefsAdoptIdentity('pi-a', 'se-a', S.hostGen);
			m.webPrefsAdoptIdentity('pi-a', 'se-b', S.hostGen);
			const b2 = S.pendingArchived['se-a'];
			check('归档条目带编辑时基准版本，桶版本不被后来的 rev 改写',
				!!b1 && b1.rev === 5 && !!b1.revs && b1.revs.voiceLang === 5 &&
				!!b2 && b2.rev === 5 && !!b2.revs && b2.revs.voiceLang === 5,
				JSON.stringify({ b1, b2 }));
		}
		{
			let posts = 0;
			const m = makeMod(async (u, opt) => {
				if (opt && opt.method === 'POST') posts += 1;
				return { ok: true, json: async () => ({}) };
			});
			const S = m.webPrefsShared;
			S.negotiated = 'v2'; S.v2 = true; S.v2Known = true; S.strict = true;
			S.instanceId = 'pi-a'; S.storeEpoch = 'legacy@2'; S.lastSavedStore = 'legacy@2';
			const g = await m.webSavePrefs({ enabled: true }, 1, 0, true);
			check('旧协议临时域（legacy@N）也不能当 v2 存储域写入',
				!!g && g.hostChanged === true && posts === 0,
				JSON.stringify({ g, posts }));
		}

		// ---------- 14. 第四十四批：回退旧协议先归档 v2 草稿，再开一代新的临时域 ----------
		{
			const m = makeMod(async () => ({ ok: false, status: 404 }));
			const S = m.webPrefsShared;
			S.hostGen = 5;
			S.instanceId = 'pi-a';
			S.storeEpoch = 'se-a';
			S.rev = 2;
			S.lastSavedRev = 2;
			S.snapshotVersioned = true;
			S.lastSaved = { enabled: true, voiceLang: 'en' };
			S.lastSavedStore = 'se-a';
			S.pendingValues = { enabled: false, voiceLang: 'ja' };
			S.pendingStore = { enabled: 'se-a', voiceLang: 'se-a' };
			S.pendingRev = { enabled: 2, voiceLang: 2 };
			m.webSetNegotiated('legacy');
			check('回退旧协议先按原域归档 v2 草稿再开新临时域',
				S.storeEpoch === 'legacy@6' && S.hostGen === 6 && S.instanceId === '' &&
				S.pendingValues.enabled === undefined && S.pendingStore.enabled === undefined &&
				!!S.pendingArchived['se-a'] && S.pendingArchived['se-a'].values.enabled === false &&
				S.pendingArchived['se-a'].revs.enabled === 2 && S.autoPaused === true,
				JSON.stringify({ store: S.storeEpoch, gen: S.hostGen, pend: S.pendingValues, arch: S.pendingArchived['se-a'] }));
			const back = m.webPrefsAdoptIdentity('pi-a', 'se-a', S.hostGen);
			check('新临时域切回原 v2 库不自动复活草稿',
				back === 'switched' && S.pendingValues.enabled === undefined && !!S.pendingArchived['se-a'],
				JSON.stringify({ back, val: S.pendingValues.enabled }));
		}
		// ---------- 15. 第四十五批：恢复账本只提交仍有效的恢复项 / 归档计数按可搬条目 ----------
		{
			const m = makeMod(async () => ({ ok: true, json: async () => ({}) }));
			const S = m.webPrefsShared;
			S.storeEpoch = 'se-a';
			S.pendingValues = Object.create(null);
			S.pendingStore = Object.create(null);
			S.pendingRev = Object.create(null);
			S.writeSeq = Object.create(null);
			S.restoredSeq = Object.create(null);
			S.pendingArchived = {
				'se-a': {
					values: { voiceLang: 'ja', enabled: false },
					stores: { voiceLang: 'se-a', enabled: 'se-a' },
					revs: { voiceLang: 3, enabled: 4 },
					rev: 4
				}
			};
			const n = m.webRestoreArchivedDrafts();
			const p1 = m.webRestoredPendingPatch();
			check('恢复账本记录搬出的条目，两个字段都算仍有效的恢复项',
				n === 2 && Object.keys(p1).length === 2 && p1.enabled === false && p1.voiceLang === 'ja' &&
				S.restoredSeq && Number.isFinite(S.restoredSeq.enabled) && S.writeSeq.enabled === S.restoredSeq.enabled,
				JSON.stringify({ n, p1, restored: S.restoredSeq }));
			/* 用户又改了同一个字段：序号变了，就不再是「恢复出来的那个值」 */
			S.writeSeq.enabled = (S.writeSeq.enabled || 0) + 1;
			const p2 = m.webRestoredPendingPatch();
			check('恢复项被重新编辑后不再算仍有效的恢复项',
				Object.keys(p2).length === 1 && p2.voiceLang === 'ja' && p2.enabled === undefined,
				JSON.stringify(p2));
			/* 确认保存或放弃后，活动表里没有这个键了：账本项随之失效 */
			delete S.pendingValues.voiceLang;
			check('恢复项离开活动表后计数归零', m.webRestoredPendingCount() === 0,
				JSON.stringify({ vals: S.pendingValues, restored: S.restoredSeq }));
		}
		{
			const m = makeMod(async () => ({ ok: true, json: async () => ({}) }));
			const S = m.webPrefsShared;
			S.storeEpoch = 'se-a';
			S.pendingValues = { enabled: 'draft' };
			S.pendingArchived = {
				'se-a': {
					values: { enabled: false, voiceLang: 'ja' },
					stores: { enabled: 'se-a', voiceLang: 'se-a' },
					revs: { enabled: 2, voiceLang: 3 },
					rev: 3
				}
			};
			check('归档草稿计数只数能真正搬出的条目', m.webArchivedDraftCount() === 1,
				String(m.webArchivedDraftCount()));
		}
		{
			const m = makeMod(async () => ({ ok: false, status: 404 }));
			const S = m.webPrefsShared;
			S.hostGen = 5;
			S.instanceId = 'pi-a';
			S.storeEpoch = 'se-a';
			S.pendingValues = { enabled: false };
			S.pendingStore = { enabled: 'se-a' };
			S.restoredSeq = { enabled: 7 };
			S.pendingArchived = Object.create(null);
			m.webSetNegotiated('legacy');
			check('换临时域清掉恢复账本，不会在别的域里冒充「恢复出来的值」',
				S.storeEpoch === 'legacy@6' && (!S.restoredSeq || S.restoredSeq.enabled === undefined),
				JSON.stringify({ store: S.storeEpoch, restored: S.restoredSeq }));
		}
		// 首次绑定的先后顺序，以及读取与提交之间的存活检查。
		{
			const gets = [];
			const m = makeMod(() => new Promise(resolve => gets.push(resolve)));
			const S = m.webPrefsShared;
			const replyFrom = (storeEpoch, enabled, rev) => ({ ok: true, json: async () => ({
				ok: true, status: 'ok', prefs: { enabled }, rev, instanceId: 'pi-a', storeEpoch
			}) });
			const old = m.webFetchPrefsRaw();
			const current = m.webFetchPrefsRaw();
			gets[1](replyFrom('se-new', true, 1));
			const firstAccepted = m.webCommitPrefsSnapshot(await current);
			gets[0](replyFrom('se-old', false, 5));
			const discarded = m.webCommitPrefsSnapshot(await old);
			check('冷启动绑定新库后，旧库晚到也不能切域或暂停', firstAccepted.accepted && discarded.retry === 'scope' &&
				S.storeEpoch === 'se-new' && S.rev === 1 && S.lastSaved.enabled === true && S.autoPaused === false);

			const result = m.webFetchPrefsRaw();
			gets[2](replyFrom('se-foreign', false, 8));
			const disposed = m.webCommitPrefsSnapshot(await result, { isCurrent: () => false });
			check('偏好已取回也要在提交时核本卡存活', disposed.retry === 'scope' && S.storeEpoch === 'se-new' && S.rev === 1);

			let alive = true;
			const fallingBack = m.webFetchPrefsRaw(() => alive);
			alive = false;
			gets[3]({ ok: false, status: 404 });
			const ignored = await fallingBack;
			check('v2 请求期间卸载后，不切旧协议也不发回退 GET', ignored.hostChanged === true && gets.length === 4 &&
				S.negotiated === 'v2' && S.storeEpoch === 'se-new' && S.autoPaused === false);
		}
		{
			let posts = 0;
			const m = makeMod(async () => {
				posts += 1;
				return { ok: true, json: async () => ({ ok: true, prefs: { enabled: false }, rev: 2, instanceId: 'pi-other', storeEpoch: 'se-other' }) };
			});
			const S = m.webPrefsShared;
			Object.assign(S, { negotiated: 'legacy', hostBuild: 'build-B', legacyBuild: 'build-A' });
			const blocked = await m.webSavePrefs({ enabled: false }, 1, 0, false);
			check('旧协议看到新构建但未确认新域前不允许写入', blocked.blocked === true && posts === 0);
			Object.assign(S, { negotiated: 'v2', instanceId: 'pi-a', storeEpoch: 'se-a', lastSavedStore: 'se-a', rev: 1 });
			const foreign = await m.webSavePrefs({ enabled: false }, 2, 1, true);
			check('异域确认不回写快照或推进版本', posts === 1 && foreign.hostChanged === true && S.rev === 1 && S.storeEpoch === 'se-a');
		}
		for (const [name, response, expected] of [
			['旧宿主诊断失败但已激活', { ok: true, json: async () => ({ ok: false, activatedBuildSha256: 'A', buildSha256: 'B' }) }, 'A'],
			['老版只有入口指纹', { ok: true, json: async () => ({ buildSha256: 'B' }) }, 'B'],
			['激活指纹不可读', { ok: true, json: async () => ({ activatedBuildSha256: null }) }, null],
			['非成功响应', { ok: false, json: async () => ({ activatedBuildSha256: 'A' }) }, null],
			['损坏正文', { ok: true, json: async () => JSON.parse('{') }, null],
			['断连', null, null]
		]) {
			const requests = [];
			const m = makeMod(async (u, opts) => {
				requests.push([u, opts.cache, opts.method || 'GET']);
				if (!response) throw new Error('offline');
				return response;
			});
			const actual = await m.webHostIdentity();
			check('轻量查询兼容或安全失败，' + name, actual === expected && requests.length === 1 &&
				requests[0].join() === '/api/healthz?identity=1,no-store,GET');
		}
		for (const stage of ['headers', 'body']) {
			let timer, timeout, signal, cleared = 0;
			const wait = Promise.withResolvers();
			const reached = Promise.withResolvers();
			const m = makeMod(async (u, opts) => {
				signal = opts.signal;
				if (stage === 'headers') { reached.resolve(); return wait.promise; }
				return { ok: true, json() { reached.resolve(); return wait.promise; } };
			}, { setTimeout(fn, ms) { timer = fn; timeout = ms; return 1; }, clearTimeout() { cleared++; } });
			const pending = m.webHostIdentity();
			await reached.promise;
			timer();
			const result = await pending;
			wait.resolve(stage === 'headers' ? { ok: true, json: async () => ({ activatedBuildSha256: 'late' }) } :
				{ activatedBuildSha256: 'late' });
			check('忽略 abort 仍按时结束身份查询 ' + stage, result === null && timeout === 1200 && signal.aborted && cleared === 1);
		}
		{
			const requests = [];
			const m = makeMod(async (u, opts) => {
				requests.push(opts.method || 'GET');
				return { ok: true, json: async () => ({ activatedBuildSha256: null }) };
			});
			const s = m.webPrefsShared;
			Object.assign(s, { negotiated: 'legacy', hostBuild: 'A', legacyBuild: 'A', autoPaused: true });
			s.pendingValues.enabled = false;
			const valid = await m.webProbePrefsHost(() => true);
			check('旧协议无新证明时探测两次后退出，保留草稿与暂停', !valid && requests.join() === 'GET,GET' &&
				s.hostBuild === 'A' && s.pendingValues.enabled === false && s.autoPaused);
		}
		{
			let build = 'build-A';
			const probes = [];
			const m = makeMod(async u => {
				const url = new URL(u, 'http://fixture.invalid');
				if (url.pathname === '/api/healthz') {
					probes.push(url.searchParams.get('identity'));
					return { ok: true, json: async () => ({ activatedBuildSha256: build }) };
				}
				if (url.pathname === '/api/voice-prefs-v2') return { ok: false, status: 404 };
				if (url.pathname !== '/api/voice-prefs') throw new Error('Unexpected route ' + u);
				build = 'build-B';
				return { ok: true, json: async () => ({ enabled: true, voiceLang: 'en' }) };
			});
			const S = m.webPrefsShared;
			Object.assign(S, { hostGen: 2, negotiated: 'legacy', hostBuild: 'build-A', legacyBuild: 'build-A',
				storeEpoch: 'legacy@2', lastSavedStore: 'legacy@2', lastSaved: { enabled: true, voiceLang: 'ja' } });
			S.pendingValues.enabled = false;
			S.pendingStore.enabled = 'legacy@2';
			check('旧协议读取前有独立宿主证明', await m.webProbePrefsHost(() => true) && S.hostBuild === 'build-A');
			const crossed = await m.webFetchPrefsRaw();
			check('读取前后各发一次轻量查询', probes.join() === '1,1');
			const refused = m.webCommitPrefsSnapshot(crossed);
			check('旧协议 GET 期间换宿主，读后核验拒绝跨构建快照', crossed.legacyProofExpired && refused.retry === 'scope' &&
				S.lastSaved.voiceLang === 'ja' && S.storeEpoch === 'legacy@2' && S.pendingValues.enabled === false);
			S.hostBuild = 'build-B';
			const current = m.webCommitPrefsSnapshot(await m.webFetchPrefsRaw());
			check('在新构建内读到同域偏好后，切新域并归档原草稿', current.accepted && S.storeEpoch === 'legacy@3' &&
				S.lastSaved.voiceLang === 'en' && S.pendingArchived['legacy@2'].values.enabled === false && !S.autoPaused);
		}
		{
			let deadlineTimer;
			let deadlineMs;
			let cleared = 0;
			let signal;
			let finishBody;
			const m = makeMod(async (u, options) => {
				signal = options.signal;
				return { ok: true, json: () => new Promise(resolve => { finishBody = resolve; }) };
			}, { setTimeout(fn, ms) { deadlineTimer = fn; deadlineMs = ms; return 1; }, clearTimeout() { cleared += 1; } });
			m.webSetNegotiated('legacy');
			const req = m.webFetchPrefsRaw();
			await Promise.resolve();
			deadlineTimer();
			const res = await req;
			finishBody({ enabled: false });
			check('旧协议 GET 的截止覆盖 JSON 体并中止超时请求', res.status === 'read_error' &&
				deadlineMs === 2000 && signal.aborted && cleared === 1);
		}
		deadline.disarm();
	} catch (err) {
		check('用例过程没有抛错', false, String((err && err.stack) || err));
		deadline.disarm();
	}
	const bad = results.filter((r) => !r.ok);
	require('./_done.cjs')(results.length - bad.length, bad.length);
})();
