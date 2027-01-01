#!/usr/bin/env node
/* 1.2.5 · 复核报告 P3-1 / P3-6：healthz 要能区分「逃生开关」和「半装」 */
const fs = require("fs");
const os = require("os");
const path = require("path");
const crypto = require("crypto");

const src = fs.readFileSync(path.join(__dirname, "..", "lib", "index.js"), "utf8");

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

/* P3-1：设了 DSH_PET_NO_HELPER=1 时，healthz 得说清「helper 是被我关掉的」，
 * 而不是让调用方以为「本来就跑在网页模式」。 */
ok(
  (src.match(/helperDisabled: helperDisabledByEnv\(\),/g) || []).length === 1,
  "healthz 载荷里有 helperDisabled（且只有一处）",
);

const { siteEntryUrl } = require("../lib/host/http.js");
const origin = "http://127.0.0.1:7340";
const webServer = {};
const host = { webServer, connection: {}, emit(server, event, base, entries) {
  if (server === webServer && event === "webserver/entry-url" && base === origin + "/")
    entries.push({ url: base }, { open: true, url: base + "?token=fixture" });
} };
ok(siteEntryUrl(host, origin) === origin + "/?token=fixture" &&
  siteEntryUrl({ connection: { authenticatedUrl: base => base + "/old" } }, origin) === origin + "/old",
  "网页入口兼容 0.3 的默认打开项和 0.2 的连接服务");
ok([() => {}, () => { throw Error("no entry"); }, (_, e, b, entries) => entries.push({ open: true, url: "http://other.invalid" })]
  .every(emit => siteEntryUrl({ ...host, emit }, origin) === origin),
  "无入口、入口异常或指向其他站点都只保留本机地址");

const { createBuildInfo } = require("../lib/host/build-info.js");
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "dsh-pet-healthz-"));
try {
  const write = (file, text) => fs.writeFileSync(path.join(tmp, file), text);
  fs.mkdirSync(path.join(tmp, "lib", "host"), { recursive: true });
  fs.mkdirSync(path.join(tmp, "lib", "shared"));
  write("package.json", '{"version":"1.0.0"}');
  write("lib/index.js", "entry");
  write("lib/client.js", "abc");
  write("lib/host/state.js", "original");
  const info = createBuildInfo(tmp);
  const { snapshot } = info;
  const activated = snapshot();
  const sha = text => crypto.createHash("sha256").update(text).digest("hex");
  ok(activated.buildSha256 === sha("entry") && activated.clientBuildSha === sha("abc") &&
    activated.hostModulesSha256?.length === 64 && !activated.needsRestart, "保留入口与网页单文件哈希，模块指纹初始一致");
  write("lib/client.js", "abcd");
  const web = snapshot();
  ok(web.clientBuildSha === sha("abcd") && !web.needsRestart, "仅网页更新无需重启宿主");
  fs.unlinkSync(path.join(tmp, "lib", "client.js"));
  ok(snapshot().clientBuildSha === null, "网页文件不存在回 null");
  write("lib/host/state.js", "new");
  const changed = snapshot();
  ok(changed.needsRestart && changed.buildSha256 === changed.activatedBuildSha256 &&
    changed.hostModulesSha256 !== activated.hostModulesSha256 &&
    changed.activatedHostModulesSha256 === activated.hostModulesSha256, "只替换子模块也会提示重启");
  write("lib/host/state.js", "original");
  ok(!snapshot().needsRestart, "恢复原文件后指纹重新一致");
  write("lib/shared/range.cjs", "range");
  ok(snapshot().needsRestart, "共享的 CommonJS 模块也参与指纹计算");
  fs.unlinkSync(path.join(tmp, "lib", "shared", "range.cjs"));
  write("package.json", '{"version":"1.0.1"}');
  ok(snapshot().needsRestart && snapshot().activatedVersion === "1.0.0", "纯版本变化也能识别");
  write("lib/index.js", "replacement entry");
  ok(info.activatedBuildSha256 === sha("entry") && snapshot().buildSha256 === sha("replacement entry") &&
    createBuildInfo(tmp).activatedBuildSha256 === sha("replacement entry"), "轻量指纹只在重新激活后改变");
  fs.unlinkSync(path.join(tmp, "lib", "index.js"));
  const unavailable = createBuildInfo(tmp);
  write("lib/index.js", "restored");
  ok(unavailable.activatedBuildSha256 === null && unavailable.snapshot().needsRestart,
    "启动时入口不可读，轻量指纹不能借用后来恢复的磁盘值");
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}

require('./_done.cjs')(pass, fail);
console.log(`  ${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
