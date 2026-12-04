// 第二十批：宿主 /voice-prefs 路由行为（真实分支 + 内存 fs）：契约协商、版本随偏好原子落盘、迟到拒绝、先校验后迁移
const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8').replace(/\r\n/g, '\n');
const deadline = require('./_deadline.cjs');
const host = read('lib/index.js');

deadline.arm(20000, 'prefs-route 用例（有 Promise 没结算）');
const results = [];
function check(name, cond, extra) {
	results.push({ name, ok: !!cond });
	console.log((cond ? 'PASS ' : 'FAIL ') + name + (extra ? ' — ' + extra : ''));
}

const start = host.indexOf('const newStoreEpoch = () => {');
const helpersEnd = host.indexOf('const handlePetRoute = async (', start);
check('能切出 voice-prefs 处理器', start > 0 && helpersEnd > start, `${start}/${helpersEnd}`);
const helpers = host.slice(start, helpersEnd);

const makeFs = () => {
	const files = new Map();
	const failRenameTo = new Set();
	const failUnlink = new Set();
	const failWrite = new Set();
	const fsError = (code) => Object.assign(new Error(code), { code });
	const calls = { write: 0, rename: 0 };
	return {
		files, failRenameTo, failUnlink, failWrite, calls,
		readFileSync(p) {
			if (!files.has(p)) { const e = new Error('ENOENT'); e.code = 'ENOENT'; throw e; }
			return files.get(p);
		},
		writeFileSync(p, d, opts) {
			if (failWrite.has(p)) throw fsError('EPERM');
			if (opts?.flag === 'wx' && files.has(p)) throw fsError('EEXIST');
			calls.write += 1;
			files.set(p, String(d));
		},
		mkdirSync() {},
		renameSync(from, to) {
			if (failRenameTo.has(to)) { const e = new Error('EIO'); e.code = 'EIO'; throw e; }
			if (!files.has(from)) { const e = new Error('ENOENT'); e.code = 'ENOENT'; throw e; }
			calls.rename += 1;
			files.set(to, files.get(from));
			files.delete(from);
		},
		unlinkSync(p) {
			if (failUnlink.has(p)) throw fsError('EPERM');
			if (!files.delete(p)) throw fsError('ENOENT');
		}
	};
};

const routeCache = new WeakMap();
const callRoute = (fsx, opts) => {
	/* 同一个文件系统复用同一份宿主模块状态：宿主模块级状态（实例号、空库代次、换库换号）
	 * 在 process 生命周期里只初始化一次，所以这里也要只执行一次函数体、把派发器缓存下来 */
	let dispatch = routeCache.get(fsx);
	if (!dispatch) {
		const build = new Function('join', 'dirname', 'readFileSync', 'writeFileSync', 'mkdirSync', 'renameSync', 'unlinkSync', 'randomUUID', 'createHash',
			'VOICE_EXTERNAL_DIR', 'normalizeVoiceLang', 'normalizePanelLang',
			helpers + '\nreturn handleVoicePrefsRoute;');
		dispatch = build(
			(...a) => a.join('/'), (p) => p.slice(0, p.lastIndexOf('/')),
			fsx.readFileSync, fsx.writeFileSync, fsx.mkdirSync, fsx.renameSync, fsx.unlinkSync,
			opts.randomUUID || require('node:crypto').randomUUID, require('node:crypto').createHash,
			'/base', () => void 0, () => void 0
		);
		routeCache.set(fsx, dispatch);
	}
	return dispatch(opts.rest || 'voice-prefs', opts.method || 'GET', opts.body === void 0 ? null : opts.body,
		opts.url || '/dsh-columbina-pet-7340/voice-prefs');
};
const get = (fsx, url) => callRoute(fsx, { method: 'GET', url });
const post = (fsx, body, url) => callRoute(fsx, { method: 'POST', body: JSON.stringify(body), url });
const PREF = '/base/prefs.json';
const SEQ = '/base/prefs.seq.json';

// ---------- 1. 读侧：契约协商与四态 ----------
const m1 = makeFs();
const missing = get(m1, '/dsh-columbina-pet-7340/voice-prefs?contract=2');
check('新客户端拿信封：首次配置回 missing', missing && missing.obj && missing.obj.status === 'missing' && missing.obj.ok === true,
	JSON.stringify(missing && missing.obj));
