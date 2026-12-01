#!/usr/bin/env node
/* Run the same asset contract over the HTTP and desktop bridge handlers. */
const fs = require("fs");
const os = require("os");
const path = require("path");
const http = require("http");
const { pipeline } = require("node:stream/promises");
const { handleBridgeRequest } = require("../runtime/electron-helper/bridge-request.js");
const deadline = require('./_deadline.cjs');

let activeProbe;
function startProbe(options = {}) {
  activeProbe = { handles: [], streams: [], ...options };
  return activeProbe;
}

function observeStream(probe, stream) {
  probe.streams.push(stream);
  if (probe.failOnRead) stream._read = () => stream.destroy(new Error("injected read error"));
  // Keep the real file stream open without sending a body until the client sees the headers.
  if (probe.blockReads) stream._read = () => {};
  return stream;
}

async function open(file, flags) {
  const probe = activeProbe;
  const handle = await fs.promises.open(file, flags);
  if (!probe) return handle;
  probe.handles.push(handle);
  if (probe.afterStat) {
    const stat = handle.stat.bind(handle);
    handle.stat = async () => {
      const snapshot = await stat();
      await probe.afterStat();
      return snapshot;
    };
  }
  const createStream = handle.createReadStream.bind(handle);
  handle.createReadStream = (options) => observeStream(probe, createStream(options));
  return handle;
}

async function closedStreamsAndHandles(probe) {
  await Promise.all(probe.streams.map((stream) => {
    if (stream.closed) return;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("file stream did not close")), 5000);
      stream.once("close", () => {
        clearTimeout(timer);
        resolve();
      });
    });
  }));
  return probe.streams.length > 0 && probe.streams.every((stream) => stream.destroyed) &&
    probe.handles.length > 0 && probe.handles.every((handle) => handle.fd === -1);
}

async function closedWithoutStream(probe) {
  if (probe.handles.length !== 1 || probe.streams.length !== 0) return false;
  const [handle] = probe.handles;
  if (handle.fd === -1) return true;
  return new Promise((resolve) => {
    const onClose = () => {
      clearTimeout(timer);
      resolve(handle.fd === -1);
    };
    const timer = setTimeout(() => {
      handle.off("close", onClose);
      resolve(false);
    }, 5000);
    handle.once("close", onClose);
  });
}

const src = fs.readFileSync(path.join(__dirname, "..", "lib", "index.js"), "utf8");
const start = src.indexOf("function parseRangeHeader(");
const end = src.indexOf("/** 该宠物是否参与桌面模式");
if (start < 0 || end < 0) throw new Error("切片失败");
const code = src.slice(start, end);

const { sendFile } = new Function(
  "open",
  "pipeline",
  code + "\nreturn { sendFile };",
)(open, pipeline);

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pet-range-"));
const file = path.join(tmpDir, "sample.bin");
const BODY = Buffer.from("0123456789abcdefghij", "utf8"); // 20 字节
fs.writeFileSync(file, BODY);
const largeFile = path.join(tmpDir, "large.bin");
const largeSize = 32 * 1024 * 1024;
fs.writeFileSync(largeFile, "");
fs.truncateSync(largeFile, largeSize);
const swapFile = path.join(tmpDir, "swapped.bin");
const replacementFile = path.join(tmpDir, "replacement.bin");
const retiredFile = path.join(tmpDir, "retired.bin");
const replacementBody = Buffer.from("abcdefghijklmnopqrstuvwxyz0123456789");

const server = http.createServer((req, res) => {
  if (activeProbe?.blockReads) {
    const writeHead = res.writeHead;
    res.writeHead = function (...args) {
      writeHead.apply(this, args);
      this.flushHeaders();
      return this;
    };
  }
  if (req.url === "/ok") sendFile(res, file, "application/octet-stream", req);
  else if (req.url === "/large") sendFile(res, largeFile, "application/octet-stream", req);
  else if (req.url === "/swap") sendFile(res, swapFile, "application/octet-stream", req);
  else if (req.url === "/404") {
    res.writeHead(404);
    res.end();
  } else sendFile(res, path.join(tmpDir, "missing.bin"), "application/octet-stream", req);
});

function httpRequest(pathname, headers = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { host: "127.0.0.1", port: server.address().port, path: pathname, headers },
      (res) => {
        const chunks = [];
        res.on("error", reject);
        res.on("data", (c) => chunks.push(c));
        res.on("end", () =>
          resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }),
        );
      },
    );
    req.on("error", reject);
    req.setTimeout(5000, () => req.destroy(new Error("timed out waiting for a response")));
    req.end();
  });
}

