import { createHash, randomUUID } from "node:crypto";
import { defaultRates, estimate, fields } from "./usage-pricing.js";

export const digest = value => createHash("sha256").update(value).digest("hex").slice(0, 24);
const count = n => Number.isSafeInteger(n) && n >= 0 ? n : null;
const label = name => typeof name === "string" ? name.trim().slice(0, 128) : "";

// DSH 的 inputTokens 是未缓存输入。只有上报总量能确认输入已含缓存时才扣除缓存。
export function normalizeTokens(usage) {
	const total = count(usage?.totalTokens);
	const input = count(usage?.inputTokens);
	const output = count(usage?.outputTokens);
	const read = count(usage?.cacheReadTokens ?? 0);
	const write = count(usage?.cacheWriteTokens ?? 0);
	if ([input, output, read, write].includes(null)) return { total };
	const sum = count(input + read + write + output);
	if (sum === null) return { total };
	// pi-ai 的 Responses、Google 适配器会用 0 代替缺失的总量。分项齐全时沿用宿主算法。
	if (total === null || total === 0 || total === sum) return { total: sum, input, read, write, output };
	if (total === input + output && input >= read + write) {
		return { total, input: input - read - write, read, write, output };
	}
	return { total };
}

// 显式挑选落盘字段，不保留原会话标识、原请求、回复、错误原文或任意扩展字段。
export function usageRow(source, selection, usage, status, at = Date.now(), id = randomUUID()) {
	const provider = label(selection?.provider);
	const model = label(selection?.model);
	const key = provider && model ? digest(JSON.stringify([provider, model])) : "";
	return { id, at, source, provider, model, key, status, ...normalizeTokens(usage) };
}

export function sessionRow(sessionId, event, request) {
	if (!sessionId || sessionId === "unknown" || sessionId === "dsh-columbina-pet" ||
		count(event?.seq) === null || count(event.time) === null ||
		!["assistant/message", "assistant/attempt"].includes(event.type)) return null;
	const data = event.data ?? {};
	const source = data.message?.source;
	if (source?.kind && source.kind !== "model") return null;
	// 同一次尝试只产生一个终态事件。失败或中断可能仅在紧凑流里有最后的 usage。
	const stream = Array.isArray(data.stream) ? data.stream : [];
	const usage = data.usage ?? stream.findLast(s => s?.chunk?.type === "usage")?.chunk.usage;
	const finish = stream.findLast(s => s?.chunk?.type === "finish")?.chunk.reason?.kind;
	const status = data.interrupted || finish === "aborted" ? "aborted" :
		event.type === "assistant/attempt" || finish === "error" ? "failed" : "ok";
	// DSH 的失败尝试没有 message.source。只使用当时已落到会话的请求信息。
	const selection = source ?? (event.type === "assistant/attempt" ? request : undefined);
	const row = usageRow("session", selection, usage, status, event.time, digest(JSON.stringify([sessionId, event.seq])));
	// 同一轮可以跨工具、模型或重试。缺少宿主轮号时保持单笔，不按时间或用量猜测。
	row.sessionKey = digest(JSON.stringify(["session", sessionId]));
	row.turn = count(data.turn);
	return row;
}

export function parseRates(rates) {
	if (!rates || typeof rates !== "object" || Array.isArray(rates)) return null;
	const result = {};
	for (const k of fields) {
		const n = rates[k];
		if (n === null || n === undefined) continue;
		if (!Number.isFinite(n) || n < 0 || n > 1e8) return null;
		result[k] = n;
	}
	return result;
}

function totals() {
	return { calls: 0, reported: 0, detailed: 0, priced: 0, cost: 0, total: 0, input: 0, read: 0, write: 0, output: 0 };
}
function add(t, row, cost) {
	record(t, row);
	if (row.total === null) return;
	if (row.input !== undefined) {
		t.detailed++;
		for (const k of fields) t[k] += row[k];
	}
	if (cost !== null) {
		t.priced++;
		t.cost += cost;
	}
}

function dateKey(date) {
	const two = n => String(n).padStart(2, "0");
	return [date.getFullYear(), two(date.getMonth() + 1), two(date.getDate())].join("-");
}

function bucket() {
	return { calls: 0, reported: 0, total: 0 };
}
function record(bucket, row) {
	bucket.calls++;
	if (row.total !== null) {
		bucket.total += row.total;
		bucket.reported++;
	}
}

// 稀疏日历只传有请求的日子。用日历日的序号比较连续天数，避免本地夏令时偏移。
function rhythm(calendar, hours, today) {
	const days = [...calendar].map(([date, stats]) => ({ date, ...stats }));
	let peak, previous, streak = 0, best = 0, sum = 0;
	for (const d of days) {
		sum += d.total;
		if (d.reported && (!peak || d.total > peak.total)) peak = d;
		const ordinal = Date.parse(d.date) / 86400000;
		streak = ordinal === previous + 1 ? streak + 1 : 1;
		best = Math.max(best, streak);
		previous = ordinal;
	}
	if (days.at(-1)?.date !== today) streak = 0;
	return { days, hours, peak, streak, best, average: peak ? Math.round(sum / days.length) : null };
}