const bareMissing = get(m1, '/dsh-columbina-pet-7340/voice-prefs');
check('旧客户端继续拿裸对象：首次配置回 {}', bareMissing && bareMissing.obj && JSON.stringify(bareMissing.obj) === '{}',
	JSON.stringify(bareMissing && bareMissing.obj));

const m2 = makeFs();
m2.files.set(PREF, JSON.stringify({ enabled: false, prefsRev: 2 }));
m2.files.set(SEQ, JSON.stringify({ epoch: 'e', seq: 1, rev: 4 }));
const okGet = get(m2, '/dsh-columbina-pet-7340/voice-prefs?contract=2');
check('读到有效偏好回 ok + 版本', okGet.obj.ok === true && okGet.obj.status === 'ok' && okGet.obj.prefs.enabled === false && okGet.obj.rev === 4,
	JSON.stringify(okGet.obj));
check('旧 prefs.seq.json 仍然只读兼容', okGet.obj.rev === 4);
const oldGet = get(m2, '/dsh-columbina-pet-7340/voice-prefs');
check('旧客户端读同一份拿到裸偏好（版本也不丢）', oldGet.obj.enabled === false, JSON.stringify(oldGet.obj));

// __writer 只给宿主用，不交给任何客户端
const m2b = makeFs();
m2b.files.set(PREF, JSON.stringify({ enabled: false, prefsRev: 2, __writer: { epoch: 'w', seq: 3, rev: 7 } }));
const writerGet = get(m2b, '/dsh-columbina-pet-7340/voice-prefs?contract=2');
check('版本从 prefs.__writer 读', writerGet.obj.rev === 7, JSON.stringify(writerGet.obj));
check('__writer 不交给新客户端', !('__writer' in writerGet.obj.prefs), JSON.stringify(writerGet.obj.prefs));
check('__writer 不交给旧客户端', !('__writer' in get(m2b, '/dsh-columbina-pet-7340/voice-prefs').obj),
	JSON.stringify(get(m2b, '/dsh-columbina-pet-7340/voice-prefs').obj));

/* 旧宿主崩溃留下的 prefs.seq.json 版本更高时，__writer 优先，不取两者最大值（6.2sol 第二十批复核 3） */
const m2c = makeFs();
m2c.files.set(PREF, JSON.stringify({ enabled: false, prefsRev: 2, __writer: { epoch: 'w', seq: 3, rev: 3 } }));
m2c.files.set(SEQ, JSON.stringify({ epoch: 'stale', seq: 9, rev: 12 }));
const resGet = get(m2c, '/dsh-columbina-pet-7340/voice-prefs?contract=2');
check('残留附加版本更高时仍以 __writer 为准', resGet.obj.rev === 3, JSON.stringify(resGet.obj));
const resPost = post(m2c, { enabled: true, __prefsEpoch: 'e9', __prefsSeq: 1, __prefsBaseRev: 3, __prefsContract: 2 }, '/dsh-columbina-pet-7340/voice-prefs');
check('按 __writer 版本保存成功', resPost.obj.ok === true && resPost.obj.rev === 4, JSON.stringify(resPost.obj));

// 坏类型：必须报错且不许把文件改写成默认值
const m3 = makeFs();
m3.files.set(PREF, JSON.stringify({ enabled: 'bad', lines: [0] }));
const badGet = get(m3, '/dsh-columbina-pet-7340/voice-prefs?contract=2');
check('坏字段回 parse_error', badGet.obj.ok === false && badGet.obj.status === 'parse_error', JSON.stringify(badGet.obj));
check('坏配置不会被迁移写盘', m3.calls.write === 0 && JSON.parse(m3.files.get(PREF)).enabled === 'bad',
	`writes=${m3.calls.write}`);

// 合法旧对象才迁移
const m4 = makeFs();
m4.files.set(PREF, JSON.stringify({ enabled: false, lines: [0] }));
const migGet = get(m4, '/dsh-columbina-pet-7340/voice-prefs?contract=2');
const migrated = JSON.parse(m4.files.get(PREF));
check('读旧格式只归一化返回值，GET 保留原文件',
	migGet.obj.ok === true && migGet.obj.prefs.lines === null && migGet.obj.prefs.prefsRev === 2 &&
	migrated.lines[0] === 0 && migrated.prefsRev === undefined && m4.calls.write === 0);
