const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { createHash } = require('node:crypto');
const { once } = require('node:events');
const fs = require('node:fs');
const { createServer } = require('node:http');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const deadline = require('./_deadline.cjs');

async function waitFor(file, signal) {
  while (!fs.existsSync(file)) await delay(15, undefined, { signal });
}

async function expand() {
  const [extract, archive, to, dir] = process.argv.slice(3);
  assert.equal(extract, '-xzf');
  assert.equal(to, '-C');
  fs.writeFileSync(process.env.DSH_TEST_READY, '');
  if (process.env.DSH_TEST_GATE) await waitFor(process.env.DSH_TEST_GATE);
  if (process.env.DSH_TEST_TAR_FAIL) throw new Error('fixture extraction failed');

  const { label, paths } = JSON.parse(fs.readFileSync(archive, 'utf8'));
  seed(path.join(dir, 'official'), paths, label);
}

function seed(dir, tracks, label) {
  for (const rel of tracks) {
    const file = path.join(dir, rel);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, label);
  }
}

async function run() {
  // Windows process and file scanning can push the suite beyond 90s under load.
  deadline.arm(150000, '三语语音包安装、迁移、并发和重试');
  const tempBase = path.resolve(tmpdir());
  const root = fs.mkdtempSync(path.join(tempBase, 'dsh-voice-install-test-'));
  const temp = path.join(root, 'tmp');
  fs.mkdirSync(temp);
  const shim = path.join(root, 'shim.cjs');
  fs.writeFileSync(shim, `
    const childProcess = require('node:child_process');
    const spawn = childProcess.spawn;
    childProcess.spawn = (bin, args, opts) => {
      if (bin !== 'fixture-tar') return spawn(bin, args, opts);
      return spawn(process.execPath, [${JSON.stringify(__filename)}, '--expand', ...args], opts);
    };
    if (process.env.DSH_TEST_MIRROR_ORIGIN) {
      const fetch = globalThis.fetch;
      const mirrorTarget = (url) => {
        const source = url.startsWith('https://ghfast.top/') ? 'fast'
          : url.startsWith('https://gh-proxy.com/') ? 'proxy'
          : url.startsWith('https://fixture.invalid/') ? 'custom' : 'primary';
        return process.env.DSH_TEST_MIRROR_ORIGIN + '/' + source;
      };
      globalThis.fetch = (url, options) => fetch(mirrorTarget(url), options);
      const http = require('node:http');
      require('node:https').request = (url, options, callback) => http.request(mirrorTarget(url), options, callback);
    }
    require('node:module').syncBuiltinESMExports();
  `);
  const repo = path.resolve(__dirname, '..');
  const installerRel = 'scripts/ensure-voice.mjs';
  const indexRel = 'runtime/electron-helper/voice/voice-index.js';
  const { inspectVoicePack, readVoiceIndex, voiceManifest, writeVoicePackMarker } = await import('../lib/voice-pack.js');
  const { withPathLock } = await import('../lib/voice-prefs-lock.js');
  // 并发、重试等场景只需两句真实台词；最后的镜像安装和预检仍跑完整发行索引。
  const release = readVoiceIndex(path.join(repo, indexRel));
  const index = { lines: [release.lines[0], release.lines.at(-1)] };
  function fixture(name) {
    const dir = path.join(root, name);
    for (const rel of ['package.json', 'lib/voice-pack.js', 'lib/voice-prefs-lock.js', installerRel]) {
      fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
      fs.copyFileSync(path.join(repo, rel), path.join(dir, rel));
    }
    fs.mkdirSync(path.dirname(path.join(dir, indexRel)), { recursive: true });
    fs.writeFileSync(path.join(dir, indexRel), JSON.stringify(index));
    return dir;
  }
  const installer = path.join(fixture('small'), installerRel);
  const manifest = voiceManifest(index);
  const tracks = manifest.paths;
  const zh = tracks.find(rel => rel.startsWith('zh/'));
  const ja = tracks.find(rel => rel.startsWith('ja/'));
  const en = tracks.find(rel => rel.startsWith('en/'));
  const gate = path.join(root, 'continue-a');
  const failureGate = path.join(root, 'continue-failed-owner');
  const killedExtractionGate = path.join(root, 'continue-killed-extraction');
  const readyWait = new AbortController();
  const children = [];
  const handlers = new Map();
  const server = createServer((req, res) => {
    const respond = handlers.get(req.url);
    if (!respond) {
      res.writeHead(404).end();
      return;
    }
    respond(res, req);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = 'http://127.0.0.1:' + server.address().port;
  const archiveData = (label, files = tracks) => JSON.stringify({ label, paths: files });
  const hash = (data) => createHash('sha256').update(data).digest('hex');
  const httpPack = (name) => {
    const data = archiveData(name);
    let hits = 0;
    handlers.set('/' + name, res => { hits++; res.end(data); });
    return { url: origin + '/' + name, sha: hash(data), hits: () => hits };
  };
  const pathsFor = (store) => {
    const home = path.join(root, store);
    return {
      home,
      target: path.join(home, 'columbina-pet', 'voice', 'custom-official'),
      marker: path.join(home, 'columbina-pet', 'voice-pack.json'),
    };
  };
  const launch = (script, args, env) => {
    const child = spawn(process.execPath, ['--require', shim, script, ...args], {
      env: { ...process.env, TMP: temp, TEMP: temp, TMPDIR: temp, TAR_BIN: 'fixture-tar', ...env },
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    children.push(child);
    let output = '';
    child.stdout.on('data', (chunk) => { output += chunk; });
    child.stderr.on('data', (chunk) => { output += chunk; });
    const closed = once(child, 'close').then(([code, signal]) => ({ code, signal, output }));
    return { child, closed };
  };
  const install = (name, options = {}) => {
    const { home, target, marker } = pathsFor(options.store ?? name);
    const input = path.join(root, name + '.archive');
    const ready = path.join(root, name + '.ready');
    const data = archiveData(name, options.tracks);
    fs.writeFileSync(input, data);
    const sha = options.sha ?? hash(data);
    const job = launch(options.installer ?? installer, [], {
      DSH_HOME: home,
      DSH_VOICE_PACK_TARGET: target,
      DSH_VOICE_PACK_FILE: options.url || options.mirrors ? '' : input,
      DSH_VOICE_PACK_URL: options.url ?? '',
      DSH_VOICE_PACK_SHA256: options.badSha ? '0'.repeat(64) : sha,
      DSH_TEST_READY: ready, DSH_TEST_GATE: options.gate ?? '', DSH_TEST_TAR_FAIL: options.fail ? '1' : '',
      DSH_TEST_MIRROR_ORIGIN: options.mirrors ?? '',
    });
    return { ...job, target, marker, ready };
  };
  const read = (dir, rel) => fs.readFileSync(path.join(dir, rel), 'utf8');
  async function succeeded(job) {
    const result = await job.closed;
    assert.equal(result.code, 0, result.output);
  }
  async function failed(job, message) {
    const result = await job.closed;
    assert.equal(result.code, 1, result.output);
    assert.match(result.output, message);
    return result.output;
  }
  function extractionStarted(job) {
    return Promise.race([
      waitFor(job.ready, readyWait.signal),
      job.closed.then(({ output }) => { throw new Error('installer exited before the gate: ' + output); }),
    ]);
  }

  let pass = 0;
  try {
    const online = httpPack('online');
    const a = install('a', { ...online, gate });
    await extractionStarted(a);
    const contender = install('contender', { ...online, store: 'a' });
    const b = install('b');
    await succeeded(b);
    assert.equal(fs.readdirSync(temp).length, 1);
    fs.writeFileSync(gate, '');
    await succeeded(a);
    await succeeded(contender);
    assert.equal(online.hits(), 1);
    assert.equal(fs.existsSync(contender.ready), false);
    assert.equal(read(a.target, zh), 'online');
    assert.equal(read(a.target, ja), 'online');
    assert.equal(read(b.target, zh), 'b');
    assert.equal(JSON.parse(fs.readFileSync(a.marker)).files, tracks.length);
    console.log('PASS 不同语音库可以并行，同库只发一次 GET，等待者复查后跳过');
    pass++;

    assert.deepEqual(fs.readdirSync(temp), []);
    console.log('PASS 两次成功安装都清理临时压缩包');
    pass++;

    const failedExtraction = install('fail', { fail: true });
    await failed(failedExtraction, /fixture extraction failed/);
    assert.deepEqual(fs.readdirSync(temp), []);
    console.log('PASS 解包失败时也清理临时压缩包并保留非零退出码');
    pass++;

    const noDownload = install('already', { store: 'a', badSha: true });
    await succeeded(noDownload);
    assert.equal(fs.existsSync(noDownload.ready), false);
    const previousMarker = fs.readFileSync(a.marker, 'utf8');
    fs.unlinkSync(path.join(a.target, ja));
    seed(a.target, [en], '');
    seed(a.target, ['ja/unrelated.ogg'], 'extra');
    const badHash = install('bad-hash', { store: 'a', badSha: true });
    await failed(badHash, /sha256/);
    assert.equal(fs.existsSync(badHash.ready), false);
    assert.equal(fs.readFileSync(a.marker, 'utf8'), previousMarker);
    await failed(install('incomplete', { store: 'a', tracks: tracks.filter(rel => rel !== ja) }), /语音归档缺少/);
    assert.equal(fs.existsSync(path.join(a.target, ja)), false);
    assert.equal(read(a.target, en), '');
    await succeeded(install('repair', { store: 'a' }));
    assert.equal(read(a.target, zh), 'online');
    assert.equal(read(a.target, en), 'repair');
    assert.equal(read(a.target, ja), 'repair');
    assert.equal(read(a.target, 'ja/unrelated.ogg'), 'extra');
    console.log('PASS 标记和无关文件不能掩盖缺件，哈希或清单不符保留旧文件，修复只补缺损');
    pass++;

    const blocked = pathsFor('blocked');
    seed(blocked.target, [zh], 'original');
    fs.mkdirSync(path.join(blocked.target, ja), { recursive: true });
    await failed(install('blocked'), /rename/);
    assert.equal(fs.existsSync(blocked.marker), false);
    assert.equal(read(blocked.target, zh), 'original');
    assert.equal(read(blocked.target, en), 'blocked');
    fs.rmdirSync(path.join(blocked.target, ja));
    await succeeded(install('retry', { store: 'blocked' }));
    assert.equal(read(blocked.target, zh), 'original');
    assert.equal(read(blocked.target, en), 'blocked');
    assert.equal(read(blocked.target, ja), 'retry');
    assert.equal(JSON.parse(fs.readFileSync(blocked.marker)).files, tracks.length);
    console.log('PASS 目标文件发布中途失败不产生成功标记，已就绪音轨保留并可重试');
    pass++;

    const sandbox = fixture('migration');
    const legacy = path.join(sandbox, path.dirname(indexRel), 'official');
    seed(legacy, tracks, 'legacy');
    const sandboxInstaller = path.join(sandbox, installerRel);
    const migration = install('migrated', { installer: sandboxInstaller, badSha: true });
    await succeeded(migration);
    assert.equal(fs.existsSync(migration.ready), false);
    assert.equal(read(migration.target, ja), 'legacy');
    const newFiles = { zh: 'zh/qa-extra.ogg', ja: 'ja/qa-extra.ogg', en: 'en/qa-extra.ogg' };
    const upgradedIndex = { ...index, lines: [...index.lines, { f: newFiles }] };
    const upgradedManifest = voiceManifest(upgradedIndex);
    fs.writeFileSync(path.join(sandbox, indexRel), 'var index = ' + JSON.stringify(upgradedIndex));
    const upgrade = install('upgrade', { store: 'migrated', installer: sandboxInstaller, tracks: upgradedManifest.paths });
    await succeeded(upgrade);
    assert.equal(read(upgrade.target, ja), 'legacy');
    for (const track of Object.values(newFiles)) assert.equal(read(upgrade.target, track), 'upgrade');
    assert.equal(JSON.parse(fs.readFileSync(upgrade.marker)).manifestSha256, upgradedManifest.sha256);
    assert.deepEqual(fs.readdirSync(temp), []);
    console.log('PASS 包内旧库迁移到实际目标，索引新增三语音轨后能从完整旧库升级');
    pass++;

    const { target: readyTarget, marker: readyMarker } = pathsFor('ready-host');
    let scans = 0, fallbackScans = 0, lockBusy = false;
    seed(readyTarget, tracks, 'ready');
    const host = fs.readFileSync(path.join(repo, 'lib', 'index.js'), 'utf8');
    const hostEnsure = host.slice(host.indexOf('function refreshVoicePackMarker()'), host.indexOf('/**\n * 同装上游'));
    const repairStart = host.indexOf('\t\tif (rest === "voice/repair")');
    const hostRepair = host.slice(repairStart, host.indexOf('\t\tif (rest === "voice-prefs"', repairStart));
    const { version } = JSON.parse(fs.readFileSync(path.join(repo, 'package.json'), 'utf8'));
    const { boot, repair } = new Function('join', 'dirname', 'VOICE_OFFICIAL_DIR', 'VOICE_EXTERNAL_DIR',
      'PACKAGE_VERSION', 'withPathLock', 'loadVoiceIndex', 'inspectVoicePack', 'writeVoicePackMarker',
      'officialVoiceStatus', 'assetsHealth', 'spawn',
      hostEnsure + '\nreturn { boot: ensureVoicePack, repair: async (rest, method) => {\n' + hostRepair + '\n} };',
    )(
      path.join, path.dirname, readyTarget, path.dirname(readyTarget), version,
      (...args) => lockBusy ? Promise.resolve(null) : withPathLock(...args), () => ({ manifest }),
      (...args) => { scans++; return inspectVoicePack(...args); }, writeVoicePackMarker,
      () => { fallbackScans++; return inspectVoicePack(readyTarget, manifest); }, voice => ({ voice }),
      () => assert.fail('already-ready host must not start the installer'),
    );
    const staleMarker = JSON.stringify({ version: '1.2.9', files: tracks.length, dir: readyTarget });
    fs.writeFileSync(readyMarker, staleMarker);
    await boot();
    assert.deepEqual([scans, fallbackScans], [1, 0], 'ready startup checks every track once, under lock');
    lockBusy = true;
    await boot();
    assert.deepEqual([scans, fallbackScans], [1, 1], 'a busy lock still checks readiness without writing');
    lockBusy = false;
    pass++;
    const marker = JSON.parse(fs.readFileSync(readyMarker, 'utf8'));
    assert.equal(marker.version, version);
    assert.equal(marker.dir, readyTarget);
    assert.equal(marker.manifestSha256, manifest.sha256);
    assert.equal(marker.files, tracks.length);
    assert.equal(marker.bytes, Buffer.byteLength('ready') * tracks.length);
    const refreshed = JSON.stringify({ ...marker, at: '2000-01-01T00:00:00.000Z' });
    fs.writeFileSync(readyMarker, refreshed);
    assert.equal((await repair('voice/repair', 'POST')).obj.repaired, false);
    assert.equal(fs.readFileSync(readyMarker, 'utf8'), refreshed);
    fs.writeFileSync(readyMarker, staleMarker);
    assert.equal((await repair('voice/repair', 'POST')).obj.voice.ready, true);
    assert.equal(JSON.parse(fs.readFileSync(readyMarker, 'utf8')).version, version);
    console.log('PASS 已齐全的旧语音库在宿主启用及手动修复时刷新 marker，重复修复不重写');
    pass++;

    const preflight = path.join(repo, 'scripts', 'check-voice-asset.mjs');
    const checkArchive = (name, expectedSha, expectedBytes) => {
      const input = path.join(root, name + '.archive');
      const data = fs.readFileSync(input);
      return launch(preflight, ['--file', input, '--index', path.join(sandbox, indexRel)], {
        DSH_VOICE_CHECK_SHA256: expectedSha ?? hash(data),
        DSH_VOICE_CHECK_BYTES: String(expectedBytes ?? data.length),
        DSH_TEST_READY: path.join(root, 'preflight.ready'),
        DSH_TEST_GATE: '', DSH_TEST_TAR_FAIL: '',
      });
    };
    await failed(checkArchive('upgrade', '0'.repeat(64)), /sha256 不符/);
    await failed(checkArchive('upgrade', undefined, 1), /归档大小不符/);
    assert.equal(fs.existsSync(path.join(root, 'preflight.ready')), false);
    const wrongIndex = await failed(checkArchive('migrated'), /语音归档缺少 3 条音轨.*qa-extra\.ogg/);
    assert.match(wrongIndex, /sha256 一致/);
    const goodArchive = await checkArchive('upgrade').closed;
    assert.equal(goodArchive.code, 0, goodArchive.output);
    assert.match(goodArchive.output, new RegExp(`全部 ${upgradedManifest.paths.length} 条三语音轨`));
    assert.deepEqual(fs.readdirSync(temp), []);
    console.log('PASS 离线预检对照索引，校验正确但缺件的旧归档仍会被拒绝');
    pass++;

    const retryPack = httpPack('takeover');
    const owner = install('failed-owner', { ...retryPack, gate: failureGate, fail: true });
    await extractionStarted(owner);
    const follower = install('takeover', { ...retryPack, store: 'failed-owner' });
    fs.writeFileSync(failureGate, '');
    await failed(owner, /fixture extraction failed/);
    await succeeded(follower);
    assert.equal(retryPack.hits(), 2);
    assert.equal(read(follower.target, zh), 'takeover');
    assert.equal(JSON.parse(fs.readFileSync(follower.marker)).files, tracks.length);
    console.log('PASS 首个安装失败后等待者接手，补齐文件并写入成功标记');
    pass++;

    const killedData = archiveData('after-kill');
    let killHits = 0;
    let receiving;
    const startedDownload = new Promise(resolve => { receiving = resolve; });
    handlers.set('/after-kill', (res) => {
      killHits++;
      if (killHits > 1) {
        res.end(killedData);
        return;
      }
      res.writeHead(200, { 'content-length': Buffer.byteLength(killedData) });
      res.write(killedData.slice(0, 16));
      receiving();
    });
    const killSource = { url: origin + '/after-kill', sha: hash(killedData) };
    const killedOwner = install('killed-owner', killSource);
    await Promise.race([
      startedDownload,
      killedOwner.closed.then(({ output }) => { throw new Error('installer exited before partial download: ' + output); }),
    ]);
    const afterKill = install('after-kill', { ...killSource, store: 'killed-owner' });
    await delay(400);
    assert.equal(killHits, 1);
    assert.equal(fs.existsSync(killedOwner.marker), false);
    assert.deepEqual(fs.readdirSync(temp), []);
    assert.equal(killedOwner.child.kill('SIGKILL'), true);
    assert.equal((await killedOwner.closed).signal, 'SIGKILL');
    await succeeded(afterKill);
    assert.equal(killHits, 2);
    assert.equal(read(afterKill.target, ja), 'after-kill');
    assert.equal(JSON.parse(fs.readFileSync(afterKill.marker)).files, tracks.length);
    assert.deepEqual(fs.readdirSync(temp), []);
    console.log('PASS 下载半途强杀可释放锁，等待者接手完成且无遗留暂存目录');
    pass++;

    const interrupted = install('interrupted-extraction', { gate: killedExtractionGate, fail: true });
    await extractionStarted(interrupted);
    assert.equal(fs.readdirSync(temp).length, 1);
    const exit = once(interrupted.child, 'exit');
    assert.equal(interrupted.child.kill('SIGKILL'), true);
    assert.equal((await exit)[1], 'SIGKILL');
    // The fake tar inherited the installer's streams. Release it before awaiting close.
    fs.writeFileSync(killedExtractionGate, '');
    await interrupted.closed;
    assert.equal(fs.existsSync(interrupted.marker), false);
    assert.equal(fs.readdirSync(temp).length, 1);
    const resumed = install('resume-extraction', { store: 'interrupted-extraction' });
    await succeeded(resumed);
    assert.deepEqual(fs.readdirSync(temp), []);
    assert.equal(read(resumed.target, ja), 'resume-extraction');
    assert.equal(JSON.parse(fs.readFileSync(resumed.marker)).files, tracks.length);
    console.log('PASS 解包阶段强杀后，下次安装清理同一语音库的暂存目录并顺利完成');
    pass++;

    const releaseTracks = voiceManifest(release).paths;
    const mirrorData = archiveData('mirror', releaseTracks);
    handlers.set('/mirror-error/primary', res => res.end('bad sha'));
    handlers.set('/mirror-error/fast', res => res.writeHead(403, 'Forbidden').end());
    handlers.set('/mirror-error/proxy', res => res.writeHead(404, 'Not Found').end());
    const badMirrors = install('mirrors-fail', { mirrors: origin + '/mirror-error', sha: hash(mirrorData) });
    const errorLog = await failed(badMirrors, /安装失败：主源：sha256 不匹配/);
    const finalLine = errorLog.trim().split(/\r?\n/).at(-1);
    assert.match(finalLine, /安装失败：主源：sha256 不匹配.+ghfast：HTTP 403.+gh-proxy：HTTP 404/);
    assert.ok(finalLine.length < 500);
    assert.equal(fs.existsSync(badMirrors.marker), false);
    const customUrl = 'https://fixture.invalid/private-track/voice.tar.gz?sign=local-only';
    const downloads = [];
    for (const name of ['primary', 'fast', 'proxy', 'custom']) {
      handlers.set('/mirror-works/' + name, res => {
        downloads.push(name);
        if (name === 'custom') return res.writeHead(503).end();
        res.end(name === 'primary' ? 'bad sha' : mirrorData);
      });
    }
    const fallback = install('mirrors-work', { installer: path.join(repo, installerRel), mirrors: origin + '/mirror-works', sha: hash(mirrorData) });
    await succeeded(fallback);
    assert.deepEqual(downloads, ['primary', 'fast']);
    for (const track of releaseTracks) assert.equal(read(fallback.target, track), 'mirror', track);
    downloads.length = 0;
    const customJob = install('custom', { url: customUrl, mirrors: origin + '/mirror-works' });
    assert.doesNotMatch(await failed(customJob, /HTTP 503/), /private-track|local-only/);
    assert.deepEqual(downloads, ['custom']);
    console.log('PASS 默认下载可回退镜像并保留 SHA 根因，自备源失败不换源');
    pass++;

    async function preflightViaMirrors(args, sources, { url = '', sha = hash(mirrorData) } = {}) {
      const probes = [];
      for (const [source, [head, get]] of Object.entries(sources)) {
        handlers.set('/preflight-mirror/' + source, (res, req) => {
          probes.push(`${req.method} ${source}`);
          const status = req.method === 'HEAD' ? head : get;
          if (status === 'truncated') {
            res.writeHead(200, { 'content-length': Buffer.byteLength(mirrorData), connection: 'close' }).end(mirrorData.slice(0, 10));
          } else if (status === 200) {
            res.writeHead(status, { 'content-length': Buffer.byteLength(mirrorData) }).end(mirrorData);
          } else {
            res.writeHead(status).end();
          }
        });
      }
      const result = await launch(preflight, args, {
        DSH_VOICE_CHECK_URL: url,
        DSH_VOICE_CHECK_SHA256: sha,
        DSH_VOICE_CHECK_BYTES: String(Buffer.byteLength(mirrorData)),
        DSH_VOICE_CHECK_STRICT: '',
        DSH_TEST_MIRROR_ORIGIN: origin + '/preflight-mirror',
        DSH_TEST_READY: path.join(root, 'preflight-mirror.ready'),
        DSH_TEST_GATE: '', DSH_TEST_TAR_FAIL: '',
      }).closed;
      return { ...result, probes };
    }

    for (const [sources, expectedProbes] of [
      [{ primary: [503, 503], proxy: [404, 404], fast: [200, 200] },
        ['HEAD primary', 'HEAD proxy', 'HEAD fast', 'GET fast']],
      [{ primary: [200, 503], proxy: [200, 'truncated'], fast: [200, 200] },
        ['HEAD primary', 'GET primary', 'HEAD proxy', 'GET proxy', 'HEAD fast', 'GET fast']],
    ]) {
      const result = await preflightViaMirrors(['--sha', '--strict'], sources);
      assert.equal(result.code, 0, result.output);
      assert.deepEqual(result.probes, expectedProbes);
      assert.match(result.output, /镜像可取：https:\/\/ghfast\.top\//);
      assert.match(result.output, /sha256 一致/);
      assert.match(result.output, new RegExp(`全部 ${releaseTracks.length} 条三语音轨`));
    }
    assert.deepEqual(fs.readdirSync(temp), []);
    console.log('PASS 预检在 HEAD、GET HTTP 或传输失败后接着试镜像，并校验最终归档');
    pass++;

    const mirrorsUp = { proxy: [200, 200], fast: [200, 200] };
    const unavailable = { primary: [200, 503], proxy: [404, 404], fast: [200, 502] };
    const allProbes = ['HEAD primary', 'GET primary', 'HEAD proxy', 'HEAD fast', 'GET fast'];
    // 自备源即使失败也不能把地址发给镜像；默认源则按原顺序回退。
    for (const [args, sources, code, probes] of [
      [[], { ...mirrorsUp, primary: [503] }, 0, ['HEAD primary', 'HEAD proxy']],
      [[], { ...mirrorsUp, custom: [503] }, 3, ['HEAD custom']],
      [['--sha', '--strict'], { ...mirrorsUp, custom: [200, 503] }, 1, ['HEAD custom', 'GET custom']],
      [[], unavailable, 0, ['HEAD primary']],
      [['--sha'], unavailable, 3, allProbes],
      [['--sha', '--strict'], unavailable, 1, allProbes],
    ]) {
      const result = await preflightViaMirrors(args, sources, { url: sources.custom ? customUrl : '' });
      assert.deepEqual(result.probes, probes);
      assert.equal(result.code, code, result.output);
      assert.doesNotMatch(result.output, /private-track|local-only/);
    }
    const invalidSha = await preflightViaMirrors(['--sha'], {
      ...unavailable, primary: [200, 200],
    }, { sha: '0'.repeat(64) });
    assert.equal(invalidSha.code, 1, invalidSha.output);
    assert.match(invalidSha.output, /sha256 不符/);
    assert.deepEqual(invalidSha.probes, ['HEAD primary', 'GET primary']);
    console.log('PASS 预检保留 HEAD 快速路径、退出码和 SHA 硬失败，自备源失败不换源');
    pass++;
  } finally {
    readyWait.abort();
    fs.writeFileSync(gate, '');
    fs.writeFileSync(failureGate, '');
    fs.writeFileSync(killedExtractionGate, '');
    server.closeAllConnections();
    server.close();
    for (const child of children) {
      if (child.exitCode !== null || child.signalCode !== null) continue;
      const closed = once(child, 'close');
      const settled = await Promise.race([closed.then(() => true), delay(1000, false, { ref: false })]);
      if (!settled) {
        child.kill();
        await closed;
      }
    }
    assert.equal(path.dirname(fs.realpathSync(root)), fs.realpathSync(tempBase));
    fs.rmSync(root, { recursive: true, force: true });
    deadline.disarm();
  }

  require('./_done.cjs')(pass, 0);
}

if (process.argv[2] === '--expand') {
  expand().catch((error) => { console.error(error); process.exitCode = 1; });
} else {
  run().catch((error) => {
    console.error(error);
    require('./_done.cjs')(0, 1);
    process.exitCode = 1;
  });
}
