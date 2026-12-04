const path = require('path');
const fs = require('fs');

const ROOT = path.resolve(__dirname, '..');
const client = fs.readFileSync(path.join(ROOT, 'lib/client.js'), 'utf8').replace(/\r\n/g, '\n');

let pass = 0;
let fail = 0;
const check = (name, cond, extra) => {
  const tail = extra === undefined ? '' : ' — ' + extra;
  if (cond) { pass += 1; console.log('PASS ' + name + tail); }
  else { fail += 1; console.log('FAIL ' + name + tail); }
};

const deadline = require('./_deadline.cjs');
deadline.arm(20000, 'test-voice-stop');

const start = client.indexOf('const playWebLine = (line, guard, via) => {');
const endMark = '/** 按场景/标签挑一句官方原声';
const end = client.indexOf(endMark, start);
check('能切出播放入口 playWebLine', start > 0 && end > start, `${start}/${end}`);
const src = client.slice(start, client.lastIndexOf('};', end) + 2);

check('playing 监听没有 once（二次缓冲也要核撤权）',
  /audio\.addEventListener\("playing"[\s\S]*?audio\.addEventListener\("loadedmetadata"/.test(src) &&
  !/\}, \{ once: true \}\);\n\t\t\taudio\.addEventListener\("loadedmetadata"/.test(src));

check('玩家起身前先核本次播放的 seq（error 与 play().catch）',
  (src.match(/if \(seq !== wvSeqRef\.current\) return;/g) || []).length === 2,
  String((src.match(/if \(seq !== wvSeqRef\.current\) return;/g) || []).length));

/** 一条可控的假音频：play() 的决议由用例自己推迟 */
function makeHost(sharedIn, opts) {
  const shared = sharedIn || { autoPaused: false, revokeSeq: 0 };
  const audios = [];
  const pending = [];
  class FakeAudio {
    constructor(url) {
      this.url = url;
      this.paused = false;
      this.ended = false;
      this.duration = 3;
      this.volume = 1;
      this.__webGuardCancelled = false;
      this.listeners = Object.create(null);
      audios.push(this);
      this._playPromise = new Promise((res, rej) => { pending.push({ res, rej }); });
    }
    addEventListener(type, fn, opts) {
      /* 真支持 once：第二十八批的二次缓冲回归如果被恢复成 once，行为断言要能直接看到 */
      const once = !!(opts && opts.once);
      const wrapped = (ev) => { if (once) this.removeEventListener(type, wrapped); fn(ev); };
      (this.listeners[type] = this.listeners[type] || []).push(wrapped);
    }
    removeEventListener(type, fn) {
      const list = this.listeners[type] || [];
      const i = list.indexOf(fn);
      if (i >= 0) list.splice(i, 1);
    }
    pause() { this.paused = true; }
    play() { return this._playPromise; }
    emit(type) { for (const fn of (this.listeners[type] || []).slice()) fn(); }
  }
  const refs = {
    audio: { current: null },
    seq: { current: 0 },
    guard: { current: null },
    blocked: { current: false },
    blockedRevoke: { current: null },
    autoEpoch: { current: 0 },
    source: { current: null },
    recent: { current: [] },
    prefs: { current: { voiceLang: 'zh', subLang: 'zh' } },
    bubbleTimer: { current: null }
  };
  const timers = [];
  const api = new Function(
    'webLineFile', 'webLineText', 'webLineKey', 'wvPrefsRef', 'wvRecentRef', 'wvAudioRef', 'wvSeqRef',
    'wvAudioGuardRef', 'wvBlockedRef', 'wvBlockedRevokeRef', 'wvAutoVoiceEpochRef', 'wvAudioSourceRef', 'Audio', 'WEB_VOICE_API', 'webEffectiveVolume', 'triggerWhisper',
    'whisperSubtitleEl', 'trackWhisperSubtitleAudio', 'extendWhisperSubtitle', 'whisperBubbleTimerRef',
    'window', 'console', 'setWhisperBubbleOn', 'webPrefsShared', 'webAutoVoiceAllowed',
    src + '\nreturn playWebLine;'
  )(
    () => 'zh/01.ogg', () => ((opts && typeof opts.text === 'string') ? opts.text : ''), () => 'n:01.ogg', refs.prefs, refs.recent, refs.audio, refs.seq,
    refs.guard, refs.blocked, refs.blockedRevoke, refs.autoEpoch, refs.source, FakeAudio, '', () => 0.5, (opts && opts.whisper) || (() => {}), null, () => {}, (opts && opts.extend) || (() => {}),
    refs.bubbleTimer, { setTimeout(fn, ms) { timers.push({ fn, ms }); return timers.length; }, clearTimeout() {} },
    { log() {}, warn() {} }, (opts && opts.bubble) || (() => {}), shared, () => !shared.autoPaused
  );
  return { api, refs, audios, pending, timers };
}

const tick = () => new Promise((r) => setTimeout(r, 0));

const gesMark = client.indexOf('const onGesture = () => {');
const gesStart = client.lastIndexOf('useEffect(() => {', gesMark);
const gesEnd = client.indexOf('\t\t}, [cfg.display]);', gesMark) + '\t\t}, [cfg.display]);'.length;
const gesSrc = client.slice(gesStart, gesEnd);
check('能切出手势补播的接线 effect', gesStart > 0 && gesEnd > gesStart, `${gesStart}/${gesEnd}`);
/** 手势补播：只跑接线 effect，点按次数与开口次数由用例观察 */
function makeGestureHost(shared, refs) {
  const handlers = [];
  const calls = [];
  const doc = {
    addEventListener(type, fn) { if (type === 'pointerdown') handlers.push(fn); },
    removeEventListener(type, fn) { const i = handlers.indexOf(fn); if (i >= 0) handlers.splice(i, 1); }
  };
  new Function('useEffect', 'cfg', 'wvBlockedRef', 'wvBlockedRevokeRef', 'wvLoadedRef', 'webAutoVoiceAllowed', 'webAutoVoice', 'webSceneByClock', 'document', 'webPrefsShared',
    gesSrc + '\nreturn null;')((fn) => { fn(); }, { display: 'web' }, refs.blocked, refs.blockedRevoke, { current: true },
    () => !shared.autoPaused, (source) => calls.push(source), () => 'clear', doc, shared);
  return { fire: () => handlers.slice().forEach((fn) => fn()), calls };
}

/** 模拟 stopWebVoice 的三步（seq 换代 + 标取消 + 摘引用） */
function stopLike(refs) {
  refs.seq.current += 1;
  if (refs.audio.current) {
    refs.audio.current.__webGuardCancelled = true;
    try { refs.audio.current.pause(); } catch (e) {}
    refs.audio.current = null;
  }
  refs.guard.current = null;
  refs.blocked.current = false;
}

(async () => {
  try {
    // 1) 正常被拦：play() 拒了、号还在，记补播标记
    const h1 = makeHost();
    h1.api({ t: { zh: 'a' }, f: { zh: 'zh/01.ogg' } });
    h1.pending[0].rej(new Error('NotAllowedError'));
    await tick();
    check('自动播放被拦时记下补播标记', h1.refs.blocked.current === true);

    // 2) 播放中途被 stopWebVoice 换代：迟到的拒绝不许重新挂起补播（6.2sol 第十四批复核 3）
    const h2 = makeHost();
    h2.api({ t: { zh: 'a' }, f: { zh: 'zh/01.ogg' } });
    stopLike(h2.refs);
    h2.pending[0].rej(new Error('AbortError'));
    await tick();
    check('换代后迟到的拒绝不重新挂起补播', h2.refs.blocked.current === false,
      `blocked=${h2.refs.blocked.current}`);

    // 3) 同一个顺序换成 error 事件
    const h3 = makeHost();
    h3.api({ t: { zh: 'a' }, f: { zh: 'zh/01.ogg' } });
    stopLike(h3.refs);
    h3.audios[0].emit('error');
    await tick();
    check('换代后迟到的 error 事件也不挂起补播', h3.refs.blocked.current === false,
      `blocked=${h3.refs.blocked.current}`);

    // 4) 对照：号没换代时 error 仍要记
    const h4 = makeHost();
    h4.api({ t: { zh: 'a' }, f: { zh: 'zh/01.ogg' } });
    h4.audios[0].emit('error');
    await tick();
    check('号仍有效时播放失败照常记补播', h4.refs.blocked.current === true);

    // 5) 结构：stopWebVoice 换代时把在途音频标成已取消
    const stopMark = client.indexOf('const stopWebVoice = () => {');
    const stopEnd = client.indexOf('};', stopMark) + 2;
    const stopSrc = client.slice(stopMark, stopEnd);
    check('stopWebVoice 先把在途音频标成已取消', stopSrc.indexOf('__webGuardCancelled = true') > 0);
    check('stopWebVoice 同时清补播标记', stopSrc.indexOf('wvBlockedRef.current = false') > 0);


    // 6) 另一句接替（只换代次、不打取消标记）：迟到的拒绝/error 也不许重新挂起补播
    const h5 = makeHost();
    h5.api({ t: { zh: 'a' }, f: { zh: 'zh/01.ogg' } });
    h5.refs.seq.current += 1;
    h5.pending[0].rej(new Error('AbortError'));
    await tick();
    check('被另一句接替后，迟到的拒绝不重新挂起补播', h5.refs.blocked.current === false,
      `blocked=${h5.refs.blocked.current}`);
    const h6 = makeHost();
    h6.api({ t: { zh: 'a' }, f: { zh: 'zh/01.ogg' } });
    h6.refs.seq.current += 1;
    h6.audios[0].emit('error');
    await tick();
    check('被另一句接替后，迟到的 error 事件也不挂起补播', h6.refs.blocked.current === false,
      `blocked=${h6.refs.blocked.current}`);

    // 6.5) 交还网页自动语音的收尾 effect：换代 + 只停自动来源（6.2sol 第十五批复核 2）
    const hoStart = client.indexOf('useEffect(() => {\n\t\t\tif (cfg.display === "web" && webVoiceEnabled()) return;');
    const hoEnd = client.indexOf('}, [cfg.display, wvReady]);', hoStart) + '}, [cfg.display, wvReady]);'.length;
    check('能切出交还网页语音的收尾 effect', hoStart > 0 && hoEnd > hoStart, `${hoStart}/${hoEnd}`);
    const hoSrc = client.slice(hoStart, hoEnd);
    const runHandover = (source) => {
      const refs2 = { epoch: { current: 0 }, source: { current: source }, warm: { current: 0 }, warmed: { current: false } };
      let stop = 0;
      new Function('useEffect', 'cfg', 'wvReady', 'wvPrefsRef', 'wvAutoVoiceEpochRef', 'wvAudioSourceRef', 'wvWarmupRef', 'wvWarmedRef',
        'window', 'stopWebVoice',
        hoSrc + '\nreturn null;')((fn) => fn(), { display: 'both' }, 1, { current: { enabled: true } }, refs2.epoch, refs2.source,
        refs2.warm, refs2.warmed, { clearTimeout() {} }, () => { stop += 1; });
      return { refs2, stop };
    };
    const hoAuto = runHandover('auto');
    check('交还时自动来源的音频被停掉', hoAuto.stop === 1 && hoAuto.refs2.epoch.current === 1,
      `stop=${hoAuto.stop} epoch=${hoAuto.refs2.epoch.current}`);
    const hoManual = runHandover('manual');
    check('交还时手动点播的音频继续播', hoManual.stop === 0 && hoManual.refs2.epoch.current === 1,
      `stop=${hoManual.stop} epoch=${hoManual.refs2.epoch.current}`);
    /* 真机链路用：直接拿播放宿主自己的 refs 跑同一条收尾 effect，停播也落到同一条音频上 */
    const runHandoverOn = (host, source) => {
      host.refs.source.current = source;
      let stop = 0;
      new Function('useEffect', 'cfg', 'wvReady', 'wvPrefsRef', 'wvAutoVoiceEpochRef', 'wvAudioSourceRef', 'wvWarmupRef', 'wvWarmedRef',
        'window', 'stopWebVoice',
        hoSrc + '\nreturn null;')((fn) => fn(), { display: 'both' }, 1, { current: { enabled: true } }, host.refs.autoEpoch, host.refs.source,
        { current: 0 }, { current: true }, { clearTimeout() {} }, () => { stop += 1; stopLike(host.refs); });
      return stop;
    };

    // 7) 自动路径的迟到失败还要看装载轮次：交还网页语音后，早先那轮的失败随轮次失效
    const h7 = makeHost();
    h7.api({ t: { zh: 'a' }, f: { zh: 'zh/01.ogg' } }, null, 'auto');
    h7.refs.autoEpoch.current += 1;
    h7.pending[0].rej(new Error('AbortError'));
    await tick();
    check('交还语音后早先那轮的迟到拒绝随轮次失效', h7.refs.blocked.current === false,
      `blocked=${h7.refs.blocked.current}`);
    check('自动路径的迟到失败先核装载轮次',
      (src.match(/autoEpoch !== wvAutoVoiceEpochRef\.current/g) || []).length === 2,
      String((src.match(/autoEpoch !== wvAutoVoiceEpochRef\.current/g) || []).length));

    // 8) 手动点的天气：899ms 切双端与 900ms 已开口再切，行为必须一致（6.2sol 第十六批 P2-3）
    const voiceStart = client.indexOf('const playWebVoice = (scene, label, guard, via) => {');
    const busyStart = client.indexOf('const webVoiceBusy = () => {', voiceStart);
    const autoStart = client.indexOf('const webAutoVoice = (source, scene, label, guard, via) => {');
    const autoEnd = client.indexOf('const stopWebVoice = () => {', autoStart);
    const speakStart = client.indexOf('const speakWebWeather = async () => {');
    const relocStart = client.indexOf('const relocateWebWeather = async () => {', speakStart);
    const speakEnd = client.lastIndexOf('};', relocStart) + 2;
    check('能切出天气起播的真实实现（playWebVoice / webAutoVoice / speakWebWeather）',
      voiceStart > 0 && busyStart > voiceStart && autoStart > busyStart && autoEnd > autoStart && speakStart > 0 && speakEnd > speakStart,
      `${voiceStart}/${busyStart}/${autoStart}/${autoEnd}/${speakStart}/${speakEnd}`);
    const wVoiceSrc = client.slice(voiceStart, busyStart);
    const wAutoSrc = client.slice(busyStart, autoEnd);
    const wSpeakSrc = client.slice(speakStart, speakEnd);

    const makeClock = () => {
      let now = 0;
      const q = [];
      return {
        setTimeout(fn, ms) { q.push({ at: now + (ms || 0), fn, id: q.length }); return q.length; },
        clearTimeout(id) { const e = q.find((x) => x.id === id); if (e) e.fn = null; },
        pending() { return q.filter((e) => e.fn).length; },
        advance(ms) {
          now += ms;
          for (const e of q.slice()) if (e.fn && e.at <= now) { e.fn(); e.fn = null; }
        }
      };
    };
    const makeWeatherHost = () => {
      const h = makeHost();
      const clock = makeClock();
      const state = { show: 0, whispers: [] };
      const fetchQ = [];
      const api = new Function(
        'playWebLine', 'webPickLine', 'wvIndexRef', 'wvPrefsRef', 'wvRecentRef', 'wvAudioRef', 'wvAudioGuardRef',
        'wvAutoVoiceEpochRef', 'wvAudioSourceRef', 'window', 'console', 'triggerWhisper',
        'bumpWebWeatherShow', 'webCardShowRef', 'webDropStaleAudio', 'webFetchWeather', 'ownsWebWeatherShow',
        'webCityRef', 'bumpWvCity', 'webWeatherSummary', 'WEB_WEATHER_LABELS',
        'webThinkingText', 'webFailText', 'webLocatedNoForecastText',
        wVoiceSrc + '\n' + wAutoSrc + '\n' + wSpeakSrc + '\nreturn { speakWebWeather, webAutoVoice };'
      )(
        h.api,
        () => ({ t: { zh: '晴天' }, f: { zh: 'zh/weather.ogg' } }),
        { current: { lines: [], skins: [] } },
        h.refs.prefs, h.refs.recent, h.refs.audio, h.refs.guard, h.refs.autoEpoch, h.refs.source,
        { setTimeout: (fn, ms) => clock.setTimeout(fn, ms), clearTimeout: (id) => clock.clearTimeout(id) },
        { log() {}, warn() {} },
        (text) => state.whispers.push(text),
        () => (state.show += 1),
        { current: 0 },
        () => {},
        () => { const d = { p: null, res: null }; d.p = new Promise((r) => { d.res = r; }); fetchQ.push(d); return d.p; },
        (gen) => gen === state.show,
        { current: '' },
        () => {},
        () => '晴，适合出门。',
        { clear: 'today-clear' },
        () => '让我看看今天的天气…',
        () => '问不到天气。',
        (city) => '我看到你在' + city + '。'
      );
      return { h, clock, api, fetchQ, state };
    };
    const speakWeatherOnce = async (host) => {
      const p = host.api.speakWebWeather();
      await tick();
      host.fetchQ[0].res({ city: '上海', kind: 'clear', temp: 21 });
      await p;
      await tick();
    };

    // 8.1 899ms 切双端：交还先跑，天气还没起播；900ms 起播后仍按手动来源继续
    const W899 = makeWeatherHost();
    await speakWeatherOnce(W899);
    check('天气说得出口后先挂 900ms 起播', W899.clock.pending() === 1, `timers=${W899.clock.pending()}`);
    const stop899 = runHandoverOn(W899.h, W899.h.refs.source.current);
    check('899ms 切双端时天气还没起播', W899.h.audios.length === 0 && stop899 === 0,
      `audios=${W899.h.audios.length} stop=${stop899}`);
    W899.clock.advance(900);
    await tick();
    check('899ms 切双端后天气按手动来源起播', W899.h.audios.length === 1 && W899.h.refs.source.current === 'manual',
      `audios=${W899.h.audios.length} source=${W899.h.refs.source.current}`);
    check('899ms 切双端后天气声没被掐掉', W899.h.audios.length === 1 && W899.h.audios[0].paused === false);

    // 8.2 900ms 已开口再切双端：同一条播报不许被当场暂停
    const W900 = makeWeatherHost();
    await speakWeatherOnce(W900);
    W900.clock.advance(900);
    await tick();
    check('900ms 天气已起播且来源 manual', W900.h.audios.length === 1 && W900.h.refs.source.current === 'manual',
      `audios=${W900.h.audios.length} source=${W900.h.refs.source.current}`);
    const stop900 = runHandoverOn(W900.h, W900.h.refs.source.current);
    check('900ms 已开口再切双端也不掐天气', stop900 === 0 && W900.h.audios[0].paused === false,
      `stop=${stop900} paused=${W900.h.audios[0].paused}`);

    // 9) 缓冲中的自动语音被暂停：已经交给播放器的这条要在开口时撤权（6.2sol 第二十三批复核 P2-6）
    const sharedMute = { autoPaused: true };
    const hMute = makeHost(sharedMute);
    hMute.api({ t: { zh: 'a' }, f: { zh: 'zh/01.ogg' } });
    hMute.audios[0].emit('playing');
    check('暂停后缓冲中的自动语音在开口时被撤', hMute.audios[0].paused === true, `paused=${hMute.audios[0].paused}`);
    check('撤权后标记为守卫取消', hMute.audios[0].__webGuardCancelled === true);
    const sharedOk = { autoPaused: false };
    const hOk = makeHost(sharedOk);
    hOk.api({ t: { zh: 'a' }, f: { zh: 'zh/01.ogg' } });
    hOk.audios[0].emit('playing');
    check('未暂停时正常起播不受影响', hOk.audios[0].paused === false, `paused=${hOk.audios[0].paused}`);

    // 10) 跨过一次暂停的缓冲音频：恢复后旧实例仍要作废（6.2sol 第二十五批复核 P2-4）
    const sharedRev = { autoPaused: false, revokeSeq: 0 };
    const hRev = makeHost(sharedRev);
    hRev.api({ t: { zh: 'a' }, f: { zh: 'zh/01.ogg' } });
    sharedRev.revokeSeq = 1;
    sharedRev.autoPaused = false;
    hRev.audios[0].emit('playing');
    check('跨过一次暂停的缓冲音频仍被撤权', hRev.audios[0].paused === true, `paused=${hRev.audios[0].paused}`);
    const sharedRev2 = { autoPaused: false, revokeSeq: 1 };
    const hRev2 = makeHost(sharedRev2);
    hRev2.api({ t: { zh: 'a' }, f: { zh: 'zh/01.ogg' } });
    hRev2.audios[0].emit('playing');
    check('暂停之后新建的自动语音照常起播', hRev2.audios[0].paused === false, `paused=${hRev2.audios[0].paused}`);

    // 11) 同一音频二次缓冲：每次 playing 都要核撤权号（6.2sol 第二十八批复核 4）
    const sharedTwice = { autoPaused: false, revokeSeq: 0 };
    const hTwice = makeHost(sharedTwice);
    hTwice.api({ t: { zh: 'a' }, f: { zh: 'zh/01.ogg' } });
    hTwice.audios[0].emit('playing');
    check('第一次 playing 放行', hTwice.audios[0].paused === false);
    sharedTwice.revokeSeq = 1;
    hTwice.audios[0].emit('playing');
    check('二次缓冲的旧音频仍被撤权', hTwice.audios[0].paused === true, `paused=${hTwice.audios[0].paused}`);
    const sharedManual = { autoPaused: false, revokeSeq: 1 };
    const hManual = makeHost(sharedManual);
    hManual.api({ t: { zh: 'a' }, f: { zh: 'zh/01.ogg' } }, null, 'manual');
    sharedManual.revokeSeq = 2;
    hManual.audios[0].emit('playing');
    check('手动点播不因撤权号被停', hManual.audios[0].paused === false, `paused=${hManual.audios[0].paused}`);

    // 12) 撤权后的迟到元数据与 2.6 秒兜底都不能再挂字幕（6.2sol 第二十八批复核 5）
    const sharedMetaOk = { autoPaused: false, revokeSeq: 0 };
    let metaOkShown = 0;
    const hMetaOk = makeHost(sharedMetaOk, { text: 'a', whisper: () => { metaOkShown += 1; } });
    hMetaOk.api({ t: { zh: 'a' }, f: { zh: 'zh/01.ogg' } });
    hMetaOk.audios[0].emit('loadedmetadata');
    check('未撤权时元数据照常弹字幕', metaOkShown === 1, `n=${metaOkShown}`);
    const sharedMeta = { autoPaused: false, revokeSeq: 0 };
    let metaShown = 0;
    const hMeta = makeHost(sharedMeta, { text: 'a', whisper: () => { metaShown += 1; } });
    hMeta.api({ t: { zh: 'a' }, f: { zh: 'zh/01.ogg' } });
    sharedMeta.revokeSeq = 1;
    hMeta.audios[0].emit('loadedmetadata');
    check('撤权后晚到的元数据不弹字幕', metaShown === 0, `n=${metaShown}`);
    const sharedFallback = { autoPaused: false, revokeSeq: 0 };
    let fallbackShown = 0;
    const hFallback = makeHost(sharedFallback, { text: 'a', whisper: () => { fallbackShown += 1; } });
    hFallback.api({ t: { zh: 'a' }, f: { zh: 'zh/01.ogg' } });
    const timer2600 = hFallback.timers.find((t) => t.ms === 2600);
    check('兜底定时器已挂上', !!timer2600, String(hFallback.timers.map((t) => t.ms).join(',')));
    sharedFallback.revokeSeq = 1;
    timer2600.fn();
    check('撤权后 2.6 秒兜底不弹字幕', fallbackShown === 0, `n=${fallbackShown}`);
    const sharedFallbackOk = { autoPaused: false, revokeSeq: 0 };
    let fallbackOkShown = 0;
    const hFallbackOk = makeHost(sharedFallbackOk, { text: 'a', whisper: () => { fallbackOkShown += 1; } });
    hFallbackOk.api({ t: { zh: 'a' }, f: { zh: 'zh/01.ogg' } });
    hFallbackOk.timers.find((t) => t.ms === 2600).fn();
    check('未撤权时兜底照常弹字幕', fallbackOkShown === 1, `n=${fallbackOkShown}`);

    // 13) 撤权后旧音频的失败不能登记补播（6.2sol 第二十八批复核 3）
    const sharedG3 = { autoPaused: false, revokeSeq: 0 };
    let g3Shown = 0;
    const hG3 = makeHost(sharedG3, { text: 'a', whisper: () => { g3Shown += 1; } });
    hG3.api({ t: { zh: 'a' }, f: { zh: 'zh/01.ogg' } });
    sharedG3.revokeSeq = 1;
    hG3.audios[0].emit('error');
    await tick();
    check('撤权后旧音频失败不弹字幕', g3Shown === 0, `n=${g3Shown}`);
    const g3 = makeGestureHost(sharedG3, hG3.refs);
    g3.fire();
    await tick();
    check('撤权后旧音频失败不登记补播', g3.calls.length === 0, `calls=${g3.calls.length}`);

    const sharedC3 = { autoPaused: false, revokeSeq: 0 };
    const hC3 = makeHost(sharedC3, { text: 'a' });
    hC3.api({ t: { zh: 'a' }, f: { zh: 'zh/01.ogg' } });
    hC3.audios[0].emit('error');
    await tick();
    const g3c = makeGestureHost(sharedC3, hC3.refs);
    sharedC3.revokeSeq = 1;
    g3c.fire();
    await tick();
    check('登记补播之后又撤权：这次补播作废', g3c.calls.length === 0, `calls=${g3c.calls.length}`);

    // 14) 迟到元数据不能把已收起的字幕重新挂回来（同批复核 4）
    const sharedM4 = { autoPaused: false, revokeSeq: 0 };
    let m4Ext = 0;
    let m4Shown = 0;
    const hM4 = makeHost(sharedM4, { text: 'a', whisper: () => { m4Shown += 1; }, extend: () => { m4Ext += 1; } });
    hM4.api({ t: { zh: 'a' }, f: { zh: 'zh/01.ogg' } });
    hM4.timers.find((t) => t.ms === 2600).fn();
    check('兜底先挂上字幕', m4Shown === 1, `n=${m4Shown}`);
    sharedM4.revokeSeq = 1;
    hM4.audios[0].emit('loadedmetadata');
    await tick();
    check('撤权后迟到的元数据不再续字幕', m4Ext === 0, `ext=${m4Ext}`);
    const sharedM5 = { autoPaused: false, revokeSeq: 0 };
    let m5Ext = 0;
    const hM5 = makeHost(sharedM5, { text: 'a', extend: () => { m5Ext += 1; } });
    hM5.api({ t: { zh: 'a' }, f: { zh: 'zh/01.ogg' } });
    hM5.timers.find((t) => t.ms === 2600).fn();
    hM5.audios[0].emit('loadedmetadata');
    await tick();
    check('未撤权时元数据照常续字幕', m5Ext === 1, `ext=${m5Ext}`);

    // 15) 手动点播失败不登记补播（6.2sol 第二十九批复核 3）
    const hMan = makeHost({ autoPaused: false, revokeSeq: 0 }, { text: 'a' });
    hMan.api({ t: { zh: 'a' }, f: { zh: 'zh/01.ogg' } }, null, 'manual');
    hMan.audios[0].emit('error');
    await tick();
    check('手动 error 不登记补播', hMan.refs.blocked.current === false, `blocked=${hMan.refs.blocked.current}`);
    const hMan2 = makeHost({ autoPaused: false, revokeSeq: 0 }, { text: 'a' });
    hMan2.api({ t: { zh: 'a' }, f: { zh: 'zh/01.ogg' } }, null, 'manual');
    hMan2.pending[0].rej(new Error('NotAllowedError'));
    await tick();
    check('手动 play() 被拒也不登记补播', hMan2.refs.blocked.current === false, `blocked=${hMan2.refs.blocked.current}`);
    const hAuto15 = makeHost({ autoPaused: false, revokeSeq: 0 }, { text: 'a' });
    hAuto15.api({ t: { zh: 'a' }, f: { zh: 'zh/01.ogg' } });
    hAuto15.pending[0].rej(new Error('NotAllowedError'));
    await tick();
    check('自动 play() 被拒仍登记补播（正向）', hAuto15.refs.blocked.current === true, `blocked=${hAuto15.refs.blocked.current}`);

    deadline.disarm();
  } catch (err) {
    check('用例过程没有抛错', false, String((err && err.stack) || err));
    deadline.disarm();
  }
  require('./_done.cjs')(pass, fail);
})();