const migSave = post(m4, { enabled: true });
const migDisk = JSON.parse(m4.files.get(PREF));
check('下次保存时迁移和偏好一起落盘', migSave.obj.ok === true &&
	migDisk.enabled === true && migDisk.prefsRev === 2 && migDisk.lines === null);

// ---------- 2. 写侧：版本随偏好原子落盘、迟到拒绝、旧客户端兼容 ----------
const m5 = makeFs();
const p1 = post(m5, { enabled: false, __prefsEpoch: 'e1', __prefsSeq: 1, __prefsContract: 2, __prefsBaseRev: 0 });
const after1 = JSON.parse(m5.files.get(PREF));
check('首笔写入成功并回新版本', p1.obj.ok === true && p1.obj.rev === 1 && after1.enabled === false,
	JSON.stringify(p1.obj));
check('版本与偏好一起写进 prefs.json', after1.__writer && after1.__writer.rev === 1 && after1.__writer.epoch === 'e1' && after1.__writer.seq === 1,
	JSON.stringify(after1));
check('不再单独写版本文件', !m5.files.has(SEQ), [...m5.files.keys()].join(','));
check('元数据与 __writer 都不交给前端', !('__prefsEpoch' in p1.obj.prefs) && !('__prefsContract' in p1.obj.prefs) && !('__writer' in p1.obj.prefs) && p1.obj.prefs.prefsRev === 2,
	JSON.stringify(p1.obj.prefs));

const staleSeq = post(m5, { enabled: true, __prefsEpoch: 'e1', __prefsSeq: 1, __prefsContract: 2, __prefsBaseRev: 1 });
check('同代次低序号被拒', staleSeq.obj.ok === false && staleSeq.obj.stale === true && staleSeq.obj.error === 'stale prefs seq',
	JSON.stringify(staleSeq.obj));
check('被拒的写入没有落盘', JSON.parse(m5.files.get(PREF)).enabled === false);

// 两页并存：A 挂住，B 先写，A 回来只能拿到 stale，不能把 B 的值盖回去
const mB = makeFs();
const bWrite = post(mB, { enabled: true, __prefsEpoch: 'pB', __prefsSeq: 1, __prefsContract: 2, __prefsBaseRev: 0 });
check('B 页先写入成功', bWrite.obj.ok === true && bWrite.obj.rev === 1, JSON.stringify(bWrite.obj));
const aLate = post(mB, { enabled: false, __prefsEpoch: 'pA', __prefsSeq: 1, __prefsContract: 2, __prefsBaseRev: 0 });
check('A 页迟到写入被拒并带回最新版本',
	aLate.obj.ok === false && aLate.obj.stale === true && aLate.obj.error === 'stale prefs rev' && aLate.obj.rev === 1,
	JSON.stringify(aLate.obj));
check('被拒后磁盘仍是 B 的值', JSON.parse(mB.files.get(PREF)).enabled === true);
const aRetry = post(mB, { enabled: false, __prefsEpoch: 'pA', __prefsSeq: 2, __prefsContract: 2, __prefsBaseRev: 1 });
check('A 读到新版本后重试才写入', aRetry.obj.ok === true && aRetry.obj.rev === 2, JSON.stringify(aRetry.obj));

// 落盘失败：单次 rename 失败 → 回失败，文件保持完整旧状态（不留半新半旧）
const m7 = makeFs();
m7.files.set(PREF, JSON.stringify({ enabled: true, prefsRev: 2 }));
m7.failRenameTo.add(PREF);
const failed = post(m7, { enabled: false, __prefsEpoch: 'e3', __prefsSeq: 1, __prefsContract: 2, __prefsBaseRev: 0 });
check('落盘失败按失败回包', failed.obj.ok === false && !!failed.obj.error, JSON.stringify(failed.obj));
check('失败后文件仍是完整旧状态', JSON.parse(m7.files.get(PREF)).enabled === true && !JSON.parse(m7.files.get(PREF)).__writer,
	m7.files.get(PREF));
