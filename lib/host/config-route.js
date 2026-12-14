import { atomicWriteConfig, withConfigFileLock } from "./config-io.js";
import { readAllConfig, readUserConfig, saveUserConfig, syncUserConfigFromDefault } from "./config.js";

function createConfigRoute({ configPaths, userRoot, userConfigPath, recordDisplayChange, syncDesktop, applyDiagLogSetting }) {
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
					syncDesktop();
					return {
						kind: "json",
						status: 200,
						obj: readAllConfig(configPaths)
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
			try {
				syncUserConfigFromDefault(configPaths);
			} catch (e) {
				return {
					kind: "json",
					status: 500,
					obj: { error: e instanceof Error ? e.message : String(e) }
				};
			}
			syncDesktop();
			return {
				kind: "json",
				status: 200,
				obj: readAllConfig(configPaths)
			};
		}
		return {
			kind: "json",
			status: 405,
			obj: { error: "method not allowed" }
		};
	};
}

export { createConfigRoute };
