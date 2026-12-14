// 离线估算，人民币 / 百万 Token。https://api-docs.deepseek.com/zh-cn/quick_start/pricing/
// 旧档与缓存写入口径参考 dsh-cost-meter。限定直连提供方，不向第三方路由套用同名模型价。
const providers = new Set(["deepseek", "deepseek-account", "deepseek-official"]);
const flashNames = new Set(["deepseek-flash", "deepseek-v4.1-flash", "deepseek-v4-flash", "deepseek-v4-flash-vision-exp"]);
function prices(input, read, output) {
	return { input, read, write: read, output };
}
const flash = prices(1, 0.02, 4);
const oldFlash = prices(1.5, 0.05, 4.5);
const pro = prices(4.5, 0.15, 13.5);
const tiersBegin = Date.parse("2026-08-01T00:00Z");
const freeWeekends = Date.parse("2026-08-22T16:00Z");
const flashChange = Date.parse("2026-09-10T04:00Z");

export function defaultRates({ provider, model }) {
	if (!providers.has(provider)) return;
	if (flashNames.has(model)) return flash;
	if (model === "deepseek-v4-pro") return pro;
}

// 北京时间，不受操作系统时区影响。节假日表覆盖峰谷计价开始后至 2026 年底。
export function deepseekPricingTier(at = Date.now()) {
	const local = new Date(at + 8 * 3600000);
	const hour = local.getUTCHours();
	if (hour < 9 || hour >= 18 || (hour >= 12 && hour < 14)) return "idle";
	if (at >= freeWeekends && [0, 6].includes(local.getUTCDay())) return "idle";
	if (local.getUTCFullYear() === 2026) {
		const md = (local.getUTCMonth() + 1) * 100 + local.getUTCDate();
		if ((md >= 925 && md <= 927) || (md >= 1001 && md <= 1007)) return "idle";
	}
	return "peak";
}

export const fields = ["input", "read", "write", "output"];

// 手动设置覆盖整个模型，不能把留空的分项用内置价补齐。
export function estimate(row, manual, preset) {
	if (row.input === undefined || row.total === null) return null;
	let rates = manual;
	let multiplier = 1;
	if (!manual) {
		if (!preset || row.at < tiersBegin) return null;
		rates = preset === flash && row.at < flashChange ? oldFlash : preset;
		if (deepseekPricingTier(row.at) === "peak") multiplier = 2;
	}
	let cost = 0;
	for (const k of fields) {
		if (!row[k]) continue;
		if (rates[k] === undefined) return null;
		cost += row[k] * rates[k];
	}
	return cost * multiplier / 1e6;
}