check('失败后没有残留临时文件', ![...m7.files.keys()].some((k) => k.indexOf('.tmp-') >= 0), [...m7.files.keys()].join(','));
const afterFailGet = get(m7, '/dsh-columbina-pet-7340/voice-prefs?contract=2');
check('失败后读到的还是旧版本', afterFailGet.obj.rev === 0, JSON.stringify(afterFailGet.obj));

// 旧客户端（1.2.8）不带元数据：照旧接受
const m8 = makeFs();
const legacy = post(m8, { enabled: false, voiceLang: 'ja' });
check('旧客户端 POST 照旧接受', legacy.obj.ok === true && legacy.obj.prefs.enabled === false,
	JSON.stringify(legacy.obj));

// 旧客户端写入只递增版本，保留最近一笔有效 v2 的 epoch/seq（6.2sol 第二十一批复核 P3-2）
const m9 = makeFs();
const v2First = post(m9, { enabled: true, __prefsEpoch: 'epochA', __prefsSeq: 8, __prefsContract: 2, __prefsBaseRev: 0 });
const legacyWrite = post(m9, { enabled: false });
const afterLegacy = JSON.parse(m9.files.get(PREF));
check('旧客户端写入保留 v2 代次与序号、只加版本',
	v2First.obj.ok === true && legacyWrite.obj.ok === true && legacyWrite.obj.rev === 2 &&
	afterLegacy.__writer.epoch === 'epochA' && afterLegacy.__writer.seq === 8 && afterLegacy.__writer.rev === 2,
	JSON.stringify(afterLegacy.__writer));
const replayLow = post(m9, { enabled: true, __prefsEpoch: 'epochA', __prefsSeq: 7, __prefsContract: 2, __prefsBaseRev: 2 });
check('同代次低序号在旧客户端写入后仍被拒',
	replayLow.obj.ok === false && replayLow.obj.stale === true && replayLow.obj.error === 'stale prefs seq',
	JSON.stringify(replayLow.obj));
check('被拒后磁盘仍是旧客户端那笔', JSON.parse(m9.files.get(PREF)).enabled === false);

// ---------- v2 路由：实例 / 存储代次 / 精确 baseRev ----------
const uuid = (v) => {
	let first = true;
	return () => {
		if (!first) return require('node:crypto').randomUUID();
		first = false;
		return v;
	};
};
const v2 = (fsx, opts) => callRoute(fsx, Object.assign({ rest: 'voice-prefs-v2', url: '/dsh-columbina-pet-7340/voice-prefs-v2' }, opts || {}));
const v2get = (fsx, instance) => v2(fsx, { method: 'GET', randomUUID: uuid(instance || 'inst-A') });
const v2post = (fsx, body, instance) => v2(fsx, { method: 'POST', randomUUID: uuid(instance || 'inst-A'), body: JSON.stringify(body) });

const vm = makeFs();
const v2Fresh = v2get(vm);
check('v2 首次读回 missing + 实例身份', v2Fresh.obj.ok === true && v2Fresh.obj.status === 'missing' &&
	v2Fresh.obj.instanceId === 'pi-inst-A' && v2Fresh.obj.rev === 0, JSON.stringify(v2Fresh.obj));
const emptyEpoch = v2Fresh.obj.storeEpoch;
check('空库也发非空且稳定的存储代次', typeof emptyEpoch === 'string' && emptyEpoch.indexOf('se-empty-') === 0 &&
	v2get(vm).obj.storeEpoch === emptyEpoch, String(emptyEpoch));
check('空库只播种共享代次，未提前创建 prefs.json', !vm.files.has(PREF) &&
	JSON.parse(vm.files.get(PREF + '.epoch')).epoch === emptyEpoch);
check('v2 响应带 no-store', v2Fresh.headers && v2Fresh.headers['cache-control'] === 'no-store', JSON.stringify(v2Fresh.headers));

