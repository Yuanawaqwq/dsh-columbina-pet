'use strict';
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');

const source = fs.readFileSync(path.join(__dirname, '../lib/client.js'), 'utf8');
function fragment(start, end) {
  const a = source.indexOf(start), b = source.indexOf(end, a);
  assert.ok(a > 0 && b > a, '找不到网页实现 ' + start);
  return source.slice(a, b);
}
const flush = () => new Promise(resolve => setImmediate(resolve));
function pet(name = 'A', display = 'web', id = 'p') {
  return { name, display, id, size: 160, balanceEnabled: false, whisperEnabled: true,
    position: { corner: 'bottom-right', marginX: 10, marginY: 10 } };
}
const config = (...pets) => ({ main: { pets } });

// 只模拟 React 的状态、依赖和清理时机。执行实际页面组件，卡片按 key 独立挂载。
function component(factory) {
  const hooks = [], effects = [];
  let index;
  const rt = {
    h: (tag, props) => ({ tag, ...props }), t: key => key,
    useState(initial) {
      const i = index++;
      if (!(i in hooks)) hooks[i] = initial;
      return [hooks[i], value => { hooks[i] = typeof value === 'function' ? value(hooks[i]) : value; }];
    },
    useRef(initial) { return hooks[index++] ??= { current: initial }; },
    useCallback(fn, deps) {
      const slot = rt.useRef(null);
      if (!slot.current || deps.some((x, i) => slot.current.deps[i] !== x)) slot.current = { fn, deps };
      return slot.current.fn;
    },
    useEffect(fn, deps) {
      const i = index++;
      if (!hooks[i] || !deps || deps.some((x, j) => hooks[i].deps[j] !== x)) effects.push(() => {
        hooks[i]?.cleanup?.();
        hooks[i] = { deps, cleanup: fn() };
      });
    },
  };
  const render = factory(rt);
  return {
    render(props) {
      index = 0;
      const tree = render(props);
      for (const effect of effects.splice(0)) effect();
      return tree;
    },
    unmount() { for (const slot of hooks.splice(0)) slot?.cleanup?.(); },
  };
}

function* nodes(tree) {
  if (Array.isArray(tree)) for (const child of tree) yield* nodes(child);
  else if (tree && typeof tree === 'object') {
    yield tree;
    yield* nodes(tree.children);
  }
}

function fixture() {
  const timers = new Set(), requests = [], errors = [], views = [];
  let now = 0;
  async function advance(ms) {
    const end = now + ms;
    for (;;) {
      const task = [...timers].sort((a, b) => a.at - b.at)[0];
      if (!task || task.at > end) break;
      timers.delete(task);
      now = task.at;
      task.fn();
      await flush();
    }
    now = end;
  }
  function fetch(url, options = {}) {
    const route = url.split('?')[0].split('/').at(-1);
    if (route === 'meta' || route === 'models') return Promise.resolve({ ok: true, json: async () => null });
    const head = Promise.withResolvers(), body = Promise.withResolvers();
    const req = { url, route, method: options.method || 'GET', options,
      async headers(status = 200) {
        head.resolve({ status, ok: status >= 200 && status < 300, json: () => body.promise });
        await flush();
      },
      async body(value) { body.resolve(value); await flush(); },
      async reply(value, status) { await this.headers(status); await this.body(value); },
      async reject() { head.reject(new Error('断连')); await flush(); },
    };
    requests.push(req); // 故意无视 abort，检验失效结果不能提交。
    return head.promise;
  }
  const calls = (route = 'config', method = 'GET') => requests.filter(r => r.route === route && r.method === method);
  const context = vm.createContext({
    AbortController, fetch, views,
    console: { info() {}, warn: (...args) => errors.push(args), error: (...args) => errors.push(args) },
    document: { hasFocus: () => true, querySelector: () => ({}), addEventListener() {}, removeEventListener() {},
      documentElement: { style: { setProperty() {} } } },
    setTimeout(fn, ms) { const task = { at: now + ms, fn }; timers.add(task); return task; },
    clearTimeout(task) { timers.delete(task); },
  });
  const end = source.indexOf('function makeFactory()');
  assert.ok(end > 0);
  vm.runInContext(source.slice(0, end) + [
    'watchWhisperView = (_, ids) => { views.push(ids); };',
    'globalThis.api = { makePetUI, makePetConfigSection, petBridge, display(cfg, leaf$1) {',
    fragment('if (leaf$1.action === "set-display")', 'if (leaf$1.action === "home")'),
    '} };',
    '})();',
  ].join('\n'), context);
  const { makePetUI, makePetConfigSection, petBridge } = context.api;
  const multi = component(makePetUI);
  const panels = [];
  function panel() {
    const form = component(makePetConfigSection);
    panels.push(form);
    const fields = () => [...nodes(form.render())];
    const name = () => fields().find(p => p.tag === 'input' && p.type === 'text');
    const button = label => fields().filter(p => p.tag === 'button' && p.children === label).at(-1);
    fields();
    return { name, button, unmount: form.unmount,
      click(label) {
        const btn = button(label);
        assert.ok(btn && !btn.disabled, '按钮可用 ' + label);
        btn.onClick();
      },
    };
  }
  return { ...multi, panel, bridge: petBridge, calls, requests, errors, views, timers, advance,
    display: (cfg, display) => context.api.display(cfg, { action: 'set-display', display }),
    cleanup() { multi.unmount(); for (const p of panels) p.unmount(); },
  };
}

async function run(cases) {
  let pass = 0, fail = 0;
  for (const [name, test] of Object.entries(cases)) {
    const f = fixture();
    try {
      await test(f);
      pass++;
      console.log('ok', name);
    } catch (error) {
      fail++;
      console.error('FAIL', name, error);
    } finally {
      f.cleanup();
      await flush();
    }
  }
  require('./_done.cjs')(pass, fail);
}
module.exports = { config, pet, run, flush };
