// 路由反例探针：真实 apply + 假 desktop 模块。旧入口对同值 POST /pet-display 会再起一只助手。
// 用法：node test/_fixtures/desktop-route-probe.cjs [same-display|switch-to-web|switch-to-side]
const { fork } = require('node:child_process');
const { mkdtemp, mkdir, writeFile, rm } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { join } = require('node:path');

const WORKER = join(__dirname, 'desktop-fake-worker.cjs');

function ask(child, payload) {
	return new Promise((resolve, reject) => {
		const timer = setTimeout(() => reject(new Error('worker reply timeout')), 15000);
		const onMessage = (msg) => {
			if (!msg || msg.id !== payload.id) return;
			clearTimeout(timer);
			child.off('message', onMessage);
			if (msg.phase === 'error') reject(new Error(msg.error));
			else resolve(msg);
		};
		child.on('message', onMessage);
		child.send(payload);
	});
}

async function main() {
	const mode = process.argv[2] || 'same-display';
	const home = await mkdtemp(join(tmpdir(), 'dsh-pet-route-'));
	await mkdir(join(home, 'columbina-pet'), { recursive: true });
	const env = { ...process.env, DSH_HOME: home };
	delete env.DSH_PET_NO_HELPER;
	delete env.DSH_PET_DIAG_LOG;
	const child = fork(WORKER, [], { env, stdio: ['ignore', 'inherit', 'inherit', 'ipc'] });
	let seq = 1;
	try {
		const ready = await new Promise((resolve, reject) => {
			const timer = setTimeout(() => reject(new Error('worker ready timeout')), 15000);
			child.once('message', (msg) => { clearTimeout(timer); resolve(msg); });
		});
		if (ready.phase !== 'ready') throw new Error('worker not ready: ' + JSON.stringify(ready));
		if (mode === 'switch-to-web' || mode === 'switch-to-side') {
			if (mode === 'switch-to-side') {
				await writeFile(join(home, 'columbina-pet', 'side-config.json'), JSON.stringify({
					pets: [{ id: 'side', name: '二号', size: 300, display: 'desktop' }]
				}), 'utf8');
			}
		}
		const steps = [];
		if (mode === 'same-display') {
			steps.push({ path: 'pet-display', method: 'POST', body: { id: 'main', display: 'desktop' } });
		} else if (mode === 'switch-to-web') {
			steps.push({ path: 'pet-display', method: 'POST', body: { id: 'main', display: 'web' } });
		} else if (mode === 'switch-to-side') {
			steps.push({ path: 'pet-display', method: 'POST', body: { id: 'main', display: 'web' } });
		}
		const out = [];
		for (const step of steps) {
			const msg = await ask(child, { id: seq++, type: 'http', ...step });
			out.push({ step, status: msg.status, ok: msg.json?.ok, starts: msg.fake.events.filter(e => e.type === 'start').length, events: msg.fake.events.map(e => e.type + (e.env?.DSH_PET_PETS ? ':' + e.env.DSH_PET_PETS : '')) });
		}
		const final = await ask(child, { id: seq++, type: 'fake', action: 'state' });
		console.log(JSON.stringify({ mode, out, fake: final.fake }, null, 2));
		if (mode === 'same-display') {
			const starts = final.fake.events.filter(e => e.type === 'start').length;
			if (starts !== 1) {
				console.error(`EXPECTED same-display starts=1, got ${starts}`);
				process.exitCode = 1;
			}
		}
	} finally {
		child.kill();
		await rm(home, { recursive: true, force: true }).catch(() => {});
	}
}

main().catch((error) => {
	console.error(error);
	process.exitCode = 1;
});
