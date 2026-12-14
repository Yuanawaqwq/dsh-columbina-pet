import { open } from "node:fs/promises";
import { pipeline } from "node:stream/promises";
import { parseRangeHeader } from "../shared/range.cjs";

// 0.3 的入口由各认证插件提供。桌面版可以没有网页入口，不能因此阻止 helper 启动。
export function siteEntryUrl(ctx, origin) {
	try {
		let url;
		if (typeof ctx.connection?.authenticatedUrl === "function") {
			url = ctx.connection.authenticatedUrl(origin);
		} else {
			const entries = [];
			ctx.emit(ctx.webServer, "webserver/entry-url", origin + "/", entries);
			url = entries.find(entry => entry.open)?.url;
		}
		if (url && new URL(url).origin === origin) return url;
	} catch {
		// 入口可能带登录凭据，不记录地址或异常文本。
	}
	return origin;
}

/**
* issue #62：保留 Range 和 Content-Range，让 Chromium 能按需加载、跳读媒体，
* 避免大素材 stalled 后 loadeddata 一直未触发。
* 用同一个文件句柄生成长度、ETag 并读取正文，避免同名替换时混用两个文件。
* 创建读取流前由本函数关闭句柄，创建后由读取流关闭。pipeline 监听响应端关闭与流错误。
*/
async function sendFile(res, file, contentType, req, openFile = open) {
	if (res.destroyed || res.writableEnded || req?.aborted) return;
	let handle;
	let stream;
	try {
		handle = await openFile(file, "r");
		const { size, mtimeMs } = await handle.stat();
		if (res.destroyed || res.writableEnded || req?.aborted) return;
		const etag = `"${size.toString(16)}-${Math.floor(mtimeMs).toString(16)}"`;
		const range = parseRangeHeader(req?.headers?.["range"], size);
		if (range?.invalid) {
			res.writeHead(416, {
				"content-range": `bytes */${size}`,
				"accept-ranges": "bytes",
				"cache-control": "public, max-age=3600"
			});
			res.end();
			return;
		}
		if (range === void 0 && req?.headers?.["if-none-match"] === etag) {
			res.writeHead(304, { etag, "cache-control": "public, max-age=3600" });
			res.end();
			return;
		}
		const headers = {
			"content-type": contentType,
			"content-length": range ? range.end - range.start + 1 : size,
			"accept-ranges": "bytes",
			etag,
			"cache-control": "public, max-age=3600"
		};
		if (range) headers["content-range"] = `bytes ${range.start}-${range.end}/${size}`;
		res.writeHead(range ? 206 : 200, headers);
		stream = handle.createReadStream(range);
		handle = void 0;
		await pipeline(stream, res);
	} catch {
		stream?.destroy();
		res.destroy();
	} finally {
		if (handle) await handle.close().catch(() => {});
	}
}
/** 发送 JSON 响应（headers 可选：如 no-cache 触发计数） */
function sendJson(res, status, obj$1, headers = {}) {
	const body = JSON.stringify(obj$1);
	res.writeHead(status, {
		"content-type": "application/json; charset=utf-8",
		"content-length": Buffer.byteLength(body),
		...headers
	});
	res.end(body);
}
/** 发送纯文本响应（素材 404/400 等显式错误文案） */
function sendText(res, status, body) {
	res.writeHead(status, { "content-type": "text/plain; charset=utf-8" });
	res.end(body);
}
/**
* 浏览器**跨站写**判据（columbina-pet-issue.md 问题二）：本地接口原先对任何页面都敞开，
* 一个恶意网页就能 POST /broadcast 往气泡里塞字、POST /whisper 烧 token、POST /reload 重启 helper。
* sec-fetch-site 是浏览器自己盖的章（页面脚本改不了），据此只拦「跨站 + http(s) 源」这一种：
* - 同源页面（网页端桌宠自己）：same-origin，放行；
* - 桌面 Helper：file:// 页面，Origin 是字符串 "null"，放行；
* - 本机脚本（curl / node / python）：不带 Origin，放行。
*/
function crossSiteWriteBlocked(req) {
	const method = String(req?.method ?? "GET").toUpperCase();
	if (method === "GET" || method === "HEAD" || method === "OPTIONS") return void 0;
	const headers = req?.headers ?? {};
	const origin = headers.origin;
	const httpOrigin = typeof origin === "string" && /^https?:\/\//i.test(origin);
	if (!httpOrigin) return void 0;
	const site = headers["sec-fetch-site"];
	if (site === "same-origin" || site === "none") return void 0;
	const host = headers.host;
	if (site === void 0 && typeof host === "string" && origin === `http://${host}`) return void 0;
	return {
		ok: false,
		reason: "cross-site-blocked",
		message: "跨站写请求被拒绝：本地接口只接受同源页面与本机脚本（桌面 Helper 走 file://，不受影响）"
	};
}
/** 收集请求体（文本） */
/**
 * 请求体解码：**先严格按 UTF-8**，失败再按 GB18030 重读。
 * 为什么：Windows 控制台的 curl / PowerShell 会把中文按 GBK 发出来（本文件下面的
 * decodePathSafely 已经为**路径**踩过这个坑），硬按 UTF-8 解会得到一串 U+FFFD 加零散
 * 西里尔/叙利亚字符；这些字符写进 say 就会在气泡里变成豆腐块（1.2.1 用户报障）。
 * 两条路都不通时退回宽松 UTF-8（有损）并打 warn 便于排障。
 */
function decodeBodyBuffer(buf) {
	try {
		return new TextDecoder("utf-8", { fatal: true }).decode(buf);
	} catch {}
	try {
		const gb = new TextDecoder("gb18030", { fatal: true }).decode(buf);
		console.warn("[dsh-pet] 请求体不是合法 UTF-8，已按 GB18030 重解（" + buf.length + " 字节）");
		return gb;
	} catch {}
	console.warn("[dsh-pet] 请求体既不是 UTF-8 也不是 GB18030，按有损 UTF-8 处理（" + buf.length + " 字节）");
	return buf.toString("utf8");
}
/** 文本里出现 U+FFFD = 上游用错编码解过一遍、字节已丢，救不回来；这类文本绝不写进气泡 */
function looksMojibake(text) {
	if (typeof text !== "string") return false;
	if (text.indexOf("\uFFFD") >= 0) return true;
	/* 双重转换的经典痕迹（UTF-8 → GBK → UTF-8）：正常台词里不会出现，命中即判乱码 */
	return MOJIBAKE_MARKS.some((mark) => text.indexOf(mark) >= 0);
}
const MOJIBAKE_MARKS = ["锟斤拷", "烫烫烫", "屯屯屯"];
function readBody(req) {
	return new Promise((resolve2, reject) => {
		const chunks = [];
		req.on("data", (c) => chunks.push(c));
		req.on("end", () => resolve2(decodeBodyBuffer(Buffer.concat(chunks))));
		req.on("error", reject);
	});
}

export { crossSiteWriteBlocked, decodeBodyBuffer, looksMojibake, readBody, sendFile, sendJson, sendText };
