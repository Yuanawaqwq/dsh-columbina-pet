// B5 真实子进程协议替身：只走 IPC（process.send），日志写临时文件供断言。
"use strict";
const fs = require("node:fs");
const target = JSON.parse(process.env.B5_TARGET || "{}");
const mode = process.env.B5_MODE || "ok";
const logFile = process.env.B5_LOG || "";
const delay = Number(process.env.B5_DELAY_MS || 0);
const log = (entry) => {
	if (!logFile) return;
	try { fs.appendFileSync(logFile, JSON.stringify({ pid: process.pid, ...entry }) + "\n"); } catch {}
};
let displayCount = 0;

function readyPayload() {
	return {
		type: "desktop-ready",
		version: 1,
		seq: 0,
		windows: (target.windows || []).map((w) => ({
			id: String(w.id),
			petId: String(w.id),
			size: w.size,
			width: Number(w.width ?? 1386),
			height: Number(w.height ?? 1115)
		})),
		tray: (target.menu || []).map((m) => ({
			id: String(m.id),
			name: String(m.name || "").trim(),
			display: String(m.display || "")
		}))
	};
}
function sendReady() {
	if (mode === "old" || !process.connected) return;
	try { process.send(readyPayload()); log({ event: "ready-sent" }); } catch {}
}
function sendApplied(seq, ok, reason) {
	if (!process.connected) return;
	try { process.send({ type: "desktop-applied", version: 1, seq, ok, ...(reason ? { reason } : {}) }); log({ event: "applied-sent", seq, ok, reason: reason || null }); } catch {}
}

if (mode !== "old") {
	if (mode === "late-ready") setTimeout(sendReady, Number(process.env.B5_READY_DELAY_MS || 100));
	else sendReady();
}
process.on("message", (msg) => {
	if (!msg || typeof msg !== "object") return;
	if (msg.type === "quit") {
		log({ event: "quit" });
		process.exit(0);
	}
	if (msg.type !== "desktop-display") return;
	displayCount += 1;
	log({ event: "display-recv", seq: msg.seq, pets: msg.pets, displayCount });
	const respond = () => {
		if (mode === "silent" || mode === "silent-after-initial" && msg.seq > 0) return;
		if (mode === "reject-all") return sendApplied(msg.seq, false, "renderer-rejected");
		if (mode === "reject-after-initial" && displayCount > 1) return sendApplied(msg.seq, false, "renderer-rejected");
		if (mode === "wrong-seq") return sendApplied(msg.seq + 1, true);
		if (mode === "partial" && msg.seq > 0) return sendApplied(msg.seq, false, "window-missing");
		if (mode === "late-ack") return sendApplied(msg.seq, true);
		return sendApplied(msg.seq, true);
	};
	if (mode === "disconnect") {
		try { process.disconnect(); } catch {}
		return;
	}
	if (delay > 0) setTimeout(respond, delay);
	else respond();
});
// disconnect 之后仍保持进程存活，验证 onExit 不会替我们掩盖 pending/qualification。
setInterval(() => {}, 1000);
