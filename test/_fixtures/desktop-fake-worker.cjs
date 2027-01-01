// 独立宿主进程：加载真实 lib/index.js 与 HTTP 路由，只把 lib/host/desktop.js 换成假进程模块。
// 用来做“实际 apply 接线”测试（纯函数全过但入口仍用旧回调时这里会红）。
const { createServer } = require('node:http');
const { once } = require('node:events');
const { join } = require('node:path');
const { pathToFileURL } = require('node:url');
const { register, syncBuiltinESMExports } = require('node:module');
const { PollStateStore } = require('../../lib/host/state.js');
const noop = () => {};

const fake = {
	instances: [],
	events: [],
	notifyCount: 0,
	nextPid: 100,
	electronPath: 'C:/fake/electron.exe',
	downloadPath: null,
	downloadGate: null,
	logs: []
};
globalThis.__petDesktopFake = fake;

function snapshot() {
	return {
		events: fake.events.slice(),
		notifyCount: fake.notifyCount,
		nextPid: fake.nextPid,
		electronPath: fake.electronPath,
		downloadPath: fake.downloadPath,
		instances: fake.instances.map((i, index) => ({
			index,
			live: typeof i.hasLiveChild === 'function' ? i.hasLiveChild() : Boolean(i.child),
			stopping: Boolean(i.stopping),
			retiring: Boolean(i.retiring),
			ready: typeof i.isReady === 'function' ? i.isReady() : false,
			childPid: i.child?.pid ?? null,
			env: i.options?.env ? { ...i.options.env } : {}
		})),
		logs: fake.logs.slice(-30)
	};
}

async function run() {
	const cleanup = [];
	const routes = new Map();
	register(pathToFileURL(join(__dirname, '..', '_host-stubs.mjs')));
	register(pathToFileURL(join(__dirname, 'desktop-fake-loader.mjs')));
	const { PollStateStore: PSS } = require('../../lib/host/state.js');
	const origWriteSection = PSS.prototype.writeSection;
	PSS.prototype.writeSection = function (name, data) {
		if (name === 'config') {
			fake.notifyCount += 1;
			fake.events.push({ type: 'notify-config' });
		}
		return origWriteSection.call(this, name, data);
	};
	syncBuiltinESMExports();

	let server;
	const webServer = {
		port: 0,
		register(route) { routes.set(route.path, route.handler); return noop; }
	};
	const logger = {
		info: (...a) => fake.logs.push(a.join(' ')),
		warn: (...a) => fake.logs.push(a.join(' ')),
		error: (...a) => fake.logs.push(a.join(' ')),
		debug: (...a) => fake.logs.push(a.join(' '))
	};
	const ctx = {
		get: noop, on: () => noop, provide: noop, emit: noop, logger,
		effect(fn) { const off = fn(); if (typeof off === 'function') cleanup.push(off); },
		webServer,
		commands: { register: () => noop },
		agentDefaultModel: { currentSelection: () => ({ provider: 'fixture', model: 'mock' }) }
	};
	server = createServer((req, res) => {
		const path = '/dsh-columbina-pet-7340';
		const handler = routes.get(path);
		if (!handler) {
			res.writeHead(404); res.end('no route'); return;
		}
		handler(req, res).catch((error) => {
			res.writeHead(500, { 'content-type': 'text/plain; charset=utf-8' });
			res.end(String(error?.stack || error));
		});
	});
	server.listen(0, '127.0.0.1');
	await once(server, 'listening');
	webServer.port = server.address().port;
	const base = 'http://127.0.0.1:' + webServer.port + '/dsh-columbina-pet-7340/';

	const { apply } = await import('../../lib/index.js');
	apply(ctx);
	const settle = (ms = 40) => new Promise((resolve) => setTimeout(resolve, ms));
	await settle(60);

	process.on('disconnect', () => {
		server.close();
		for (const off of cleanup.reverse()) off();
		PSS.prototype.writeSection = origWriteSection;
		syncBuiltinESMExports();
	});
	process.on('message', async (msg) => {
		if (!msg || typeof msg !== 'object') return;
		const id = msg.id;
		try {
			if (msg.type === 'http') {
				const init = { method: msg.method || 'GET', signal: AbortSignal.timeout(10000) };
				if (msg.body !== undefined) {
					init.body = typeof msg.body === 'string' ? msg.body : JSON.stringify(msg.body);
					init.headers = { 'content-type': 'application/json' };
				}
				const res = await fetch(base + (msg.path || ''), init);
				const text = await res.text();
				let json = null;
				try { json = JSON.parse(text); } catch {}
				await settle(msg.settleMs ?? 40);
				process.send({ phase: 'reply', id, status: res.status, json, text: json === null ? text : undefined, fake: snapshot() });
				return;
			}
			if (msg.type === 'fake') {
				if (msg.action === 'crash') {
					const inst = fake.instances[msg.index ?? fake.instances.length - 1];
					if (!inst) throw new Error('no fake instance ' + msg.index);
					inst.child = undefined;
					inst.readyChild = undefined;
					inst.options?.onExit?.();
					await settle(msg.settleMs ?? 40);
				} else if (msg.action === 'set') {
					if ('electronPath' in msg) fake.electronPath = msg.electronPath;
					if ('downloadPath' in msg) fake.downloadPath = msg.downloadPath;
				}
				process.send({ phase: 'reply', id, fake: snapshot() });
				return;
			}
			throw new Error('unknown message type');
		} catch (error) {
			process.send({ phase: 'error', id, error: String(error?.stack || error), fake: snapshot() });
		}
	});
	process.send({ phase: 'ready', base, fake: snapshot() });
}

run().catch((error) => {
	console.error(error);
	process.exit(1);
});