function abortHttpResponse({ afterHeaders = false } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({
      host: "127.0.0.1", port: server.address().port, path: "/large",
      headers: { Range: "bytes=1-" },
    }, (res) => {
      res.once("error", reject);
      res.once("end", () => reject(new Error("response ended before its first chunk")));
      const abort = (bytes) => {
        req.destroy();
        resolve({ status: res.statusCode, headers: res.headers, bytes });
      };
      if (afterHeaders) abort(0);
      else res.once("data", (chunk) => abort(chunk.length));
    });
    req.once("error", reject);
    req.setTimeout(5000, () => req.destroy(new Error("timed out waiting for the first chunk")));
    req.end();
  });
}

class FakeResponse {
  constructor(body, { status, headers }) {
    Object.assign(this, { body, status, headers });
  }
}

const bridgeAssets = { "/ok": file, "/large": largeFile, "/swap": swapFile, "/missing": path.join(tmpDir, "missing.bin") };
const bridgeDeps = {
  open,
  Response: FakeResponse,
  logger: { error() {} },
  async bridgeRequest(_method, pathname) {
    return { status: 200, file: bridgeAssets[pathname], contentType: "application/octet-stream" };
  },
};

async function bridgeResponse(pathname, headers) {
  return handleBridgeRequest({
    url: `dsh-columbina-pet-bridge://dsh-pet${pathname}`,
    headers: new Headers(headers),
  }, bridgeDeps);
}

async function bridgeFetch(pathname, headers) {
  const response = await bridgeResponse(pathname, headers);
  if (response.body === null || typeof response.body === "string") {
    return { ...response, body: Buffer.from(response.body ?? "") };
  }
  const chunks = [];
  for await (const chunk of response.body) chunks.push(chunk);
  return { ...response, body: Buffer.concat(chunks) };
}

async function abortBridgeResponse({ afterHeaders = false } = {}) {
  const { status, headers, body } = await bridgeResponse("/large", { Range: "bytes=1-" });
  const reader = body.getReader();
  const bytes = afterHeaders ? 0 : (await reader.read()).value.byteLength;
  await reader.cancel();
  return { status, headers, bytes };
}

let pass = 0;
let fail = 0;
function ok(cond, label, extra) {
  if (cond) {
    pass++;
    console.log(`  ok   ${label}`);
  } else {
    fail++;
    console.log(`  FAIL ${label}${extra === undefined ? "" : "  -> " + extra}`);
  }
}