const v2Store0 = v2post(vm, { enabled: false, __prefsInstance: 'pi-inst-A', __prefsStoreEpoch: emptyEpoch, __prefsBaseRev: 0, __prefsEpoch: 'pA', __prefsSeq: 1, __prefsContract: 2 });
check('v2 首笔写入按 baseRev 0 放行、rev 1', v2Store0.obj.ok === true && v2Store0.obj.rev === 1 && v2Store0.obj.instanceId === 'pi-inst-A', JSON.stringify(v2Store0.obj));
const epoch = v2Store0.obj.storeEpoch;
check('v2 首笔生成持久存储代次', typeof epoch === 'string' && epoch.indexOf('se-') === 0 && epoch === emptyEpoch, String(epoch));
const storedV2 = JSON.parse(vm.files.get(PREF));
check('v2 把存储代次写进 writer', !!storedV2.__writer && storedV2.__writer.storeEpoch === epoch, JSON.stringify(storedV2.__writer));

const v2Got = v2get(vm);
check('v2 读到已写入的偏好与版本', v2Got.obj.status === 'ok' && v2Got.obj.prefs.enabled === false &&
	v2Got.obj.rev === 1 && v2Got.obj.storeEpoch === epoch, JSON.stringify(v2Got.obj));

const v2WrongInst = v2post(vm, { enabled: true, __prefsInstance: 'pi-other', __prefsStoreEpoch: epoch, __prefsBaseRev: 1, __prefsEpoch: 'pB', __prefsSeq: 1, __prefsContract: 2 });
check('v2 实例不符回 instanceChanged', v2WrongInst.obj.ok === false && v2WrongInst.obj.instanceChanged === true,
	JSON.stringify(v2WrongInst.obj));

const v2NoInst = v2post(vm, { enabled: false, __prefsStoreEpoch: epoch, __prefsBaseRev: 1, __prefsEpoch: 'pE', __prefsSeq: 2, __prefsContract: 2 });
check('v2 省略实例身份被拒', v2NoInst.obj.ok === false && v2NoInst.obj.instanceChanged === true, JSON.stringify(v2NoInst.obj));

const v2WrongStore = v2post(vm, { enabled: true, __prefsInstance: 'pi-inst-A', __prefsStoreEpoch: 'se-other', __prefsBaseRev: 1, __prefsEpoch: 'pC', __prefsSeq: 1, __prefsContract: 2 });
check('v2 存储代次不符回 storeChanged', v2WrongStore.obj.ok === false && v2WrongStore.obj.storeChanged === true,
	JSON.stringify(v2WrongStore.obj));

const v2NoStore = v2post(vm, { enabled: false, __prefsInstance: 'pi-inst-A', __prefsBaseRev: 1, __prefsEpoch: 'pF', __prefsSeq: 2, __prefsContract: 2 });
check('v2 省略存储代次被拒', v2NoStore.obj.ok === false && v2NoStore.obj.storeChanged === true, JSON.stringify(v2NoStore.obj));

const v2BadBase = v2post(vm, { enabled: true, __prefsInstance: 'pi-inst-A', __prefsStoreEpoch: epoch, __prefsBaseRev: 0, __prefsEpoch: 'pD', __prefsSeq: 1, __prefsContract: 2 });
check('v2 baseRev 不精确匹配被拒（不写成 rev+1）', v2BadBase.obj.ok === false && v2BadBase.obj.stale === true &&
	v2BadBase.obj.rev === 1 && JSON.parse(vm.files.get(PREF)).__writer.rev === 1, JSON.stringify(v2BadBase.obj));

const v2Float = v2post(vm, { enabled: true, __prefsInstance: 'pi-inst-A', __prefsStoreEpoch: epoch, __prefsBaseRev: 0.75, __prefsEpoch: 'pG', __prefsSeq: 2, __prefsContract: 2 });
check('v2 小数 baseRev 直接 400', v2Float.status === 400, JSON.stringify(v2Float.obj));

const oldFloat = post(vm, { enabled: true, __prefsBaseRev: 0.75, __prefsEpoch: 'pH', __prefsSeq: 2, __prefsContract: 2 }, '/dsh-columbina-pet-7340/voice-prefs?contract=2');
check('旧路由显式契约的小数版本也 400', oldFloat.status === 400, JSON.stringify(oldFloat.obj));