function lineCost(row, model) {
	return estimate(row, model?.manual ? model.rates : null, model?.preset);
}

// 先筛选，再从最新一次调用向前归组。仅展开本页，序号只在当前视图中用，不传会话键。
function ledgerPage(matches, query, models, total) {
	const byTurn = query.get("group") === "turn";
	const sessions = new Map();
	const turns = new Map();
	const items = [];
	total.ungrouped = 0;
	for (let i = matches.length - 1; i >= 0; i--) {
		const row = matches[i];
		if (row.sessionKey && !sessions.has(row.sessionKey)) sessions.set(row.sessionKey, sessions.size + 1);
		if (!row.sessionKey || row.turn == null) {
			if (row.source === "session") total.ungrouped++;
			items.push(row);
			continue;
		}
		const key = sessions.get(row.sessionKey) + "/" + row.turn;
		if (!byTurn) {
			turns.set(key, null);
			items.push(row);
			continue;
		}
		if (!turns.has(key)) {
			const group = [];
			turns.set(key, group);
			items.push(group);
		}
		turns.get(key).push(row);
	}
	total.sessions = sessions.size;
	total.turns = turns.size;
	const size = 15;
	const pages = Math.max(1, Math.ceil(items.length / size));
	const page = Math.min(pages, Math.max(1, Math.floor(Number(query.get("page"))) || 1));
	function detail({ id, sessionKey, ...row }) {
		const cost = lineCost(row, models.get(row.key));
		return { ...row, session: sessions.get(sessionKey), cost };
	}
	const rows = items.slice((page - 1) * size, page * size).map(item => {
		if (!Array.isArray(item)) return detail(item);
		const requests = item.reverse().map(detail);
		const { at, session, turn } = requests.at(-1);
		const summary = totals();
		for (const row of requests) add(summary, row, row.cost);
		return { ...summary, at, session, turn, source: "session", requests };
	});
	return { page, pages, rows };
}

export function summarizeUsage(state, query, now = new Date()) {
	const today = dateKey(now);
	const range = query.get("range");
	const start = new Date(now.getFullYear(), now.getMonth(), now.getDate());
	if (range === "month") start.setDate(1);
	else if (range === "week") start.setDate(start.getDate() - 6);
	const from = dateKey(start);
	const day = query.get("day");
	const hour = query.get("hour");
	const source = query.get("source");
	const model = query.get("model");
	const days = new Map();
	// 今日视图也给出近七天的参照。用本地日历递增，跨月和夏令时不按固定毫秒切分。
	if (from === today && range !== "month") start.setDate(start.getDate() - 6);
	// 趋势起点可能早于明细起点。指定日期和全部历史仍需逐日核对。
	const cutoff = day || range === "all" ? null : new Date(start.getFullYear(), start.getMonth(), start.getDate()).getTime();
	for (; start <= now; start.setDate(start.getDate() + 1)) days.set(dateKey(start), bucket());
	const models = new Map();
	const sources = Object.create(null);
	const total = totals();
	const calendar = new Map();
	const hours = Array.from({ length: 24 }, bucket);
	const matches = [];
	for (const row of state.rows) {
		const key = row.key || "unknown";
		if (!models.has(key)) models.set(key, {
			key, provider: row.provider, model: row.model, rates: state.rates[key] ?? {},
			manual: !!state.rates[key], preset: defaultRates(row), ...totals()
		});
		if ((source && source !== row.source) || (model && model !== key)) continue;
		if (cutoff !== null && Number.isSafeInteger(row.at) && row.at >= 0 && row.at < cutoff) continue;
		const time = new Date(row.at);
		const date = dateKey(time);
		if (hour && time.getHours() !== Number(hour)) continue;
		if (days.has(date)) record(days.get(date), row);
		if (day ? date !== day : (range !== "all" && date < from) || date > today) continue;
		const entry = models.get(key);
		const cost = lineCost(row, entry);
		add(total, row, cost);
		add(entry, row, cost);
		add(sources[row.source] ??= totals(), row, cost);
		if (!calendar.has(date)) calendar.set(date, bucket());
		record(calendar.get(date), row);
		record(hours[time.getHours()], row);
		matches.push(row);
	}
	// 按 Token 加权。仅有总量的报告没有输入分母，不参与命中率。
	const inputTotal = total.input + total.read + total.write;
	total.cacheHitRate = inputTotal ? total.read / inputTotal : null;
	return {
		today, from, total, sources, ...ledgerPage(matches, query, models, total),
		models: [...models.values()].sort((a, b) => b.total - a.total),
		days: [...days].map(([date, stats]) => ({ date, ...stats })),
		rhythm: rhythm(calendar, hours, today)
	};
}
