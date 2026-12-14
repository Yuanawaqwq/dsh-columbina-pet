// 每次插件激活各自注册余额服务，使用本地假服务商，无凭证和网络请求。
const assert = require('node:assert/strict');
const { createBalanceService } = require('../lib/host/balance.js');
let pass = 0;

async function run() {
  const a = createBalanceService();
  const b = createBalanceService();
  const provider = { id: 'local', fetch: ({ provider }) => ({ ok: true, provider }) };
  const dispose = a.registerBalanceProvider(provider);
  assert.deepEqual(await a.queryBalance('local'), { ok: true, provider: 'local' });
  assert.equal((await b.queryBalance('local')).reason, 'unsupported');
  pass++;

  assert.throws(() => a.registerBalanceProvider(provider), /已被注册/);
  assert.throws(() => a.registerBalanceProvider({ ...provider, id: 'deepseek-account' }), /内置/);
  assert.equal((await a.queryBalance('deepseek-account')).reason, 'credential-missing');
  pass++;

  b.registerBalanceProvider({ id: 'local', fetch() { throw Error('offline'); } });
  dispose();
  assert.deepEqual(a.listBalanceProviders().external, []);
  assert.deepEqual(b.listBalanceProviders().external, ['local']);
  assert.deepEqual(await b.queryBalance('local'), {
    ok: false, provider: 'local', reason: 'fetch-error', message: 'offline',
  });
  pass++;

  // 只有充值钱包、只有赠送钱包、两者混合，都按币种合并成同一张余额表。
  const account = (snapshot) => a.queryBalance('deepseek-account', undefined, async () => snapshot);
  const wallet = (currency, total, granted, toppedUp, fullBalance) => ({
    currency, total, granted, toppedUp, ...(fullBalance ? { fullBalance } : {}),
  });
  const topped = await account({
    status: 'ready', value: [{ currency: 'CNY', balance: '2.50' }],
  });
  assert.deepEqual(topped, {
    ok: true, provider: 'deepseek-account', shape: 'money',
    data: { wallets: [wallet('CNY', '2.50', '0.00', '2.50', '20')], tier: topped.data.tier },
  });
  pass++;

  // 赠送额度单独存在时，不能因充值钱包为空就提前判错。
  const granted = await account({
    status: 'ready', value: [], bonusWallets: [{ currency: 'CNY', balance: '10.00' }],
  });
  assert.deepEqual(granted, {
    ok: true, provider: 'deepseek-account', shape: 'money',
    data: { wallets: [wallet('CNY', '10.00', '10.00', '0.00', '20')], tier: granted.data.tier },
  });
  pass++;

  const mixed = await account({
    status: 'ready', value: [{ currency: 'CNY', balance: '2.50' }],
    bonusWallets: [{ currency: 'CNY', balance: '10.00' }, { currency: 'USD', balance: '3.00' }],
  });
  assert.deepEqual(mixed.data.wallets, [
    wallet('CNY', '12.50', '10.00', '2.50', '20'),
    wallet('USD', '3.00', '3.00', '0.00', '5'),
  ]);
  pass++;

  const empty = await account({ status: 'ready', value: [], bonusWallets: [] });
  assert.equal(empty.ok, false);
  assert.equal(empty.reason, 'fetch-error');
  assert.match(empty.message, /账号没有钱包余额/);
  pass++;
}

run().catch(error => {
  console.error(error);
  process.exitCode = 1;
}).finally(() => require('./_done.cjs')(pass, process.exitCode || 0));