const v2Ok = v2post(vm, { enabled: true, __prefsInstance: 'pi-inst-A', __prefsStoreEpoch: epoch, __prefsBaseRev: 1, __prefsEpoch: 'pA', __prefsSeq: 3, __prefsContract: 2 });
check('v2 身份与 baseRev 都匹配才写入 rev 2', v2Ok.obj.ok === true && v2Ok.obj.rev === 2 && v2Ok.obj.prefs.enabled === true,
	JSON.stringify(v2Ok.obj));

const oldReadAfterV2 = get(vm, '/dsh-columbina-pet-7340/voice-prefs?contract=2');
check('旧路由与新路由共用同一份存储', oldReadAfterV2.obj.status === 'ok' && oldReadAfterV2.obj.prefs.enabled === true &&
	oldReadAfterV2.obj.rev === 2, JSON.stringify(oldReadAfterV2.obj));

const v2BadJson = v2(vm, { method: 'POST', randomUUID: uuid('inst-A'), body: '{bad' });
check('v2 坏 JSON 回 400', v2BadJson.status === 400, JSON.stringify(v2BadJson));

// 空库 → 外部导进另一份 rev:0 的库 → 旧代次请求必须被拒
const vmMove = makeFs();
const epochBefore = v2get(vmMove).obj.storeEpoch;
vmMove.files.set(PREF, JSON.stringify({ enabled: true, prefsRev: 2 }, null, 2));
const epochAfter = v2get(vmMove).obj.storeEpoch;
check('换库后空库代次换号', !!epochBefore && !!epochAfter && epochBefore !== epochAfter, `${epochBefore} -> ${epochAfter}`);
const movedWrite = v2post(vmMove, { enabled: false, __prefsInstance: 'pi-inst-A', __prefsStoreEpoch: epochBefore, __prefsBaseRev: 0, __prefsEpoch: 'pM', __prefsSeq: 1, __prefsContract: 2 });
check('换库后旧代次写入被拒', movedWrite.obj.ok === false && movedWrite.obj.storeChanged === true, JSON.stringify(movedWrite.obj));
check('新库里的开关没被旧请求改掉', JSON.parse(vmMove.files.get(PREF)).enabled === true);

// 首写成功后直接删库：进程内状态要立刻知道库已换号，旧代次不能把文件重建出来（第三十五批 P2#1）
const vDel = makeFs();
const delEpoch = v2get(vDel).obj.storeEpoch;
const delWrite = v2post(vDel, { enabled: true, __prefsInstance: 'pi-inst-A', __prefsStoreEpoch: delEpoch, __prefsBaseRev: 0, __prefsEpoch: 'pD1', __prefsSeq: 1, __prefsContract: 2 });
check('删库用例先写入成功', delWrite.obj.ok === true && vDel.files.has(PREF), JSON.stringify(delWrite.obj));
vDel.files.delete(PREF);
const delEpoch2 = v2get(vDel).obj.storeEpoch;
check('删库后空库代次换号', !!delEpoch2 && delEpoch2 !== delEpoch, `${delEpoch} -> ${delEpoch2}`);
const delReplay = v2post(vDel, { enabled: false, __prefsInstance: 'pi-inst-A', __prefsStoreEpoch: delEpoch, __prefsBaseRev: 0, __prefsEpoch: 'pD2', __prefsSeq: 1, __prefsContract: 2 });
check('删库后旧代次写入被拒、文件不重建', delReplay.obj.ok === false && delReplay.obj.storeChanged === true && !vDel.files.has(PREF),
	JSON.stringify(delReplay.obj));

// 首写 → 读一次 → 换成没有代次的 rev:0 库：旧号必须失效（不靠读回文件也能识别）
const vSwap = makeFs();
const swEpoch = v2get(vSwap).obj.storeEpoch;
const swWrite = v2post(vSwap, { enabled: true, __prefsInstance: 'pi-inst-A', __prefsStoreEpoch: swEpoch, __prefsBaseRev: 0, __prefsEpoch: 'pS1', __prefsSeq: 1, __prefsContract: 2 });
check('换库用例先写入成功', swWrite.obj.ok === true, JSON.stringify(swWrite.obj));
check('写后读回同一代次', v2get(vSwap).obj.storeEpoch === swEpoch);
vSwap.files.set(PREF, JSON.stringify({ enabled: true, prefsRev: 2 }, null, 2));
const swEpoch2 = v2get(vSwap).obj.storeEpoch;
check('换成缺代次的库后换号', !!swEpoch2 && swEpoch2 !== swEpoch, `${swEpoch} -> ${swEpoch2}`);
const swReplay = v2post(vSwap, { enabled: false, __prefsInstance: 'pi-inst-A', __prefsStoreEpoch: swEpoch, __prefsBaseRev: 0, __prefsEpoch: 'pS2', __prefsSeq: 1, __prefsContract: 2 });
check('换库后旧号写入被拒、新库保持', swReplay.obj.ok === false && swReplay.obj.storeChanged === true && JSON.parse(vSwap.files.get(PREF)).enabled === true,
	JSON.stringify(swReplay.obj));