async function runContract({ name, request, abortResponse, isReadError }) {
    console.log(name);
    activeProbe = undefined;
    if (fs.existsSync(retiredFile)) fs.unlinkSync(retiredFile);
    fs.writeFileSync(swapFile, BODY);
    fs.writeFileSync(replacementFile, replacementBody);
    let r = await request("/ok");
    ok(r.status === 200, "无 Range → 200", r.status);
    ok(r.headers["accept-ranges"] === "bytes", "200 带 accept-ranges: bytes", r.headers["accept-ranges"]);
    ok(r.headers["content-length"] === String(BODY.length), "200 content-length = 20", r.headers["content-length"]);
    ok(r.body.equals(BODY), "200 返回完整 20 字节");
    const etag = r.headers.etag;
    const { size, mtimeMs } = fs.statSync(file);
    ok(etag === `"${size.toString(16)}-${Math.floor(mtimeMs).toString(16)}"`, "200 ETag 与文件 stat 的指纹一致");
    if (name === "bridge") ok(r.headers["access-control-allow-origin"] === "*", "200 保留跨 scheme CORS");

    r = await request("/ok", { Range: "bytes=0-9" });
    ok(r.status === 206, "Range 0-9 → 206", r.status);
    ok(r.headers["content-range"] === `bytes 0-9/${BODY.length}`, "206 content-range 正确", r.headers["content-range"]);
    ok(r.headers["content-length"] === "10", "206 content-length = 10", r.headers["content-length"]);
    ok(r.body.toString() === "0123456789", "206 前 10 字节正确", JSON.stringify(r.body.toString()));
    ok(r.headers["accept-ranges"] === "bytes" && r.headers.etag === etag, "206 与 200 共享 Range 能力和 ETag");
    if (name === "bridge") ok(r.headers["access-control-allow-origin"] === "*", "206 保留跨 scheme CORS");

    r = await request("/large", { Range: "bytes=0-1023" });
    ok(r.status === 206 && r.headers["content-range"] === `bytes 0-1023/${largeSize}` &&
      r.headers["content-length"] === "1024" && r.body.equals(Buffer.alloc(1024)), "0-1023 只返回 1024 个请求字节");

    r = await request("/ok", { Range: "bytes=0-" });
    ok(r.status === 206 && r.headers["content-range"] === "bytes 0-19/20" && r.body.equals(BODY), "0- 是全量正文的 206");

    r = await request("/ok", { Range: "bytes=10-" });
    ok(r.status === 206, "开放式 Range 10- → 206", r.status);
    ok(r.body.toString() === "abcdefghij", "10- 返回后 10 字节", JSON.stringify(r.body.toString()));

    r = await request("/ok", { Range: "bytes=-5" });
    ok(r.status === 206, "后缀 Range -5 → 206", r.status);
    ok(r.headers["content-range"] === `bytes 15-19/${BODY.length}`, "后缀 content-range 正确", r.headers["content-range"]);
    ok(r.body.toString() === "fghij", "后缀返回末 5 字节", JSON.stringify(r.body.toString()));

    r = await request("/ok", { Range: "bytes=5-999" });
    ok(r.status === 206, "超出末端的 5-999 → 206", r.status);
    ok(r.headers["content-range"] === `bytes 5-19/${BODY.length}`, "末端被夹到 19", r.headers["content-range"]);
    ok(r.body.length === 15, "5-999 实际 15 字节", r.body.length);

    const unsatisfied = startProbe();
    r = await request("/ok", { Range: "bytes=99-120" });
    ok(r.status === 416, "起点越界 → 416", r.status);
    ok(r.headers["content-range"] === `bytes */${BODY.length}`, "416 content-range */20", r.headers["content-range"]);
    ok(r.body.length === 0 && r.headers["accept-ranges"] === "bytes", "416 无正文且保留 Range 能力");
    ok(await closedWithoutStream(unsatisfied), "416 直接关闭文件句柄，无需创建流");
    if (name === "bridge") ok(r.headers["access-control-allow-origin"] === "*", "416 保留跨 scheme CORS");
    activeProbe = undefined;

    r = await request("/ok", { Range: "items=0-9" });
    ok(r.status === 200, "非 bytes 单位 → 退 200", r.status);

    r = await request("/ok", { Range: "bytes=abc" });
    ok(r.status === 200, "畸形 Range → 退 200", r.status);

    r = await request("/ok", { Range: "bytes=0-9", "If-None-Match": '"x"' });
    ok(r.status === 206, "带 Range 时不走 304", r.status);

    const cached = startProbe();
    r = await request("/ok", { "If-None-Match": etag });
    ok(r.status === 304, "无 Range + 匹配 etag → 304", r.status);
    ok(r.body.length === 0, "304 无 body", r.body.length);
    ok(r.headers.etag === etag, "304 返回与 200 相同的 ETag");
    ok(await closedWithoutStream(cached), "304 直接关闭文件句柄，无需创建流");
    if (name === "bridge") ok(r.headers["access-control-allow-origin"] === "*", "304 保留跨 scheme CORS");
    activeProbe = undefined;

    if (name === "bridge") {
      r = await request("/missing");
      ok(r.status === 500 && r.headers["access-control-allow-origin"] === "*", "bridge 缺失素材保留带 CORS 的 500");
    } else {
      let missingRejected = false;
      try {
        await request("/missing");
      } catch (e) {
        missingRejected = e.code === "ECONNRESET" || e.code === "ECONNABORTED";
      }
      ok(missingRejected, "缺失文件 → 连接被销毁（不挂、不长时间僵持）");
    }

    const counted = startProbe();
    r = await request("/ok", { Range: "bytes=0-9", "If-None-Match": etag });
    ok(r.status === 206 && r.body.equals(BODY.subarray(0, 10)), "匹配 ETag 的有效 Range 仍返回 206 和分段正文");
    ok(counted.handles.length === 1, "206 只打开一个文件句柄", `${counted.handles.length} opens`);
    ok(await closedStreamsAndHandles(counted), "正常完成 206 后销毁流并关闭句柄");

    const wholeFile = startProbe();
    r = await request("/ok");
    ok(r.status === 200 && r.body.equals(BODY) && wholeFile.handles.length === 1, "200 整文件也只打开一个句柄");
    ok(await closedStreamsAndHandles(wholeFile), "正常完成 200 后销毁流并关闭句柄");

    const interrupted = startProbe();
    const partial = await abortResponse();
    ok(partial.status === 206 && partial.bytes > 0 && partial.bytes < largeSize - 1,
      "客户端收到 206 的首块后中断连接");
    ok(await closedStreamsAndHandles(interrupted), "客户端中途断开后销毁流并关闭句柄");
    ok(interrupted.streams.some((stream) => !stream.readableEnded), "断开时分段正文还没读完");
    if (name === "bridge") ok(interrupted.streams[0].bytesRead < 1024 * 1024, "bridge 首块后取消时读取少于 1 MiB");

    const errored = startProbe({ failOnRead: true });
    let readRejected = false;
    try {
      await request("/ok", { Range: "bytes=0-9" });
    } catch (e) {
      readRejected = isReadError(e);
    }
    ok(readRejected, "分段读取报错时中止响应正文");
    ok(await closedStreamsAndHandles(errored), "分段读取报错后销毁流并关闭句柄");

    const replaced = startProbe({
      async afterStat() {
        // Windows permits renaming the open file away, but not overwriting it directly.
        await fs.promises.rename(swapFile, retiredFile);
        await fs.promises.rename(replacementFile, swapFile);
      },
    });
    r = await request("/swap", { Range: "bytes=10-" });
    ok(r.status === 206 && r.headers["content-range"] === "bytes 10-19/20" &&
      r.headers["content-length"] === "10" && r.body.equals(BODY.subarray(10)),
      "stat 后同名替换，已打开请求的响应头和正文仍来自原文件");
    ok(await closedStreamsAndHandles(replaced), "同名替换后的旧句柄正常关闭");
    activeProbe = undefined;
    r = await request("/swap", { Range: "bytes=10-" });
    ok(r.status === 206 && r.headers["content-range"] === "bytes 10-35/36" &&
      r.headers["content-length"] === "26" && r.body.equals(replacementBody.subarray(10)),
      "后续请求读取同名替换后的文件");

    let releaseBoth;
    const bothReady = new Promise((resolve) => { releaseBoth = resolve; });
    let statCount = 0;
    const concurrent = startProbe({
      async afterStat() {
        if (++statCount === 2) releaseBoth();
        await bothReady;
      },
    });
    const [left, right] = await Promise.all([
      request("/ok", { Range: "bytes=0-4" }),
      request("/ok", { Range: "bytes=12-16" }),
    ]);
    ok(statCount === 2 && concurrent.handles.length === 2 && concurrent.handles[0] !== concurrent.handles[1],
      "两个请求同时持有各自的文件句柄");
    ok(left.status === 206 && left.headers["content-range"] === "bytes 0-4/20" &&
      left.body.equals(BODY.subarray(0, 5)) && right.status === 206 &&
      right.headers["content-range"] === "bytes 12-16/20" && right.body.equals(BODY.subarray(12, 17)),
      "并发请求各自返回正确的范围和字节");
    ok(await closedStreamsAndHandles(concurrent), "并发传输各自关闭句柄");

    const headersOnly = startProbe({ blockReads: true });
    const headersResponse = await abortResponse({ afterHeaders: true });
    ok(headersResponse.status === 206 && headersResponse.headers["content-range"] === `bytes 1-${largeSize - 1}/${largeSize}`,
      "客户端收到有效的 206 响应头后立刻断开");
    ok(await closedStreamsAndHandles(headersOnly), "收到响应头后立即断开也会销毁流并关闭句柄");
    ok(headersOnly.streams.every((stream) => stream.bytesRead === 0 && !stream.readableEnded),
      "响应头后断开发生在读取任何正文之前");

    return etag;
}

