// preload 桥：只暴露窗口控制原语——
//   - setBounds：宠物窗口逐帧跟随（renderer 上报包围盒的屏幕坐标，主进程 setContentBounds）。
//     x/y/width/height = 窗口内容区坐标（用于移动窗口）；boxX/boxY = 宠物包围盒左上角
//     （工作区坐标）——碰撞站场必须用包围盒坐标，不能用窗口坐标（窗口 = 包围盒 + 四周外扩 margin，
//     差半只宠物宽，会让跨窗碰撞检测整体错位）。
//     size/bottomPad = 碰撞站场登记用（静止宠物只发 set-bounds，靠它带上尺寸才能被其它
//     飞行宠物撞到）；vx/vy = 当前速度（飞行中实时值，静止/拖拽 = 0）。
//     marginL/marginT = 窗口左右/上余量（DIP）——主进程算宠物身体命中区要用。**不能再省**：
//     上边距按气泡最大高度加高后余量不再四边相等，主进程按「窗口宽/4」反推会让命中区整体偏上。
//   - setInteractive：点击穿透翻转——窗口默认整窗穿透（透明像素不挡下层应用），
//     renderer 在光标进/出宠物身体命中区时上报，主进程 setIgnoreMouseEvents 翻转。
//   - setInputBusy：**我正在用这个窗口的鼠标输入**（拖拽中 / 菜单开着 / 对话弹窗开着），
//     由渲染端上报。主进程光看光标位置与窗口位移分不清"拖拽跟手"和"漫游/抛掷"，而渲染端知道。
//     busy 期间主进程的兜底通道**绝不翻回穿透**（一旦翻回，渲染端正在用的 window 级
//     pointermove/pointerup 就断了：宠物会按旧速度飞出去，连松手的 pointerup 都收不到）。
//     只在状态翻转时发一次（幂等，不逐帧）。
//   - 宠物间碰撞（跨窗，主进程 broker）：
//       reportFlight：飞行中每 ~30ms 上报自己的状态（位置/速度/尺寸）→ 主进程汇聚并广播；
//       onFlightStates：订阅主进程广播的全量宠物状态（碰撞检测用其它宠物的最新位置/速度）；
//       reportCollide：飞行方提交双端冲量，主进程按接触关系确认后分别发给两窗；
//       onPetHit：订阅「你被撞了」→ 用新初速 startThrow 抛出去（与浏览器 onHit 同语义）。
//     D2：setBounds 的 12 个字段逐项比较，与上次**发送成功**的值完全相同就不再穿过 IPC
//     （首帧/确实变化仍发）；缓存只在本窗口 preload 实例内，跨窗不共享。reportFlight、
//     显示器热更新、重新订阅/页面重建都会先作废缓存，保证主进程不会停在旧几何上。
const { contextBridge, ipcRenderer } = require('electron');

// 逐字段比较用字段表（不用 JSON.stringify/拼接：每帧调用，别给 GC 添垃圾）
const BOUNDS_FIELDS = ['x', 'y', 'width', 'height', 'boxX', 'boxY', 'size', 'bottomPad', 'vx', 'vy', 'marginL', 'marginT'];

// 上一次成功发出的边界参数；null = 没有可用缓存（首帧、已作废、上次输入不可比较）
let lastSentBounds = null;

// 只在主进程确认身体已经分开、拒绝过期提案或对方关窗时解除。
// 同一窗口上重复的 rAF 不再把相同接触反复送过 IPC。
const pendingContacts = new Set();
ipcRenderer.on('pet:contact-end', (_event, id) => pendingContacts.delete(id));

function boundsCacheable(next) {
  for (const key of BOUNDS_FIELDS) {
    if (!Number.isFinite(next[key])) return false;
  }
  return true;
}

function sameBounds(a, b) {
  if (!a) return false;
  for (const key of BOUNDS_FIELDS) {
    if (a[key] !== b[key]) return false;
  }
  return true;
}