// 已存在的无代次旧库：GET 与首笔 v2 POST 必须复用同一个号（第三十六批 P1#2）
const vOld = makeFs();
vOld.files.set(PREF, JSON.stringify({ enabled: false, prefsRev: 2, __writer: { epoch: 'e0', seq: 1, rev: 2 } }));
const vOldRead1 = v2get(vOld).obj.storeEpoch;
const vOldRead2 = v2get(vOld).obj.storeEpoch;
check('无代次旧库两次 GET 拿到同一个号', !!vOldRead1 && vOldRead1 === vOldRead2, vOldRead1 + ' / ' + vOldRead2);
const vOldWrite = v2post(vOld, { enabled: true, __prefsInstance: 'pi-inst-A', __prefsStoreEpoch: vOldRead1, __prefsBaseRev: 2, __prefsEpoch: 'pO1', __prefsSeq: 1, __prefsContract: 2 });
check('无代次旧库首笔 v2 写入成功并落盘代次', vOldWrite.obj.ok === true && vOldWrite.obj.rev === 3 &&
	!!JSON.parse(vOld.files.get(PREF)).__writer.storeEpoch, JSON.stringify(vOldWrite.obj));
const vOldAfter = v2get(vOld).obj.storeEpoch;
check('落盘后 GET 回同一个号', vOldAfter === vOldRead1, String(vOldAfter));

// 带号库写成功后被换成无代次的同 rev 旧文件：旧号必须失效（第三十七批 P2#1）
const vRep = makeFs();
vRep.files.set(PREF, JSON.stringify({ enabled: false, prefsRev: 2, __writer: { epoch: 'e0', seq: 1, rev: 2 } }));
const repEpoch = v2get(vRep).obj.storeEpoch;
const repWrite = v2post(vRep, { enabled: true, __prefsInstance: 'pi-inst-A', __prefsStoreEpoch: repEpoch, __prefsBaseRev: 2, __prefsEpoch: 'pR1', __prefsSeq: 1, __prefsContract: 2 });
check('带号旧库先写入成功并落盘代次', repWrite.obj.ok === true && repWrite.obj.rev === 3 &&
	!!JSON.parse(vRep.files.get(PREF)).__writer.storeEpoch, JSON.stringify(repWrite.obj));
vRep.files.set(PREF, JSON.stringify({ enabled: false, prefsRev: 2, __writer: { epoch: 'e0', seq: 1, rev: 2 } }));
const repEpoch2 = v2get(vRep).obj.storeEpoch;
check('带号库被换成无代次文件后换号', !!repEpoch2 && repEpoch2 !== repEpoch, `${repEpoch} -> ${repEpoch2}`);
const repReplay = v2post(vRep, { enabled: true, __prefsInstance: 'pi-inst-A', __prefsStoreEpoch: repEpoch, __prefsBaseRev: 2, __prefsEpoch: 'pR2', __prefsSeq: 1, __prefsContract: 2 });
check('换号后旧号写入被拒、导入库保持', repReplay.obj.ok === false && repReplay.obj.storeChanged === true &&
	JSON.parse(vRep.files.get(PREF)).enabled === false, JSON.stringify(repReplay.obj));
check('换号后 GET 稳定', v2get(vRep).obj.storeEpoch === repEpoch2);

// 第四十八批：种子清理 EPERM 时，带号库仍可用，空库旧号仍不能重放。
const seedFile = PREF + '.epoch';
const retiredFile = seedFile + '.retired';
const payloadFor = (snap) => ({
	enabled: true, __prefsInstance: snap.instanceId, __prefsStoreEpoch: snap.storeEpoch, __prefsBaseRev: snap.rev,
});

