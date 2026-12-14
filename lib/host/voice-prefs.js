import fs from "node:fs";
import { createHash, randomUUID } from "node:crypto";
import { join } from "node:path";

/** 三语白名单：voice-prefs 路由收到的语言字段只认 zh/ja/en。 */
const normalizeVoiceLang = (v) => typeof v === "string" && (v === "zh" || v === "ja" || v === "en") ? v : void 0;
/** 设置面板语言："" = 跟随菜单语言（默认），其余与配音/字幕/菜单同一套白名单。 */
const normalizePanelLang = (v) => v === "" ? "" : normalizeVoiceLang(v);

function createVoicePrefsHandler(voiceDir, { files = fs, uuid = randomUUID } = {}) {
	const { readFileSync, writeFileSync, renameSync, unlinkSync } = files;
	/** 存储代次：换库、重置或导入备份时由宿主换新；和 rev 一起写进 prefs.json 的 __writer，
	 *  与偏好同一次 rename 落盘（6.2sol 第三十三批复核 3）。 */
	const newStoreEpoch = () => {
		try {
			return "se-" + uuid();
		} catch {
			return "se-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 10);
		}
	};
	/** 宿主实例：每次 apply（进程激活）生成，同构建重启也能被客户端认出来（同批复核 3）。 */
	const prefsInstanceId = (() => {
		try {
			return "pi-" + uuid();
		} catch {
			return "pi-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 10);
		}
	})();
	// 已确认存在带代次的库，但持久失效标记写不进去时，至少本宿主不能再认旧种子。
	let prefsSeedInvalidated = false;
	/** 只有持锁的请求能读写待播种代次。同一库的各宿主实例共享该文件。 */
	const prefsEffectiveStoreEpoch = (st) => {
		if (st.status !== "ok" && st.status !== "missing") return "";
		const epochFile = st.prefsFile + ".epoch";
		if (st.storeEpoch && st.status === "ok") {
			try {
				retirePrefsSeed(epochFile);
				prefsSeedInvalidated = false;
			} catch {
				prefsSeedInvalidated = true;
			}
			return st.storeEpoch;
		}
		const retiredFile = epochFile + ".retired";
		let retired = prefsSeedInvalidated;
		try {
			readFileSync(retiredFile);
			retired = true;
		} catch (e) {
			if (e?.code !== "ENOENT") throw e;
		}
		const key = st.status === "missing" ? "missing" : createHash("sha256")
			.update(JSON.stringify([st.source, st.writer])).digest("hex");
		let pending;
		if (!retired) {
			try {
				pending = JSON.parse(readFileSync(epochFile, "utf8"));
			} catch (e) {
				if (e?.code !== "ENOENT" && !(e instanceof SyntaxError)) throw e;
			}
		}
		if (pending?.key !== key || typeof pending.epoch !== "string" || !/^se-empty-[0-9a-f-]{36}$/.test(pending.epoch)) {
			pending = { key, epoch: "se-empty-" + uuid() };
			replacePrefsJson(epochFile, pending);
			if (retired) removePrefsFile(retiredFile);
			prefsSeedInvalidated = false;
		}
		st.pendingStore = pending;
		return pending.epoch;
	};
	const removePrefsFile = (file) => {
		try {
			unlinkSync(file);
		} catch (e) {
			if (e?.code !== "ENOENT") throw e;
		}
	};
	/** 不能删除旧种子时，落独立标记让其他宿主也拒绝复用它。 */
	const retirePrefsSeed = (file) => {
		try {
			removePrefsFile(file);
		} catch {
			try {
				writeFileSync(file + ".retired", "", { flag: "wx" });
			} catch (e) {
				if (e?.code !== "EEXIST") throw e;
			}
		}
	};
	/** 老文件只在读出后归一化，在下次保存时随偏好一起落盘。 */
	const readVoicePrefsState = () => {
		const prefsFile = join(voiceDir, "prefs.json");
		let prefs = {};
		let status = "missing";
		let error = "";
		let source;
		try {
			source = readFileSync(prefsFile, "utf8");
			prefs = JSON.parse(source);
			status = "ok";
		} catch (e) {
			const code = e && typeof e === "object" ? e.code : void 0;
			error = e instanceof Error ? e.message : String(e);
			if (code === "ENOENT") status = "missing";
			else if (e instanceof SyntaxError) status = "parse_error";
			else status = "read_error";
		}
		/* 先校验，再归一化：文件是坏的就不该被「修正」成默认值再写回（6.2sol 第十八批复核 P2-3） */
		if (status === "ok" && (!prefs || typeof prefs !== "object" || Array.isArray(prefs))) {
			status = "parse_error";
			error = "prefs.json 不是对象";
		}
		if (status === "ok") {
			for (const k of ["enabled"]) if (prefs[k] !== void 0 && typeof prefs[k] !== "boolean") {
				status = "parse_error";
				error = "enabled 不是布尔";
			}
			for (const k of ["intervalSec", "scale"]) if (prefs[k] !== void 0 && !Number.isFinite(prefs[k])) {
				status = "parse_error";
				error = k + " 不是数字";
			}
			for (const k of ["voiceLang", "subLang", "menuLang", "panelLang", "skin"]) if (prefs[k] !== void 0 && typeof prefs[k] !== "string") {
				status = "parse_error";
				error = k + " 不是字符串";
			}
			if (prefs.lines !== void 0 && prefs.lines !== null && !Array.isArray(prefs.lines)) {
				status = "parse_error";
				error = "lines 不是数组";
			}
			if (status !== "ok") prefs = {};
		}
		let rev = 0;
		/* 老的 prefs.seq.json 也要连同 epoch/seq 一起承接，否则旧序号 3 能盖过已记录的 4（Q5） */
		let legacyState = null;
		if (status === "ok" && prefs.__writer && typeof prefs.__writer === "object" && Number.isFinite(prefs.__writer.rev)) {
			rev = prefs.__writer.rev;
		} else {
			/* 兼容第十九批及更早留下的 prefs.seq.json：只读一次，不再写 */
			try {
				const seqState = JSON.parse(readFileSync(join(voiceDir, "prefs.seq.json"), "utf8"));
				if (seqState && typeof seqState === "object") legacyState = seqState;
				if (seqState && Number.isFinite(seqState.rev)) rev = seqState.rev;
			} catch {}
		}
		if (status === "ok" && prefs.prefsRev === void 0) {
			/* 1.1.9 之前网页面板的「全不选」会写成 lines: [0]（= 只念第 0 句），老文件没有 prefsRev 标记时还原成全选 */
			if (Array.isArray(prefs.lines) && prefs.lines.length === 1 && prefs.lines[0] === 0) prefs.lines = null;
			prefs.prefsRev = 2;
		}
		let writer = status === "ok" && prefs.__writer && typeof prefs.__writer === "object" ? prefs.__writer : null;
		if (!writer && legacyState) {
				writer = {
						epoch: typeof legacyState.epoch === "string" ? legacyState.epoch : "",
						seq: Number.isFinite(legacyState.seq) ? legacyState.seq : 0,
						rev: rev,
						storeEpoch: typeof legacyState.storeEpoch === "string" ? legacyState.storeEpoch : ""
				};
		}
		const storeEpoch = writer && typeof writer.storeEpoch === "string" ? writer.storeEpoch : "";
		return { prefsFile, prefs, source, status, error, rev, writer, writerSeq: writer && Number.isFinite(writer.seq) ? writer.seq : 0, writerEpoch: writer && typeof writer.epoch === "string" ? writer.epoch : "", storeEpoch };
	};
	/** 同一把锁内用原子替换提交偏好或代次。 */
	const replacePrefsJson = (file, value) => {
		const tmp = file + ".tmp-write";
		try {
			removePrefsFile(tmp);
			writeFileSync(tmp, JSON.stringify(value, null, 2), { flag: "wx" });
			renameSync(tmp, file);
		} catch (e) {
			try { unlinkSync(tmp); } catch {}
			throw e;
		}
	};
	const commitVoicePrefs = (st, merged) => {
		const epochFile = st.prefsFile + ".epoch";
		try {
			// 初次落盘前必须让种子失效，避免进程中途退出后由旧号重新认领空库。
			// 已带代次的库以 prefs.json 为准，不依赖清理旁路文件。
			if (st.status !== "ok" || !st.storeEpoch) retirePrefsSeed(epochFile);
		} catch (e) {
			return { ok: false, error: e instanceof Error ? e.message : String(e) };
		}
		try {
			replacePrefsJson(st.prefsFile, merged);
			return { ok: true };
		} catch (e) {
			// 已知提交失败且旧 prefs 仍完整时，让同一份草稿仍有机会按原代次重试。
			if (st.pendingStore) {
				try {
					replacePrefsJson(epochFile, st.pendingStore);
					removePrefsFile(epochFile + ".retired");
				} catch {}
			}
			return { ok: false, error: e instanceof Error ? e.message : String(e) };
		}
	};
	/** 偏好字段白名单：旧路由与 v2 路由共用同一套清洗（避免两处漂移）。 */
	const buildVoicePrefsPatch = (payload) => {
		const next = {
			enabled: typeof payload.enabled === "boolean" ? payload.enabled : void 0,
			intervalSec: Number.isFinite(payload.intervalSec) ? Math.min(180, Math.max(60, Math.round(payload.intervalSec))) : void 0,
			voiceLang: normalizeVoiceLang(payload.voiceLang),
			subLang: normalizeVoiceLang(payload.subLang),
			menuLang: normalizeVoiceLang(payload.menuLang),
			panelLang: normalizePanelLang(payload.panelLang),
			scale: Number.isFinite(payload.scale) ? Math.min(3, Math.max(.5, Number(payload.scale))) : void 0,
			skin: typeof payload.skin === "string" && payload.skin !== "" ? payload.skin : void 0,
			lines: payload.lines === null ? null : Array.isArray(payload.lines) ? payload.lines.filter((n) => Number.isInteger(n) && n >= 0 && n < 1000) : void 0
		};
		for (const k of Object.keys(next)) if (next[k] === void 0) delete next[k];
		return next;
	};
	const handleVoicePrefsRoute = (rest, method, body, rawUrl) => {
		if (rest === "voice-prefs") {
			/* 契约协商（6.2sol 第十八批复核 P2-6）：新客户端带 contract=2 才拿信封，
			 * 旧客户端（1.2.8 及更早）继续拿裸偏好对象，否则会把信封当偏好合并成默认值。 */
			const contractV2 = (() => {
				try {
					return new URL(rawUrl, "http://localhost").searchParams.get("contract") === "2";
				} catch {
					return false;
				}
			})();
			if (method === "POST") {
				let payload;
				try {
					payload = JSON.parse(body ?? "{}");
					if (!payload || typeof payload !== "object" || Array.isArray(payload)) throw new TypeError("expected prefs object");
				} catch {
					return {
						kind: "json",
						status: 400,
						obj: { error: "invalid JSON body" }
					};
				}
				const next = buildVoicePrefsPatch(payload);
				/* 页面代次 + 写入序号 + 版本（6.2sol 第十七/十八批复核）：网页保存队列在页面级，
				 * 卡片重建或重开页面后，「旧卡/旧页那笔迟到的 POST」可能比新写入更晚到达。
				 * 客户端带上它读到的 baseRev，只有「读到的就是最新版本」才允许写；
				 * 旧客户端不带这些字段，跳过检查（保持 1.2.8 的行为）。 */
				const reqEpoch = typeof payload.__prefsEpoch === "string" ? payload.__prefsEpoch.slice(0, 64) : "";
				const reqSeq = Number.isFinite(payload.__prefsSeq) ? Math.max(0, Math.floor(payload.__prefsSeq)) : 0;
				const reqBaseRev = Number.isFinite(payload.__prefsBaseRev) ? Math.max(0, Math.floor(payload.__prefsBaseRev)) : 0;
				const contractV2Post = payload.__prefsContract === 2;
				/* 显式版本契约的请求：版本字段只接受非负安全整数，0.75 之类不能向下取整放行（Q5） */
				if (contractV2Post && ((payload.__prefsBaseRev !== void 0 && !(Number.isSafeInteger(payload.__prefsBaseRev) && payload.__prefsBaseRev >= 0)) || (payload.__prefsSeq !== void 0 && !(Number.isSafeInteger(payload.__prefsSeq) && payload.__prefsSeq >= 0)))) {
						return {
								kind: "json",
								status: 400,
								obj: { error: "invalid prefs version fields" }
						};
				}
				/* 并发版本随偏好一起原子落盘（6.2sol 第十九批复核 P2-5）：不再单独写 prefs.seq.json，
				 * 避免「偏好已换、版本没换」或「版本回滚失败」留下的撕裂状态。 */
				const st0 = readVoicePrefsState();
				const current = st0.prefs;
				const writer = st0.writer;
				const storedSeq = st0.writerSeq;
				const storedRev = st0.rev;
				const storedEpoch = st0.writerEpoch;
				const storeEpochNow = prefsEffectiveStoreEpoch(st0) || newStoreEpoch();
				const staleReply = (why) => ({
					kind: "json",
					status: 200,
					obj: { ok: false, stale: true, rev: storedRev, error: why }
				});
				if (reqEpoch && reqSeq > 0 && storedEpoch === reqEpoch && reqSeq <= storedSeq) return staleReply("stale prefs seq");
				/* 版本落后：别的页面（或超时后落盘的那笔）已经写过；把最新 rev 带回去，由客户端决定怎么提示（同批复核 P2-2） */
				if (contractV2Post && storedRev > 0 && reqBaseRev !== storedRev) return staleReply("stale prefs rev");
				/* 旧客户端（没有 v2 元数据）只把版本加一，保留最近一笔有效 v2 的 epoch/seq；
				 * 否则它会把代次清空，让同代次低序号在版本检查通过后重新放行（6.2sol 第二十一批复核 P3-2）。 */
				const fromV2 = !!reqEpoch && reqSeq > 0;
				const nextWriter = fromV2
					? { epoch: reqEpoch, seq: reqSeq, rev: storedRev + 1, storeEpoch: storeEpochNow }
					: { epoch: storedEpoch, seq: storedSeq, rev: storedRev + 1, storeEpoch: storeEpochNow };
				const merged = { ...current, ...next, prefsRev: 2, __writer: nextWriter };
				const wrote = commitVoicePrefs(st0, merged);
				if (!wrote.ok) return {
					kind: "json",
					status: 200,
					obj: { ok: false, error: wrote.error }
				};
				delete merged.__writer;
				return {
					kind: "json",
					status: 200,
					obj: { ok: true, prefs: merged, rev: storedRev + 1 }
				};
			}
			/* 读侧四态（6.2sol 第十七批复核六问 5）：missing 是首次配置，read_error / parse_error 是真读失败。
			 * 旧实现把这三种都回成 200 {}，前端没法区分，只能一律当默认值。 */
			const st = readVoicePrefsState();
			const prefs = st.prefs;
			const prefsStatus = st.status;
			const prefsError = st.error;
			const prefsRevNow = st.rev;
			const clientPrefs = { ...prefs };
			delete clientPrefs.__writer;
			/* 旧客户端继续拿裸偏好对象（契约协商，6.2sol 第十八批复核 P2-6） */
			if (!contractV2) return {
				kind: "json",
				status: 200,
				obj: prefsStatus === "ok" ? clientPrefs : {}
			};
			return {
				kind: "json",
				status: 200,
				obj: prefsStatus === "ok" ? { ok: true, status: "ok", prefs: clientPrefs, rev: prefsRevNow } : prefsStatus === "missing" ? { ok: true, status: "missing", prefs: {}, rev: prefsRevNow } : { ok: false, status: prefsStatus, error: prefsError, rev: prefsRevNow }
			};
		}
		if (rest === "voice-prefs-v2") {
			const v2Headers = { "cache-control": "no-store", "access-control-allow-origin": "*" };
			if (method === "GET") {
				const st = readVoicePrefsState();
				const storeEpoch = prefsEffectiveStoreEpoch(st);
				const prefs = { ...st.prefs };
				delete prefs.__writer;
				if (st.status === "ok") return {
					kind: "json",
					status: 200,
					headers: v2Headers,
					obj: { ok: true, status: "ok", prefs, rev: st.rev, instanceId: prefsInstanceId, storeEpoch }
				};
				if (st.status === "missing") return {
					kind: "json",
					status: 200,
					headers: v2Headers,
					obj: { ok: true, status: "missing", prefs: {}, rev: 0, instanceId: prefsInstanceId, storeEpoch }
				};
				return {
					kind: "json",
					status: 200,
					headers: v2Headers,
					obj: { ok: false, status: st.status, error: st.error, rev: 0, instanceId: prefsInstanceId, storeEpoch: "" }
				};
			}
			if (method !== "POST") return { kind: "json", status: 405, obj: { error: "method not allowed" } };
			let payload;
			try {
				payload = JSON.parse(body ?? "{}");
				if (!payload || typeof payload !== "object" || Array.isArray(payload)) throw new TypeError("expected prefs object");
			} catch {
				return { kind: "json", status: 400, obj: { error: "invalid JSON body" } };
			}
			const next = buildVoicePrefsPatch(payload);
			/* 显式版本字段：非负安全整数以外的值（小数、负数、超安全整数）一律 400，
			 * 不能再向下取整成 0 放行（6.2sol 第三十四批复核 Q5）。 */
			const badVersion = (v) => v !== void 0 && !(Number.isSafeInteger(v) && v >= 0);
			if (badVersion(payload.__prefsSeq) || badVersion(payload.__prefsBaseRev)) {
				return {
					kind: "json",
					status: 400,
					headers: v2Headers,
					obj: { error: "invalid prefs version fields" }
				};
			}
			const reqEpoch = typeof payload.__prefsEpoch === "string" ? payload.__prefsEpoch.slice(0, 64) : "";
			const reqSeq = Number.isSafeInteger(payload.__prefsSeq) ? payload.__prefsSeq : 0;
			const reqBaseRev = Number.isSafeInteger(payload.__prefsBaseRev) ? payload.__prefsBaseRev : NaN;
			const reqInstance = typeof payload.__prefsInstance === "string" ? payload.__prefsInstance.slice(0, 64) : "";
			const reqStoreEpoch = typeof payload.__prefsStoreEpoch === "string" ? payload.__prefsStoreEpoch.slice(0, 80) : "";
			const st = readVoicePrefsState();
			const storeEpoch = prefsEffectiveStoreEpoch(st);
			const deny = (obj) => ({
				kind: "json",
				status: 200,
				headers: v2Headers,
				obj: { ok: false, instanceId: prefsInstanceId, storeEpoch, ...obj }
			});
			/* 实例/存储代次校验：两个身份都必须非空且严格相等，省略 instanceId 或空存储代次都不算匹配
			 * （6.2sol 第三十四批复核 Q1/Q6；旧宿主迟到的写入、换库后的旧队列都在这里被拒）。 */
			if (!reqInstance || reqInstance !== prefsInstanceId) return deny({ instanceChanged: true, rev: st.rev });
			if (st.status === "parse_error" || st.status === "read_error") return deny({ status: st.status, error: st.error, rev: 0, storeEpoch: "" });
			if (!reqStoreEpoch || reqStoreEpoch !== storeEpoch) return deny({ storeChanged: true, rev: st.rev });
			if (reqEpoch && reqSeq > 0 && st.writerEpoch === reqEpoch && reqSeq <= st.writerSeq) return deny({ stale: true, rev: st.rev });
			if (st.status === "ok" && (!Number.isFinite(reqBaseRev) || reqBaseRev !== st.rev)) return deny({ stale: true, rev: st.rev });
			if (st.status === "missing" && (!Number.isFinite(reqBaseRev) || reqBaseRev !== 0)) return deny({ stale: true, rev: 0 });
			const baseRev = st.status === "ok" ? st.rev : 0;
			const epochNow = storeEpoch || newStoreEpoch();
			const nextWriter = { epoch: reqEpoch, seq: reqSeq, rev: baseRev + 1, storeEpoch: epochNow };
			const merged = { ...(st.status === "ok" ? st.prefs : {}), ...next, prefsRev: 2, __writer: nextWriter };
			const wrote = commitVoicePrefs(st, merged);
			if (!wrote.ok) return deny({ status: "write_error", error: wrote.error, rev: baseRev });
			const out = { ...merged };
			delete out.__writer;
			return {
				kind: "json",
				status: 200,
				headers: v2Headers,
				obj: { ok: true, prefs: out, rev: baseRev + 1, instanceId: prefsInstanceId, storeEpoch: epochNow }
			};
		}
	};
	return handleVoicePrefsRoute;
}

export { createVoicePrefsHandler };
