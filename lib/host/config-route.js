import { atomicWriteConfig, withConfigFileLock } from "./config-io.js";
import { readAllConfig, readUserConfig, saveUserConfig, syncUserConfigFromDefault } from "./config.js";

function createConfigRoute({ configPaths, userConfigPath, recordDisplayChange, syncDesktop, applyDiagLogSetting }) {
	// 两种写操作均已提交。读回失败也通知一次，保留原始异常供各自的响应处理。
	const readCommitted = (reason) => {
		try {
			return readAllConfig(configPaths);
		} catch (error) {
			try { syncDesktop(void 0, { reason, invalid: true }); } catch {}
			throw error;
		}
	};
	return async (method, body, url) => {
		if (method === "GET") try {
			return {
				kind: "json",
				status: 200,
				obj: readAllConfig(configPaths),
				headers: { "cache-control": "no-cache, no-store" }
			};
		} catch (e) {
			return {
				kind: "json",
				status: 500,
				obj: { error: e instanceof Error ? e.message : String(e) }
			};
		}
		if (method === "PUT") {
			try {
				return await withConfigFileLock(userConfigPath, async () => {
					const { raw: existing, unparsable } = readUserConfig(configPaths);
					if (unparsable && url.searchParams.get("force") !== "1") return {
						kind: "json",
						status: 409,
						obj: {
							error: "user config is unparsable",
							needConfirm: true,
							userFile: userConfigPath
						}
					};
					let parsed;
					try {
						parsed = JSON.parse(body ?? "");
					} catch {
						return {
							kind: "json",
							status: 400,
							obj: { error: "invalid JSON body" }
						};
					}
					const clean = saveUserConfig(parsed, existing);
					if (!clean) return {
						kind: "json",
						status: 400,
						obj: { error: "invalid pet config: expected { pets:[{name?,id,size,balanceEnabled,display,position:{corner,marginX,marginY}}] }（display 为 web/desktop/both/none 之一；可选顶层 notificationsEnabled / whisperImageEnabled / chatImageEnabled 布尔；可选宠物布尔 whisperEnabled / workStatusEnabled / fixedEnabled）" }
					};
					// B1：先在锁内真实写完（临时文件 + 改名），再只读回一次成品；通知只发一次。
					// 读回失败时文件其实已经提交，必须仍通知一次（标记 invalid，让协调器重新读取实际文件），
					// 并把原始读回错误作为主因报给调用方；通知本身的失败不能覆盖主因。
					// 锁内只做同步登记（syncDesktop 的登记阶段），绝不能在这里等窗口退出、ACK 或下载。
					await atomicWriteConfig(userConfigPath, JSON.stringify(clean, null, 2));
					applyDiagLogSetting(userConfigPath);
					const prevPets$1 = Array.isArray(existing?.pets) ? existing.pets : [];
					const nextPets = Array.isArray(clean?.pets) ? clean.pets : [];
					nextPets.forEach((p) => {
						const id = String(p?.id ?? "");
						if (!id) return;
						const prev = prevPets$1.find((q) => String(q?.id ?? "") === id);
						const from = prev && typeof prev.display === "string" ? prev.display : null;
						const to = typeof p.display === "string" ? p.display : "";
						if (from !== to) recordDisplayChange({
							id,
							from,
							to,
							source: parsed.source
						});
					});
					const merged = readCommitted("config-put");
					syncDesktop(merged, { reason: "config-put" });
					return {
						kind: "json",
						status: 200,
						obj: merged
					};
				});
			} catch (e) {
				return {
					kind: "json",
					status: e?.code === "ECONFIGBUSY" ? 503 : 500,
					obj: { error: e instanceof Error ? e.message : String(e) }
				};
			}
		}
		if (method === "POST") {
			let afterCommit;
			try {
				return await withConfigFileLock(userConfigPath, async () => {
					await syncUserConfigFromDefault(configPaths);
					afterCommit = "应用诊断设置";
					applyDiagLogSetting(userConfigPath);
					afterCommit = "读取合并配置";
					const merged = readCommitted("config-reset");
					afterCommit = "通知桌面";
					syncDesktop(merged, { reason: "config-reset" });
					afterCommit = void 0;
					return {
						kind: "json",
						status: 200,
						obj: merged
					};
				});
			} catch (e) {
				if (afterCommit) return {
					kind: "json",
					status: 500,
					obj: { committed: true, error: `默认配置已写入，${afterCommit}失败` }
				};
				return {
					kind: "json",
					status: e?.code === "ECONFIGBUSY" ? 503 : 500,
					obj: { error: e instanceof Error ? e.message : String(e) }
				};
			}
		}
		return {
			kind: "json",
			status: 405,
			obj: { error: "method not allowed" }
		};
	};
}

export { createConfigRoute };
