'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createConfigRoute } = require('../lib/host/config-route.js');
const { run, pet, config } = require('./_web-pet-fixture.cjs');

async function mounted(f, data = config(pet())) {
  f.render();
  await f.calls().at(-1).reply(data);
  f.render();
  const panel = f.panel();
  await f.calls().at(-1).reply(data);
  return panel;
}

run({
  async '首读 503 后设置保存可恢复主界面，轮询只启动一次'(f) {
    assert.equal(f.render(), null);
    await f.calls()[0].reply(null, 503);
    const panel = f.panel();
    await f.calls()[1].reply(config(pet()));
    panel.click('save');
    await f.calls('config', 'PUT')[0].reply(config(pet('乙')));
    assert.equal(f.bridge.current[0].name, '乙');
    assert.equal(f.render()?.[0]?.cfg.name, '乙');
    await f.advance(4000);
    f.render();
    assert.equal(f.calls().length, 3, '设置成功触发主界面补读，保存后旧重试不发出');
    assert.equal(f.calls('state').length, 1);
    assert.equal(f.views.length, 1);
  },
  async '保存乙后释放旧 GET 甲，画面、命令候选、模板都是乙'(f) {
    f.render();
    await f.calls()[0].reply(config(pet()));
    f.render();
    const panel = f.panel();
    await f.calls()[1].reply(config(pet()));
    f.bridge.reload();
    const stale = f.calls()[2];
    await stale.headers();
    panel.name().onChange({ target: { value: '乙' } });
    panel.click('save');
    await f.calls('config', 'PUT')[0].reply(config(pet('乙')));
    assert.equal(f.render()[0].cfg.name, '乙');
    await stale.body(config(pet('甲')));
    assert.equal(f.render()[0].cfg.name, '乙');
    assert.equal(f.bridge.current[0].name, '乙');
    assert.equal(f.bridge.template.name, '乙');
  },
  async '含正文的 8 秒预算，1 秒和 3 秒各重试一次，设置页可独立手动恢复'(f) {
    f.render();
    for (const [i, delay] of [1000, 3000, 10000].entries()) {
      const req = f.calls()[i];
      assert.equal(req.options.cache, 'no-store');
      if (i !== 1) await req.headers();
      await f.advance(8000);
      assert.equal(req.options.signal.aborted, true);
      await f.advance(delay - 1);
      assert.equal(f.calls().length, i + 1);
      await f.advance(1);
    }
    assert.equal(f.calls().length, 3);
    assert.equal(f.timers.size, 0);
    const panel = f.panel();
    await f.calls()[3].headers();
    await f.advance(8000);
    assert.equal(panel.button('retry').disabled, undefined);
    panel.click('retry');
    assert.equal(panel.button('retry'), undefined);
    await f.calls()[4].reply(config(pet('草稿')));
    assert.equal(panel.name().value, '草稿');
    assert.equal(f.render(), null);
    await f.calls()[5].reply(config(pet('宿主')));
    await f.calls()[0].body(config(pet('失效')));
    await f.calls()[3].body(config(pet('旧草稿')));
    assert.equal(f.render()[0].cfg.name, '宿主');
    assert.equal(panel.name().value, '草稿');
    f.cleanup();
    assert.equal(f.timers.size, 0);
  },
  async '首帧非零配置补读，读中三次通知只追加一次，旧值和无效 JSON 结构不落地'(f) {
    f.render();
    await f.calls()[0].reply(config());
    assert.equal(f.render().length, 0);
    for (const counter of [1, 2, 3, 4]) {
      await f.calls('state').at(-1).reply({ counter, sections: { config: { counter, data: {} } } });
    }
    assert.equal(f.calls().length, 2);
    await f.calls()[1].reply(config(pet('过时')));
    assert.equal(f.render().length, 0);
    assert.equal(f.calls().length, 3);
    await f.calls()[2].reply(config(pet('最终')));
    assert.equal(f.render()[0].cfg.name, '最终');
    f.bridge.reload();
    await f.calls()[3].reply({ main: {} });
    assert.equal(f.render()[0].cfg.name, '最终');
    assert.equal(f.calls('state').length, 5);
  },
  async '旧读与旧设置面板在重挂载后返回，不能覆盖新界面或注销新桥接'(f) {
    f.render();
    const old = f.panel();
    await f.calls()[0].headers();
    f.unmount();
    old.unmount();
    f.render();
    const current = f.panel();
    await f.calls()[2].reply(config(pet('新')));
    await f.calls()[3].reply(config(pet('新')));
    current.name().onChange({ target: { value: '未保存' } });
    await f.calls()[0].body(config(pet('旧')));
    await f.calls()[1].reply(config(pet('旧')));
    assert.equal(f.render()[0].cfg.name, '新');
    f.bridge.reload();
    await f.calls()[4].reply(config(pet('后来')));
    assert.equal(f.render()[0].cfg.name, '后来');
    assert.equal(current.name().value, '未保存');
    assert.equal(f.calls().length, 5);
  },
  async '两笔写逆序回包，三个跨窗口通知，仅读一次临时宿主的最终文件'(f) {
    const userRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'pet-web-write-'));
    const userFile = path.join(userRoot, 'main-config.jsonc');
    try {
      const route = createConfigRoute({
        configPaths: { defaultFile: path.join(__dirname, '../assets/config.jsonc'), userFile,
          legacyUserFile: path.join(userRoot, 'main-config.json'), petDir: path.join(userRoot, 'pet') },
        userRoot, userConfigPath: userFile, recordDisplayChange() {}, syncDesktop() {}, applyDiagLogSetting() {},
      });
      const first = await mounted(f);
      const second = f.panel();
      await f.calls().at(-1).reply(config(pet()));
      await f.calls('state')[0].reply({ counter: 0 });
      f.bridge.reload();
      const stale = f.calls().at(-1);
      first.name().onChange({ target: { value: '一次' } });
      const save = first.button('save');
      save.onClick();
      save.onClick(); // 同一渲染帧重复点击只发一笔
      assert.equal(stale.options.signal.aborted, true);
      second.name().onChange({ target: { value: '两次' } });
      second.click('save');
      const puts = f.calls('config', 'PUT');
      assert.equal(puts.length, 2);
      const url = new URL('http://localhost/config');
      const a = await route('PUT', puts[0].options.body, url);
      const b = await route('PUT', puts[1].options.body, url);
      assert.equal(a.status, 200);
      assert.equal(b.status, 200);
      await puts[1].reply(b.obj);
      for (const counter of [1, 2, 3]) await f.calls('state').at(-1).reply({
        counter, sections: { config: { counter, data: {} } },
      });
      assert.equal(f.calls().length, 4);
      await puts[0].reply(a.obj);
      await stale.reject();
      assert.equal(f.render()[0].cfg.name, 'A');
      assert.equal(f.calls().length, 5);
      await f.calls()[4].reply((await route('GET', '', url)).obj);
      const saved = JSON.parse(fs.readFileSync(userFile, 'utf8')).pets[0].name;
      assert.equal(saved, '两次');
      assert.equal(f.render()[0].cfg.name, saved);
      assert.equal(first.name().value, '一次');
      assert.equal(f.calls().length, 5);
    } finally {
      fs.rmSync(userRoot, { recursive: true, force: true });
    }
  },
  async '409 取消不写，重新保存并确认仅一次强制写入'(f) {
    const panel = await mounted(f);
    for (const index of [0, 1]) {
      panel.click('save');
      const put = f.calls('config', 'PUT')[index];
      assert.ok(!put.url.includes('force'));
      await put.reply({ userFile: 'bad.json' }, 409);
      panel.click(index === 0 ? 'cancel' : 'corruptConfirm');
      assert.equal(f.calls('config', 'PUT').length, index === 0 ? 1 : 3);
    }
    const forced = f.calls('config', 'PUT')[2];
    assert.match(forced.url, /\?force=1$/);
    await forced.reply(config(pet('强制')));
    assert.equal(f.render()[0].cfg.name, '强制');
  },
  async '全部隐藏可恢复，第二只业务拒绝后回读且不重放，保留未保存输入'(f) {
    const data = config(pet('A', 'none'), pet('B', 'none', 'q'));
    const panel = await mounted(f, data);
    assert.equal(f.render().length, 0);
    panel.name().onChange({ target: { value: '未保存' } });
    panel.click('hiddenRestore');
    const posts = () => f.calls('pet-display', 'POST');
    assert.equal(posts().length, 1);
    const partial = config(pet('A', 'desktop'), pet('B', 'none', 'q'));
    await posts()[0].reply(partial);
    assert.deepEqual(posts().map(r => JSON.parse(r.options.body)), ['p', 'q'].map(id => ({
      id, display: 'desktop', source: 'settings-panel',
    })));
    await posts()[1].reply({ ok: false });
    await f.calls()[2].reply(partial);
    assert.equal(f.bridge.current[0].display, 'desktop');
    assert.equal(panel.button('hiddenRestore'), undefined);
    assert.equal(panel.name().value, '未保存');
    assert.equal(posts().length, 2);
  },
  async '同步确认后才发送，超时仅核对，迟到响应不替换草稿'(f) {
    const panel = await mounted(f);
    panel.click('sync');
    assert.equal(f.calls('config', 'POST').length, 0);
    panel.click('sync');
    const sync = f.calls('config', 'POST')[0];
    await sync.headers();
    await f.advance(8000);
    assert.ok(sync.options.signal.aborted);
    assert.equal(panel.button('save').disabled, false);
    await f.calls()[2].reply(config(pet('宿主')));
    await sync.body(config(pet('迟到')));
    assert.equal(panel.name().value, 'A');
    assert.equal(f.render()[0].cfg.name, '宿主');
    assert.equal(f.calls('config', 'POST').length, 1);
  },
  async '旧面板写晚到仅通知重挂载容器取值，不能用旧结果更新新实例'(f) {
    const before = await mounted(f);
    before.click('save');
    f.cleanup();
    const after = await mounted(f);
    after.name().onChange({ target: { value: '新草稿' } });
    await f.calls('config', 'PUT')[0].reply(config(pet('旧写')));
    assert.equal(f.render()[0].cfg.name, 'A');
    assert.equal(f.calls().length, 5);
    await f.calls()[4].reply(config(pet('核对')));
    assert.equal(f.render()[0].cfg.name, '核对');
    assert.equal(after.name().value, '新草稿');
  },
  async '菜单拒绝保留画面，成功切屏后收到早到配置通知仍要核对一次'(f) {
    await mounted(f);
    const cfg = f.render()[0].cfg;
    f.display(cfg, 'desktop');
    const rejected = f.calls('pet-display', 'POST')[0];
    assert.deepEqual(JSON.parse(rejected.options.body), { id: 'p', display: 'desktop', source: 'web-menu' });
    await rejected.reply({ ok: false, reason: '拒绝' });
    assert.equal(f.render()[0].cfg.id, 'p');
    await f.calls()[2].reply(config(pet()));
    f.display(cfg, 'desktop');
    await f.calls('state')[0].reply({ counter: 0 });
    await f.calls('state')[1].reply({ counter: 1, sections: { config: { counter: 1, data: {} } } });
    assert.equal(f.calls().length, 3);
    await f.calls('pet-display', 'POST')[1].reply(config(pet('桌面', 'desktop')));
    assert.equal(f.render().length, 0);
    await f.calls()[3].reply(config(pet('外部', 'both')));
    assert.equal(f.render()[0].cfg.name, '外部');
    assert.equal(f.calls().length, 4);
  },
});
