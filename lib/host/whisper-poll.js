import { findPetInstance } from "./config.js";
import { displayCovers } from "./presence.js";

// 可见性会过期，消息顺序不能随之重置。只保留最近退出的页面序号，不占在线名额。
export function createWhisperViews() {
	const pages = new Map();
	const retired = new Map();
	const limit = 256;
	const ttl = 45000;
	function retire(key, page) {
		pages.delete(key);
		retired.set(key, page.seq);
		if (retired.size > limit) retired.delete(retired.keys().next().value);
	}
	function prune() {
		const now = Date.now();
		let changed = false;
		for (const [key, page] of pages) {
			if (page.until > now) continue;
			retire(key, page);
			if (page.ids.length) changed = true;
		}
		if (changed) views.refresh();
	}
	const views = {
		refresh() {},
		update(surface, body) {
			let data;
			try { data = JSON.parse(body); } catch { return false; }
			const { page, seq, ids } = data ?? {};
			if (typeof page !== "string" || !page || page.length > 80 || !Number.isSafeInteger(seq) || seq < 1 ||
				!Array.isArray(ids) || ids.length > 256 || ids.some(id => typeof id !== "string" || !id || id.length > 64)) return false;
			prune();
			const key = surface + ":" + page;
			const old = pages.get(key);
			if (seq <= (old?.seq ?? retired.get(key) ?? 0)) return false;
			if (!old && pages.size >= limit) return false;
			retired.delete(key);
			pages.set(key, { surface, seq, ids, until: Date.now() + ttl });
			if (!old || old.ids.length !== ids.length || ids.some((id, i) => id !== old.ids[i])) views.refresh();
			return true;
		},
		visible(pet) {
			for (const page of pages.values()) {
				if (page.until > Date.now() && displayCovers(page.surface, pet.display) && page.ids.includes(pet.id)) return true;
			}
			return false;
		},
		clearDesktop() {
			for (const [key, page] of pages) if (page.surface === "desktop") retire(key, page);
			views.refresh();
		},
		dispose() {
			views.refresh = () => {};
			pages.clear();
			retired.clear();
		}
	};
	return views;
}

// 只调度宿主 AI 生成。本地原声和手动请求不经过这个定时器。
export function startWhisperPoll(ctx, readConfig, lock, publish, views) {
	const active = new Map();
	const pending = new Set();
	let timer;
	let disposed = false;

	function periodMs(pet, conf) {
		if (pet.whisperEnabled !== true || !views.visible(pet)) return 0;
		// Cordis 拒绝读取未注入的服务，只有独立模式直接提供私有策略。
		const policy = Object.hasOwn(ctx, "standaloneAi") ? ctx.standaloneAi : undefined;
		if (policy && (!policy.isReady() || !policy.canWhisper())) return 0;
		const sec = policy ? policy.whisperIntervalSec() : Number(conf.eventsRefreshSec?.whisper);
		if (!Number.isFinite(sec) || sec <= 0) return 300000;
		return Math.max(policy ? 60 : 1, sec) * 1000;
	}

	async function generate(id, slot) {
		pending.add(id);
		// 同一只宠物隐藏后又显示时会获得新 slot，旧回复不应覆盖新的气泡。
		const current = () => {
			if (disposed || active.get(id) !== slot || lock.locked(id)) return false;
			const found = findPetInstance(readConfig(), id);
			return !!found && periodMs(found.pet, found.conf) > 0;
		};
		try {
			await publish(id, current);
		} catch {
			// 生成或读取配置临时失败，下一周期可重试。
		} finally {
			pending.delete(id);
		}
	}

	function tick() {
		if (disposed) return;
		clearTimeout(timer);
		const now = Date.now();
		let wait = 300000;
		try {
			const eligible = new Set();
			for (const conf of Object.values(readConfig())) {
				for (const pet of conf.pets ?? []) {
					const id = pet.id;
					const period = periodMs(pet, conf);
					if (!id || !period) continue;
					eligible.add(id);
					let slot = active.get(id);
					if (!slot || slot.period !== period) {
						slot = { period, due: now + period };
						active.set(id, slot);
					}
					if (now >= slot.due) {
						slot.due = now + period;
						if (!pending.has(id) && !lock.locked(id)) void generate(id, slot);
					}
					wait = Math.min(wait, slot.due - now);
				}
			}
			for (const id of active.keys()) if (!eligible.has(id)) active.delete(id);
		} catch {
			active.clear();
		}
		if (!disposed) timer = setTimeout(tick, wait);
	}
	views.refresh = tick;
	tick();
	return () => {
		disposed = true;
		clearTimeout(timer);
		views.dispose();
		active.clear();
	};
}