server.listen(0, "127.0.0.1", async () => {
  deadline.arm(60000, "range 用例（有请求或流没有结算）");
  try {
    const httpTag = await runContract({
      name: "HTTP", request: httpRequest, abortResponse: abortHttpResponse,
      isReadError: (error) => error.code === "ECONNRESET" || error.code === "ECONNABORTED",
    });
    const bridgeTag = await runContract({
      name: "bridge", request: bridgeFetch, abortResponse: abortBridgeResponse,
      isReadError: (error) => error.message === "injected read error",
    });
    ok(httpTag === bridgeTag, "HTTP 和 bridge 对同一素材返回相同的 ETag");

    const request = { url: "dsh-columbina-pet-bridge://dsh-pet/config?pet=1", method: "PUT", async text() { return '{"enabled":true}'; } };
    const data = await handleBridgeRequest(request, {
      Response: FakeResponse,
      async bridgeRequest(...args) {
        return { status: 201, contentType: "application/json", body: JSON.stringify(args) };
      },
    });
    ok(data.status === 201 && data.headers["access-control-allow-origin"] === "*" &&
      data.headers["content-type"] === "application/json" &&
      data.body === JSON.stringify(["PUT", "/config?pet=1", '{"enabled":true}']), "bridge 保留非素材请求转发和响应");
  } catch (e) {
    fail++;
    console.error("测试异常:", e);
  } finally {
    deadline.disarm();
    server.close();
    for (const asset of [file, largeFile, swapFile, replacementFile, retiredFile]) {
      if (fs.existsSync(asset)) fs.unlinkSync(asset);
    }
    fs.rmdirSync(tmpDir);
    require('./_done.cjs')(pass, fail);
    console.log(`\n${pass} passed, ${fail} failed`);
    process.exit(fail === 0 ? 0 : 1);
  }
});