contextBridge.exposeInMainWorld('petBridge', {
  setBounds(x, y, width, height, boxX, boxY, size, bottomPad, vx, vy, marginL, marginT) {
    const next = { x, y, width, height, boxX, boxY, size, bottomPad, vx, vy, marginL, marginT };
    // 缓存只含成功发送的有限数。同值时无需再对十二个字段逐个校验。
    if (sameBounds(lastSentBounds, next)) return;
    const cacheable = boundsCacheable(next);
    // 非法/不可比较的输入沿用原校验（照发，由主进程决定怎么收），但不写进缓存
    if (!cacheable) lastSentBounds = null;
    ipcRenderer.send('pet:set-bounds', next);
    // 发送成功才更新缓存：send 抛错时保留原缓存，重试同一组值仍会真的发出去
    if (cacheable) lastSentBounds = next;
  },
  // 设置面板打开时临时要一次窗口焦点：桌宠窗口用 showInactive 显示，渲染端 window.focus()
  // 拿不到焦点（实测 hasFocus 仍 false），Esc 键与 blur 都收不到，面板只能靠 ✕ 关。
  focusWindow() {
    ipcRenderer.send('pet:focus-window');
  },
  onWindowVisibility(cb) {
    ipcRenderer.on('pet:window-visible', (_event, visible) => cb(visible === true));
  },
  setInteractive(interactive) {
    ipcRenderer.send('pet:set-interactive', !!interactive);
  },
  // 忙碌态配合 setInputRegions：拖拽持续捕获，菜单/聊天框外仍可点击其它应用。
  setInputBusy(busy) {
    ipcRenderer.send('pet:input-busy', !!busy);
  },
  setInputRegions(input) {
    ipcRenderer.send('pet:input-regions', input);
  },
  // 右键菜单「打开网站」：主进程按宿主形态打开——桌面应用宿主唤起桌面窗口（dsh://open），否则系统默认浏览器打开 DSH 网站（等效网页 Ctrl+点击链接）
  openDshSite(url) {
    ipcRenderer.send('pet:open-site', { url });
  },
  // ---- 宠物间碰撞（跨窗 broker）----
  reportFlight(state) {
    // report-flight 会改主进程登记的状态，旧边界缓存不再可信
    lastSentBounds = null;
    ipcRenderer.send('pet:report-flight', state);
  },
  onFlightStates(cb) {
    // 订阅/重挂/页面重建先作废缓存，避免把重绑前的值当成已发过
    lastSentBounds = null;
    const listener = (_event, states) => cb(states);
    ipcRenderer.on('pet:flight-states', listener);
    // 监听器装好后的无载荷就绪信号：主进程只向本窗单播其它活宠当前状态
    // （did-finish-load 不能提前消耗唯一首帧，B3 热更新协议落地前用这条后备）
    ipcRenderer.send('pet:states-ready');
    return () => ipcRenderer.removeListener('pet:flight-states', listener);
  },
  reportCollide(targetId, vx, vy, rebound) {
    if (rebound !== undefined && pendingContacts.has(targetId)) return false;
    const result = { targetId, vx, vy };
    if (rebound !== undefined) result.rebound = rebound;
    ipcRenderer.send('pet:collide-result', result);
    if (rebound !== undefined) pendingContacts.add(targetId);
    return true;
  },
  onPetHit(cb) {
    const listener = (_event, payload) => cb(payload);
    ipcRenderer.on('pet:hit', listener);
    return () => ipcRenderer.removeListener('pet:hit', listener);
  },
  // 显示器热更新：分辨率/缩放变化、插拔屏、旋转后主进程重算桌面几何并推来
  // （{hull, areas, primaryIndex}，屏幕坐标）——渲染端就地重挂视口与边界。
  onDisplays(cb) {
    ipcRenderer.on('pet:displays', (_event, geo) => {
      // 显示器重布局：在调用渲染端回调之前作废缓存（即使回调里 applyDeskGeometry 返回 false，
      // 下一次同值 setBounds 也会真的发出去，由主进程按新几何重新落位）
      lastSentBounds = null;
      cb(geo);
    });
  },
  // ---- B3：显示位置热更新（只暴露窄接口：不透传 event/ipcRenderer/任意通道名） ----
  // 首次绑定上报：页面建成 sprite 并完成订阅后报告「当前页面准备好接 display 更新」。
  reportDisplayBound(petId, size) {
    ipcRenderer.send('pet:display-bound', { petId, size });
  },
  // 订阅主进程的 display 更新；返回解除函数，换页面（pagehide）或退出时撤订阅。
  onDisplayUpdate(cb) {
    const listener = (_event, payload) => {
      if (typeof cb === 'function') cb(payload);
    };
    ipcRenderer.on('pet:display-update', listener);
    return () => ipcRenderer.removeListener('pet:display-update', listener);
  },
  // 应用结果确认：只有成功改完活跃 sprite 的显示字段后才报 ok=true；任何否定都报 false。
  reportDisplayApplied(seq, petId, ok) {
    ipcRenderer.send('pet:display-applied', { seq, petId, ok: ok === true });
  },
});
