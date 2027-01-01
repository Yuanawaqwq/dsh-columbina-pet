// 行为测试使用真实的临时配置目录和路径锁。所有事件为本地合成，不调用模型。
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { createUsageLedger } = require('../lib/host/usage-ledger.js');
const { createUsageHistory } = require('../lib/host/usage-history.js');
const { digest, normalizeTokens, sessionRow, usageRow, summarizeUsage } = require('../lib/host/usage.js');
const deadline = require('./_deadline.cjs');

let pass = 0;
const selection = { provider: 'fixture', model: 'small' };
const usage = { inputTokens: 11, outputTokens: 5, cacheReadTokens: 7, cacheWriteTokens: 3, reasoningTokens: 4 };
const event = seq => ({
  seq, time: Date.now(), type: 'assistant/message',
  data: { usage, message: { source: { ...selection, kind: 'model', replayState: 'private-secret' }, content: 'private-message' } },
});

async function run(root) {
  const normalized = { input: 11, output: 5, read: 7, write: 3, total: 26 };
  assert.deepEqual(normalizeTokens(usage), normalized);
  // 相同的 21 可能是普通输入，也可能已含缓存。只有总量能证明后一种格式。
  const split = { ...usage, inputTokens: 21 };
  assert.deepEqual(normalizeTokens(split), { ...normalized, input: 21, total: 36 });
  assert.deepEqual(normalizeTokens({ ...split, totalTokens: 26 }), normalized);
  // DSH 的 Responses 适配器已经扣掉缓存，但可能用 0 占位缺失的总量。
  const zeroTotal = { ...usage, totalTokens: 0 };
  assert.deepEqual(normalizeTokens(zeroTotal), normalized);
  assert.deepEqual(normalizeTokens({ inputTokens: 0, outputTokens: 0, totalTokens: 0 }), {
    input: 0, read: 0, write: 0, output: 0, total: 0,
  });
  assert.deepEqual(normalizeTokens({ ...usage, totalTokens: 99 }), { total: 99 });
  assert.deepEqual(normalizeTokens({ outputTokens: 4 }), { total: null });
  assert.equal(normalizeTokens({ inputTokens: 0, outputTokens: 0 }).total, 0);
  assert.equal(normalizeTokens({ inputTokens: -1, outputTokens: 5 }).total, null);
  pass++;

  const attempt = { ...event(2), type: 'assistant/attempt', data: { stream: [
    { chunk: { type: 'usage', usage: { totalTokens: 3 } } }, { chunk: { type: 'usage', usage } },
    { chunk: { type: 'finish', reason: { kind: 'aborted' } } },
  ] } };
  assert.equal(sessionRow('abc', attempt).total, 26);
  assert.equal(sessionRow('abc', attempt).key, '');
  assert.equal(sessionRow('abc', attempt, selection).model, selection.model);
  assert.equal(sessionRow('abc', event(3), { model: 'wrong' }).model, selection.model);
  assert.equal(sessionRow('abc', attempt).status, 'aborted');
  assert.equal(sessionRow('abc', { ...attempt, data: {} }).total, null);
  assert.equal(sessionRow('abc', { ...event(1), type: 'user/message' }), null);
  assert.equal(sessionRow('dsh-columbina-pet', event(1)), null);
  pass++;

  const now = new Date(2026, 0, 2, 10);
  const rows = [-7, -6, -2, -1, 0].map(delta =>
    usageRow('chat', selection, usage, 'ok', new Date(2026, 0, 2 + delta, 0, 0).getTime()));
  const summary = qs => summarizeUsage({ rows, rates: {} }, new URLSearchParams(qs), now);
  assert.equal(summary('').total.calls, 1);
  assert.equal(summary('range=week').total.calls, 4);
  assert.deepEqual(summary('range=month').days.map(d => d.date), ['2026-01-01', '2026-01-02']);
  assert.equal(summary('range=month').total.calls, 2);
  assert.equal(summary('day=2025-12-31').total.total, 26);
  pass++;

  // 今天的总数只取今天，参照图还要保留本地六天前的零点。旧模型也要能调价。
  const startDay = +new Date(2025, 11, 27);
  const historic = usageRow('chat', { ...selection, model: 'historic' }, usage, 'ok', startDay - 1);
  const later = usageRow('chat', selection, usage, 'failed', +new Date(2026, 0, 2, 23));
  const edge = usageRow('chat', selection, usage, 'ok', startDay);
  const boundary = qs => summarizeUsage({ rows: [later, historic, edge], rates: { [historic.key]: { input: 7 } } },
    new URLSearchParams(qs), now);
  const today = boundary('');
  assert.deepEqual(today.days.map(d => d.calls), [1, 0, 0, 0, 0, 0, 1]);
  assert.equal(today.rows[0].status, 'failed');
  assert.equal(today.total.calls, 1);
  const oldModel = today.models.find(m => m.key === historic.key);
  assert.deepEqual([oldModel.manual, oldModel.rates.input, oldModel.calls], [true, 7, 0]);
  assert.deepEqual(boundary('range=week&hour=0').rows.map(r => r.at), [startDay]);
  assert.equal(boundary('day=2025-12-26').rows[0].at, startDay - 1);
  assert.equal(boundary('range=all').total.calls, 3);
  assert.deepEqual(boundary('range=unknown'), today);
  pass++;

  const week = summary('range=week').rhythm;
  assert.deepEqual([week.days.length, week.streak, week.best, week.average, week.hours[0].calls], [4, 3, 3, 26, 4]);
  assert.equal(summary('range=week&hour=0').total.calls, 4);
  assert.equal(summary('range=week&hour=1').total.calls, 0);
  pass++;

  // 同轮工具调用跨时段、跨模型。重试不丢，同号异会话不能合并，缺轮号不猜。
  const flash = { provider: 'deepseek-account', model: 'deepseek-flash' };
  function call(seq, time, id = 'private-alpha', turn = 1, model = flash) {
    const e = event(seq);
    e.data.turn = turn;
    e.data.message.source = model;
    e.time = Date.parse(time + '+08:00');
    return sessionRow(id, e);
  }
  const start = '2026-12-11T08:59', peak = '2026-12-11T09:00';
  const groupRows = [call(1, start), call(2, start, 'private-beta'), call(3, peak),
    call(4, peak, 'private-alpha', 1, selection), call(5, peak, 'private-beta', null)];
  const byTurn = (params = '', rates = {}) => summarizeUsage({ rows: groupRows, rates },
    new URLSearchParams('range=all&group=turn' + params), new Date(2026, 11, 14));
  const grouped = byTurn();
  assert.deepEqual([grouped.total.sessions, grouped.total.turns, grouped.total.ungrouped], [2, 2, 1]);
  assert.equal(grouped.rows.length, 3);
  const combined = grouped.rows[1];
  assert.deepEqual([combined.calls, combined.total, combined.priced, combined.read], [3, 78, 2, 21]);
  assert.deepEqual(combined.requests.map(r => r.model), ['deepseek-flash', 'deepseek-flash', 'small']);
  assert.doesNotMatch(JSON.stringify(grouped), /private-|sessionKey|"id":/);
  assert.equal(byTurn('&model=' + groupRows[0].key).rows[1].calls, 2);
  assert.equal(grouped.total.total, 130);
  assert(Math.abs(combined.cost - 93.6 / 1e6) < 1e-12);
  pass++;

  const quote = (at, model = flash) => summarizeUsage({ rows: [call(1, at, 'id', 1, model)], rates: {} },
    new URLSearchParams('range=all'), new Date(2026, 11, 15)).rows[0].cost;
  assert.equal(quote('2026-12-13T09:00'), quote(start)); // 周日
  assert.equal(quote('2026-10-01T09:00'), quote(start)); // 假日
  assert.equal(quote('2026-09-10T11:59'), 79 / 1e6);
  assert.equal(quote('2026-09-10T12:00'), quote(start));
  assert.equal(quote(peak, { ...flash, model: 'deepseek-v4-pro' }), 237 / 1e6);
  assert.equal(quote(peak, { ...flash, provider: 'gateway' }), null);
  assert.equal(byTurn('', { [groupRows[0].key]: { input: 1 } }).total.priced, 0);
  assert.equal(byTurn('', { [groupRows[0].key]: { input: 0, write: 0, output: 0, read: 0 } }).total.priced, 4);
  pass++;

  const open = (profile = 'web') => createUsageLedger(root, profile);
  const api = (book, payload, query = '', headers) => book.route(new URL('http://localhost/usage?' + query),
    payload ? 'POST' : 'GET', JSON.stringify(payload), headers);
  const a = open(), b = open();
  const get = async (query, book = a) => (await api(book, null, query)).obj;
  const post = async payload => {
    const result = await api(a, payload);
    assert.equal(result.status, 200);
    return result.obj;
  };
  const enable = enabled => post({ type: 'recording', enabled });
  const session = (book, e) => book.session('private-session-id', e);
  await session(a, event(0));
  assert.equal((await get()).enabled, false);
  assert.equal((await get()).total.calls, 0);
  assert.equal((await api(a, null, '', { 'sec-fetch-site': 'cross-site' })).status, 403);
  assert.equal((await api(a, { type: 'clear' }, '', { origin: 'null' })).status, 403);
  assert.equal((await api(a, { type: 'clear' }, '', {})).status, 415);
  assert.equal((await api(a, { type: 'clear' })).status, 400);
  pass++;

  await enable(true);
  const e = event(10);
  const legacy = event(11), responses = event(12);
  legacy.data.usage = { ...split, totalTokens: 26 };
  responses.data.usage = zeroTotal;
  for (const call of [e, legacy, responses]) call.data.turn = 1;
  await Promise.all([session(a, e), session(b, e), session(a, legacy), session(b, responses)]);
  await session(open(), e);
  const first = await get('', open());
  assert.equal(first.total.calls, 3);
  assert.equal(first.total.total, 78);
  assert.equal(first.total.cacheHitRate, 7 / 21);
  assert.equal((await get('', open('other'))).total.calls, 0);
  const raw = fs.readdirSync(join(root, 'usage')).map(f => fs.readFileSync(join(root, 'usage', f), 'utf8')).join('');
  assert.doesNotMatch(raw, /private-|replayState|content|reasoningTokens/);
  assert(!('id' in first.rows[0]));
  pass++;

  // 持锁读回的行可以复用。另一进程改写、丢失尾行或切换记录开关时，以磁盘为准。
  const reader = open('shared'), writer = open('shared');
  const ledgerPath = join(root, 'usage', digest('shared') + '.jsonl');
  await api(writer, { type: 'recording', enabled: true });
  await session(writer, event(1));
  const view = () => get('range=all', reader);
  assert.equal((await view()).total.calls, 1);
  await session(writer, event(2));
  assert.equal((await view()).total.calls, 2);
  const contents = fs.readFileSync(ledgerPath, 'utf8');
  const changed = contents.replaceAll('"model":"small"', '"model":"other"');
  assert.notEqual(changed, contents);
  const before = fs.statSync(ledgerPath);
  fs.writeFileSync(ledgerPath, changed);
  fs.utimesSync(ledgerPath, before.atime, before.mtime);
  assert.deepEqual((await view()).rows.map(r => r.model), ['other', 'other']);
  await api(writer, { type: 'recording', enabled: false });
  await session(reader, event(3));
  assert.equal((await view()).total.calls, 2);
  await api(writer, { type: 'clear', confirm: true });
  assert.equal((await view()).total.calls, 0);
  pass++;

  fs.writeFileSync(ledgerPath, contents);
  assert.equal((await view()).total.calls, 2);
  for (const bad of [contents + '{', contents + '{bad}\n', contents + '\n' + contents.split('\n')[1] + '\n']) {
    fs.writeFileSync(ledgerPath, bad);
    assert.equal((await api(reader)).status, 503);
    await session(reader, event(4));
    assert.equal(fs.readFileSync(ledgerPath, 'utf8'), bad);
  }
  fs.unlinkSync(ledgerPath);
  assert.equal((await view()).total.calls, 0);
  reader.dispose();
  writer.dispose();
  pass++;

  // 外部编辑器可能在账本头或最后一行记录后多留空行。查询和去重不能改盘，
  // 下一笔有效追加不得把空白夹在两条记录之间。已有的中间空行仍按损坏拒绝。
  for (const [profile, padding] of [
    ['trailing-lf', '\n'], ['trailing-mixed', '\r\n \t\r\n\n'], ['header-only', '\n'], ['append-first', '\n'],
  ]) {
    const book = open(profile), path = join(root, 'usage', digest(profile) + '.jsonl');
    await api(book, { type: 'recording', enabled: true });
    const seeded = profile !== 'header-only', seed = event(51);
    if (seeded) await session(book, seed);
    const before = fs.readFileSync(path, 'utf8');
    await get('range=all', book); // 先预热缓存，再模拟外部改动
    fs.appendFileSync(path, padding);
    if (profile !== 'append-first') {
      assert.equal((await api(book)).status, 200);
      if (seeded) await session(book, seed);
    }
    assert.equal(fs.readFileSync(path, 'utf8'), before + padding);
    await session(book, event(52));
    const after = await api(book, null, 'range=all');
    assert.equal(after.status, 200, profile);
    assert.equal(after.obj.total.calls, seeded ? 2 : 1);
    assert.equal(after.obj.missed, 0);
    assert.doesNotMatch(fs.readFileSync(path, 'utf8'), /\n[ \t\r]*\n/);
    await session(book, event(53));
    const reopened = open(profile);
    assert.equal((await get('range=all', reopened)).total.calls, seeded ? 3 : 2);
    reopened.dispose();
    book.dispose();
    pass++;
  }

  const key = first.models[0].key;
  const price = rates => post({ type: 'rates', key, rates });
  assert.equal((await price({ input: 10, output: 1 })).total.priced, 0);
  assert.equal((await price({ input: 0, output: 0, read: 0, write: 0 })).total.priced, 3);
  const priced = await price({ input: 10, output: 1, read: 2, write: 3 });
  assert(Math.abs(priced.total.cost - 3 * 138 / 1e6) < 1e-12);
  assert.equal(priced.rows[0].cost, 138 / 1e6);
  const turnPage = await get('group=turn');
  assert.equal(turnPage.rows.length, 1);
  assert.deepEqual(turnPage.total, priced.total);
  assert.equal(turnPage.rows[0].cost, priced.total.cost);
  assert.deepEqual(turnPage.rows[0].requests.map(r => r.total), [26, 26, 26]);
  assert.equal((await api(a, { type: 'rates', key, rates: { input: -1 } })).status, 400);
  assert.equal((await api(a, { type: 'rates', key: 'other', rates: {} })).status, 400);
  pass++;

  await b.pet('whisper', selection, undefined, 'failed');
  await b.pet('chat', { provider: 'other', model: 'small' }, { totalTokens: 9 }, 'ok');
  const report = await get();
  assert.equal(report.total.calls, 5);
  assert.equal(report.total.cacheHitRate, 7 / 21);
  assert.equal((await get('source=chat')).total.cacheHitRate, null);
  assert.equal(report.total.reported, 4);
  assert.equal(report.sources.whisper.reported, 0);
  assert.equal(report.total.total, 87);
  assert.equal(report.total.priced, 3);
  assert.equal(report.total.cost, report.sources.session.cost);
  assert.equal(report.total.total, report.models.reduce((n, m) => n + m.total, 0));
  const filtered = await get('source=session&model=' + key);
  assert.deepEqual(filtered.total, priced.total);
  assert.equal((await get('day=' + report.today)).total.total, report.days.at(-1).total);
  pass++;

  for (let n = 0; n < 12; n++) await session(a, event(n + 20));
  const page = await get('page=99');
  assert.equal(page.page, 2);
  assert.equal(page.rows.length, 2);
  assert.equal(page.total.calls, 17);
  assert.equal((await get()).rows.length, 15);
  await enable(false);
  await session(b, event(33));
  assert.equal((await get()).total.calls, 17);
  await enable(true);
  await session(a, { ...event(35), time: 1 });
  assert.equal((await get()).total.calls, 17);
  pass++;

  const cleared = await post({ type: 'clear', confirm: true });
  assert.equal(cleared.total.calls, 0);
  assert.equal(cleared.enabled, true);
  await session(b, event(40));
  assert.equal((await get()).total.priced, 1);
  const file = join(root, 'usage', digest('web') + '.jsonl');
  const [header, firstRow] = fs.readFileSync(file, 'utf8').split('\n');
  const many = Array.from({length: 5000}, (_, i) => ({ ...JSON.parse(firstRow), id: 'test-' + i }));
  fs.writeFileSync(file, header + '\n' + many.map(r => JSON.stringify(r)).join('\n') + '\n');
  await session(a, event(42));
  const after = await get('', b);
  assert(after.trimmed && after.total.calls <= after.limit && after.total.calls > 4500);
  assert(!fs.readFileSync(file, 'utf8').includes('"id":"test-0"'));
  await session(b, event(42));
  assert.equal((await get()).total.calls, after.total.calls);
  pass++;

  // 同毫秒内先遇到一条只存在于历史的请求，再遇到和旧账本重叠的请求。
  // 不能提前输出尚未补全的旧行，也不能修改下次查询会复用的旧行。
  const twin = event(8), sibling = { ...event(7), time: twin.time };
  const colliding = createUsageHistory(() => ({
    async listSessions() { return [{ header: { id: 'same-time' } }]; },
    async inspectSession(id, visit) {
      visit({ inheritedEventCount: 0, snapshotEvents: () => [sibling, twin] });
    }
  }));
  colliding.start();
  while (colliding.progress.running) await new Promise(resolve => setImmediate(resolve));
  const complete = sessionRow('same-time', twin);
  const sparse = { ...complete };
  delete sparse.sessionKey;
  Object.freeze(sparse);
  const merged = colliding.merge([sparse]);
  assert.deepEqual(merged.map(row => row.id), [complete.id, sessionRow('same-time', sibling).id]);
  assert.ok(complete.sessionKey);
  assert.equal(merged[0].sessionKey, complete.sessionKey);
  assert.equal(sparse.sessionKey, undefined);
  colliding.clear();
  assert.deepEqual(colliding.merge([sparse]), [sparse]);
  pass++;

  // 同一会话可同时见于过往日志、分支前缀和实时事件。历史维护在内存，不能挤掉账本。
  const recent = event(6), past = { ...event(0), time: Date.now() - 45 * 86400000 };
  const sessions = {
    async listSessions() { return ['original', 'fork', 'broken'].map(id => ({ header: { id } })); },
    async inspectSession(id, read) {
      if (id === 'broken') throw Error('private-failure');
      const events = id === 'original' ? [past] : [past, recent];
      return read({ inheritedEventCount: events.length - 1, snapshotEvents: i => events.slice(i) });
    },
  };
  const book = createUsageLedger(root, 'history', { sessions: () => sessions,
    balance: async () => ({ ok: true, data: { wallets: [{ currency: 'CNY', total: '0.00', account: 'private-id' }] } }),
  });
  const all = () => get('range=all', book);
  const scan = async () => {
    await api(book, { type: 'history' });
    while ((await get('progress=1', book)).history?.running) await new Promise(resolve => setImmediate(resolve));
    return all();
  };
  assert.equal((await all()).total.calls, 0);
  const history = await scan();
  assert(!history.enabled && !history.since);
  assert.equal(history.total.total, 52);
  assert.equal(history.total.cacheHitRate, 7 / 21);
  assert.equal(history.history.failed, 1);
  assert.equal(history.days.length, 7);
  assert.equal((await get('', book)).total.total, 26);
  assert.doesNotMatch(JSON.stringify(history), /private-|content|replayState/);
  assert.equal((await api(book, { type: 'rates', key, rates: { input: 0, output: 0, read: 0, write: 0 } })).status, 200);
  await api(book, { type: 'recording', enabled: true });
  recent.time = Date.now();
  await book.session('fork', recent);
  assert.equal((await scan()).total.priced, 2);
  assert.deepEqual((await all()).rows.map(row => row.at), [recent.time, past.time]);
  const originalList = sessions.listSessions;
  sessions.listSessions = async () => { throw Error('private-failure'); };
  const offline = await scan();
  assert(offline.history.unavailable && offline.total.calls === 2);
  sessions.listSessions = originalList;
  assert.equal((await get('range=all', open('history'))).total.calls, 1);
  await api(book, { type: 'history', enabled: false });
  assert.equal((await all()).total.calls, 1);
  pass++;

  // 真实失败事件没有 message.source。第一个请求继承分支前缀，重试后换模型。
  const failed = seq => ({ ...attempt, seq, time: Date.now(), data: { turn: 7, stream: [
    { type: 'chunk', chunk: { type: 'usage', usage: seq === 2 ? zeroTotal : usage } },
  ] } });
  const route = { ...selection, model: 'large', extras: 'private-config' };
  // 两代 sessionQuery 读同一对父子会话。子会话重复父事件 A，再用另一模型新增 B。
  const parent = event(0), child = event(1);
  child.data.message.source.model = 'large';
  child.data.usage = { ...usage, cacheReadTokens: 2 };
  for (const method of ['inspectSession', 'observeSession']) {
    const disposed = [];
    const service = {
      listSessions: () => ['parent', 'child'].map(id => ({ header: { id } })),
      [method](id, read) {
        const events = id === 'parent' ? [parent] : [parent, child];
        const inheritedEventCount = events.length - 1;
        if (method === 'inspectSession') return read({ inheritedEventCount, snapshotEvents: () => events });
        return { inheritedEventCount, events, [Symbol.dispose]() { disposed.push(id); } };
      },
    };
    const ledger = createUsageLedger(root, method, { sessions: () => service });
    for (let round = 1; round <= 2; round++) {
      await api(ledger, { type: 'history' });
      while ((await get('progress=1', ledger)).history.running) await new Promise(resolve => setImmediate(resolve));
      const { total, models, history } = await get('range=all', ledger);
      assert.deepEqual([history.done, history.failed, total.calls, total.total], [2, 0, 2, 47]);
      assert.deepEqual(models.map(m => [m.model, m.calls, m.read, m.total]),
        [['small', 1, 7, 26], ['large', 1, 2, 21]]);
      assert.equal(total.cacheHitRate, 9 / 37);
      if (method === 'observeSession') assert.deepEqual(disposed.splice(0), ['parent', 'child']);
    }
    pass++;
  }
  const released = [];
  const tracked = createUsageLedger(root, 'attempts', { sessions: () => ({
    listSessions: () => ['fork', 'bad'].map(id => ({ header: { id } })),
    observeSession(id, { signal, projectionMode }) {
      assert(signal instanceof AbortSignal && projectionMode === 'none');
      return {
        inheritedEventCount: 2,
        get events() {
          if (id === 'bad') throw Error('broken snapshot');
          return [
            { seq: 0, type: 'request/header', data: { header: { config: selection } } }, failed(1),
            failed(2), { seq: 3, type: 'request/context', data: route }, failed(4), failed(5),
          ];
        },
        [Symbol.dispose]() { released.push(id); },
      };
    },
  }) });
  await api(tracked, { type: 'recording', enabled: true });
  await tracked.session('fork', failed(2)); // 还原缺少模型、会话键与轮号的旧版记录
  const oldPath = join(root, 'usage', digest('attempts') + '.jsonl');
  const [oldHeader, oldLine] = fs.readFileSync(oldPath, 'utf8').split('\n');
  const old = JSON.parse(oldLine);
  // 旧版把占位零记成只有总量的 0。本地历史可以在内存中恢复原分项。
  for (const k of ['turn', 'sessionKey', 'input', 'read', 'write', 'output']) delete old[k];
  old.total = 0;
  fs.writeFileSync(oldPath, [oldHeader, JSON.stringify(old), ''].join('\n'));
  await tracked.session('fork', failed(4), route);
  const readAttempts = () => get('range=all', tracked);
  assert.equal((await readAttempts()).total.total, 26);
  assert.deepEqual((await readAttempts()).rows.map(r => r.model), ['large', '']);
  await api(tracked, { type: 'history' });
  while ((await get('progress=1', tracked)).history.running) await new Promise(resolve => setImmediate(resolve));
  const attempts = await readAttempts();
  assert.deepEqual(released, ['fork', 'bad']);
  assert.equal(attempts.history.failed, 1);
  assert.equal(attempts.total.calls, 3);
  assert.equal(attempts.total.total, 78);
  assert.equal(attempts.total.cacheHitRate, 7 / 21);
  assert.deepEqual(attempts.rows.map(r => [r.model, r.status]), [['large', 'failed'], ['large', 'failed'], ['small', 'failed']]);
  assert.doesNotMatch(JSON.stringify(attempts), /private-config/);
  const charged = await api(tracked, { type: 'rates', key, rates: { input: 1, read: 1, write: 1, output: 1 } });
  assert.equal(charged.obj.total.priced, 1);
  assert.equal(charged.obj.total.cost, 26 / 1e6);
  const attemptsByTurn = await get('range=all&group=turn', tracked);
  assert.equal(attemptsByTurn.rows.length, 1);
  assert.deepEqual(attemptsByTurn.rows[0].requests.map(r => r.status), ['failed', 'failed', 'failed']);
  await api(tracked, { type: 'history', enabled: false });
  assert.equal((await get('range=all&group=turn', tracked)).total.ungrouped, 1);
  assert.equal((await readAttempts()).total.total, 26);
  assert.equal(fs.readFileSync(oldPath, 'utf8').split('\n')[1], JSON.stringify(old));
  assert.deepEqual((await readAttempts()).rows.map(r => r.model), ['large', '']);
  pass++;

  const wallet = { type: 'balance' };
  assert.deepEqual((await api(book, wallet)).obj, { wallets: [{ currency: 'CNY', total: '0.00' }] });
  assert.deepEqual((await api(a, wallet)).obj, { wallets: [] });
  assert.equal((await api(book, wallet, '', { 'sec-fetch-site': 'cross-site' })).status, 403);
  assert.equal((await api(a, { type: 'history' })).obj.history.unavailable, true);
  pass++;

  let finish;
  sessions.inspectSession = (_, read) => new Promise(resolve => {
    finish = () => resolve(read({ snapshotEvents: () => [past] }));
  });
  await api(book, { type: 'history' });
  assert((await all()).history.running);
  await api(book, { type: 'clear', confirm: true });
  finish();
  const cancelled = await all();
  assert(!cancelled.history && cancelled.total.calls === 0);
  pass++;

  fs.writeFileSync(file, '{broken');
  await session(b, event(41));
  assert.equal((await api(a)).status, 503);
  assert.equal(fs.readFileSync(file, 'utf8'), '{broken');
  pass++;
}

deadline.arm(15000, 'local usage ledger');
const root = fs.mkdtempSync(join(tmpdir(), 'columbina-usage-'));
run(root).catch(error => {
  console.error(error);
  process.exitCode = 1;
}).finally(() => {
  fs.rmSync(root, { recursive: true, force: true });
  deadline.disarm();
  require('./_done.cjs')(pass, process.exitCode || 0);
});
