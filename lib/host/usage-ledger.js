import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { appendFile, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { withPathLock } from "../voice-prefs-lock.js";
import { createUsageHistory } from "./usage-history.js";
import { digest, parseRates, sessionRow, summarizeUsage, usageRow } from "./usage.js";

const limit = 5000;
const maxCachedBytes = 4 * 1024 * 1024; // 超大手工导入文件仍照常读，避免长期持有整块缓冲区。
const LF = "\n".charCodeAt(0);
const ROW_END = "}".charCodeAt(0);
const empty = () => ({ version: 1, enabled: false, since: null, resumed: null, trimmed: false, rows: [], rates: {} });

async function load(file, cache) {
	try {
		const bytes = await readFile(file);
		const start = bytes.indexOf(LF) + 1;
		const state = JSON.parse(bytes.toString("utf8", 0, start));
		if (state?.version !== 1 || typeof state.enabled !== "boolean" || !state.rates || bytes.at(-1) !== LF) {
			throw new Error("invalid ledger");
		}
		// 持锁重读原文，控制行每次重新解析。只有整行前缀完全相同才复用旧行，
		// 其他进程的同长改写、乱序插入、轮换都能被识别，不依赖文件时间。
		const body = bytes.subarray(start);
		const last = cache.last;
		const reuse = last && body.subarray(0, last.body.length).equals(last.body);
		const prefix = reuse ? last.rows : [];
		const tail = body.toString("utf8", reuse ? last.body.length : 0);
		const suffix = tail.trimEnd();
		const rows = suffix ? prefix.concat(suffix.split("\n").map(line => JSON.parse(line))) : prefix;
		// 缓存前缀已包含最后一个换行。余下全为空白，或末条记录后还有多行，均不能直接追加。
		const blankTail = tail.length > 0 && (!suffix || tail.indexOf("\n", suffix.length) !== tail.length - 1);
		cache.last = bytes.length <= maxCachedBytes && rows.length <= limit && body.at(-2) === ROW_END
			? { body, rows } : null;
		// 追加、乱序重排和清空只操作这次事务的数组，不能污染下一次读盘。
		state.rows = rows.slice();
		return { state, blankTail };
	} catch (error) {
		cache.last = null;
		if (error.code === "ENOENT") return { state: empty(), blankTail: false };
		throw error; // 不拿空账本覆盖读不出来的记录。
	}
}

async function save(file, state) {
	const temp = file + "." + randomUUID() + ".tmp";
	try {
		const { rows, ...header } = state;
		const text = [header, ...rows].map(value => JSON.stringify(value)).join("\n") + "\n";
		await writeFile(temp, text, { flag: "wx", mode: 0o600 });
		await rename(temp, file);
	} finally {
		await unlink(temp).catch(() => {});
	}
}

function change(state, action, now, history) {
	switch (action?.type) {
		case "recording":
			if (typeof action.enabled !== "boolean") return false;
			if (action.enabled && !state.enabled) {
				state.since ??= now;
				state.resumed = now;
			}
			state.enabled = action.enabled;
			return true;
		case "clear":
			if (action.confirm !== true) return false;
			state.rows = [];
			state.trimmed = false;
			state.since = state.resumed = state.enabled ? now : null;
			return true;
		case "rates": {
			const rates = parseRates(action.rates);
			if (!rates || !action.key || (!state.rows.some(r => r.key === action.key) && !history.hasModel(action.key))) return false;
			if (Object.keys(rates).length) state.rates[action.key] = rates;
			else delete state.rates[action.key];
			return true;
		}
		default: return false;
	}
}

const reply = (status, obj) => ({ kind: "json", status, obj, headers: { "cache-control": "no-store" } });

export function createUsageLedger(root, profile, services = {}) {
	const history = createUsageHistory(services.sessions);
	const cache = { last: null };
	const file = join(root, "usage", digest(profile) + ".jsonl");
	let pending = Promise.resolve();
	let missed = 0;
	// 逐次串行化，跨进程再用同一路径锁。面板读操作等待之前入队的写入。
	function transact(operation) {
		const task = pending.then(async () => {
			const result = await withPathLock(file, async () => {
				const { state, blankTail } = await load(file, cache);
				return operation(state, blankTail);
			}, 2000);
			if (result === null) throw new Error("busy");
			return result;
		});
		pending = task.catch(() => {});
		return task;
	}

	function record(row) {
		if (!row || !existsSync(file)) return;
		return transact(async (state, blankTail) => {
			if (!state.enabled || row.at < state.resumed || state.rows.some(r => r.id === row.id)) return;
			if (state.trimmed && row.at < state.rows[0].at) return;
			// 尾部空行只在真正写入时随新记录一起原子重写，避免先截断再追加。
			if (!blankTail && state.rows.length < limit && (!state.rows.length || row.at >= state.rows.at(-1).at)) {
				await appendFile(file, JSON.stringify(row) + "\n");
				return;
			}
			state.rows.push(row);
			state.rows.sort((a, b) => a.at - b.at);
			if (state.rows.length > limit) {
				state.rows.splice(0, 250);
				state.trimmed = true;
			}
			await save(file, state);
		}).catch(() => { missed++; });
	}

	async function route(url, method, body, headers) {
		// HTTP 只接受同源浏览器。桌面桥接直接进处理器，不开放通配 CORS。
		if (headers && (headers.origin === "null" ||
			(headers["sec-fetch-site"] && !["same-origin", "none"].includes(headers["sec-fetch-site"])))) {
			return reply(403, { error: "origin" });
		}
		if (method !== "GET" && method !== "POST") return reply(405, { error: "method" });
		let action;
		if (method === "POST") {
			if (headers && headers["content-type"]?.split(";")[0] !== "application/json") return reply(415, { error: "json" });
			try { action = JSON.parse(body); } catch { return reply(400, { error: "json" }); }
		}
		try {
			// 外部服务和汇总都不占用实时账本的文件锁。
			if (action?.type === "balance") {
				const result = await services.balance?.().catch(() => null);
				const wallets = result?.ok ? result.data.wallets.map(({ currency, total }) => ({ currency, total })) : [];
				return reply(200, { wallets });
			}
			if (method === "GET" && url.searchParams.has("progress")) return reply(200, { history: history.progress });
			const state = await transact(async state => {
				if (method === "POST" && action?.type !== "history") {
					if (!change(state, action, Date.now(), history)) return false;
					await save(file, state);
					if (action.type === "clear") {
						cache.last = null;
						missed = 0;
						history.clear();
					}
				}
				return state;
			});
			if (!state) return reply(400, { error: "action" });
			if (action?.type === "history") {
				if (action.enabled === false) history.clear();
				else history.start();
			}
			const progress = history.progress;
			if (progress) state.rows = history.merge(state.rows);
			return reply(200, {
				profile, enabled: state.enabled, since: state.since, trimmed: state.trimmed,
				history: progress, first: state.rows[0]?.at, limit, missed, ...summarizeUsage(state, url.searchParams)
			});
		} catch {
			return reply(503, { error: "storage" });
		}
	}

	return {
		route,
		dispose() { cache.last = null; history.clear(); },
		session: (id, event, request) => record(sessionRow(id, event, request)),
		pet: (source, selection, usage, status) => record(usageRow(source, selection, usage, status))
	};
}