const importStore = makeFs();
const importedEmpty = v2get(importStore).obj;
importStore.files.set(PREF, JSON.stringify({
	enabled: false, prefsRev: 2, __writer: { rev: 10, storeEpoch: 'se-import' },
}));
importStore.failUnlink.add(seedFile);
const imported = v2get(importStore);
const importedSave = v2post(importStore, payloadFor(imported.obj));
check('带号库旁的种子拒绝 unlink，v2 GET/POST 仍按 prefs.json 成功',
	imported.status === 200 && imported.obj.storeEpoch === 'se-import' && imported.obj.rev === 10 &&
	importedSave.status === 200 && importedSave.obj.ok && importedSave.obj.rev === 11 &&
	importStore.files.has(seedFile) && importStore.files.has(retiredFile));
importStore.files.delete(PREF);
const postImport = v2get(importStore).obj;
const importedReplay = v2post(importStore, payloadFor(importedEmpty)).obj;
check('导入库删除后，持久失效标记挡住仍留在磁盘的旧空库号',
	postImport.status === 'missing' && postImport.storeEpoch !== importedEmpty.storeEpoch &&
	importedReplay.storeChanged === true && !importStore.files.has(PREF));

const blockedSeed = makeFs();
const blockedEmpty = v2get(blockedSeed).obj;
blockedSeed.failUnlink.add(seedFile);
const blockedFirst = v2post(blockedSeed, payloadFor(blockedEmpty)).obj;
check('空库种子 EPERM 时可先持久失效再完成首写，代次沿用',
	blockedFirst.ok && blockedFirst.rev === 1 && blockedFirst.storeEpoch === blockedEmpty.storeEpoch &&
	blockedSeed.files.has(seedFile) && blockedSeed.files.has(retiredFile));

const rollbackSeed = makeFs();
const rollbackEmpty = v2get(rollbackSeed).obj;
rollbackSeed.failUnlink.add(seedFile);
rollbackSeed.failRenameTo.add(PREF);
const rollbackFailed = v2post(rollbackSeed, payloadFor(rollbackEmpty)).obj;
const rolledBack = v2get(rollbackSeed).obj;
check('种子标记后偏好 rename 失败，旧空库代次可重试',
	rollbackFailed.status === 'write_error' && !rollbackSeed.files.has(PREF) &&
	rolledBack.storeEpoch === rollbackEmpty.storeEpoch && !rollbackSeed.files.has(retiredFile));

const noRetirement = makeFs();
const noRetirementEmpty = v2get(noRetirement).obj;
noRetirement.failUnlink.add(seedFile);
noRetirement.failWrite.add(retiredFile);
check('删除与持久失效都失败时，首写停在旧库',
	v2post(noRetirement, payloadFor(noRetirementEmpty)).obj.status === 'write_error' && !noRetirement.files.has(PREF));
noRetirement.files.set(PREF, JSON.stringify({ prefsRev: 2, __writer: { rev: 5, storeEpoch: 'se-numbered' } }));
const noRetirementFound = v2get(noRetirement).obj;
const noRetirementSave = v2post(noRetirement, payloadFor(noRetirementFound)).obj;
check('编号库即使连失效标记都写不进去，仍可读写',
	noRetirementFound.storeEpoch === 'se-numbered' && noRetirementSave.ok && noRetirementSave.rev === 6);
noRetirement.files.delete(PREF);
check('已见过编号库的宿主即使未写出失效标记，也不复用旧种子',
	v2get(noRetirement).obj.storeEpoch !== noRetirementEmpty.storeEpoch);

for (const rest of ['voice-prefs', 'voice-prefs-v2']) {
	const fsx = makeFs();
	const responses = ['null', '[]', '"prefs"', '42'].map(body => callRoute(fsx, {
		rest, method: 'POST', body
	}));
	check(rest + ' 拒绝非对象的 JSON 请求体且不写盘',
		responses.every(res => res.status === 400) && fsx.calls.write === 0);
}

deadline.disarm();
const bad = results.filter((r) => !r.ok);
require('./_done.cjs')(results.length - bad.length, bad.length);
