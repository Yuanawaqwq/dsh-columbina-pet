import { setImmediate } from "node:timers/promises";
import { sessionRow } from "./usage.js";
import { fields } from "./usage-pricing.js";

// 0.3 的观察对象持有会话快照。只读原始事件，不构造界面投影，读完立即释放。
async function visitEvents(service, id, signal, visit) {
	if (service.inspectSession) {
		return service.inspectSession(id, session => visit(session.snapshotEvents(), session.inheritedEventCount), signal);
	}
	const snapshot = await service.observeSession(id, { signal, projectionMode: "none" });
	try {
		visit(snapshot.events, snapshot.inheritedEventCount);
	} finally {
		snapshot[Symbol.dispose]();
	}
}

// 只在用户点选后查询宿主可见的会话。逐个释放原始事件，缓存仅含用量行，不写实时账本。
export function createUsageHistory(getSessions) {
	let job;
	let snapshot = [];
	function clear() {
		job?.controller.abort();
		job = undefined;
		snapshot = [];
	}

	async function scan({ controller, progress }) {
		const rows = new Map();
		const { signal } = controller;
		try {
			const service = getSessions();
			if (!service?.inspectSession && !service?.observeSession) throw new Error("sessionQuery unavailable");
			const sessions = await service.listSessions(signal);
			progress.total = sessions.length;
			for (const { header: { id } } of sessions) {
				if (signal.aborted) return;
				try {
					await visitEvents(service, id, signal, (events, inheritedEventCount) => {
						// 顺序还原当时的请求，不能用会话结束时的模型。分支继承请求信息，不继承用量。
						let request;
						for (const event of events) {
							if (event.type === "request/header") request = event.data?.header?.config;
							else if (event.type === "request/context") request = event.data;
							if (event.seq < inheritedEventCount) continue;
							const row = sessionRow(id, event, request);
							if (row) rows.set(row.id, row);
						}
					});
				} catch {
					progress.failed++;
				}
				progress.done++;
				await setImmediate();
			}
			// 扫描结束再一次替换，刷新过程中仍可查看上一份完整结果。
			if (!signal.aborted) snapshot = [...rows.values()].sort((a, b) => a.at - b.at);
		} catch {
			progress.unavailable = true;
		} finally {
			progress.running = false;
		}
	}

	function start() {
		if (job?.progress.running) return;
		job = {
			controller: new AbortController(),
			progress: { running: true, done: 0, total: 0, failed: 0 }
		};
		void scan(job);
	}

	function merge(rows) {
		if (!snapshot.length) return rows;
		if (!rows.length) return snapshot;
		// 两边都按时间排列。重叠处只在本次读取中补全旧记录，不改磁盘账本。
		const live = new Map(rows.map((row, index) => [row.id, index]));
		const additional = [];
		for (const row of snapshot) {
			const index = live.get(row.id);
			if (index !== undefined) {
				// 同一行可能仍被账本的解析缓存引用。历史补全只属于当前查询。
				const recorded = { ...rows[index] };
				rows[index] = recorded;
				recorded.sessionKey ??= row.sessionKey;
				recorded.turn ??= row.turn;
				// 旧版丢弃了总量占位为 0 时的分项。只用同一事件的完整明细恢复。
				if (recorded.total === 0 && recorded.input === undefined && row.total > 0 && row.input !== undefined) {
					recorded.total = row.total;
					for (const key of fields) recorded[key] = row[key];
				}
				if (!recorded.key && row.key) Object.assign(recorded, { provider: row.provider, model: row.model, key: row.key });
				continue;
			}
			additional.push(row);
		}
		// 同一毫秒内可能先遇到仅有历史的记录。补全全部重叠行后再按时间归并，
		// 避免把替换前的旧行提前放进输出。时间相同时仍然是实时账本在前。
		if (!additional.length) return rows;
		const all = [];
		let i = 0;
		for (const row of additional) {
			while (i < rows.length && rows[i].at <= row.at) all.push(rows[i++]);
			all.push(row);
		}
		return all.concat(rows.slice(i));
	}
	const hasModel = key => snapshot.some(row => row.key === key);
	return { start, clear, merge, hasModel, get progress() { return job?.progress; } };
}
