/**
 * 哥伦比娅原声语音 · 桌宠旁挂脚本（v2）
 *
 * 放在 dsh-pet 的 runtime/electron-helper/voice/ 下，由 index.html 在 renderer.js 之后加载。
 * 宿主通过 pet:whisper 通知新气泡，语音和表情包也复用 PetSprite.showWhisper()。
 *
 * 三条发声路径：
 *   1) 普通对话回复按完整字幕和限定短语选 0–2 段短片。AI 碎碎念只显示气泡和可选配图。
 *   2) 原声碎碎念按时段和场景抽取原声台词或短片，播放时同步字幕。
 *   3) 手动：window.__columbinaVoice.whisper('night') / speak('谢谢你') 供排障与右键菜单使用。
 *
 * 回复先过 technical() 过滤，代码、命令、路径和报错保留文字。
 */
(function () {
  'use strict';
  if (window.__columbinaVoice) return;

  var bank = window.__COLUMBINA_VOICE;
  if (!bank || !bank.clips || !bank.clips.length) {
    console.warn('[columbina-voice] 没有找到语音索引 voice-index.js，语音功能关闭');
    return;
  }

  var SELF_SRC = (function () {
    return (document.currentScript && document.currentScript.src) || location.href;
  })();
  var CLIP_BASE = (function () {
    try {
      return new URL('clips/', SELF_SRC).href;
    } catch (e) {
      return 'clips/';
    }
  })();
  // 宿主模式沿用状态和偏好的桥接前缀。独立启动保留传入的 HTTP 地址及旧包内目录。
  var OFFICIAL_BASE = (function () {
    if (typeof BRIDGE !== 'undefined' && BRIDGE) return BASE + '/voice/official/';
    try {
      var cfgUrl = new URLSearchParams(location.search).get('configUrl');
      if (cfgUrl) return new URL('voice/official/', cfgUrl).href;
    } catch (e) { /* 走兜底 */ }
    try {
      return new URL('official/', SELF_SRC).href;
    } catch (e) {
      return 'official/';
    }
  })();
  /* 失败过的那几条原声文件：只降级这几条，别让一次 404 把整套原声永久否掉（第六批复核 3） */
  var failedOfficialFiles = Object.create(null);
  /* 每条失败记时间戳：自动播报冷却到期后允许再试，不设累计次数上限（6.2sol 第七批复核第 4 条） */
  var failedOfficialAt = Object.create(null);
  var OFFICIAL_RETRY_COOLDOWN_MS = 30000;
  /* 修复成功后清空：同一 helper 会话里第一次播失败，修好了不该还要重启才恢复（Astra 第二轮复核 2） */
  function clearFailedOfficialFiles() {
    for (var k in failedOfficialFiles) delete failedOfficialFiles[k];
    for (var t in failedOfficialAt) delete failedOfficialAt[t];
  }
  // 自检、修复和原声始终使用同一个通道。
  var API_BASE = (function () {
    try {
      return new URL('../..', OFFICIAL_BASE).href;
    } catch (e) {
      return '';
    }
  })();

  var VOLUME = 0.9;
  // 音量 / 静音：桌宠自己记一份（localStorage），右键菜单里改，不占用宿主设置面板的键位。
  var VOLUME_KEY = 'columbina-voice-volume-v1';
  var volumePref = VOLUME;
  var mutedPref = false;   // true = 静音（音量归零，不改 volumePref）
  var MAX_CLIPS = bank.maxClips || 2;
  var STABLE_MS = 550;        // 气泡文字稳定多久才认为「说完了」
  var COOLDOWN_MS = 1200;     // 两次念之间至少隔这么久
  var ANIM_INTERVAL_KEY = 'columbina-voice-anim-interval';
  // 单次动作最短播放时间。0 表示第一遍播完就切换。
  var ANIM_INTERVAL_CHOICES = [0, 1000, 2000, 3000, 5000, 8000, 12000, 20000, 30000, 45000, 60000];
  var animIntervalMs = 2000;
  var RECENT_MAX = 140;       // 记住最近念过哪些，避免重复

  // ---------- 三语（配音 / 字幕 / 菜单）与模型大小 ----------
  var LANGS = ['zh', 'ja', 'en'];
  var LANG_NAME = { zh: '中文', ja: '日本語', en: 'English' };
  var voiceLang = 'zh';
  var subLang = 'zh';
  var menuLang = 'zh';
  /** 设置面板自己的语言；空串 = 跟随「菜单」语言。 */
  var panelLang = '';
  var SCALE_MIN = 0.5;
  var SCALE_MAX = 3;
  var SCALE_CHOICES = [0.5, 0.75, 1, 1.25, 1.5, 2, 2.5, 3];
  var scalePref = 1;

  function normLang(v, fallback) {
    return (v === 'zh' || v === 'ja' || v === 'en') ? v : (fallback || 'zh');
  }

  /** 面板语言允许空串（跟随菜单）。 */
  function normPanelLang(v, fallback) {
    if (v === '') return '';
    return (v === 'zh' || v === 'ja' || v === 'en') ? v : (fallback === undefined ? '' : fallback);
  }

  function panelLangNow() { return panelLang || menuLang; }
  function panelTr(text) { return trText(text, panelLangNow()); }

  function clampScale(v) {
    var n = Number(v);
    if (!isFinite(n)) return 1;
    return Math.round(Math.min(SCALE_MAX, Math.max(SCALE_MIN, n)) * 100) / 100;
  }

  /** 面板语言的 {name} 占位模板（数字 / 时间不进字典）。 */
  function panelFmtArgs(template, args) {
    var out = String(panelTr(template));
    Object.keys(args).forEach(function (k) {
      out = out.split('{' + k + '}').join(String(args[k]));
    });
    return out;
  }


  // ---------- 索引视图 ----------
  var byId = new Map();
  var byLabel = new Map();
  var recent = [];
  var POOL_MIN_MS = 600;
  var POOL_MAX_MS = 4600;

  for (var i = 0; i < bank.clips.length; i++) {
    var row = bank.clips[i];
    var clip = {
      id: row[0],
      text: row[1],
      duration: row[2] || 0,
      labels: row[3] ? String(row[3]).split(',') : ['musing'],
      tones: row[4] ? String(row[4]).split(',') : [],
    };
    byId.set(clip.id, clip);
    for (var j = 0; j < clip.labels.length; j++) {
      var key = clip.labels[j];
      if (!byLabel.has(key)) byLabel.set(key, []);
      byLabel.get(key).push(clip);
    }
  }

  // 拼合句：字幕对齐后拼回的一整句（几段切片连着念，字幕是那句完整的话）
  var lineList = [];
  var rawLines = bank.lines || [];
  for (var li = 0; li < rawLines.length; li++) {
    var lrow = rawLines[li];
    if (!lrow) continue;
    var line = null;
    if (Array.isArray(lrow)) {
      // 旧格式：[ids, text, dur, labels, segments, file]（只有中文一条音频）
      if (!Array.isArray(lrow[0])) continue;
      var legacyFile = typeof lrow[5] === 'string' ? lrow[5] : '';
      if (!lrow[0].length && !legacyFile) continue;
      var legacyText = String(lrow[1] || '');
      if (!legacyText) continue;
      var legacyDur = lrow[2] || 0;
      var legacySegs = Array.isArray(lrow[4]) ? lrow[4] : null;
      line = {
        index: lineList.length,
        ids: lrow[0],
        label: '',
        tab: '',
        t: { zh: legacyText, ja: legacyText, en: legacyText },
        d: { zh: legacyDur, ja: legacyDur, en: legacyDur },
        f: { zh: legacyFile, ja: legacyFile, en: legacyFile },
        s: { zh: legacySegs, ja: legacySegs, en: legacySegs },
        labels: lrow[3] ? String(lrow[3]).split(',') : ['musing'],
      };
    } else {
      // v10：{ label, tab, t, d, f, s, labels }
      if (!lrow.t || !lrow.t.zh) continue;
      line = {
        index: lineList.length,
        ids: [],
        label: String(lrow.label || ''),
        tab: String(lrow.tab || ''),
        t: {
          zh: String(lrow.t.zh || ''),
          ja: String(lrow.t.ja || lrow.t.zh || ''),
          en: String(lrow.t.en || lrow.t.zh || ''),
        },
        d: {
          zh: Number(lrow.d && lrow.d.zh) || 0,
          ja: Number(lrow.d && lrow.d.ja) || 0,
          en: Number(lrow.d && lrow.d.en) || 0,
        },
        f: {
          zh: String((lrow.f && lrow.f.zh) || ''),
          ja: String((lrow.f && lrow.f.ja) || ''),
          en: String((lrow.f && lrow.f.en) || ''),
        },
        s: {
          zh: (lrow.s && lrow.s.zh) || null,
          ja: (lrow.s && lrow.s.ja) || null,
          en: (lrow.s && lrow.s.en) || null,
        },
        labels: lrow.labels ? String(lrow.labels).split(',') : ['musing'],
      };
    }
    // 展示顺序独立于存档、抽选和试听使用的 line.index。
    line.panelOrder = Number.isFinite(lrow.panelOrder) ? lrow.panelOrder : line.index;
    lineList.push(line);
  }

  /** 截断显示：菜单项太长会撑宽原生菜单。 */
  function truncateText(text, max) {
    var value = String(text == null ? '' : text);
    return value.length > max ? value.slice(0, max) + '…' : value;
  }

  var panelLineList = lineList.slice().sort(function (a, b) { return a.panelOrder - b.panelOrder; });

  function lineTextOf(line, lang) {
    if (!line || !line.t) return '';
    var L = normLang(lang, 'zh');
    return line.t[L] || line.t.zh || '';
  }

  function lineFileOf(line, lang) {
    if (!line || !line.f) return '';
    var L = normLang(lang, 'zh');
    return line.f[L] || line.f.zh || '';
  }

  function lineDurOf(line, lang) {
    if (!line || !line.d) return 0;
    var L = normLang(lang, 'zh');
    return line.d[L] || line.d.zh || 0;
  }

  function lineSegsOf(line, lang) {
    var L = normLang(lang, 'zh');
    var segs = line.s && (line.s[L] || line.s.zh);
    if (Array.isArray(segs) && segs.length) return segs;
    return [[[], lineTextOf(line, L)]];
  }

  function subtitleOf(line) {
    return lineTextOf(line, subLang) || lineTextOf(line, voiceLang);
  }

  // 场景 → 标签池（按优先级列；前面的池子不够用时自动并入后面的）
  var SCENE_POOLS = {
    greet: ['greet', 'thanks', 'friend'],
    goodnight: ['sleepy', 'dream', 'night', 'moon'],
    night: ['night', 'moon', 'dream', 'sleepy'],
    comfort: ['comfort', 'thanks'],
    cheer: ['cheer', 'thanks'],
    thanks: ['thanks', 'friend'],
    ask: ['ask'],
    play: ['play'],
    friend: ['friend', 'thanks'],
    memory: ['memory', 'moon'],
    musing: ['musing', 'self', 'lore', 'sing', 'food', 'memory'],
  };

  // ---------- 文本工具 ----------
  var TECH_RE = /```|`[^`]+`|https?:\/\/|[A-Za-z]:\\|\/(?:[\w.-]+\/)+|(?:^|\s)(?:cd|npm|pnpm|git|curl|powershell|python|node|ffmpeg|dsh)\s|\{|\}|=>|function\s|<\w+[^>]*>|文件|路径|命令|代码|报错|终端|目录|配置|缓存|删除|安装|运行|执行|端口|进程/i;

  function technical(text) {
    return TECH_RE.test(text);
  }

  // 只规整语气符号和空格，保留人称、否定、引号和分句边界。
  function replyKey(text) {
    return text.replace(/[ \t　]/g, '').replace(/,/g, '，').replace(/[。.!！?？…~～]+$/, '');
  }

  var replyClips = new Map();
  byId.forEach(function (clip) {
    if (typeof clip.text !== 'string') return;
    var key = replyKey(clip.text);
    if (key) replyClips.set(key, clip);
  });

  // 原字幕里的问句大多没有标点。「没问题？」不能念成肯定答复。
  var QUESTION_CLIP = /(?:吗|对不对|怎么不说话|要不要玩玩看呢|怎样的口味呢|在玩什么)$/;
  var CONFIRM_QUESTION = /^(?:(?:这样|那样|这么|那么)(?:做|说|想|理解)?|[我你]说[的得])?，?(对不对|对吗)$/;
  // 仅允许整个分句能表达对应原意的近义说法。不要用子串相似度把「我不放心」配成「放心」。
  var REPLY_PHRASES = [
    [/^(?:你好|早安|早上好|午安|晚上好)(?:啊|呀|哦|啦)?$/, '你好'],
    [/^(?:再见|拜拜|后来见|回头见|告辞)(?:了|啦|哦)?$/, '再见了'],
    [/^(?:今天|这次)?(?:真的|真是|非常|太)?(?:谢谢|多谢)你(?:了|啦|呀|哦)?$/, '谢谢你'],
    [/^(?:真的|非常|太)?(?:谢谢|多谢)你们(?:了|啦|呀|哦)?$/, '谢谢你们'],
    [/^(?:真的|非常|太)?(?:谢谢|多谢)大家(?:了|啦|呀|哦)?$/, '谢谢大家'],
    [/^(?:真的|非常|太)?(?:谢谢|感谢|多谢)(?:了|啦|呀|哦|你的(?:陪伴|帮助|关心|支持))?$/, '谢谢'],
    [/^(?:(?:很|真|真的|非常)?(?:抱歉|对不起)|是我弄错了|是我的错)$/, '很抱歉'],
    [/^(?:好的|可以|当然可以|没问题)(?:呀|啊|啦|的)?$/, '没问题'],
    [/^(?:是的|没错|是啊|说得对)$/, '没错'],
    [/^(?:当然|那可)?不行(?:呀|啊|哦)?$/, '不行'],
    [/^(?:别担心，)?(?:别急|没事|我没事|没关系|没有关系)(?:呀|啊|的|啦)?$/, '没事'],
    [/^(?:请放心|放心吧|别担心|不要担心|不用担心)(?:啦|哦|呀)?$/, '放心'],
    [/^旅行者(?:呀|啊|，(?:早安|晚安|你好|早上好|晚上好))$/, '旅行者'],
    [/^(?:这|那)(?:就)?是我的故事$/, '我的故事'],
    [/^(?:[^，]{1,20}，)?我(?:来|想|要|可以)(?:给你们?)?(?:讲讲|说说|讲述)(?:我|自己)的故事$/, '我的故事'],
    [/^(?:今[天晚]的?|天上的)?月亮(?:今[天晚])?(?:(?:真|好|很|真是|好像|又)(?:圆|亮|美|漂亮)|(?:也|还)?在(?:听|看|陪着?)我们(?:说话|聊天)?)(?:呀|啊|呢|了)?$/, '月亮'],
  ];

  function matchReply(text, exactOnly) {
    var key = replyKey(text);
    var question = /[?？]/.test(text);
    var original = replyClips.get(key);
    if (original && (!question || QUESTION_CLIP.test(key))) return original;
    if (exactOnly || key.length > 60) return;
    var confirm = CONFIRM_QUESTION.exec(key);
    if (confirm) return replyClips.get(confirm[1]);
    if (question || /[“”「」"'‘’]|数字|日期|如果|假如|[他她你]说|别说|不想/.test(key)) return;
    for (var i = 0; i < REPLY_PHRASES.length; i++) {
      var rule = REPLY_PHRASES[i];
      if (rule[0].test(key)) return replyClips.get(rule[1]);
    }
  }

  /** 普通回复 → 0–2 段短片。没有可靠匹配的句子只显示文字。 */
  function selectClips(text) {
    var clean = String(text || '').trim();
    if (!clean || technical(clean)) return [];
    // 有跨句字幕（如 c0951）。先查整段，避免先念感谢短版再念带同一前缀的长版。
    var whole = clean.length <= 280 && matchReply(clean, true);
    if (whole) return [whole];
    // 保留问号。跨句引文中的第二句也不能当成自己的话。
    var head = clean.slice(0, 280);
    // 截断的半句话可能改变原意，只取最后一个完整分句为止。
    if (head.length < clean.length) head = head.replace(/[^。！？!?；;\n]+$/, '');
    var parts = head
      .replace(/“[^”]*(?:”|$)|「[^」]*(?:」|$)|‘[^’]*(?:’|$)|"[^"]*(?:"|$)/g, '「…」')
      .match(/[^。！？!?；;\n]+[。！？!?；;]*/g) || [];
    var out = [];
    for (var i = 0, count = 0; i < parts.length && count < 4 && out.length < MAX_CLIPS; i++) {
      var s = parts[i].trim().replace(/[；;]+$/, '');
      if (replyKey(s).length < 2) continue;
      count++;
      var clip = matchReply(s);
      if (clip && !out.includes(clip)) out.push(clip);
    }
    return out;
  }

  /* 播放看门狗：解码卡住 / 进程挂起时，音频既不给 pause 也不给 ended。
     没有它，队列会永远停在当前这一句，后面的台词全堵住。
     判据不是「过了多久」，而是「一段时间内有没有播放进展」：
     长音频、慢机器、duration === Infinity 都能正常播完，不误杀。 */
  var WATCHDOG_START_MS = 10000;   // 从 play() 起一直没有 playing，才算真的起不来
  var WATCHDOG_STALL_MS = 5000;    // 开口后，currentTime 这么久没推进才算卡死
  var WATCHDOG_TICK_MS = 1000;
  var WATCHDOG_RESUME_MS = 3000;   // 检查间隔突然变长 = 进程刚从挂起里醒来

  /**
   * 给一个播放实例挂看门狗，返回解除函数。到点时 onTimeout 只调一次。
   */
  function armPlaybackWatchdog(audio, onTimeout) {
    var started = false;
    var calledAt = Date.now();
    var lastPos = 0;
    var lastProgressAt = calledAt;
    var lastTickAt = calledAt;
    var closed = false;
    var timer = null;
    function disarm() {
      if (closed) return;
      closed = true;
      if (timer !== null) clearInterval(timer);
      timer = null;
    }
    audio.addEventListener('playing', function () {
      if (closed) return;
      started = true;
      lastProgressAt = Date.now();
    }, { once: true });
    timer = setInterval(function () {
      if (closed) return;
      var now = Date.now();
      var gap = now - lastTickAt;
      lastTickAt = now;
      var pos = 0;
      try { pos = audio.currentTime || 0; } catch (e) { pos = 0; }
      /* 进程刚从挂起里回来：挂起那段空白不算卡死，位置重读一遍，重新观察一整窗。 */
      if (gap > WATCHDOG_RESUME_MS) {
        lastPos = pos;
        lastProgressAt = now;
        return;
      }
      if (pos > lastPos + 0.05) {
        lastPos = pos;
        lastProgressAt = now;
      }
      if (!started) {
        if (now - calledAt >= WATCHDOG_START_MS) {
          disarm();
          onTimeout('nostart');
        }
        return;
      }
      if (now - lastProgressAt >= WATCHDOG_STALL_MS) {
        disarm();
        onTimeout('stall');
      }
    }, WATCHDOG_TICK_MS);
    if (timer && typeof timer.unref === 'function') timer.unref();
    return disarm;
  }

  // ---------- 播放 ----------
  var current = null;
  var playToken = 0;
  var speaking = false;
  var enabled = true;
  var lastText = '';
  var lastAt = 0;
  var ownBubbleText = '';   // 仅供字幕收尾核对。新回复可能同文，按 view 区分归属。
  var ownBubbleTake = 0;    // 这一口气泡的号：同一句话被重播时，靠号区分谁才是当前这句
  var bubbleTakeSeq = 0;
  var ownBubbleView = null; // 气泡真正显示的那个 view：宿主弹了新气泡会换 view，旧尾巴据此失效

  var lineLockUntil = 0;   // 正在念一句整句/原声台词时，别的通路别插嘴
  var lineLockOwner = null;
  function lineLocked() { return Date.now() < lineLockUntil; }
  function lockLine(ms, owner) {
    lineLockUntil = Date.now() + Math.max(0, ms || 0);
    lineLockOwner = owner || null;
  }

  var silentTimer;
  var silentTake = 0;

  function stopAudio() {
    if (activeAuto?.cancelAudio) revokeAuto();
    playToken++;
    clearTimeout(silentTimer);
    if (silentTake) {
      endOwnBubble(silentTake);
      silentTake = 0;
    }
    if (current) {
      try {
        current.pause();
      } catch (e) { /* ignore */ }
      current = null;
    }
    speaking = false;
  }

  function effectiveVolume() {
    return mutedPref ? 0 : volumePref;
  }

  // 排程与在播是两个生命周期。改下次间隔不打断本句，隐藏只撤定时来源。
  var activeAuto = null;
  function autoIsCurrent(auto) {
    return !auto || (auto === activeAuto && !auto.revoked && enabled && isScheduledVisible());
  }

  function revokeAuto() {
    var auto = activeAuto;
    if (!auto) return;
    activeAuto = null;
    auto.revoked = true;
    if (auto.cancelAudio) auto.cancelAudio();
    if (lineLockOwner === auto) lockLine(0);
    if (auto.take && silentTake === auto.take) {
      clearTimeout(silentTimer);
      silentTake = 0;
    }
    if (auto.take && getSprite()?.whisperOn) endOwnBubble(auto.take);
  }

  // 缓冲时 pause 不一定派发事件，先结算队列。迟到的 playing 只能停自己的实例。
  function bindAutoAudio(auto, audio, token, settle) {
    if (!auto) return;
    function pause() {
      try { audio.pause(); } catch (e) { /* ignore */ }
    }
    function cancel() {
      if (audio !== current || token !== playToken) return;
      settle();
      pause();
    }
    auto.cancelAudio = cancel;
    audio.addEventListener('playing', function () {
      if (auto.cancelAudio !== cancel || token !== playToken) pause();
      else if (!autoIsCurrent(auto)) cancel();
    });
    return function () {
      if (auto.cancelAudio === cancel) auto.cancelAudio = null;
    };
  }

  function playClip(clip, onStart, onEnd, auto) {
    if (!autoIsCurrent(auto)) return Promise.resolve();
    return new Promise(function (resolve) {
      var audio = new Audio(CLIP_BASE + clip.id + '.ogg');
      audio.volume = effectiveVolume();
      var token = ++playToken;
      current = audio;
      speaking = true;
      var settled = false;
      var watchdog = null;
      var done = function (why) {
        if (settled) return;
        settled = true;
        if (releaseAuto) releaseAuto();
        if (watchdog) watchdog();
        if (token === playToken) {
          speaking = false;
          current = null;
        }
        if (typeof onEnd === 'function') {
          try { onEnd(why || ''); } catch (e) { /* 收尾失败不影响下一段 */ }
        }
        resolve();
      };
      /* 真正出声才算开始：play() 到 playing 之间实测有 ~180ms 的差，
         入队与 loadedmetadata 都可能更早，字幕要贴住这一段。 */
      if (typeof onStart === 'function') {
        audio.addEventListener('playing', function () {
          /* 超时结算之后才等到 playing：这一句已经放弃了，不能再点字幕 /
             起气泡。看门狗只拦队列，拦不住实例自己迟到的事件。 */
          if (settled) return;
          if (token !== playToken) return;
          var proceed = true;
          try { proceed = onStart(); } catch (e) { /* ignore */ }
          /* onStart 返回 false：这一句在缓冲期被顶掉（比如天气重新定位）。
             声音已经起来了，光跳过字幕不够——按作废结算并立刻停，别再往下念。 */
          if (proceed === false) {
            done('stale');
            try { audio.pause(); } catch (e) { /* ignore */ }
          }
        }, { once: true });
      }
      audio.addEventListener('ended', function () { done('ended'); }, { once: true });
      audio.addEventListener('error', function () { done('error'); }, { once: true });
      /* 自然播完时 Chromium 先发 pause 再发 ended（实测同刻、pause 在前）。
         这一下要按「播完」结算，否则末段的阅读余量会被当成取消立刻收掉。
         实测（pause 派发那一刻读属性）：ended 已经是 true、currentTime == duration，
         所以主判据只用 audio.ended；后面 5ms 那条只是兜底，
         免得把「结束前 50ms 的手动暂停」也误判成播完。 */
      audio.addEventListener('pause', function () {
        var natural = audio.ended === true
          || (isFinite(audio.duration) && audio.duration > 0 && audio.currentTime >= audio.duration - 0.005);
        done(natural ? 'ended' : 'pause');
      }, { once: true });
      /* 卡死兜底：既没有 pause 也没有 ended 时按超时结算一次，把队列放出来。
         先结算再停实例——pause 事件晚到，正好被上面的幂等闸挡掉。 */
      watchdog = armPlaybackWatchdog(audio, function () {
        done('timeout');
        console.warn('[columbina-playback] watchdog clip=' + clip.id);
        try { audio.pause(); } catch (e) { /* ignore */ }
      });
      var releaseAuto = bindAutoAudio(auto, audio, token, function () { done('stale'); });
      if (!autoIsCurrent(auto)) return auto.cancelAudio();
      var p = audio.play();
      if (p && typeof p.catch === 'function') {
        p.catch(function (error) {
          if (settled) return;
          console.warn('[columbina-playback] rejected clip=' + clip.id + ' reason=' + ((error && error.name) || 'unknown'));
          console.warn('[columbina-voice] 播放失败：' + clip.id, error && error.message ? error.message : error);
          done();
        });
      }
    });
  }

  var queue = Promise.resolve();
  function enqueue(fn) {
    queue = queue.then(fn).catch(function (e) {
      console.warn('[columbina-voice] 任务异常', e);
    });
    return queue;
  }

  function markRecent(clip) {
    recent.push(clip.id);
    if (recent.length > RECENT_MAX) recent.shift();
    lastText = clip.text;
    lastAt = Date.now();
  }

  function playClips(clips, reply) {
    if (!clips || !clips.length) return;
    enqueue(function () {
      return clips.reduce(function (chain, clip, i) {
        return chain.then(function () {
          if (reply && !replyCurrent(reply)) return;
          if (i === 0) stopAudio();
          markRecent(clip);
          return playClip(clip, function () {
            if (reply && !replyCurrent(reply)) return false;
            recordPlayback('playing', reply ? 'reply' : 'speak', clip.id, reply);
            if (reply && i === clips.length - 1) reply.done = true;
          });
        });
      }, Promise.resolve());
    });
  }

  function normChars(s) {
    return String(s || '').replace(/[\s\p{P}]/gu, '').length;
  }

  /**
   * 播官方原声文件（一句一个文件，音源完整、干净）。
   * 字幕按字数比例切成几段，随播放进度一段一段换，长台词也不会撑爆气泡。
   */
  function playFileLine(line, withBubble, shouldSpeak, interrupt, auto) {
    if (!autoIsCurrent(auto)) return null;
    var file = lineFileOf(line, voiceLang);
    if (!file) return null;
    if (speaking && interrupt) stopAudio();
    var audioDur = lineDurOf(line, voiceLang) || 0;
    var subText = subtitleOf(line);
    var captionLang = subLang;
    var segs = lineSegsOf(line, captionLang);
    lastText = subText;
    lastAt = Date.now();
    lockLine(audioDur * 1000 + 2600, auto);
    enqueue(function () {
      /* 排队可能排到很久之后：真正轮到这一句时，调用方「还该不该说」的判断可能已经变了
         （天气在这期间被重新定位顶掉就是这样），所以进队列时再问一次。 */
      if (typeof shouldSpeak === 'function' && !shouldSpeak()) return null;
      stopAudio();
      if (!autoIsCurrent(auto)) return null;
      return new Promise(function (resolve) {
        var audio = new Audio(OFFICIAL_BASE + file);
        audio.preload = 'auto';
        audio.volume = effectiveVolume();
        var token = ++playToken;
        current = audio;
        speaking = true;
        var settled = false;
        var take = 0;
        var subsStarted = false;
        var shown = -1;
        var watchdog = null;
        var finish = function (tryClips) {
          if (settled) return;
          settled = true;
          if (releaseAuto) releaseAuto();
          if (watchdog) watchdog();
          var owned = token === playToken;
          if (owned) {
            speaking = false;
            current = null;
          }
          if (owned && tryClips && !subsStarted) {
            /* 仍在同一个队列任务内，只降级一次；不让后来的任务插在原声和切片之间。 */
            resolve(Promise.resolve().then(function () {
              if (token === playToken && autoIsCurrent(auto)) return playLineClips(line, withBubble, shouldSpeak, captionLang, auto);
            }));
          } else resolve();
        };
        var fileFailed = function (reason) {
          if (settled) return;
          if (token !== playToken || (typeof shouldSpeak === 'function' && !shouldSpeak())) {
            finish();
            return;
          }
          failedOfficialFiles[file] = true;
          failedOfficialAt[file] = Date.now();
          console.warn('[columbina-playback] official-failed file=' + file + ' reason=' + reason + ' fallback=' + (subsStarted ? 'subtitles' : 'check-clips'));
          // 中途损坏时从当前段接着读，不从头重播；宿主已换气泡时不再抢回来。
          var resume = shown >= 0 && endOwnBubble(take);
          finish(true);
          if (resume) showSilentLine(line, shouldSpeak, captionLang, shown, auto);
        };
        // 按实际播放头找字幕。缓冲不会让文字先跑，前后跳转也只显示落点那一段。
        var startSubs = function () {
          if (settled || token !== playToken) return;
          if (typeof shouldSpeak === 'function' && !shouldSpeak()) {
            finish();
            try { audio.pause(); } catch (e) { /* ignore */ }
            return;
          }
          delete failedOfficialFiles[file];
          delete failedOfficialAt[file];
          recordPlayback('playing', 'line', line.index);
          subsStarted = true;
          if (withBubble === false) return;
          var total = 0;
          var ends = segs.map(function (seg) { return total += Math.max(1, normChars(seg[1])); });
          var duration = isFinite(audio.duration) && audio.duration > 0 ? audio.duration : audioDur;
          function syncSubtitle() {
            if (settled || token !== playToken) return;
            if (typeof shouldSpeak === 'function' && !shouldSpeak()) return;
            var pos = (audio.currentTime || 0) / (duration || 1) * total;
            var i = 0;
            while (i < ends.length - 1 && pos >= ends[i]) i++;
            if (i === shown) return;
            shown = i;
            var lenMs = Math.max(0, ends[i] - pos) / total * duration * 1000;
            take = showBubble(segs[i][1], Math.max(1800, Math.round(lenMs) + 800), true) ? ownBubbleTake : 0;
            if (auto && take) auto.take = take;
            if (i === segs.length - 1 && take) pinBubbleForTail(take);
          }
          audio.addEventListener('timeupdate', syncSubtitle);
          audio.addEventListener('seeked', syncSubtitle);
          syncSubtitle();
        };
        audio.addEventListener('playing', startSubs, { once: true });
        audio.addEventListener('ended', function () {
          /* 原声一句一个文件：ended 就是这一句念完了，气泡再陪一会儿再收。
             终态副作用也要先过 settled 闸——超时结算后晚到的 ended 不能再加尾巴。 */
          if (settled) return;
          holdBubbleTail(take);
          finish();
        }, { once: true });
        audio.addEventListener('error', function () { fileFailed('load'); }, { once: true });
        audio.addEventListener('pause', function () {
          /* 自然播完的 pause 后面紧跟 ended，交给 ended 收尾（留阅读余量）；
             真取消（用户按停、切显示模式）立刻收掉自己那口气泡。
             已经结算过的实例，这一下 pause 是迟到的回声，什么都不做。 */
          if (settled) return;
          var natural = audio.ended === true
            || (isFinite(audio.duration) && audio.duration > 0 && audio.currentTime >= audio.duration - 0.005);
          if (!natural) endOwnBubble(take);
          /* 自然结束的 pause 也留同一份阅读余量：两种事件顺序都只结算一次、只留一次 */
          else holdBubbleTail(take);
          finish();
        }, { once: true });

        /* 卡死兜底：既没有 pause 也没有 ended 时，立刻收掉自己的气泡并放行队列。 */
        watchdog = armPlaybackWatchdog(audio, function () {
          if (settled) return;
          endOwnBubble(take);
          finish();
          console.warn('[columbina-playback] watchdog file=' + file);
          try { audio.pause(); } catch (e) { /* ignore */ }
        });
        var releaseAuto = bindAutoAudio(auto, audio, token, finish);
        if (!autoIsCurrent(auto)) return auto.cancelAudio();
        var p = audio.play();
        if (p && typeof p.catch === 'function') {
          p.catch(function (error) {
            if (settled) return;
            if (error && error.name === 'NotSupportedError') {
              fileFailed('not-supported');
              return;
            }
            console.warn('[columbina-playback] rejected file=' + file + ' reason=' + ((error && error.name) || 'unknown'));
            console.warn('[columbina-voice] 官方原声播放失败：' + file, error && error.message ? error.message : error);
            endOwnBubble(take);
            finish();
          });
        }
      });
    });
    return line;
  }

  function playLine(line, withBubble, shouldSpeak, mode, auto) {
    if (!line || !autoIsCurrent(auto)) return null;
    var interrupt = mode === 'manual';
    var manual = interrupt || mode === 'after-current';
    /* 只跳过失败过的那一条；没试过的文件照常先走原声（第六批复核 3） */
    var officialFile = lineFileOf(line, voiceLang) || lineFileOf(line, 'zh');
    /* 自动路径：失败过的文件冷却到期后可以再试；手动路径（菜单/公开入口）永远立刻重试（6.2sol 第七批复核第 4 条） */
    var cooled = officialFile && failedOfficialFiles[officialFile]
      && Date.now() - (failedOfficialAt[officialFile] || 0) > OFFICIAL_RETRY_COOLDOWN_MS;
    /* 自动路径不打断正在说的句子：冷却到期也只在没人说话时试；手动点播（右键菜单/公开入口）照旧立刻接管（6.2sol 第八批复核 4） */
    if (!manual && speaking) return null;
    if (mode === 'after-current' && current) {
      var behind = (current.currentSrc || current.src || '').split('/').pop();
      console.warn('[columbina-playback] queued=' + (officialFile || (line.ids || [])[0] || 'unknown')
        + ' behind=' + behind + ' volume=' + effectiveVolume() + ' muted=' + mutedPref);
    }
    if (officialFile && (manual || !failedOfficialFiles[officialFile] || cooled)) return playFileLine(line, withBubble, shouldSpeak, interrupt, auto);
    if (speaking && interrupt) stopAudio();
    lastText = lineTextOf(line, 'zh');
    lastAt = Date.now();
    var approxMs = (line.d && line.d.zh || 0) * 1000;
    if (!approxMs && line.ids) {
      for (var qi = 0; qi < line.ids.length; qi++) {
        var qc = byId.get(line.ids[qi]);
        if (qc) approxMs += (qc.duration || 0) * 1000;
      }
    }
    lockLine(approxMs + 2600, auto);
    enqueue(function () {
      if (typeof shouldSpeak === 'function' && !shouldSpeak()) return null;
      stopAudio();
      return playLineClips(line, withBubble, shouldSpeak, undefined, auto);
    });
    return line;
  }

  // 索引里的短片 ID 只用于找音频。原声不可用时，按用户选择的字幕语言逐段读。
  function showSilentLine(line, shouldSpeak, lang, start = 0, auto) {
    var segments = lineSegsOf(line, lang);
    var token = playToken;
    var take;
    function next(i) {
      if (token !== playToken || (shouldSpeak && !shouldSpeak())) return;
      if (i !== start && (take !== ownBubbleTake || getSprite()?.whisperView !== ownBubbleView)) return;
      var text = segments[i][1];
      if (!text) return;
      if (i === start) text = trText('原声暂不可用', lang) + ' · ' + text;
      var ms = Math.max(2200, Math.min(9200, 900 + text.length * (lang === 'en' ? 65 : 150)));
      if (!showBubble(text, ms + 300, true)) return;
      silentTake = take = ownBubbleTake;
      if (auto) auto.take = take;
      lockLine(ms + 300, auto);
      if (i + 1 < segments.length) silentTimer = setTimeout(function () { next(i + 1); }, ms);
    }
    next(start);
  }

  function playLineClips(line, withBubble, shouldSpeak, lang = subLang, auto) {
    if (typeof shouldSpeak === 'function' && !shouldSpeak()) return null;
    var segments = Array.isArray(line.s && line.s.zh) && line.s.zh.length ? line.s.zh : null;
    var hasClip = function (id) { return byId.has(id); };
    var hasMappedAudio = segments
      ? segments.some(function (seg) { return (seg[0] || []).some(hasClip); })
      : (line.ids || []).some(hasClip);
    if (!hasMappedAudio) {
      if (withBubble !== false) showSilentLine(line, shouldSpeak, lang, 0, auto);
      console.warn('[columbina-playback] no-mapped-clips line=' + line.index);
      return null;
    }
    // 整句和分段共用逐片队列。排队和缓冲期间都可能失效，出队和真正起播时各验一次。
    function playGroup(ids, text, holdMs, lastGroup, noAnim) {
      var take = 0;
      return ids.reduce(function (chain, id, i) {
        return chain.then(function () {
          if (typeof shouldSpeak === 'function' && !shouldSpeak()) return null;
          var clip = byId.get(id);
          if (!clip) return null;
          recent.push(id);
          if (recent.length > RECENT_MAX) recent.shift();
          // 仅最后一段的末片负责收尾。自然结束留阅读余量，取消或失败立即收掉本段气泡。
          var onEnd = lastGroup && i === ids.length - 1 ? function (why) {
            if (why === 'ended') holdBubbleTail(take);
            else endOwnBubble(take);
          } : null;
          return playClip(clip, function () {
            if (typeof shouldSpeak === 'function' && !shouldSpeak()) return false;
            if (i === 0 && withBubble !== false && text) {
              take = showBubble(text, holdMs, noAnim) ? ownBubbleTake : 0;
            }
            if (auto && take) auto.take = take;
            recordPlayback('playing', 'line', clip.id);
          }, onEnd, auto);
        });
      }, Promise.resolve());
    }
    if (!segments) {
      var wholeMs = Math.max(2400, Math.round((line.d && line.d.zh || 0) * 1000) + 700);
      return playGroup(line.ids || [], lineTextOf(line, 'zh'), wholeMs, true);
    }
    return segments.reduce(function (chain, seg, segIndex) {
      return chain.then(function () {
        if (typeof shouldSpeak === 'function' && !shouldSpeak()) return null;
        var ids = seg[0] || [];
        var secs = 0;
        for (var i = 0; i < ids.length; i++) {
          var clip = byId.get(ids[i]);
          if (clip) secs += clip.duration || 0;
        }
        var holdMs = Math.max(2200, Math.round(secs * 1000) + 900);
        return playGroup(ids, seg[1] || '', holdMs, segIndex === segments.length - 1, true);
      });
    }, Promise.resolve());
  }

  // ---------- 借用 dsh-pet 的气泡 ----------
  function getSprite() {
    try {
      // constants.js 里的 `let sprites` 是脚本级全局词法绑定，后续 classic script 可直接读
      var list = typeof sprites !== 'undefined' ? sprites : null;
      if (!list && typeof window.__columbinaSprites === 'function') list = window.__columbinaSprites();
      if (Array.isArray(list) && list.length) return list[0];
    } catch (e) { /* ignore */ }
    return null;
  }

  function bubbleVisible() {
    var el = document.querySelector('.pet-bubble');
    return !!(el && el.classList.contains('is-on'));
  }

  /**
   * 弹一句字幕气泡。
   * 配置里有 animations.events.whisper 就顺带演一个（哼歌/打瞌睡…），
   * 没有就 anim=false 只弹气泡——那条路 upstream 保证能走通（events.js:166-176）。
   */
  /**
   * 弹字幕期间把工作状态气泡「借走」：
   * dsh-pet 的 renderBubble 优先级是「终态任务 > 碎碎念 > 余额 > 非终态任务」——工作途中任务一进
   * success/error，工作气泡就会顶掉正在显示的碎碎念字幕。字幕是我们借气泡说的，所以弹之前先把
   * workOn 摘掉（工作文案留着），字幕收起后再按当前 workState 还回去：
   * 还在干活就恢复原样，已经干完就让工作气泡自然消失。
   */
  var workHoldToken = 0;
  var subtitleUntil = 0;      // 我们借气泡说话的截止时间（这期间工作气泡不许抢）

  function holdWorkBubble(sprite, ms) {
    if (!sprite) return;
    try {
      if (!sprite.workOn && !sprite.workText) return;
      sprite.__columbinaWorkHold = { on: !!sprite.workOn, text: sprite.workText || null };
      sprite.workOn = false;
      if (typeof sprite.renderBubble === 'function') sprite.renderBubble();
      var token = ++workHoldToken;
      var wait = Math.max(1200, Number(ms) || 6000) + 260;
      subtitleUntil = Date.now() + wait;
      setTimeout(function () { releaseWorkBubble(token); }, wait);
    } catch (e) { /* 摘不动就算了，字幕照弹 */ }
  }

  function releaseWorkBubble(token) {
    if (token !== workHoldToken) return;      // 又弹了新的字幕：这一次的释放作废
    subtitleUntil = 0;
    var sprite = getSprite();
    if (!sprite) return;
    var hold = sprite.__columbinaWorkHold;
    if (!hold) return;
    delete sprite.__columbinaWorkHold;
    try {
      var working = typeof sprite.workState === 'string' && sprite.workState;
      sprite.workOn = working ? !!hold.on : false;
      // 不还原 workText：这期间任务可能已经推进/结束，现在的文案才是对的
      if (typeof sprite.renderBubble === 'function') sprite.renderBubble();
    } catch (e) { /* 还回去失败无伤大雅 */ }
  }

  /**
   * 盯着 onWorkTick：工作状态每来一拍都会把 workOn 置真，任务进终态时 renderBubble 的优先级是
   * 「终态工作 > 碎碎念」，字幕就会被「做完了。」顶掉。我们借气泡说话期间（subtitleUntil / 正在念）
   * 每次 tick 之后把 workOn 再压回去，保证字幕是我们的；字幕收完 releaseWorkBubble 再还给它。
   */
  function installWorkGuard(sprite) {
    if (!sprite || sprite.__columbinaWorkTick || typeof sprite.onWorkTick !== 'function') return;
    var orig = sprite.onWorkTick;
    sprite.__columbinaWorkTick = orig;
    sprite.onWorkTick = function (snapshot, tick) {
      var r = orig.call(this, snapshot, tick);
      try {
        if (subtitleUntil > Date.now() || speaking) {
          if (this.workOn) {
            this.workOn = false;
            if (typeof this.renderBubble === 'function') this.renderBubble();
          }
        }
      } catch (e) { /* 压不回去也不影响字幕本体 */ }
      return r;
    };
  }

  // showWhisper 同步通知新气泡。自己的字幕和表情包不能占用回复序号或进入待播。
  var showingOwnBubble = false;
  function showOwnWhisper(sprite, text, ms, anim, stickerClip) {
    showingOwnBubble = true;
    try {
      sprite.showWhisper(text, '', '', ms, anim, stickerClip);
    } finally {
      showingOwnBubble = false;
    }
    ownBubbleText = text;
    ownBubbleTake = ++bubbleTakeSeq;
    ownBubbleView = sprite.whisperView;
  }

  function showBubble(text, ms, noAnim) {
    var sprite = getSprite();
    if (!sprite || typeof sprite.showWhisper !== 'function') return false;
    installWorkGuard(sprite);
    holdWorkBubble(sprite, ms);
    var anim = false;
    if (!noAnim) {
      try {
        var pool = sprite.animations && sprite.animations.events && sprite.animations.events.whisper;
        if (Array.isArray(pool) && pool.length) anim = undefined; // undefined = 走动画分支
      } catch (e) { /* 拿不到动画池就只弹气泡 */ }
    }
    try {
      showOwnWhisper(sprite, text, ms || 6000, anim);
      return true;
    } catch (e) {
      // 动画那条路出岔子（缺素材/池子坏了）就退回纯气泡，字幕不能丢
      console.warn('[columbina-voice] 弹气泡失败，改走纯气泡', e);
      try {
        showOwnWhisper(sprite, text, ms || 6000, false);
        return true;
      } catch (e2) {
        console.warn('[columbina-voice] 纯气泡也失败', e2);
        return false;
      }
    }
  }

  /**
   * 播完了把「我这口气泡」收掉。
   * 只认自己的号：同一句话被重播时，旧音频的 ended/pause 回调不许把新气泡收走
   * （文本完全相同也分得开）。自然结束、取消、失败三条路各自只结算一次。
   */
  function endOwnBubble(take, text) {
    if (!take || take !== ownBubbleTake) return false;
    if (text && ownBubbleText !== text) return false;
    /* 宿主自己弹的新气泡（对白/通知）不会更新我们的号：认 view 才认得出它已经是别人的。 */
    var sprite = getSprite();
    if (ownBubbleView && sprite && sprite.whisperView && sprite.whisperView !== ownBubbleView) return false;
    return retractBubble();
  }

  /* 末段阅读余量：最后一片自然播完后，气泡再多停这么久才收。
     队列照常往前走（下一句该开口就开口，take 会变），到点时再认一次号，
     所以这句被重播/被顶掉时，旧尾巴收不到新气泡。取消与失败不享这笔余量。 */
  var BUBBLE_TAIL_MS = 900;
  function holdBubbleTail(take, ms) {
    if (!take || take !== ownBubbleTake) return false;
    var tail = typeof ms === 'number' && ms >= 0 ? ms : BUBBLE_TAIL_MS;
    if (tail <= 0) return endOwnBubble(take);
    /* 接管本句自己的隐藏定时器：字幕原本按「估算段长 + 800ms」收起，
       实读余量要从真正结束的时刻重新算 900ms，而不是在旧时刻之后补一刀。 */
    var sprite = getSprite();
    /* 先认 view 再碰定时器：宿主可能已经弹了自己的新气泡，那条计时器不是我们的。
       旧原声的尾巴把它清掉，宿主气泡就会挂过期，所以这里直接退出。 */
    if (ownBubbleView && sprite && sprite.whisperView && sprite.whisperView !== ownBubbleView) return false;
    if (sprite && sprite.whisperTimer !== null && sprite.whisperTimer !== void 0) {
      try { window.clearTimeout(sprite.whisperTimer); } catch (e) { /* 清不掉也不挡留尾 */ }
      sprite.whisperTimer = null;
    }
    setTimeout(function () { endOwnBubble(take); }, tail);
    return true;
  }

  /* 末段字幕交给真实终态：播放中途缓冲会把声音拖到估算段长之后，
     按「估算段长 + 800ms」排的隐藏定时器会先收字幕。末片弹出来后就把那个定时器摘掉，
     让 ended / 取消 / 看门狗来结算，900ms 余量从真正结束的时刻算起。 */
  function pinBubbleForTail(take) {
    if (!take || take !== ownBubbleTake) return false;
    var sprite = getSprite();
    if (sprite && sprite.whisperTimer !== null && sprite.whisperTimer !== void 0) {
      try { window.clearTimeout(sprite.whisperTimer); } catch (e) { /* 清不掉就按原定时器收 */ }
      sprite.whisperTimer = null;
    }
    return true;
  }

  /**
   * 把当前气泡收起来。用于「这一句说完了，换下一句」的过渡：同一个气泡里原地改字
   * （尤其是「（旧数据 · 21:31）今天阴…」换成「今天阴…」这种前缀凭空消失）看着像抽帧，
   * 收一下再说反而自然。
   */
  function retractBubble() {
    var sprite = getSprite();
    if (!sprite || typeof sprite.renderBubble !== 'function') return false;
    try {
      if (sprite.whisperTimer !== null && sprite.whisperTimer !== void 0) {
        window.clearTimeout(sprite.whisperTimer);
        sprite.whisperTimer = null;
      }
      sprite.whisperOn = false;
      sprite.renderBubble();
      return true;
    } catch (e) {
      return false;
    }
  }

  // ---------- 设置：随包默认值与本地偏好 ----------
  //
  // 随包的 voice-settings.js 提供默认值。桌面开关、间隔和选句与语言一起保存在本地。
  var SETTINGS_LOAD_MS = 8000;
  var SETTINGS_RETRY_MS = 15000;
  var SETTINGS_SCRIPT = './voice/voice-settings.js';
  var LOCAL_KEY = 'columbina-voice-local-v1';
  var intervalSec = 90;
  var allowedLines = null;      // null = 全部台词
  var settingsAt = '';          // 默认设置的时间戳
  var localAt = '';             // 本地调整的时间戳（比默认设置新时优先）
  var settingsScript = null;
  var settingsTimeout = null;
  var settingsRetry = null;
  var settingsAttempts = 0;
  var settingsDone = false;

  function readLocalPrefs() {
    try {
      var raw = window.localStorage && window.localStorage.getItem(LOCAL_KEY);
      return raw ? JSON.parse(raw) : null;
    } catch (e) {
      return null;
    }
  }

  /**
   * 把语言类偏好推给宿主：托盘的 menuLang、网页设置面板读的都是宿主 prefs.json，
   * 桌宠右键菜单改完语言只写 localStorage 的话，托盘要等到网页端再改一次才跟上。
   * S.postAction 自带序列化且从不抛异常；本函数也只在有 BASE / PetShared 时才动。
   */
  function pushPrefsToHost(kind) {
    try {
      var shared = window.PetShared;
      if (typeof BASE !== 'string' || !shared || typeof shared.postAction !== 'function') return;
      var key = kind + 'Lang';
      var langs = { menuLang: menuLang, panelLang: panelLang, voiceLang: voiceLang, subLang: subLang };
      if (!Object.prototype.hasOwnProperty.call(langs, key)) return;
      var patch = {};
      patch[key] = langs[key];
      void shared.postAction(BASE + '/voice-prefs', patch);
    } catch (e) { /* 推送失败不影响本地偏好 */ }
  }

  function writeLocalPrefs(langKind) {
    localAt = new Date().toISOString();
    try {
      if (window.localStorage) {
        window.localStorage.setItem(LOCAL_KEY, JSON.stringify({
          enabled: enabled,
          intervalSec: intervalSec,
          voiceLang: voiceLang,
          subLang: subLang,
          menuLang: menuLang,
          panelLang: panelLang,
          scale: scalePref,
          lines: allowedLines === null ? null : Object.keys(allowedLines).map(Number),
          at: localAt,
        }));
      }
    } catch (e) { /* ignore */ }
    if (langKind) pushPrefsToHost(langKind);
  }

  function readVolumePrefs() {
    try {
      var raw = window.localStorage && window.localStorage.getItem(VOLUME_KEY);
      if (!raw) return;
      var prefs = JSON.parse(raw);
      if (typeof prefs.volume === 'number' && isFinite(prefs.volume)) {
        volumePref = Math.min(1, Math.max(0, prefs.volume));
      }
      if (typeof prefs.muted === 'boolean') mutedPref = prefs.muted;
    } catch (e) { /* ignore */ }
  }

  function saveVolumePrefs() {
    try {
      if (window.localStorage) {
        window.localStorage.setItem(VOLUME_KEY, JSON.stringify({ volume: volumePref, muted: mutedPref }));
      }
    } catch (e) { /* ignore */ }
  }

  /** 音量改动立刻生效：正在放的那句也跟着变。 */
  function applyVolume() {
    try {
      if (current) current.volume = effectiveVolume();
    } catch (e) { /* ignore */ }
  }

  // ---------- 夜间勿扰：这段时间里不主动开口（手动点台词照常播） ----------
  var QUIET_KEY = 'columbina-voice-quiet-v1';
  var quietPref = { on: false, start: 23 * 60, end: 8 * 60 };

  function readQuietPrefs() {
    try {
      var raw = window.localStorage && window.localStorage.getItem(QUIET_KEY);
      if (!raw) return;
      var prefs = JSON.parse(raw);
      if (typeof prefs.on === 'boolean') quietPref.on = prefs.on;
      if (typeof prefs.start === 'number' && prefs.start >= 0 && prefs.start < 1440) quietPref.start = prefs.start;
      if (typeof prefs.end === 'number' && prefs.end >= 0 && prefs.end < 1440) quietPref.end = prefs.end;
    } catch (e) { /* ignore */ }
  }

  function saveQuietPrefs() {
    try {
      if (window.localStorage) {
        window.localStorage.setItem(QUIET_KEY, JSON.stringify(quietPref));
      }
    } catch (e) { /* ignore */ }
  }

  function quietText() {
    return hhmmText(quietPref.start) + '–' + hhmmText(quietPref.end);
  }

  function hhmmText(minutes) {
    var h = Math.floor(minutes / 60) % 24;
    var m = minutes % 60;
    return (h < 10 ? '0' : '') + h + ':' + (m < 10 ? '0' : '') + m;
  }

  /** 0–100 的整数档位（面板滑杆用；静音时显示 0） */
  function volumePct() {
    return Math.round((mutedPref ? 0 : volumePref) * 100);
  }

  function volumeLabel() {
    return mutedPref ? panelTr('静音') : Math.round(volumePref * 100) + '%';
  }

  function quietLabel() {
    if (!quietPref.on) return panelTr('关');
    return quietText() + (quietPref.start > quietPref.end ? panelTr('（跨午夜）') : '');
  }

  /** "07:30" → 450（分钟）；格式不对返回 null，避免把脏值写进偏好 */
  function parseHhmm(text) {
    var m = /^(\d{1,2}):(\d{2})$/.exec(String(text || '').trim());
    if (!m) return null;
    var h = Number(m[1]);
    var mi = Number(m[2]);
    if (!(h >= 0 && h < 24) || !(mi >= 0 && mi < 60)) return null;
    return h * 60 + mi;
  }

  /** 现在是不是落在勿扰时段里（支持跨午夜，比如 23:00–08:00）。 */
  function inQuietWindow(now) {
    if (!quietPref.on) return false;
    var at = now instanceof Date ? now : new Date();
    var minutes = at.getHours() * 60 + at.getMinutes();
    var start = quietPref.start;
    var end = quietPref.end;
    if (start === end) return false;
    if (start < end) return minutes >= start && minutes < end;
    return minutes >= start || minutes < end;
  }

  // ---------- 省电模式：闲着的时候把循环播放的 idle 视频按暂停（画面定格，几乎看不出） ----------
  var POWER_KEY = 'columbina-voice-power-v1';
  var powerPref = false;
  var powerTimer = null;
  var powerPaused = null;
  var powerDue = 0;
  var powerHold = false;

  // ---------- 待机动作池 ----------
  // curated：每套形象自带的中性待机（voice-index.js 的 tree.idle，不会随机哭/坐牢）
  // all：这套形象的全部动作（含剧情动作，随机出现）
  // custom：右键菜单里逐个勾，picks[skinId]，一个都没勾就退回 curated
  var IDLE_KEY = 'columbina-voice-idle-v1';
  var idlePref = { mode: 'curated', picks: {} };
  function readIdlePrefs() {
    try {
      var raw = localStorage.getItem(IDLE_KEY);
      if (!raw) return idlePref;
      var saved = JSON.parse(raw);
      if (saved && (saved.mode === 'curated' || saved.mode === 'all' || saved.mode === 'custom')) idlePref.mode = saved.mode;
      if (saved && saved.picks && typeof saved.picks === 'object') idlePref.picks = saved.picks;
    } catch (e) { /* ignore */ }
    return idlePref;
  }
  function saveIdlePrefs() {
    try {
      localStorage.setItem(IDLE_KEY, JSON.stringify({ mode: idlePref.mode, picks: idlePref.picks, at: Date.now() }));
    } catch (e) { /* ignore */ }
  }
  /** 这套形象的全部动作（voice-index.js 里烘焙的 skin.pool） */
  function skinPool(skin) {
    if (!skin) return [];
    if (skin.pool && skin.pool.length) return skin.pool;
    return (skin.tree && skin.tree.idle) ? skin.tree.idle : [];
  }
  function idlePicksOf(skin) {
    if (!skin) return [];
    var arr = idlePref.picks && idlePref.picks[skin.id];
    return Array.isArray(arr) ? arr : [];
  }
  /** 按当前模式算出真正要用的待机池 */
  function resolveIdlePool(skin) {
    if (!skin) return [];
    var curated = (skin.tree && skin.tree.idle) ? skin.tree.idle.slice() : [];
    if (idlePref.mode === 'all') return skinPool(skin).slice();
    if (idlePref.mode === 'custom') {
      var all = skinPool(skin);
      var picked = idlePicksOf(skin).filter(function (n) { return all.indexOf(n) >= 0; });
      if (picked.length) return picked;
    }
    return curated;
  }
  function idleModeText() {
    var skin = currentSkin();
    if (idlePref.mode === 'all') return panelTr('全部动作') + ' · ' + skinPool(skin).length + ' ' + panelTr('段');
    if (idlePref.mode === 'custom') {
      var n = idlePicksOf(skin).length;
      return n ? (panelTr('自己选') + ' · ' + n + ' ' + panelTr('段')) : panelTr('自己选（还没勾，暂用精选）');
    }
    return panelTr('精选') + ' · ' + ((skin && skin.tree && skin.tree.idle) ? skin.tree.idle.length : 0) + ' ' + panelTr('段');
  }
  function stripAnimPrefix(name, skin) {
    var p = (skin && (skin.poolPrefix || skin.prefix)) || '';
    var s = String(name || '');
    return (p && s.indexOf(p) === 0) ? s.slice(p.length) : s;
  }
  /** 把算出来的池子套到正在跑的 sprite 上（换形象会走 applySkin，那条路自己算） */
  function applyIdlePool(opts) {
    var skin = currentSkin();
    var sprite = getSprite();
    if (!skin || !sprite || !sprite.animations) return false;
    var pool = resolveIdlePool(skin);
    if (!pool.length) return false;
    sprite.animations.idle = pool;
    if (opts && opts.replay && typeof sprite.playOnce === 'function' && pool.indexOf(sprite.anim) < 0) {
      try { sprite.playOnce(pool[0]); } catch (e) { /* ignore */ }
    }
    return true;
  }

  function readPowerPrefs() {
    try {
      var raw = window.localStorage && window.localStorage.getItem(POWER_KEY);
      if (raw === '1') powerPref = true;
    } catch (e) { /* ignore */ }
  }

  function savePowerPrefs() {
    try {
      if (window.localStorage) window.localStorage.setItem(POWER_KEY, powerPref ? '1' : '0');
    } catch (e) { /* ignore */ }
  }

  function idleVideo() {
    var sprite = getSprite();
    return sprite && !sprite.frozen && !sprite.playback ? sprite.idleVideo : null;
  }

  function holdIdleVideo(event) {
    var video = idleVideo();
    if (!video || (event && event.target !== video) || video.paused || video.ended) return;
    video.pause();
    powerPaused = video;
  }

  function setIdleHold(hold) {
    if (hold === powerHold) return;
    powerHold = hold;
    if (hold) {
      // 点播与事件可以正常换源，回到自动待机后再定格。
      document.addEventListener('playing', holdIdleVideo, true);
      holdIdleVideo();
      return;
    }
    document.removeEventListener('playing', holdIdleVideo, true);
    var video = powerPaused;
    powerPaused = null;
    // 双缓冲可能已换面，或已被占用锁冻结。只恢复这次主动暂停的前台视频。
    if (video && video === idleVideo() && video.isConnected && video.paused && !video.ended) {
      video.play().catch(function () { /* 换源或销毁时由动画链接管 */ });
    }
  }

  function powerHidden() {
    return nativeWindow ? nativeWindow.hidden : document.hidden;
  }

  function checkPowerTimer() {
    powerTimer = null;
    if (!powerPref || powerHidden()) return;
    var remaining = powerDue - performance.now();
    if (remaining > 0) powerTimer = setTimeout(checkPowerTimer, remaining);
    else setIdleHold(true);
  }

  function kickPowerTimer() {
    if (!powerPref || powerHidden()) return;
    powerDue = performance.now() + 30000;
    setIdleHold(false);
    // 高频鼠标移动只更新截止时间。每个窗口至多保留一个定时器。
    if (powerTimer === null) powerTimer = setTimeout(checkPowerTimer, 30000);
  }

  function syncIdleVisibility() {
    clearTimeout(powerTimer);
    powerTimer = null;
    setIdleHold(powerHidden());
    kickPowerTimer();
  }

  function syncPowerMode() {
    for (var type of ['mousemove', 'mousedown']) {
      if (powerPref) document.addEventListener(type, kickPowerTimer, { passive: true });
      else document.removeEventListener(type, kickPowerTimer);
    }
    syncIdleVisibility();
  }

  function clampInterval(value) {
    var sec = Number(value);
    if (!isFinite(sec)) return 90;
    return Math.min(180, Math.max(60, Math.round(sec)));
  }

  function applySettings(remote, local = false) {
    if (!remote) return;
    if (local) localAt = typeof remote.at === 'string' ? remote.at : '';
    else {
      if (localAt && remote.at && localAt > remote.at) return;
      settingsAt = typeof remote.at === 'string' ? remote.at : settingsAt;
    }
    // 部分默认值只更新明确给出的字段，不能靠缺省开关开启已关闭的原声。
    if (typeof remote.enabled === 'boolean') enabled = remote.enabled;
    if (remote.intervalSec !== undefined) intervalSec = clampInterval(remote.intervalSec);
    if (remote.voiceLang !== undefined) voiceLang = normLang(remote.voiceLang, voiceLang);
    if (remote.subLang !== undefined) subLang = normLang(remote.subLang, subLang);
    if (remote.menuLang !== undefined) menuLang = normLang(remote.menuLang, menuLang);
    if (remote.panelLang !== undefined) panelLang = normPanelLang(remote.panelLang, panelLang);
    if (typeof remote.scale === 'number') {
      var nextScale = clampScale(remote.scale);
      if (Math.abs(nextScale - scalePref) > 0.001) {
        scalePref = nextScale;
        applyScale(nextScale);
      }
    }
    if (remote.lines === null) allowedLines = null;
    if (Array.isArray(remote.lines)) {
      allowedLines = {};
      for (var i = 0; i < remote.lines.length; i++) {
        var idx = Number(remote.lines[i]);
        if (isFinite(idx)) allowedLines[idx] = true;
      }
    }
  }

  // 保留只设间隔、语言或白名单的旧格式。无关对象或损坏的开关按读取失败处理。
  function validSettingsDefaults(value) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
    if ('enabled' in value) return typeof value.enabled === 'boolean';
    return value.lines === null || Array.isArray(value.lines) ||
      Number.isFinite(value.intervalSec) || Number.isFinite(value.scale) ||
      ['voiceLang', 'subLang', 'menuLang', 'panelLang'].some(function (key) { return typeof value[key] === 'string'; });
  }

  function detachSettingsScript() {
    if (!settingsScript) return;
    var script = settingsScript;
    settingsScript = null;
    window.clearTimeout(settingsTimeout);
    settingsTimeout = null;
    script.onload = script.onerror = null;
    // 还原普通属性，释放接收器持有的脚本。
    Object.defineProperty(window, '__COLUMBINA_VOICE_SETTINGS', {
      configurable: true, writable: true, value: script.defaults
    });
    if (script.parentNode) script.parentNode.removeChild(script);
  }

  // 只在可见时重试。隐藏前已出队的回调不得消费恢复后的新一轮。
  function syncSettingsRetry() {
    if (!isScheduledVisible()) {
      if (settingsRetry) window.clearTimeout(settingsRetry.id);
      settingsRetry = null;
      return;
    }
    if (settingsDone || settingsScript || settingsRetry || !settingsAttempts) return;
    var retry = settingsRetry = {};
    retry.id = window.setTimeout(function () {
      if (retry !== settingsRetry) return;
      settingsRetry = null;
      if (isScheduledVisible()) loadSettings();
    }, SETTINGS_RETRY_MS);
  }

  function loadSettings() {
    if (settingsDone || settingsScript || settingsRetry) return;
    settingsAttempts++;
    var script = settingsScript = document.createElement('script');
    // 移除超时节点不能保证停止脚本执行。仅接收这一份静态脚本同步写入的值。
    Object.defineProperty(window, '__COLUMBINA_VOICE_SETTINGS', {
      configurable: true,
      get() { return script.defaults; },
      set(value) { if (document.currentScript === script) script.defaults = value; }
    });
    script.src = SETTINGS_SCRIPT + '?t=' + Date.now();
    script.async = true;
    function finish(ok) {
      if (script !== settingsScript) return;
      detachSettingsScript();
      var remote = ok && script.defaults;
      if (!validSettingsDefaults(remote)) {
        if (settingsAttempts >= 3) settingsDone = true;
        else syncSettingsRetry();
        return;
      }
      // 随包默认值是静态文件。即使本地偏好更新而胜出，这个页面也不必再读。
      settingsDone = true;
      applySettings(remote);
      if (!enabled || whisperTimer === null) scheduleWhisper();
    }
    script.onload = function () { finish(true); };
    script.onerror = function () { finish(false); };
    settingsTimeout = window.setTimeout(function () { finish(false); }, SETTINGS_LOAD_MS);
    try { document.head.appendChild(script); } catch { finish(false); }
  }

  /** 允许被念到的台词（设置里没勾 = 全部）。 */
  function lineAllowed(line) {
    return allowedLines === null || allowedLines[line.index] === true;
  }

  var recentLines = [];
  function markLine(line) {
    if (!line) return;
    recentLines.push(line.index);
    if (recentLines.length > 12) recentLines.shift();
    lastText = subtitleOf(line);
    lastAt = Date.now();
  }

  /** 碎碎念优先念一整句官方台词：按当前场合挑，避开刚念过的。 */
  function pickWhisperLine(scene) {
    var labels = SCENE_POOLS[scene] || SCENE_POOLS.musing;
    var preferred = [];
    var rest = [];
    for (var i = 0; i < lineList.length; i++) {
      var line = lineList[i];
      if (!lineAllowed(line)) continue;
      if (recentLines.indexOf(line.index) >= 0) continue;
      var hit = false;
      for (var k = 0; k < labels.length && !hit; k++) {
        if (line.labels && line.labels.indexOf(labels[k]) >= 0) hit = true;
      }
      (hit ? preferred : rest).push(line);
    }
    var pool = preferred.length ? preferred : rest;
    if (!pool.length) {
      // 勾的台词太少、都刚念过：退一步，允许重复，别让碎碎念哑掉
      pool = lineList.filter(function (l) { return lineAllowed(l); });
    }
    if (!pool.length) return null;
    return pool[Math.floor(Math.random() * pool.length)];
  }

  // ---------- 今天的天气（网络定位 + open-meteo，公开接口，不需要 key） ----------
  // 菜单点「天气 → 今天的天气」：先弹一行今天的数据，再念一句对得上的官方原声台词。
  // 定位按 IP 猜城市，猜错了在菜单里点「重新定位」；取不到就只留一句软话，不弹报错。
  var WEATHER_GEO_KEY = 'columbina-voice-geo-v1';
  var WEATHER_CACHE_KEY = 'columbina-voice-weather-v1';
  var WEATHER_TTL_MS = 20 * 60 * 1000;
  var WEATHER_GEO_TTL_MS = 24 * 60 * 60 * 1000;
  var WEATHER_API = 'https://api.open-meteo.com/v1/forecast';
  var weatherGeo = null;
  var weatherCache = null;
  var weatherPending = null;
  var weatherPendingShow = 0;     // 挂着的那趟取数领的是哪个展示号
  // 同一轮取数还没回来：后台刷新搭这一趟，别再另起一代把结果顶掉
  var weatherInflight = null;
  var weatherInflightForced = false;  // 这趟是否在等（或就是）一次强制定位
  /* 这一趟合流请求是在哪个定位代次下发出的：右键重新定位领新代次后，
     旧请求立即失去合流资格，后来的人宁可另起一趟也不等一份旧坐标的结果。 */
  var weatherInflightGeo = 0;
  var weatherInflightSpot = null;
  // 每次真的去问网络就 +1。晚到的回包（尤其地名反查）拿旧代次，一律不许写盘，
  // 否则「上海定位 + 广州反查」这种交错会把坐标和城市名写串（见 ownsWeatherGeo）。
  var weatherGen = 0;
  // 定位请求自己的代次：连点「重新定位」时，先发后到的旧定位不许覆盖新坐标
  var geoGen = 0;
  // 展示代次：只回答「这次取回来的天气还该不该说出口」。写盘有 weatherGen 守着，
  // 但请求回来得晚时，气泡和语音仍会把过期的那座城说出来（广州 21℃ 盖掉上海 16℃）。
  // 手动播报与重新定位各自领一个号；后台预热不领号，免得把用户正在听的那句掐掉。
  var weatherDisplayGen = 0;
  function bumpWeatherDisplay() { return ++weatherDisplayGen; }
  function weatherDisplayOwned(gen) { return gen === weatherDisplayGen; }

  // 官方台词里跟天气对得上的几行：用菜单标签找下标，索引重排也不会错位
  var WEATHER_LINE_LABELS = {
    rain: '下雨的时候', drizzle: '下雨的时候', shower: '下雨的时候',
    thunder: '打雷的时候', snow: '下雪的时候', wind: '刮大风了',
  };

  var WEATHER_WORDS = {
    zh: {
      clear: '晴', partly: '晴间多云', cloud: '多云', over: '阴',
      fog: '有雾', drizzle: '毛毛雨', rain: '下雨', shower: '阵雨',
      snow: '下雪', thunder: '雷阵雨', wind: '风大',
    },
    ja: {
      clear: '晴れ', partly: '晴れ時々曇り', cloud: '曇り時々晴れ', over: '曇り',
      fog: '霧', drizzle: '小雨', rain: '雨', shower: 'にわか雨',
      snow: '雪', thunder: '雷雨', wind: '風が強い',
    },
    en: {
      clear: 'clear', partly: 'mostly clear', cloud: 'partly cloudy', over: 'overcast',
      fog: 'foggy', drizzle: 'drizzle', rain: 'rain', shower: 'showers',
      snow: 'snow', thunder: 'thunderstorm', wind: 'windy',
    },
  };

  var menuLineByLabel = {};
  var menuGroupLines = {};
  (function indexVoiceMenu() {
    var spec = bank.menu || [];
    for (var i = 0; i < spec.length; i++) {
      var group = spec[i] || [];
      var pairs = group[1] || [];
      var idxs = [];
      for (var k = 0; k < pairs.length; k++) {
        var pair = pairs[k] || [];
        if (menuLineByLabel[pair[0]] === undefined && typeof pair[1] === 'number') {
          menuLineByLabel[pair[0]] = pair[1];
        }
        if (typeof pair[1] === 'number') idxs.push(pair[1]);
      }
      menuGroupLines[group[0]] = idxs;
    }
  })();

  function readStore(key) {
    try {
      var raw = window.localStorage && window.localStorage.getItem(key);
      return raw ? JSON.parse(raw) : null;
    } catch (e) {
      return null;
    }
  }

  function writeStore(key, value) {
    try {
      if (window.localStorage) window.localStorage.setItem(key, JSON.stringify(value));
    } catch (e) { /* localStorage 不可用就只留内存 */ }
  }

  /** 带超时的 fetch：断网时不能把桌宠卡住 */
  function fetchJson(url, ms) {
    return new Promise(function (resolve, reject) {
      var ctl = typeof AbortController === 'function' ? new AbortController() : null;
      var done = false;
      var timer = setTimeout(function () {
        if (done) return;
        done = true;
        if (ctl) { try { ctl.abort(); } catch (e) { /* ignore */ } }
        reject(new Error('timeout'));
      }, ms || 9000);
      fetch(url, { cache: 'no-store', signal: ctl ? ctl.signal : undefined })
        .then(function (res) {
          if (!res.ok) throw new Error('http ' + res.status);
          return res.json();
        })
        .then(function (data) {
          if (done) return;
          done = true;
          clearTimeout(timer);
          resolve(data);
        })
        .catch(function (err) {
          if (done) return;
          done = true;
          clearTimeout(timer);
          reject(err);
        });
    });
  }

  /** 手上的坐标：内存 > 本地存档。过期也照样留着用——经纬度不会一夜之间失效，
  *  拿它继续问天气，总比「定位一抖 → 整句天气跟着塌」强。 */
  function savedGeo() {
    var geo = weatherGeo || readStore(WEATHER_GEO_KEY);
    if (geo && isFinite(geo.lat) && isFinite(geo.lon)) {
      weatherGeo = geo;
      return geo;
    }
    return null;
  }

  function geoFresh(geo) {
    return !!geo && Date.now() - (Number(geo.at) || 0) < WEATHER_GEO_TTL_MS;
  }

  /** 两个坐标是不是同一处：1e-6 度≈11 厘米，够判「还是原来那个点」，
  *  也不会被浮点抖动误判成搬家。城市名只用来展示，判身份一律看坐标。 */
  function sameSpot(a, b) {
    if (!a || !b) return false;
    var la = Number(a.lat), lb = Number(b.lat), oa = Number(a.lon), ob = Number(b.lon);
    if (!isFinite(la) || !isFinite(lb) || !isFinite(oa) || !isFinite(ob)) return false;
    return Math.abs(la - lb) < 1e-6 && Math.abs(oa - ob) < 1e-6;
  }

  /** 两台记录的城市原文名是不是同一个地方（只用于「旧存档没记坐标」时复用译名） */
  function sameCityName(a, b) {
    var x = String(a || '').toLowerCase().trim();
    var y = String(b || '').toLowerCase().trim();
    return !!x && x === y;
  }

  /** 这次反查/写回还算不算数：
  *  ① 代次过期（期间又发起过一次取数）→ 不算，别拿上一座城的结果盖新结果；
  *  ② 坐标已经换成别的城（比如「重新定位」先完成了）→ 不算。
  *  两个条件缺一不可：只判代次时，同代但坐标被外力改掉仍会写串。 */
  function ownsWeatherGeo(geo, gen) {
    if (!geo) return false;
    if (typeof gen === 'number' && gen !== weatherGen) return false;
    var cur = savedGeo();
    if (!cur) return true; // 从没存过（开机预热那一趟）：允许写
    return sameSpot(cur, geo);
  }

  /** 问一次 ipwho.is；失败就 reject，由 locate() 决定要不要拿旧坐标顶上 */
  function fetchGeo() {
    var gen = ++geoGen;
    // ipwho.is 免 key、回 CORS 头；只取需要的字段，省流量
    var url = 'https://ipwho.is/?fields=success,city,region,country,country_code,latitude,longitude';
    var prev = weatherGeo || readStore(WEATHER_GEO_KEY);
    return fetchJson(url, 6000).then(function (data) {
      if (!data || data.success === false || !isFinite(data.latitude) || !isFinite(data.longitude)) {
        throw new Error('geo failed');
      }
      var geo = {
        city: String(data.city || data.region || ''),
        region: String(data.region || ''),
        country: String(data.country || ''),
        countryCode: String(data.country_code || ''),
        lat: Number(data.latitude),
        lon: Number(data.longitude),
        at: Date.now(),
      };
      // ipwho.is 只给英文城市名。同一个城市就把之前反查到的中文名接过来，
      // 不然每次坐标过期刷新都会把「广州」打回「Guangzhou」。
      if (prev && prev.cityZh && String(prev.city || '').toLowerCase() === geo.city.toLowerCase()) {
        geo.cityZh = String(prev.cityZh);
      }
      // 这一趟定位期间又有人点了「重新定位」：它是旧的那一份，别把新坐标盖回旧城。
      // 明确返回 null（取消），让调用方知道「这一趟没有可用的结果」——不能把这一趟
      // 自己的坐标交出去：冷启动时没有旧坐标可退，旧坐标会被当成有效结果一路写盘。
      if (gen !== geoGen) return null;
      weatherGeo = geo;
      writeStore(WEATHER_GEO_KEY, geo);
      return geo;
    });
  }

  /** 取坐标：有旧坐标就先用、后台悄悄刷新；只有「重新定位」才愿意等网络，而且失败也退回旧坐标 */
  var forceLocating = null;   // 进行中的「重新定位」：普通刷新先等它，别拿旧坐标另起一趟
  function locate(force) {
    var saved = savedGeo();
    if (force) {
      var p = fetchGeo().then(function (g) {
        // 这一趟被更新的定位顶掉了：有旧坐标就用旧坐标，没有就报错，由调用方决定怎么开口。
        if (g) return g;
        if (saved) return saved;
        throw new Error('geo superseded');
      }).catch(function (err) {
        if (saved) return saved;
        throw err;
      });
      forceLocating = p;
      var done = function () { if (forceLocating === p) forceLocating = null; };
      p.then(done, done);
      return p;
    }
    /* 用户刚点了「重新定位」，普通刷新（比如 8 秒后的旧数据重试）先等它：
       否则手头这份旧坐标会先起一趟取数、把代次推上去，手动定位反而因为失号退回旧城。 */
    if (forceLocating) return forceLocating;
    if (!saved) return fetchGeo();
    if (!geoFresh(saved)) fetchGeo().catch(function () { /* 后台刷新失败就继续用旧的 */ });
    return Promise.resolve(saved);
  }

  /** 中文界面里「Guangzhou」不好看：再问一次地名库，失败也不挡播报 */
  function localizeCity(geo, gen) {
    if (!geo || !geo.city || geo.cityZh) return Promise.resolve(geo);
    if (normLang(subLang, 'zh') !== 'zh' || geo.countryCode !== 'CN') return Promise.resolve(geo);
    var url = 'https://geocoding-api.open-meteo.com/v1/search?name=' +
      encodeURIComponent(geo.city) + '&count=1&language=zh&format=json';
    return fetchJson(url, 7000).then(function (data) {
      var hit = data && data.results && data.results[0];
      if (hit && hit.name) {
        // 反查可能要 2 秒，回来时用户可能已经「重新定位」到另一座城了：
        // 这时候写盘会把新坐标打回旧城，顺带把新城的温度标上旧城名（串城）。
        // 先验归属再改共享对象：同坐标的两趟取数共用一个 geo，晚到的旧反查
        // 就算不写盘，也能把内存里的译名改回旧的。
        if (!ownsWeatherGeo(geo, gen)) return geo;
        geo.cityZh = String(hit.name);
        // 通过校验也别整份写回旧对象：期间可能已经用同一坐标重新定位过，整份覆盖会把
        // 定位时间（at）退回旧值。把译名合并到「当前那条坐标记录」上再写。
        var curGeo = savedGeo();
        if (curGeo && curGeo !== geo && sameSpot(curGeo, geo)) {
          if (!curGeo.cityZh) {
            curGeo.cityZh = geo.cityZh;
            weatherGeo = curGeo;
            writeStore(WEATHER_GEO_KEY, curGeo);
          }
        } else {
          writeStore(WEATHER_GEO_KEY, geo);
        }
        // 天气存档里那句「Guangzhou」也顺手改成「广州」，免得下次先端旧数据时又冒出英文。
        // 但只给「同一处生成的」那份预报改名：上海的反查不能给广州那份 21℃ 贴上「上海」的标签。
        if (weatherCache && sameSpot(weatherCache, geo) &&
          weatherCache.city && String(weatherCache.city) !== geo.cityZh) {
          weatherCache.city = geo.cityZh;
          writeStore(WEATHER_CACHE_KEY, weatherCache);
        }
      }
      return geo;
    }).catch(function () { return geo; });
  }

  /** 中文地名只是锦上添花：和天气请求并行，最多再多等 ms；等不到就先用英文名把天气播出去 */
  function localizeCityWithin(geo, ms, gen) {
    return new Promise(function (resolve) {
      var settled = false;
      var timer = setTimeout(function () {
        if (settled) return;
        settled = true;
        // 先按英文名把天气播出去，但反查不放弃：成了会写进缓存，下一次就是中文了
        resolve(geo);
      }, ms);
      localizeCity(geo, gen).then(function (g) {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(g || geo);
      }, function () {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(geo);
      });
    });
  }

  // WMO weather code → 我们自己认的天气类别
  function kindOf(code) {
    var c = Number(code) || 0;
    if (c === 0) return 'clear';
    if (c === 1) return 'partly';
    if (c === 2) return 'cloud';
    if (c === 3) return 'over';
    if (c === 45 || c === 48) return 'fog';
    if (c >= 51 && c <= 57) return 'drizzle';
    if (c >= 61 && c <= 67) return 'rain';
    if (c >= 71 && c <= 77) return 'snow';
    if (c >= 80 && c <= 82) return 'shower';
    if (c >= 85 && c <= 86) return 'snow';
    if (c >= 95) return 'thunder';
    return 'cloud';
  }

  /** 天气接口在国内线路偶尔会抖：单次别等太久，失败再试一次，两次合计不到 12.5s 就出结论 */
  function fetchWeatherJson(url) {
    return fetchJson(url, 8000).catch(function () {
      return new Promise(function (resolve) { setTimeout(resolve, 400); }).then(function () {
        return fetchJson(url, 4000);
      });
    });
  }

  function readWeather(opts) {
    opts = opts || {};
    if (!opts.fresh && weatherCache && Date.now() - (weatherCache.at || 0) < WEATHER_TTL_MS) {
      return Promise.resolve(weatherCache);
    }
    /* 同一轮定位取数还没回来：后台刷新与「右键预热」都搭这一趟，别再各发一代——
       否则后发的那趟抢走 weatherGen，先到的成功预报反而写不回，缓存仍停在旧城。
       只搭同一轮（定位代次相同）的请求；手动重定位（geo:true）永远另起。 */
    if (weatherInflight && opts.geo !== true && weatherInflightGeo === geoGen) {
      /* 代次相同还不够：旧坐标在途、IP 已经换成新城的这一小段，不能再把旧城预报递出去。
         坐标未知（强制定位还没回来）时，那一趟就是这轮要找的，可以复用。 */
      var inflightSpot = weatherInflightSpot;
      var landedSpot = savedGeo();
      if (inflightSpot && landedSpot && sameSpot(inflightSpot, landedSpot)) return weatherInflight;
      if (!inflightSpot && weatherInflightForced) return weatherInflight;
    }
    var gen = ++weatherGen;
    var geoP = opts.geo ? locate(true) : locate(false);
    /* 普通刷新在强制定位等 IP 时也会搭上 forceLocating：这趟同样要标成「在等强制定位」，
       否则第二个刷新看它没标，又要另起一趟。 */
    var waitsForce = opts.geo === true || forceLocating != null;
    var run = geoP.then(function (geo) {
      if (weatherInflight === run) weatherInflightSpot = { lat: Number(geo.lat), lon: Number(geo.lon) };
      // 天气和中文地名并行发出：地名最多再等 1.5s，等不到就先按英文名把天气播出去
      var cityP = localizeCityWithin(geo, 2500, gen);
      var url = WEATHER_API +
        '?latitude=' + geo.lat.toFixed(4) + '&longitude=' + geo.lon.toFixed(4) +
        '&current=temperature_2m,relative_humidity_2m,weather_code,wind_speed_10m' +
        '&daily=temperature_2m_max,temperature_2m_min,weather_code' +
        '&timezone=auto&forecast_days=1';
      var weatherP = fetchWeatherJson(url).then(function (data) {
        var cur = data && data.current;
        var daily = data && data.daily;
        if (!cur || !daily || !Array.isArray(daily.temperature_2m_max)) throw new Error('weather shape');
        var wind = Number(cur.wind_speed_10m) || 0;
        var kind = kindOf(cur.weather_code);
        return {
          at: Date.now(),
          code: Number(cur.weather_code) || 0,
          temp: Math.round(Number(cur.temperature_2m)),
          humidity: Math.round(Number(cur.relative_humidity_2m)),
          wind: Math.round(wind),
          tmin: Math.round(Number(daily.temperature_2m_min[0])),
          tmax: Math.round(Number(daily.temperature_2m_max[0])),
          kind: kind,
          mood: (wind >= 26 && (kind === 'clear' || kind === 'partly' || kind === 'cloud' || kind === 'over')) ? 'wind' : kind,
          city: '',
          tz: String(data.timezone || ''),
        };
      });
      return Promise.all([weatherP, cityP]).then(function (pair) {
        var w = pair[0];
        var g = pair[1] || geo;
        w.city = (g && g.cityZh) || geo.cityZh || geo.city || '';
        // 记下这份预报出自哪个坐标：以后地名译文、旧数据播报都要用它判归属
        w.lat = Number(geo.lat);
        w.lon = Number(geo.lon);
        // 期间又发起过一次取数（比如用户连点了「重新定位」）：这一趟的天已经过时，别写盘盖掉新的
        /* 代次管「有没有更新的一次取数」，坐标管「这趟数据是不是现在这座城」：
           右键重新定位先写坐标、后起取数的那段窗口里，旧城预报仍可能持着最新代次。 */
        if (gen === weatherGen && (!weatherGeo || sameSpot(weatherGeo, geo))) {
          weatherCache = w;
          writeStore(WEATHER_CACHE_KEY, w);
        }
        return w;
      });
    }).catch(function (err) {
      // 网络抖一下就整句「问不到」太脆：手里有旧数据就先顶上去，只标一句「早些时候」
      var stale = weatherCache || readStore(WEATHER_CACHE_KEY);
      if (stale && typeof stale.temp === 'number') {
        var back = {};
        for (var k in stale) back[k] = stale[k];
        back.stale = true;
        return back;
      }
      throw err;
    });
    weatherInflight = run;
    weatherInflightForced = waitsForce;
    weatherInflightGeo = geoGen;
    /* 新请求接管槽位时，旧请求留下的坐标不能再算在它头上 */
    weatherInflightSpot = null;
    var doneInflight = function () {
      if (weatherInflight === run) {
        weatherInflight = null;
        weatherInflightForced = false;
        weatherInflightGeo = 0;
        weatherInflightSpot = null;
      }
    };
    run.then(doneInflight, doneInflight);
    return run;
  }

  function weatherWords() {
    return WEATHER_WORDS[normLang(subLang, 'zh')] || WEATHER_WORDS.zh;
  }

  /** 旧数据要说明白是「哪一天的几点」测的——只写 HH:MM 的话，昨天那份看着和今早那份一模一样。
  *  今天 → 21:38；昨天及更早 → 11-18 21:38；跨年 → 2025-11-18 21:38。刚取到的不加注解。 */
  function weatherAgeText(w) {
    var at = Number(w && w.at) || 0;
    if (!at) return '';
    if (Date.now() - at < 5 * 60 * 1000) return '';
    var d = new Date(at);
    var now = new Date();
    var hh = ('0' + d.getHours()).slice(-2);
    var mm = ('0' + d.getMinutes()).slice(-2);
    var sameDay = d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth() && d.getDate() === now.getDate();
    var day = ('0' + (d.getMonth() + 1)).slice(-2) + '-' + ('0' + d.getDate()).slice(-2);
    if (d.getFullYear() !== now.getFullYear()) day = d.getFullYear() + '-' + day;
    var stamp = sameDay ? hh + ':' + mm : day + ' ' + hh + ':' + mm;
    var lang = normLang(subLang, 'zh');
    if (lang === 'ja') return '（古い記録・' + stamp + '）';
    if (lang === 'en') return ' (older reading, ' + stamp + ')';
    return '（旧数据 · ' + stamp + '）';
  }

  function weatherSummary(w) {
    var lang = normLang(subLang, 'zh');
    var cond = weatherWords()[w.kind] || weatherWords().cloud;
    var city = w.city ? ' · ' + w.city : '';
    var late = w.stale ? weatherAgeText(w) : '';
    if (lang === 'ja') return late + '今日は' + cond + '、' + w.temp + '℃（' + w.tmin + '〜' + w.tmax + '℃）' + city;
    if (lang === 'en') return late + 'Today ' + cond + ', ' + w.temp + '℃ (' + w.tmin + '–' + w.tmax + '℃)' + city;
    return late + '今天' + cond + '，' + w.temp + '℃，' + w.tmin + '~' + w.tmax + '℃' + city;
  }

  function weatherFailText() {
    var lang = normLang(subLang, 'zh');
    if (lang === 'ja') return '今日の天気は…いま聞けないみたい。あとでもう一度見てみるね。';
    if (lang === 'en') return 'The weather... I cannot reach it right now. I will try again a bit later.';
    return '今天的天气…这会儿问不到呢。过一会儿我再试一次。';
  }

  function weatherLocText(w) {
    var lang = normLang(subLang, 'zh');
    var city = (w && w.city) || '？';
    if (lang === 'ja') return 'あなたは' + city + 'にいるのね。';
    if (lang === 'en') return 'I think you are in ' + city + '.';
    return '我看到你在' + city + '呢。';
  }

  function chatLinePool() {
    var idxs = menuGroupLines['闲聊'] || [];
    var pool = [];
    for (var i = 0; i < idxs.length; i++) {
      var line = lineList[idxs[i]];
      if (line && lineFileOf(line, voiceLang)) pool.push(line);
    }
    return pool;
  }

  var lastWeatherChatterText = '';
  function weatherLine(w) {
    var label = WEATHER_LINE_LABELS[w.mood];
    var idx = label === undefined ? undefined : menuLineByLabel[label];
    if (typeof idx === 'number' && lineList[idx]) return lineList[idx];
    // 天气没有专属台词（比如晴天）时退回闲聊，但别把刚念过的那句接着再念一遍
    var pool = chatLinePool();
    if (!pool.length) return null;
    var fresh = [];
    for (var i = 0; i < pool.length; i++) {
      var sub = subtitleOf(pool[i]);
      if (sub !== lastText && sub !== lastWeatherChatterText) fresh.push(pool[i]);
    }
    var base = fresh.length ? fresh : pool;
    var picked = base[Math.floor(Math.random() * base.length)];
    lastWeatherChatterText = picked ? subtitleOf(picked) : '';
    return picked;
  }

  /** 主流程：先垫一句「让我看看」，数据回来先上字幕，念完再让台词接上；两句都带自己的字幕 */
  function speakWeather(opts) {
    opts = opts || {};
    /* 只在旧请求仍拥有展示号时合并：重新定位把号顶掉之后，
       旧 Promise 不该再吞掉用户刚点出来的这次播报。 */
    if (weatherPending && weatherDisplayOwned(weatherPendingShow)) return weatherPending;
    stopAudio();
    var startedAt = Date.now();
    var lang = normLang(subLang, 'zh');
    var manual = opts.manual === true;
    // 这一次播报的展示号：下面每次要对用户开口（气泡、延迟揭晓、念台词）之前，
    // 都要确认自己还没被更新的一次播报或重新定位顶掉。
    var myShow = bumpWeatherDisplay();
    var thinking = lang === 'ja' ? '今日の天気を見てみるね…'
      : lang === 'en' ? 'Let me check the weather…'
        : '让我看看今天的天气…';
    // 手动点「今天的天气」时，手里那份旧数据先端上来（标清是哪一天的几点），网络回来再换。
    // 这样点下去就有字，等多久都不像"没反应"。
    var earlyText = '';
    if (manual) {
      var cached = weatherCache || readStore(WEATHER_CACHE_KEY);
      if (cached && typeof cached.temp === 'number') {
        var snap = {};
        for (var ck in cached) snap[ck] = cached[ck];
        snap.stale = Date.now() - (Number(snap.at) || 0) >= 5 * 60 * 1000;
        // 存档里可能是「Guangzhou」这种英文名（旧版本写进去的），先把中文名补上再念。
        // 只有「这份预报确实来自当前这处」才敢改名：换城之后旧预报要留着它自己那座城的名字。
        // 旧存档没记坐标的，只按「原文城市名一致」补译名——否则会把广州那份 21℃ 说成上海的天气。
        var g0 = weatherGeo || savedGeo();
        var cacheHasSpot = isFinite(Number(snap.lat)) && isFinite(Number(snap.lon));
        var mayRename = cacheHasSpot
          ? sameSpot(snap, g0)
          : sameCityName(snap.city, g0 && g0.city);
        if (g0 && g0.cityZh && mayRename) snap.city = String(g0.cityZh);
        earlyText = weatherSummary(snap);
        showBubble(earlyText, Math.max(3600, Math.min(9200, 1500 + earlyText.length * 130)), true);
      }
    }
    if (!earlyText) showBubble(thinking, 20000, true);
    // 等太久会让人以为没反应：4 秒还没回来就换一句，把"还在等"说出口（已经有旧数据的就不再插这句）
    var reassure = earlyText ? null : setTimeout(function () {
      if (!weatherDisplayOwned(myShow)) return;
      var still = lang === 'ja' ? '雲が少し厚いみたい、もう少し待ってね…'
        : lang === 'en' ? 'The readings are slow to come... give me a moment…'
          : '云有点厚，再等等…';
      showBubble(still, 9000, true);
    }, 4000);
    var pending = readWeather({ fresh: manual, geo: opts.geo === true })
      .then(function (w) {
        if (reassure) clearTimeout(reassure);
        // 这趟天已经被后来的播报/定位顶掉了：不写盘（那边由 weatherGen 管），也不许开口
        if (!weatherDisplayOwned(myShow)) return w;
        // 20 分钟内先把缓存端上来（免得每次都要等网络），再在后台静默刷新，
        // 这样下一次问到的已经是新的；刷不到就算了，手里这份照旧能用。
        // 手动点的已经强制刷新过了，不用再补一刀。
        if (!manual && !w.stale) {
          var age = Date.now() - (Number(w.at) || 0);
          if (age > 4 * 60 * 1000) readWeather({ fresh: true }).catch(function () { /* 后台刷新失败不打扰 */ });
        } else if (w.stale) {
          // 端的是旧数据：先把话说出去，过一会儿再偷偷试一次，下次问就是新的
          setTimeout(function () {
            readWeather({ fresh: true }).catch(function () { /* 还是不行就等下次 */ });
          }, 8000);
        }
        var summary = weatherSummary(w);
        var ms = Math.max(3600, Math.min(9200, 1500 + summary.length * 130));
        if (summary !== earlyText) {
          // 手上那份旧数据已经出口了：先收一下，说一句「再看一眼」当过渡，再把新的说出来。
          // 直接原地换字像抽帧，收起来又不出声像卡了一下，中间垫一句最自然。
          if (earlyText && retractBubble()) {
            var bridge = lang === 'ja' ? 'うん……もう一度見てみるね。'
              : lang === 'en' ? 'Mm... let me take another look.'
                : '唔……让我再看一眼。';
            // 桥接句要留够读完的时间：数据回得再快也让它站够 bridgeMinMs，
            // 回得慢就一直挂着（showBubble 的时长给到上限），别闪一下就没了。
            var bridgeShownAt = Date.now();
            var bridgeMinMs = 2000;
            var bridgeMaxMs = 6000;
            showBubble(bridge, bridgeMaxMs, true);
            var reveal = function () {
              if (!weatherDisplayOwned(myShow)) return;
              var rest = bridgeMinMs - (Date.now() - bridgeShownAt);
              if (rest > 0) { setTimeout(reveal, rest); return; }
              if (Date.now() - startedAt > 30 * 60 * 1000) return;
              showBubble(summary, ms, false);
            };
            reveal();
          } else {
            showBubble(summary, ms, true);
          }
        }
        var line = weatherLine(w);
        if (!line) return w;
        var wait = Math.min(4200, Math.max(1400, ms - 900));
        return new Promise(function (resolve) { setTimeout(resolve, wait); }).then(function () {
          if (!weatherDisplayOwned(myShow)) return w;
          /* 这句要排进语音队列，可能还要等前面一句念完；真正轮到它时再认一次号，
             期间被重新定位顶掉就不念了（否则会出现「文本已经是新城市、念的还是旧的」）。 */
          playLine(line, true, function () { return weatherDisplayOwned(myShow); }, manual ? 'after-current' : undefined);
          scheduleWhisper();
          return w;
        });
      })
      .catch(function (err) {
        clearTimeout(reassure);
        if (!weatherDisplayOwned(myShow)) return null;
        console.warn('[columbina-voice] 天气取不到：' + (err && err.message ? err.message : err));
        // 已经端过旧数据了就别再拿「问不到」去盖它：那份数据本身还是有效的，
        // 只是这一次没刷新成功而已。顶多用同一句复述一下，不要吓人。
        if (!earlyText) showBubble(weatherFailText(), 5600, true);
        else showBubble(earlyText, 3200, true);
        scheduleWhisper();
        // 失败也留个后手：20 秒后自己再试一次，成了下次问就有新数据
        setTimeout(function () {
          readWeather({ fresh: true }).catch(function () { /* 还是不行就算了 */ });
        }, 20000);
        return null;
      });
    weatherPending = pending;
    weatherPendingShow = myShow;
    var clearPending = function () {
      if (weatherPending === pending) { weatherPending = null; weatherPendingShow = 0; }
    };
    pending.then(clearPending, clearPending);
    return pending;
  }

  function buildWeatherBranch() {
    var city = (weatherCache && weatherCache.city) ||
      (weatherGeo && (weatherGeo.cityZh || weatherGeo.city)) || '';
    return {
      label: '天气',
      hint: city || trText('播报一次'),
      children: [
        {
          label: '今天的天气',
          hint: city || trText('播报一次'),
          action: 'columbina-weather',
          __columbinaWeather: 'today',
        },
        {
          label: '重新定位',
          hint: trText('按网络重新认城市'),
          action: 'columbina-weather-loc',
          __columbinaWeather: 'relocate',
        },
      ],
    };
  }

  (function loadWeatherCache() {
    var saved = readStore(WEATHER_CACHE_KEY);
    if (saved && saved.at && typeof saved.temp === 'number') weatherCache = saved;
    // 中文地名反查一趟要 2s 上下：开机顺手补一次，别等用户点「今天的天气」时才现问。
    // 补上了会写进坐标缓存，之后每次播报都是中文。
    var g = savedGeo();
    if (g && !g.cityZh) localizeCity(g).catch(function () { /* 补不上就算了，播英文名 */ });
  })();

  // ---------- 2D live 形象（四套，随索引里的 skins 下发） ----------
  var skins = bank.skins || [];
  var SKIN_KEY = 'columbina-voice-skin';
  var skinId = 'official';

  function findBySkin(id) {
    for (var i = 0; i < skins.length; i++) if (skins[i].id === id) return skins[i];
    return null;
  }

  function currentSkin() {
    return findBySkin(skinId) || skins[0] || null;
  }

  function skinPrefix() {
    var skin = currentSkin();
    return (skin && skin.prefix) || '';
  }

  readAnimInterval();

  function readSkinPref() {
    try {
      var saved = localStorage.getItem(SKIN_KEY);
      if (saved && findBySkin(saved)) skinId = saved;
    } catch (e) { /* localStorage 不可用就保持默认 */ }
    return skinId;
  }

  // ---------- 菜单文案（中 / 日 / 英） ----------
//#region pet/labels
  var MENU_I18N = {
    ja: {
      '打开网站': 'サイトを開く', '打开软件': 'アプリを開く', '查看余额': '残高を見る', '用量中心': '使用量センター',
      '对话': '会話', '回到初始位置': '元の位置に戻す', '重载配置': '設定を再読み込み',
      '真实物理：开': '物理挙動：オン', '真实物理：关': '物理挙動：オフ', '点一下切换': 'クリックで切替',      '设置面板': '設定パネル', '检查、勾选、修复都在这里': 'チェック・選択・修復はここから',
      '显示位置': '表示先', '仅网页': 'ウェブのみ', '仅桌面': 'デスクトップのみ', '两者': '両方', '都不': 'どちらも表示しない',
      '动作': 'モーション', '待机': '待機', '转向': '振り向き', '拖拽': 'ドラッグ', '点击回应': 'クリック反応', '移动': '移動',
      '亲昵': 'なかよし', '俏皮': 'おちゃめ', '小动作': 'しぐさ', '心情': '気分',
      '余额档位': '残高レベル', '碎碎念表情': 'つぶやきスタンプ', '工作状态': '作業状態',
      '切换间隔': '切替間隔', '2D live 形象': '2D Live モデル', '原声台词': 'オリジナルボイス',
      '原声碎碎念': '録音ボイスのつぶやき', '语言': '言語', '模型大小': 'モデルサイズ',
      '配音': '音声', '字幕': '字幕', '菜单': 'メニュー',
      '中文': '中国語', '日本語': '日本語', 'English': 'English',
      '开': 'オン', '关': 'オフ',
      "这段时间不主动开口": "この時間は自分から話さない",
      "现在会说话": "いまは話します",
      '开启省电': '省電力モードをオン', '关闭省电': '省電力モードをオフ',
      "动画照常播": "アニメは通常再生",
      "定格待机动图，省 CPU / 电量": "待機モーションを止めて節電",
      "闲着 30 秒后暂停待机动图": "30 秒操作がないと停止",
      "一直播": "常に再生",
      "中性待机，不会随机哭/坐牢": "おだやかな待機のみ（ランダムなし）",
      "在下面逐个勾": "下でひとつずつチェック",
      "共 {n} 段，剧情动作也会出现": "全 {n} 本（ストーリー動作も含む）",
      "已选 {n} 段": "{n} 本を選択中",
      '官方表情包': '公式スタンプ', '去眼罩': 'アイマスクなし',
      '带眼罩睁眼': 'アイマスク（開眼）', '带眼罩闭眼': 'アイマスク（閉眼）',
      '当前': '現在', '更多': 'その他', '表情': 'スタンプ',
      '打开设置': '設定を開く', '在 DSH 设置里改': 'DSH 設定で変更', 'Ctrl+左键': 'Ctrl+左クリック',
      "闲暇一下 · 娅娅的表情包时刻": "ひととき · コロンビーナのスタンプ",
      "发一张 Q 版表情": "Q 版スタンプを一枚",
      '天气': '天気', '今天的天气': '今日の天気', '重新定位': '位置情報を更新',
      '音量': '音量', '静音：开': 'ミュート：オン', '静音：关': 'ミュート：オフ',
      '原声碎碎念：开': '録音ボイス：オン', '原声碎碎念：关': '録音ボイス：オフ',
      '夜间勿扰': 'おやすみモード', '开启勿扰': 'おやすみモードをオン', '关闭勿扰': 'おやすみモードをオフ',
      '播报一次': '1回読み上げる', '按网络重新认城市': 'ネットから都市を再取得',
      '待机动作': '待機モーション', '精选（推荐）': 'おすすめ', '当前形象全部动作': 'このモデルの全動作', '自己选…': '自分で選ぶ', '选择动作…': 'モーションを選ぶ',
    },
    en: {
      '打开网站': 'Open site', '打开软件': 'Open app', '查看余额': 'Check balance', '用量中心': 'Usage center',
      '对话': 'Chat', '回到初始位置': 'Back to start', '重载配置': 'Reload config',
      '真实物理：开': 'Physics: on', '真实物理：关': 'Physics: off', '点一下切换': 'Click to toggle',      '设置面板': 'Settings panel', '检查、勾选、修复都在这里': 'Check, pick and repair live here',
      '显示位置': 'Show on', '仅网页': 'Web only', '仅桌面': 'Desktop only', '两者': 'Both', '都不': 'None',
      '动作': 'Actions', '待机': 'Idle', '转向': 'Turn', '拖拽': 'Drag', '点击回应': 'Click reply', '移动': 'Walk',
      '亲昵': 'Affection', '俏皮': 'Playful', '小动作': 'Gestures', '心情': 'Mood',
      '余额档位': 'Balance tiers', '碎碎念表情': 'Whisper faces', '工作状态': 'Work status',
      '切换间隔': 'Switch interval', '2D live 形象': '2D live model', '原声台词': 'Voice lines',
      '原声碎碎念': 'Recorded whispers', '语言': 'Language', '模型大小': 'Model size',
      '配音': 'Voice', '字幕': 'Subtitles', '菜单': 'Menu',
      '中文': 'Chinese', '日本語': 'Japanese', 'English': 'English',
      '开': 'On', '关': 'Off',
      '这段时间不主动开口': 'no unprompted lines',
      '现在会说话': 'she can speak now',
      '开启省电': 'Turn power saver on', '关闭省电': 'Turn power saver off',
      '动画照常播': 'Animations play as usual',
      '定格待机动图，省 CPU / 电量': 'Freeze idle motion to save CPU',
      '闲着 30 秒后暂停待机动图': 'Pause idle motion after 30s',
      '一直播': 'Always playing',
      '中性待机，不会随机哭/坐牢': 'Neutral idle only',
      '在下面逐个勾': 'Tick them one by one below',
      '共 {n} 段，剧情动作也会出现': 'All {n} clips, story actions included',
      '已选 {n} 段': '{n} selected',
      '官方表情包': 'Official stickers', '去眼罩': 'No blindfold',
      '带眼罩睁眼': 'Blindfold · open', '带眼罩闭眼': 'Blindfold · closed',
      '当前': 'Now', '更多': 'More', '表情': 'Sticker',
      '打开设置': 'Open settings', '在 DSH 设置里改': 'Change in DSH settings', 'Ctrl+左键': 'Ctrl+Click',
      '闲暇一下 · 娅娅的表情包时刻': 'A quiet moment · sticker time',
      '发一张 Q 版表情': 'Send a chibi sticker',
      '天气': 'Weather', '今天的天气': "Today's weather", '重新定位': 'Refresh location',
      '音量': 'Volume', '静音：开': 'Mute: on', '静音：关': 'Mute: off',
      '原声碎碎念：开': 'Recorded whispers: on', '原声碎碎念：关': 'Recorded whispers: off',
      '夜间勿扰': 'Quiet hours', '开启勿扰': 'Turn on', '关闭勿扰': 'Turn off',
      '播报一次': 'Ask now', '按网络重新认城市': 'Re-detect from network',
      '待机动作': 'Idle actions', '精选（推荐）': 'Curated', '当前形象全部动作': 'All actions', '自己选…': 'Pick my own…', '选择动作…': 'Choose actions…',
    },
  };

  /* 设置面板 / 补充菜单文案：与 MENU_I18N 合并查表（面板语言默认跟随菜单语言）。
   * 老的 MENU_I18N 里没有的键都放这里，避免再往那个大对象中间插行。 */
  var PANEL_I18N = {
    ja: {
      "省电模式": "省電力モード",
      "声音": "音声", "外观": "外観", "素材": "素材", "台词": "台詞", "关闭": "閉じる",
      "播放记录": "再生履歴", "暂无播放记录": "再生履歴はありません",
      "仅本次运行 · 不含对话正文": "今回の起動中のみ · 会話の本文は含みません",
      "回复": "返信", "点播": "手動再生", "原声片段": "ボイス断片", "开始播放": "再生開始",
      "等待上一段": "再生待ち", "等待间隔": "間隔待ち", "气泡已换或已收起": "吹き出し変更・終了",
      "窗口已隐藏": "ウィンドウ非表示", "气泡不可见": "吹き出し非表示", "气泡在窗外": "吹き出しが範囲外",
      "工作提示优先": "作業表示を優先", "无匹配片段": "該当ボイスなし",
      "只有一套形象": "モデルは1種類です", "张": "枚", "开始时间": "開始時刻", "结束时间": "終了時刻",
      "语音包与素材": "ボイスパックと素材",
      "自检 / 修复": "チェック／修復",
      "打开面板": "パネルを開く",
      "检查素材、缺了一键修复": "素材を確認、欠けていれば一括修復",
      "打开设置面板，可搜索勾选": "設定パネルで検索・選択",
      "自定义时段…": "時間帯を自分で決める…",
      "在设置面板里填时分": "設定パネルで時刻を入力",
      "自定义音量…": "音量を自分で決める…",
      "在设置面板里拖 0~100%": "設定パネルで 0〜100% をドラッグ",
      "开关 / 间隔 / 选台词": "オン・オフ／間隔／セリフ",
      "间隔": "間隔",
      "选择台词…": "セリフを選ぶ…",
      "打开设置面板": "設定パネルを開く",
      "在 DSH 里打开面板": "DSH でパネルを開く",
      "省电模式：开": "省電力モード：オン",
      "省电模式：关": "省電力モード：オフ",
      "面板": "パネル",
      "秒": "秒",
      "段": "本",
      "关": "オフ",
      "（跨午夜）": "（日をまたぐ）",
      "自己选（还没勾，暂用精选）": "自分で選ぶ（未選択・おすすめを使用）",
      "（这套共 ": "（このイメージは全 ",
      " 段）": " 段）",
      "还没认出城市": "都市がまだ分かりません",
      "检查中": "チェック中",
      "修复中": "修復中",
      "没有匹配「": "「",
      "」的动作": "」に一致するモーションはありません",
      "跟随菜单": "メニューに合わせる",
      "碎碎念": "つぶやき",
      "原声碎碎念": "録音ボイスのつぶやき",
      "定时播放": "定期再生",
      "AI 碎碎念不发声，定时生成会调用模型。": "AI のつぶやきは無音です。定期生成には AI モデルを使います。",
      "开关在 DSH 设置 → 桌宠配置。": "切り替えは DSH の設定 → Pet Config で行えます。",
      "静音": "ミュート",
      "勿扰": "おやすみモード",
      "时段": "時間帯",
      "这段时间不主动开口（手动点台词照常播）": "この時間は自分から話しません（手動再生は可）",
      "批量": "一括",
      "全选": "全選択",
      "全不选": "全解除",
      "还原精选": "おすすめに戻す",
      "搜索动作名（呆 / 哭 / 睡觉 …）": "モーション名で検索（呆然／泣く／寝る…）",
      "搜索台词标题或正文": "台詞のタイトル・本文を検索", "清除搜索": "検索をクリア", "没有匹配的台词": "一致する台詞がありません", "试听": "試聴",
      "检查素材": "素材をチェック",
      "一键修复": "一括修復",
      "结果": "結果",
      "还没检查过": "まだチェックしていません",
      "状态": "状態",
      "还没检查": "まだチェックしていません",
      "语音包": "ボイスパック",
      "动作切片": "モーションクリップ",
      "表情包": "スタンプ",
      "已就绪": "準備完了",
      "缺失": "欠落",
      "城市": "都市",
      "哥伦比娅 · 设置": "コロンビーナ · 設定",
      "右键桌宠可再次打开": "ペットを右クリックでいつでも開けます",
      "改动即时生效 · 只记在本机偏好里": "変更は即反映 · この端末の設定にのみ保存",
      "只念勾选的句子": "チェックしたセリフのみ",
      "模式": "モード",
      "精选": "おすすめ",
      "全部动作": "全モーション",
      "自己选": "自分で選ぶ",
      "闲聊": "雑談",
      "问候": "あいさつ",
      "关于我": "わたしについて",
      "关于我们": "わたしたちについて",
      "想要了解哥伦比娅": "コロンビーナを知りたい",
      "关于同伴": "仲間について",
      "突破的感受": "突破の想い",
      "战斗中的低语": "戦いの中のささやき",
      "元素战技与爆发": "元素スキルと元素爆発",
      "角色语音": "キャラクターボイス",
      "其他": "その他",
      "对话完成": "会話完了",
      "生成失败": "生成に失敗",
      "输出被截断": "出力が途切れました",
      "正在申请权限": "権限を要求中",
      "模型在等你回答": "モデルがあなたの返答を待っています",
      "语音包不完整，可以一键重下（约 26.6 MB）": "ボイスパックが不完全です（約 26.6 MB を一括ダウンロード可）",
      /* ---- 官方形象的动作名会去掉「哥伦比娅-」前缀 ---- */
      "吃点东西": "おやつ",
      "哼歌": "鼻歌",
      "困困": "ねむねむ",
      "开心": "ごきげん",
      "张望": "きょろきょろ",
      "待机": "待機",
      "待机二": "待機2",
      "打个招呼": "ごあいさつ",
      "打瞌睡": "居眠り",
      "抱一下": "ハグ",
      "摸摸头": "なでる",
      "点头": "うなずき",
      "被拎起": "つまみ上げ",
      "走动": "歩き",
      "蹦一下": "ぴょん",
      "转个圈": "くるっ",
      "轻轻摇": "ゆらゆら",
      /* ---- 官方形象的动作名会去掉「哥伦比娅-」前缀 ---- */
      /* ---- 动作切片名（素材文件名，只有中文）---- */
      "Raid 1": "Raid 1",
      "Raid 2": "Raid 2",
      "冒泡 1": "あぶく 1",
      "冒泡 2": "あぶく 2",
      "刀 1": "刀 1",
      "刀 2": "刀 2",
      "到达(拿勺子)": "到着（スプーン）",
      "到达(拿筷子)": "到着（箸）",
      "到达": "到着",
      "反向点赞": "低評価",
      "叹号": "感嘆符",
      "呆 1": "呆然 1",
      "呆 2": "呆然 2",
      "呆 3": "呆然 3",
      "呆(贴纸) 1": "呆然（シール） 1",
      "呆(贴纸) 2": "呆然（シール） 2",
      "呆(贴纸) 3": "呆然（シール） 3",
      "哭 1": "泣く 1",
      "哭 2": "泣く 2",
      "哭 3": "泣く 3",
      "喝(饮料杯)": "飲む（カップ）",
      "坐牢 1": "収監 1",
      "坐牢 2": "収監 2",
      "头晕": "目眩",
      "害羞 1": "照れる 1",
      "害羞 2": "照れる 2",
      "工作(小睡)": "仕事（うたた寝）",
      "工作(普通)": "仕事（通常）",
      "工作(生气)": "仕事（怒り）",
      "工作(疲倦)": "仕事（疲れ）",
      "得分(0分)": "得点（0点）",
      "得分(10分)": "得点（10点）",
      "惊吓": "びっくり",
      "打字(恼怒)": "タイピング（イライラ）",
      "打字(普通)": "タイピング（通常）",
      "打字(生气)": "タイピング（怒り）",
      "指": "指差し",
      "摸头": "なでなで",
      "撬棍 1": "バール 1",
      "撬棍 2": "バール 2",
      "撬棍 3": "バール 3",
      "敲头": "頭叩き",
      "期待": "期待",
      "死亡": "死亡",
      "汗": "汗",
      "点赞": "いいね",
      "爱心 1": "ハート 1",
      "爱心 2 (2)": "ハート 2（2）",
      "爱心 2 (3)": "ハート 2（3）",
      "爱心 2": "ハート 2",
      "爱心 3 (2)": "ハート 3（2）",
      "爱心 3 (3)": "ハート 3（3）",
      "爱心 3": "ハート 3",
      "玫瑰": "バラ",
      "生气": "怒り",
      "睡觉 (UU)": "寝る（UU）",
      "睡觉(准备阶段1)": "寝る（準備1）",
      "睡觉(准备阶段2)": "寝る（準備2）",
      "睡觉(普通)": "寝る（通常）",
      "笑": "笑う",
      "紧张 1": "緊張 1",
      "紧张 2": "緊張 2",
      "红包 1": "お年玉 1",
      "红包 2": "お年玉 2",
      "自我安慰": "自分をなだめる",
      "舔舔": "ぺろぺろ",
      "荧光棒 1": "ペンライト 1",
      "荧光棒 2": "ペンライト 2",
      "记录 1": "記録 1",
      "记录 2": "記録 2",
      "通知_提示 Bits": "通知：Bits",
      "通知_提示 星星_收藏": "通知：スター",
      "通知_提示 点赞": "通知：いいね",
      "通知_提示 爱心_喜欢": "通知：ハート",
      "通知_提示 硬币": "通知：コイン",
      "钱": "お金",
      "问号": "疑問符",
      "静音 1": "ミュート 1",
      "静音 2": "ミュート 2",
      "馋(刀叉)": "食欲（カトラリー）",
      "馋(筷子)": "食欲（箸）",
      "驾驶": "運転",
      "哥伦比娅-吃点东西": "コロンビーナ：おやつ",
      "哥伦比娅-哼歌": "コロンビーナ：鼻歌",
      "哥伦比娅-困困": "コロンビーナ：ねむねむ",
      "哥伦比娅-开心": "コロンビーナ：ごきげん",
      "哥伦比娅-张望": "コロンビーナ：きょろきょろ",
      "哥伦比娅-待机": "コロンビーナ：待機",
      "哥伦比娅-待机二": "コロンビーナ：待機2",
      "哥伦比娅-打个招呼": "コロンビーナ：ごあいさつ",
      "哥伦比娅-打瞌睡": "コロンビーナ：居眠り",
      "哥伦比娅-抱一下": "コロンビーナ：ハグ",
      "哥伦比娅-摸摸头": "コロンビーナ：頭なで",
      "哥伦比娅-点头": "コロンビーナ：うなずき",
      "哥伦比娅-被拎起": "コロンビーナ：つまみ上げ",
      "哥伦比娅-走动": "コロンビーナ：歩き",
      "哥伦比娅-蹦一下": "コロンビーナ：ぴょん",
      "哥伦比娅-转个圈": "コロンビーナ：くるっ",
      "哥伦比娅-轻轻摇": "コロンビーナ：ゆらゆら",
      "睁眼": "目を開ける",
      "闭眼": "目を閉じる",
      "语音 {n} 句": "ボイス {n} 句",
      "语音缺失（{n} 句）": "ボイス不足（{n} 句）",
      "动作 {n} 段": "モーション {n} 本",
      "表情 {n} 张": "スタンプ {n} 枚",
      "读取失败": "読み取り失敗",
      "检查中…": "チェック中…",
      "已检查 ": "チェック済み ",
      "语音包已修好": "ボイスパックの修復が完了したよ",
      "语音包已齐全": "ボイスパックは揃っているよ",
      "中文配音": "中国語音声",
      "日语配音": "日本語音声",
      "英语配音": "英語音声",
      "缺少": "不足",
      "修复未完成，仍有语音缺失": "修復が完了していないため、不足しているボイスがあります",
      "原声暂不可用": "音声を再生できません",
      "暂时无法检查语音包": "現在ボイスパックを確認できません",
      "请求失败：": "リクエスト失敗：",
      "已检查 {when} · 语音包 {v} 段 / 动作 {w} 段 / 表情 {m} 张": "チェック {when} · ボイス {v} 句 / モーション {w} 本 / スタンプ {m} 枚",
    },
    en: {
      '省电模式': 'Power saver',
      '声音': 'Sound', '外观': 'Look', '素材': 'Assets', '台词': 'Lines', '关闭': 'Close',
      '播放记录': 'Playback log', '暂无播放记录': 'No playback events yet',
      '仅本次运行 · 不含对话正文': 'This session only · No message text',
      '回复': 'Reply', '点播': 'Manual', '原声片段': 'Voice clip', '开始播放': 'Started',
      '等待上一段': 'Waiting for audio', '等待间隔': 'Cooldown', '气泡已换或已收起': 'Bubble changed or closed',
      '窗口已隐藏': 'Window hidden', '气泡不可见': 'Bubble hidden', '气泡在窗外': 'Outside window',
      '工作提示优先': 'Work status active', '无匹配片段': 'No matching clip',
      '只有一套形象': 'One model available', '张': 'images', '开始时间': 'Start time', '结束时间': 'End time',
      '语音包与素材': 'Voice pack & assets',
      '自检 / 修复': 'Check / repair',
      '打开面板': 'Open panel',
      '检查素材、缺了一键修复': 'Check assets, repair missing in one click',
      '打开设置面板，可搜索勾选': 'Open the panel to search and tick',
      '自定义时段…': 'Custom hours…',
      '在设置面板里填时分': 'Fill the times in the panel',
      '自定义音量…': 'Custom volume…',
      '在设置面板里拖 0~100%': 'Drag 0–100% in the panel',
      '开关 / 间隔 / 选台词': 'Toggle / interval / lines',
      '间隔': 'Interval',
      '选择台词…': 'Choose lines…',
      '打开设置面板': 'Open settings panel',
      '在 DSH 里打开面板': 'Open in DSH',
      '省电模式：开': 'Power saver: on',
      '省电模式：关': 'Power saver: off',
      '面板': 'Panel',
      '跟随菜单': 'Follow menu',
      '秒': 's',
      '段': 'clips',
      '关': 'Off',
      '（跨午夜）': ' (crosses midnight)',
      '自己选（还没勾，暂用精选）': 'Custom (nothing ticked — curated for now)',
      '（这套共 ': ' (this form has ',
      ' 段）': ' clips)',
      '还没认出城市': 'City not recognised yet',
      '检查中': 'Checking',
      '修复中': 'Repairing',
      '没有匹配「': 'No motion matches "',
      '」的动作': '"',
      '碎碎念': 'Whisper',
      '原声碎碎念': 'Recorded whispers',
      '定时播放': 'Play on a timer',
      'AI 碎碎念不发声，定时生成会调用模型。': 'AI whispers are silent. Each scheduled whisper uses the AI model.',
      '开关在 DSH 设置 → 桌宠配置。': 'Turn them on or off in DSH Settings → Pet Config.',
      '静音': 'Mute',
      '勿扰': 'Quiet',
      '时段': 'Hours',
      '这段时间不主动开口（手动点台词照常播）': 'No unprompted lines here (manual playback works)',
      '批量': 'Bulk',
      '全选': 'Select all',
      '全不选': 'Select none',
      '还原精选': 'Reset to curated',
      '搜索动作名（呆 / 哭 / 睡觉 …）': 'Search motion names (idle / cry / sleep …)',
      "搜索台词标题或正文": "Search titles or dialogue", "清除搜索": "Clear search", "没有匹配的台词": "No matching lines", "试听": "Preview",
      '检查素材': 'Check assets',
      '一键修复': 'Repair all',
      '结果': 'Result',
      '还没检查过': 'Not checked yet',
      '状态': 'Status',
      '还没检查': 'Not checked yet',
      '语音包': 'Voice pack',
      '动作切片': 'Motion clips',
      '表情包': 'Stickers',
      '已就绪': 'Ready',
      '缺失': 'Missing',
      '城市': 'City',
      '哥伦比娅 · 设置': 'Columbina · Settings',
      '右键桌宠可再次打开': 'Right-click the pet to reopen',
      '改动即时生效 · 只记在本机偏好里': 'Applies immediately · saved in local prefs only',
      '只念勾选的句子': 'Only ticked lines',
      '模式': 'Mode',
      '精选': 'Curated',
      '全部动作': 'All motions',
      '自己选': 'Custom',
      '闲聊': 'Chat',
      '问候': 'Greetings',
      '关于我': 'About me',
      '关于我们': 'About us',
      '想要了解哥伦比娅': 'Getting to know Columbina',
      '关于同伴': 'About companions',
      '突破的感受': 'Ascension thoughts',
      '战斗中的低语': 'Whispers in battle',
      '元素战技与爆发': 'Elemental skill & burst',
      '角色语音': 'Character voice',
      '其他': 'Other',
      '对话完成': 'Chat finished',
      '生成失败': 'Generation failed',
      '输出被截断': 'Output truncated',
      '正在申请权限': 'Requesting permission',
      '模型在等你回答': 'Waiting for your reply',
      '语音包不完整，可以一键重下（约 26.6 MB）': 'Voice pack incomplete (one-click re-download ~26.6 MB)',
      /* ---- 动作切片名（素材文件名，只有中文）---- */
      'Raid 1': 'Raid 1',
      'Raid 2': 'Raid 2',
      '冒泡 1': 'Bubbling 1',
      '冒泡 2': 'Bubbling 2',
      '刀 1': 'Knife 1',
      '刀 2': 'Knife 2',
      '到达(拿勺子)': 'Arrive (spoon)',
      '到达(拿筷子)': 'Arrive (chopsticks)',
      '到达': 'Arrive',
      '反向点赞': 'Thumbs Down',
      '叹号': 'Exclamation Mark',
      '呆 1': 'Dazed 1',
      '呆 2': 'Dazed 2',
      '呆 3': 'Dazed 3',
      '呆(贴纸) 1': 'Dazed (sticker) 1',
      '呆(贴纸) 2': 'Dazed (sticker) 2',
      '呆(贴纸) 3': 'Dazed (sticker) 3',
      '哭 1': 'Crying 1',
      '哭 2': 'Crying 2',
      '哭 3': 'Crying 3',
      '喝(饮料杯)': 'Drink (cup)',
      '坐牢 1': 'Jailed 1',
      '坐牢 2': 'Jailed 2',
      '头晕': 'Dizzy',
      '害羞 1': 'Shy 1',
      '害羞 2': 'Shy 2',
      '工作(小睡)': 'Working (napping)',
      '工作(普通)': 'Working (normal)',
      '工作(生气)': 'Working (angry)',
      '工作(疲倦)': 'Working (tired)',
      '得分(0分)': 'Score (0 pts)',
      '得分(10分)': 'Score (10 pts)',
      '惊吓': 'Startled',
      '打字(恼怒)': 'Typing (annoyed)',
      '打字(普通)': 'Typing (normal)',
      '打字(生气)': 'Typing (angry)',
      '指': 'Point',
      '摸头': 'Head Pat',
      '撬棍 1': 'Crowbar 1',
      '撬棍 2': 'Crowbar 2',
      '撬棍 3': 'Crowbar 3',
      '敲头': 'Head Bonk',
      '期待': 'Hopeful',
      '死亡': 'Death',
      '汗': 'Sweat',
      '点赞': 'Thumbs Up',
      '爱心 1': 'Heart 1',
      '爱心 2 (2)': 'Heart 2 (2)',
      '爱心 2 (3)': 'Heart 2 (3)',
      '爱心 2': 'Heart 2',
      '爱心 3 (2)': 'Heart 3 (2)',
      '爱心 3 (3)': 'Heart 3 (3)',
      '爱心 3': 'Heart 3',
      '玫瑰': 'Rose',
      '生气': 'Angry',
      '睡觉 (UU)': 'Sleeping (UU)',
      '睡觉(准备阶段1)': 'Sleeping (prep 1)',
      '睡觉(准备阶段2)': 'Sleeping (prep 2)',
      '睡觉(普通)': 'Sleeping (normal)',
      '笑': 'Laughing',
      '紧张 1': 'Nervous 1',
      '紧张 2': 'Nervous 2',
      '红包 1': 'Red Packet 1',
      '红包 2': 'Red Packet 2',
      '自我安慰': 'Self-Comfort',
      '舔舔': 'Lick Lick',
      '荧光棒 1': 'Glow Stick 1',
      '荧光棒 2': 'Glow Stick 2',
      '记录 1': 'Record 1',
      '记录 2': 'Record 2',
      '通知_提示 Bits': 'Notify: Bits',
      '通知_提示 星星_收藏': 'Notify: Star Favorite',
      '通知_提示 点赞': 'Notify: Thumbs Up',
      '通知_提示 爱心_喜欢': 'Notify: Heart Like',
      '通知_提示 硬币': 'Notify: Coin',
      '钱': 'Money',
      '问号': 'Question Mark',
      '静音 1': 'Mute 1',
      '静音 2': 'Mute 2',
      '馋(刀叉)': 'Hungry (fork & knife)',
      '馋(筷子)': 'Hungry (chopsticks)',
      '驾驶': 'Driving',
      '哥伦比娅-吃点东西': 'Columbina: Snack',
      '哥伦比娅-哼歌': 'Columbina: Humming',
      '哥伦比娅-困困': 'Columbina: Sleepy',
      '哥伦比娅-开心': 'Columbina: Happy',
      '哥伦比娅-张望': 'Columbina: Look Around',
      '哥伦比娅-待机': 'Columbina: Idle',
      '哥伦比娅-待机二': 'Columbina: Idle 2',
      '哥伦比娅-打个招呼': 'Columbina: Hello',
      '哥伦比娅-打瞌睡': 'Columbina: Dozing',
      '哥伦比娅-抱一下': 'Columbina: Hug',
      '哥伦比娅-摸摸头': 'Columbina: Head Pat',
      '哥伦比娅-点头': 'Columbina: Nod',
      '哥伦比娅-被拎起': 'Columbina: Picked Up',
      '哥伦比娅-走动': 'Columbina: Walking',
      '哥伦比娅-蹦一下': 'Columbina: Hop',
      '哥伦比娅-转个圈': 'Columbina: Spin',
      '哥伦比娅-轻轻摇': 'Columbina: Sway',
      '睁眼': 'Eyes Open',
      '闭眼': 'Eyes Closed',
      "语音 {n} 句": "{n} voice lines",
      "语音缺失（{n} 句）": "{n} voice lines missing",
      "动作 {n} 段": "{n} motion clips",
      "表情 {n} 张": "{n} stickers",
      "读取失败": "Read failed",
      "检查中…": "Checking…",
      "已检查 ": "Checked ",
      "语音包已修好": "Voice pack repaired",
      "语音包已齐全": "Voice pack is complete",
      "中文配音": "Chinese",
      "日语配音": "Japanese",
      "英语配音": "English",
      "缺少": "Missing",
      "修复未完成，仍有语音缺失": "Repair incomplete. Some audio is still missing.",
      "原声暂不可用": "Audio unavailable",
      "暂时无法检查语音包": "Unable to check the voice pack right now",
      "请求失败：": "Request failed: ",
      "已检查 {when} · 语音包 {v} 段 / 动作 {w} 段 / 表情 {m} 张": "Checked {when} · {v} voice lines / {w} motion clips / {m} stickers",
    
      "吃点东西": "Snack",
      "哼歌": "Humming",
      "困困": "Sleepy",
      "开心": "Happy",
      "张望": "Look Around",
      "待机": "Idle",
      "待机二": "Idle 2",
      "打个招呼": "Hello",
      "打瞌睡": "Dozing",
      "抱一下": "Hug",
      "摸摸头": "Head Pat",
      "点头": "Nod",
      "被拎起": "Picked Up",
      "走动": "Walking",
      "蹦一下": "Hop",
      "转个圈": "Spin",
      "轻轻摇": "Sway",
    },
  };

  /* 台词标题（voice-index.js 里每句只有中文标题）：菜单 / 面板按标题显示，
   * 标题没有对应译文时才退回该语言的正文。ja 用「・」、en 用「 · 」分隔。 */
  var TITLE_I18N = {
    ja: {
    '闲聊·歌': '世間話・歌',
    '闲聊·月亮': '世間話・月',
    '闲聊·漫步': '世間話・散歩',
    '早上好': 'おはよう',
    '中午好': 'こんにちは',
    '晚上好': 'こんばんは',
    '晚安': 'おやすみ',
    '下雨的时候': '雨の日',
    '雨过天晴': '雨上がり',
    '打雷的时候': '雷の日',
    '下雪的时候': '雪の日',
    '刮大风了': '暴風の日',
    '在沙漠的时候': '砂漠にいる時',
    '初次见面': '初めまして',
    '关于哥伦比娅自己·眼罩': 'コロンビーナ自身について・アイマスク',
    '关于哥伦比娅自己·家': 'コロンビーナ自身について・家',
    '哥伦比娅的爱好': 'コロンビーナの趣味',
    '哥伦比娅的烦恼': 'コロンビーナの悩み',
    '喜欢的食物': '好きな食べ物',
    '讨厌的食物': '嫌いな食べ物',
    '生日': '誕生日',
    '收到赠礼·其一': '贈り物を受け取る・1',
    '收到赠礼·其二': '贈り物を受け取る・2',
    '收到赠礼·其三': '贈り物を受け取る・3',
    '关于我们·事迹': '功績について',
    '关于我们·旅行': '旅について',
    '关于「三相月临」': '「三相月臨」について',
    '有什么想要分享': 'シェアしたいこと',
    '感兴趣的见闻': '興味のあること',
    '想要了解哥伦比娅·其一': 'コロンビーナを知る・1',
    '想要了解哥伦比娅·其二': 'コロンビーナを知る・2',
    '想要了解哥伦比娅·其三': 'コロンビーナを知る・3',
    '想要了解哥伦比娅·其四': 'コロンビーナを知る・4',
    '想要了解哥伦比娅·其五': 'コロンビーナを知る・5',
    '关于菈乌玛': 'ラウマについて',
    '关于尼可': 'ニコについて',
    '关于那维莱特': 'ヌヴィレットについて',
    '关于尘世七执政': '俗世の七執政について',
    '关于「冰之女皇」': '「氷の女皇」について',
    '关于「丑角」': '「道化」について',
    '关于「队长」': '「隊長」について',
    '关于「博士」': '「博士」について',
    '关于阿蕾奇诺': 'アルレッキーノについて',
    '关于「公鸡」': '「雄鶏」について',
    '关于桑多涅·发条': 'サンドローネについて・ゼンマイ',
    '关于桑多涅·发条其二': 'サンドローネについて・ゼンマイ その二',
    '关于桑多涅·发条其三': 'サンドローネについて・ゼンマイ その三',
    '关于「富人」': '「富者」について',
    '关于罗莎琳': 'ロザリンについて',
    '关于「公子」': '「公子」について',
    '突破的感受·起': '突破した感想・起',
    '突破的感受·承': '突破した感想・承',
    '突破的感受·转': '突破した感想・転',
    '突破的感受·合': '突破した感想・結',
    '打开宝箱·其一': '宝箱を開ける・1',
    '打开宝箱·其二': '宝箱を開ける・2',
    '打开宝箱·其三': '宝箱を開ける・3',
    '生命值低·其一': 'HP低下・1',
    '生命值低·其二': 'HP低下・2',
    '生命值低·其三': 'HP低下・3',
    '同伴生命值低·其一': '仲間HP低下・1',
    '同伴生命值低·其二': '仲間HP低下・2',
    '倒下·其一': '戦闘不能・1',
    '倒下·其二': '戦闘不能・2',
    '倒下·其三': '戦闘不能・3',
    '普通受击·其一': 'ダメージを受ける・1',
    '重受击·其一': '重ダメージを受ける・1',
    '重受击·其二': '重ダメージを受ける・2',
    '加入队伍·其一': 'チーム加入・1',
    '加入队伍·其二': 'チーム加入・2',
    '加入队伍·其三': 'チーム加入・3',
    '元素战技·其一': '元素スキル・1',
    '元素战技·其二': '元素スキル・2',
    '元素战技·其三': '元素スキル・3',
    '元素爆发·其一': '元素爆発・1',
    '元素爆发·其二': '元素爆発・2',
    '元素爆发·其三': '元素爆発・3',
    },
    en: {
    '闲聊·歌': 'Chat: Singing',
    '闲聊·月亮': 'Chat: Moongazing',
    '闲聊·漫步': 'Chat: Long Walks',
    '早上好': 'Good Morning',
    '中午好': 'Good Afternoon',
    '晚上好': 'Good Evening',
    '晚安': 'Good Night',
    '下雨的时候': 'When It Rains',
    '雨过天晴': 'After the Rain',
    '打雷的时候': 'When Thunder Strikes',
    '下雪的时候': 'When It Snows',
    '刮大风了': 'When the Wind Is Blowing',
    '在沙漠的时候': 'In the Desert',
    '初次见面': 'Hello',
    '关于哥伦比娅自己·眼罩': 'About Columbina: Eye Mask',
    '关于哥伦比娅自己·家': 'About Columbina: Home',
    '哥伦比娅的爱好': 'Columbina\'s Hobbies',
    '哥伦比娅的烦恼': 'Columbina\'s Troubles',
    '喜欢的食物': 'Favorite Food',
    '讨厌的食物': 'Least Favorite Food',
    '生日': 'Birthday',
    '收到赠礼·其一': 'Receiving a Gift: I',
    '收到赠礼·其二': 'Receiving a Gift: II',
    '收到赠礼·其三': 'Receiving a Gift: III',
    '关于我们·事迹': 'About Us: Great Deeds',
    '关于我们·旅行': 'About Us: Traveling',
    '关于「三相月临」': 'About the "Tri-Lunar Convergence"',
    '有什么想要分享': 'Something to Share',
    '感兴趣的见闻': 'Interesting Things',
    '想要了解哥伦比娅·其一': 'More About Columbina: I',
    '想要了解哥伦比娅·其二': 'More About Columbina: II',
    '想要了解哥伦比娅·其三': 'More About Columbina: III',
    '想要了解哥伦比娅·其四': 'More About Columbina: IV',
    '想要了解哥伦比娅·其五': 'More About Columbina: V',
    '关于菈乌玛': 'About Lauma',
    '关于尼可': 'About Nicole',
    '关于那维莱特': 'About Neuvillette',
    '关于尘世七执政': 'About The Seven',
    '关于「冰之女皇」': 'About the Tsaritsa',
    '关于「丑角」': 'About The Jester',
    '关于「队长」': 'About The Captain',
    '关于「博士」': 'About The Doctor',
    '关于阿蕾奇诺': 'About Arlecchino',
    '关于「公鸡」': 'About The Rooster',
    '关于桑多涅·发条': 'About Sandrone: Clockwork Nature',
    '关于桑多涅·发条其二': 'About Sandrone: Clockwork Nature II',
    '关于桑多涅·发条其三': 'About Sandrone: Clockwork Nature III',
    '关于「富人」': 'About Regrator',
    '关于罗莎琳': 'About Rosalyne',
    '关于「公子」': 'About Childe',
    '突破的感受·起': 'Feelings About Ascension: Intro',
    '突破的感受·承': 'Feelings About Ascension: Building Up',
    '突破的感受·转': 'Feelings About Ascension: Getting Stronger',
    '突破的感受·合': 'Feelings About Ascension: Climax',
    '打开宝箱·其一': 'Opening Treasure Chest · 1',
    '打开宝箱·其二': 'Opening Treasure Chest · 2',
    '打开宝箱·其三': 'Opening Treasure Chest · 3',
    '生命值低·其一': 'Low HP · 1',
    '生命值低·其二': 'Low HP · 2',
    '生命值低·其三': 'Low HP · 3',
    '同伴生命值低·其一': 'Ally at Low HP · 1',
    '同伴生命值低·其二': 'Ally at Low HP · 2',
    '倒下·其一': 'Fallen · 1',
    '倒下·其二': 'Fallen · 2',
    '倒下·其三': 'Fallen · 3',
    '普通受击·其一': 'Light Hit Taken · 1',
    '重受击·其一': 'Heavy Hit Taken · 1',
    '重受击·其二': 'Heavy Hit Taken · 2',
    '加入队伍·其一': 'Joining Party · 1',
    '加入队伍·其二': 'Joining Party · 2',
    '加入队伍·其三': 'Joining Party · 3',
    '元素战技·其一': 'Elemental Skill · 1',
    '元素战技·其二': 'Elemental Skill · 2',
    '元素战技·其三': 'Elemental Skill · 3',
    '元素爆发·其一': 'Elemental Burst · 1',
    '元素爆发·其二': 'Elemental Burst · 2',
    '元素爆发·其三': 'Elemental Burst · 3',
    },
  };
  // 每个界面只在初始化时合并一次。网页可按自己的交互覆盖少量文案。
  function petLabels(lang, overrides) {
    const titles = TITLE_I18N[lang];
    const table = Object.assign(Object.create(null), MENU_I18N[lang], PANEL_I18N[lang], titles, overrides);
    // 索引的完整标题可能带省略号，菜单省去它。两种键都指向同一条原有译文。
    for (const key of Object.keys(titles)) table[key + '…'] ??= titles[key];
    return table;
  }
//#endregion
  var labelsByLang = { ja: petLabels("ja"), en: petLabels("en") };

  function trText(text, lang) {
    if (!text) return text;
    var use = lang || menuLang;
    if (use === 'zh') return text;
    var table = labelsByLang[use];
    if (!table) return text;
    if (table[text] !== undefined) return table[text];
    // 「当前：XXX」这类带前缀的，逐段替换
    if (text.indexOf('当前：') === 0) return (table['当前'] || '当前') + '：' + text.slice(3);
    return text;
  }

  function intervalText(ms, lang) {
    if (!(ms > 0)) return lang === 'ja' ? 'アニメ終了で即切替' : lang === 'en' ? 'Switch when finished' : '动图放完立即切';
    var sec = ms / 1000;
    var n = sec % 1 === 0 ? String(sec) : sec.toFixed(1);
    return lang === 'ja' ? '最低 ' + n + ' 秒再生' : lang === 'en' ? 'Play at least ' + n + 's' : '至少播放 ' + n + ' 秒';
  }

  function scaleText(k) {
    return 'x' + String(k);
  }

  /** 菜单里的「N 秒」：英文用 s，中文与日文用「秒」。 */
  function secondsText(sec) {
    return menuLang === 'en' ? sec + 's' : sec + ' 秒';
  }

  /** 带 {n} 占位的文案：先按菜单语言查字典模板，再把占位换掉。 */
  function fmtText(template, n) {
    return String(trText(template, menuLang)).replace('{n}', String(n));
  }

  function translateTree(node) {
    if (!node || typeof node !== 'object') return node;
    if (typeof node.label === 'string') node.label = trText(node.label);
    if (typeof node.hint === 'string') node.hint = trText(node.hint);
    if (node.__columbinaAnimInterval !== undefined) node.label = intervalText(node.__columbinaAnimInterval, menuLang);
    if (Array.isArray(node.children)) {
      for (var i = 0; i < node.children.length; i++) translateTree(node.children[i]);
    }
    return node;
  }

  // ---------- 模型大小（就地缩放，不用重启桌宠） ----------
  function windowMarginRatio() {
    try {
      if (typeof WINDOW_MARGIN_RATIO === 'number' && isFinite(WINDOW_MARGIN_RATIO)) return WINDOW_MARGIN_RATIO;
    } catch (e) { /* 常量没暴露就用兜底 */ }
    return 0.07;
  }

  function getBaseSize(sprite) {
    if (!sprite) return 0;
    if (!sprite.__columbinaBaseSize) {
      var host = bank && bank.baseSize ? bank.baseSize : 0;
      sprite.__columbinaBaseSize = host || sprite.size;
    }
    return sprite.__columbinaBaseSize;
  }

  function applyScale(k) {
    var sprite = getSprite();
    if (!sprite) return false;
    var base = getBaseSize(sprite);
    if (!base) return false;
    var S = window.PetShared || {};
    var next = Math.max(80, Math.round(base * clampScale(k)));
    if (next === sprite.size) return true;
    try {
      sprite.size = next;
      sprite.height = (next * 9) / 16;
      sprite.halfW = next / 2;
      sprite.halfH = sprite.height / 2;
      var canvasH = S.CANVAS_H || 360;
      var feetY = S.FEET_Y || 320;
      sprite.bottomPad = (next * (9 / 16) * (canvasH - feetY)) / canvasH;
      sprite.winH = sprite.height + sprite.bottomPad;
      var box = S.HIT_BOX || { x0: 0, x1: 640, y0: 0, y1: 360 };
      sprite.hitRect = {
        x: (box.x0 / 640) * next,
        y: sprite.bottomPad + (box.y0 / 360) * sprite.height,
        w: ((box.x1 - box.x0) / 640) * next,
        h: ((box.y1 - box.y0) / 360) * sprite.height,
      };
      sprite.sideAllow = (box.x0 / 640) * next;
      var ratio = windowMarginRatio();
      var margin = next * ratio;
      var top = margin;
      try {
        if (typeof S.bubbleTopMarginPx === 'function') top = Math.max(margin, S.bubbleTopMarginPx(sprite.font || {}, next));
      } catch (e2) { /* 兜底用 margin */ }
      // 窗口不能超过工作区：v10 一开始直接照搬 0.5×size 的四周透明余量，3× 时窗口会被撑到
      // 2772x2230（比屏幕还大），顶到任务栏上之后 Windows 会反复重画任务栏——表现就是状态栏
      // 疯狂闪烁。透明余量只是为了气泡和身体贴边，按可用空间收窄完全无损，所以这里按
      // window.screen.availWidth/availHeight 夹一遍：左右对称收窄，纵向优先保气泡上边距。
      var side = margin;
      var topKeep = top;
      var availW = 0;
      var availH = 0;
      try {
        if (window.screen && window.screen.availWidth) availW = window.screen.availWidth;
        if (window.screen && window.screen.availHeight) availH = window.screen.availHeight;
      } catch (e4) { /* 拿不到就按原余量 */ }
      if (availW > 0 && availH > 0) {
        var maxSide = Math.max(0, Math.floor((availW - next) / 2));
        if (side > maxSide) side = maxSide;
        var vertBudget = Math.max(0, Math.floor(availH - sprite.winH));
        var bottom = Math.min(side, Math.max(0, vertBudget - Math.min(topKeep, Math.floor(vertBudget * 0.65))));
        topKeep = Math.min(topKeep, Math.max(0, vertBudget - bottom));
        sprite.margin = { t: topKeep, r: side, b: bottom, l: side };
      } else {
        sprite.margin = { t: topKeep, r: side, b: side, l: side };
      }
      if (sprite.el && sprite.el.style) {
        sprite.el.style.left = side + 'px';
        sprite.el.style.top = topKeep + 'px';
        sprite.el.style.setProperty('--pet-size', next + 'px');
        try {
          if (typeof S.resolveFontPx === 'function') {
            var fp = S.resolveFontPx(sprite.font || {}, next);
            if (fp) {
              sprite.el.style.setProperty('--dsh-pet-font-bubble', fp.bubble + 'px');
              sprite.el.style.setProperty('--dsh-pet-font-tip', fp.tip + 'px');
            }
          }
        } catch (e3) { /* 字号跟不动无伤大雅 */ }
      }
      if (sprite.stage && sprite.stage.style) {
        sprite.stage.style.transform = 'translateY(' + sprite.bottomPad + 'px)';
      }
      sprite.space = null;
      if (typeof sprite.position === 'function') sprite.position();
      return true;
    } catch (e) {
      console.warn('[columbina-voice] 调整模型大小失败', e);
      return false;
    }
  }

  function readAnimInterval() {
    try {
      var raw = localStorage.getItem(ANIM_INTERVAL_KEY);
      if (raw !== null) {
        var n = Number(raw);
        if (isFinite(n) && n >= 0) animIntervalMs = Math.min(60000, Math.round(n));
      }
    } catch (e) { /* localStorage 不可用就保持默认 */ }
    return animIntervalMs;
  }

  function writeAnimInterval(ms) {
    animIntervalMs = Math.max(0, Math.min(60000, Math.round(ms)));
    var sprite = getSprite();
    if (sprite && sprite.stopDwell) sprite.stopDwell();
    try { localStorage.setItem(ANIM_INTERVAL_KEY, String(animIntervalMs)); } catch (e) { /* ignore */ }
    return animIntervalMs;
  }

  /** 换形象：把 sprite.animations 换成这套的树，再从头播一下待机（素材是懒加载的，不用重启桌宠） */
  function applySkin(id, opts) {
    var skin = findBySkin(id);
    if (!skin) return false;
    skinId = skin.id;
    if (!opts || opts.persist !== false) {
      try { localStorage.setItem(SKIN_KEY, skinId); } catch (e) { /* ignore */ }
    }
    var sprite = getSprite();
    // 桌宠还没起来：返回 false 让调用方继续重试（以前这里返回 true，
    // 启动时那一次恢复就"成功"了，结果一直挂着空动画树）
    if (!sprite) return false;
    try {
      var tree = JSON.parse(JSON.stringify(skin.tree || {}));
      if (!tree.moves || !Array.isArray(tree.moves.actions)) {
        tree.moves = tree.moves || {};
        tree.moves.actions = tree.moves.actions || [];
      }
      var idlePool = resolveIdlePool(skin);
      if (idlePool.length) tree.idle = idlePool;
      sprite.animations = tree;
      if (Array.isArray(tree.idle) && tree.idle.length && typeof sprite.playOnce === 'function') {
        try { sprite.playOnce(tree.idle[0]); } catch (e) { /* 素材缺失就只是不播 */ }
      }
      return true;
    } catch (e) {
      console.warn('[columbina-voice] 换形象失败', e);
      return false;
    }
  }

  /** 菜单里的动作名去掉「去眼罩·」这类前缀 */
  function polishNode(node, prefix) {
    if (!node || typeof node !== 'object') return node;
    if (typeof node.label === 'string') {
      if (prefix && node.label.indexOf(prefix) === 0) node.label = node.label.slice(prefix.length);
    }
    // 菜单里的「碎碎念」有两层意思：动作树那一组是表情动画，顶栏那个是设置入口。
    // 给表情那组改名加注，免得跟「原声碎碎念」混在一起。
    if (node.label === '碎碎念' && Array.isArray(node.children) && node.children.length) {
      var allAnim = true;
      for (var c = 0; c < node.children.length; c++) {
        if (!node.children[c] || typeof node.children[c].anim !== 'string') { allAnim = false; break; }
      }
      if (allAnim) {
        node.label = '碎碎念表情';
        if (!node.hint) node.hint = '表情动画';
        for (var k = 0; k < node.children.length; k++) {
          if (node.children[k] && !node.children[k].hint) node.children[k].hint = '表情';
        }
      }
    }
    if (node.action === 'whisper') {
      node.label = '闲暇一下 · 娅娅的表情包时刻';
      delete node.hint; // 名字够长，hint 会把标签挤成省略号
      node.action = 'columbina-idle';
      node.__columbinaIdle = true;
      delete node.anim;
    }
    if (Array.isArray(node.children)) {
      for (var i = 0; i < node.children.length; i++) polishNode(node.children[i], prefix);
    }
    return node;
  }

  /** 「切换间隔」分支：单次动作最短播放时间 */
  function buildAnimIntervalBranch() {
    var items = [];
    for (var i = 0; i < ANIM_INTERVAL_CHOICES.length; i++) {
      var ms = ANIM_INTERVAL_CHOICES[i];
      var item = { label: intervalText(ms, menuLang), __columbinaAnimInterval: ms };
      if (Math.abs(ms - animIntervalMs) < 1) item.hint = trText('当前');
      items.push(item);
    }
    return { label: '切换间隔', hint: intervalText(animIntervalMs, menuLang), children: items };
  }

  /** 「语言」：配音 / 字幕 / 菜单 三件事各选一次，允许混搭 */
  function buildLangBranch() {
    function langItems(kind) {
      return LANGS.map(function (lang) {
        var cur = kind === 'voice' ? voiceLang : kind === 'sub' ? subLang : menuLang;
        return {
          label: LANG_NAME[lang],
          hint: lang === cur ? trText('当前') : '',
          __columbinaLangKind: kind,
          __columbinaLang: lang,
        };
      });
    }
    return {
      label: '语言',
      hint: trText(LANG_NAME[voiceLang]) + ' / ' + trText(LANG_NAME[subLang]) + ' / ' + trText(LANG_NAME[menuLang]),
      children: [
        { label: '配音', hint: LANG_NAME[voiceLang], children: langItems('voice') },
        { label: '字幕', hint: LANG_NAME[subLang], children: langItems('sub') },
        { label: '菜单', hint: LANG_NAME[menuLang], children: langItems('menu') },
        {
          label: '打开设置',
          hint: '在 DSH 里打开面板',
          __columbinaOpenSettings: 'lang',
        },
      ],
    };
  }

  /** 「模型大小」：几个常用档位 + 跳转设置里自由调 */
  function buildScaleBranch() {
    var items = SCALE_CHOICES.map(function (k) {
      return {
        label: scaleText(k),
        hint: Math.abs(k - scalePref) < 0.001 ? trText('当前') : '',
        __columbinaScale: k,
      };
    });
    items.push({ label: trText('打开设置'), hint: trText('在 DSH 里打开面板'), __columbinaOpenSettings: 'scale' });
    return {
      label: '模型大小',
      hint: scaleText(scalePref),
      children: items,
    };
  }

  function buildSkinBranch() {
    if (skins.length < 2) return null;
    var active = currentSkin();
    return {
      label: '2D live 形象',
      hint: active ? trText('当前') + (menuLang === 'en' ? ': ' : '：') + trText(active.name) : '',
      children: skins.map(function (skin) {
        return {
          label: trText(skin.name),
          hint: skin.id === skinId ? trText('当前') : '',
          action: 'columbina-skin',
          __columbinaSkin: skin.id,
        };
      }),
    };
  }

  // ---------- 闲暇一下 · 娅娅的表情包时刻 ----------
//#region pet/stickers
// 表情包用当前形象的全部动作，独立于自动待机的精选和自选列表。
function stickersForSkin(stickers, skin) {
	if (!skin || !stickers?.length) return [];
	const clips = new Set(skin.pool?.length ? skin.pool : skin.tree?.idle);
	return stickers.filter(item => clips.has(item.clip));
}
//#endregion
  // 表情包配文也要登记自己的 view，避免被当成对话回复配音。
  var stickerList = bank.stickers || [];

  // ---------- 内置设置面板 ----------
  // 主题（dsh-columbina-theme）关掉之后，右建设置那条通道就断了；
  // 这里在桌宠页面里直接渲染一个面板，改完写本地偏好，不依赖任何宿主。
  var PANEL_ID = 'columbina-voice-panel';
  var panelEl = null;
  var panelBusy = false;

//#region pet/settings
// 桌面和网页共用视觉样式和跳转目标，各自保留偏好存取与事件绑定。
const settingsLinks = [
	["voice", "声音"], ["lang", "语言"], ["scale", "外观"],
	["assets", "素材"], ["lines", "台词"], ["weather", "天气"]
];

function jumpToSetting(body, section) {
	const hit = body.querySelector('[data-wsec="' + section + '"]') || body.querySelector('[data-sec="' + section + '"]');
	if (hit) body.scrollTop = Math.max(0, hit.parentElement.offsetTop - 10);
}

const settingsCss = () => `
${petPanelColors(".cv-settings .cv-card")}
.cv-settings{display:flex;align-items:center;justify-content:center;position:fixed;inset:0;z-index:2147483000;pointer-events:none;
	font:13px/1.5 "Segoe UI","Microsoft YaHei","PingFang SC",sans-serif;letter-spacing:normal;text-align:left}
.cv-settings.cv-web{pointer-events:auto;background:rgba(12,21,48,.42)}
.cv-settings *{box-sizing:border-box}
.cv-settings .cv-card{color:var(--ink);pointer-events:auto;position:absolute;display:flex;flex-direction:column;isolation:isolate;
	width:min(448px,calc(100vw - 24px));max-height:min(672px,calc(100vh - 32px));overflow:hidden;
	border:1px solid var(--edge);border-radius:21px;background:var(--canvas);box-shadow:0 18px 54px #101d4636;container-type:inline-size}
.cv-settings .cv-head{display:flex;align-items:center;gap:10px;position:relative;overflow:hidden;flex:none;padding:14px 17px;
	user-select:none;touch-action:none;cursor:move;background:radial-gradient(ellipse at 80% 0%,#7071bd,transparent 65%),linear-gradient(115deg,#1b2b58,#435aa1);color:white}
.cv-settings .cv-head:before{content:"";position:absolute;right:37px;top:-6px;width:139px;height:62px;
	border:1px solid #e0e6ff4a;border-radius:50%;transform:rotate(-28deg);pointer-events:none}
.cv-settings .cv-theme{margin-left:auto;flex:none;padding:4px;z-index:1;color:#fff2c2;line-height:0}
.cv-settings .cv-theme:hover{background:#ffffff24;color:#fff}
.cv-settings .cv-theme svg{width:30px;height:30px;stroke-width:1.5}
.cv-settings .cv-card:not([data-night]) .cv-theme svg{fill:currentColor}
.cv-settings .cv-head:focus-within button:focus-visible{outline-color:#fff2c2}
.cv-settings .cv-title{font-size:17px;font-weight:700;letter-spacing:.02em;z-index:1}
.cv-settings .cv-sub{display:block;font-size:11px;font-style:normal;font-weight:400;letter-spacing:normal;color:#e2e7ff}
.cv-settings button,.cv-settings input{margin:0;font:inherit;letter-spacing:normal;line-height:1.4;accent-color:var(--select)}
.cv-settings button{border:0;border-radius:8px;padding:5px 9px;cursor:pointer;color:var(--link);font-size:12px;font-weight:600;background:transparent}
.cv-settings button:hover{background:var(--hover);color:var(--link)}
.cv-settings button:disabled,.cv-settings .cv-card input:disabled{opacity:.55;cursor:default}
.cv-settings :is(input,button):focus-visible{outline:2px solid var(--focus);outline-offset:2px}
.cv-settings .cv-x{height:30px;width:30px;flex:none;padding:0;color:#fff;font-size:21px;line-height:1;font-weight:400;margin-left:12px;background:#ffffff14}
.cv-settings .cv-x:hover{background:#ffffff38;color:white}
.cv-settings .cv-nav{display:flex;align-items:center;justify-content:space-between;gap:2px;flex:none;padding:5px 10px;background:var(--paper);border-bottom:1px solid var(--edge)}
.cv-settings .cv-nav button{flex:auto;padding:6px 4px;color:var(--muted)}
.cv-settings .cv-body{position:relative;min-height:0;overflow:auto;overscroll-behavior:contain;scrollbar-width:thin;
	scrollbar-color:var(--thumb) transparent;padding:12px 14px;overflow-wrap:anywhere;line-height:1.5}
.cv-settings .cv-block{display:block;padding:10px 14px;background:var(--paper);border-radius:15px;border:1px solid var(--edge)}
.cv-settings .cv-block+.cv-block{margin-top:10px}
.cv-settings .cv-sec{display:flex;align-items:center;gap:8px;font-size:14px;font-weight:700;color:var(--ink);margin:0 0 5px}
.cv-settings .cv-sec:before{content:"";width:4px;height:14px;background:#6379d7;border-radius:4px}
.cv-settings .cv-row{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:5px 0;min-height:34px}
.cv-settings .cv-row>span:first-child{min-width:3em}
.cv-settings .cv-row>.cv-chips{justify-content:flex-end}
.cv-settings .cv-chips,.cv-settings .cv-actions{display:flex;flex-wrap:wrap;gap:5px;align-items:center}
.cv-settings .cv-chip{border:1px solid var(--edge);background:var(--field);color:var(--muted);font-weight:500}
.cv-settings .cv-chip.on{background:var(--select);border-color:var(--select);color:#fff;font-weight:600}
.cv-settings .cv-mini{padding:5px 7px;flex:none}
.cv-settings .cv-switch{flex:none;width:38px;height:22px;padding:0;border-radius:99px;background:var(--off);
	position:relative;color:transparent;font-size:0;transition:background .15s}
.cv-settings .cv-switch:hover{background:#8c9cbf;color:transparent}
.cv-settings .cv-switch.on{background:var(--select)}
.cv-settings .cv-switch:before{content:"";display:block;position:absolute;left:3px;top:3px;width:16px;height:16px;
	border-radius:50%;background:#fff;box-shadow:0 1px 4px #20325d40;transition:transform .15s}
.cv-settings .cv-switch.on:before{transform:translateX(16px)}
.cv-settings input[type=range]{flex:1;min-width:32px;max-width:64%;height:18px;cursor:pointer;padding:0}
.cv-settings .cv-val,.cv-settings .cv-row>input[type=range]+span{color:var(--muted);font-variant-numeric:tabular-nums;text-align:right;font-size:12px}
.cv-settings .cv-row>input[type=range]+span{min-width:48px;font-weight:600}
.cv-settings .cv-search,.cv-settings .cv-time{background:var(--field);color:var(--ink);font-size:12px;border-radius:8px;border:1px solid var(--edge);
	padding:6px 8px;min-width:0}
.cv-settings .cv-card[data-night] input{accent-color:#a2b6ff}
.cv-settings .cv-scale{display:grid;grid-template-columns:repeat(8,minmax(0,1fr));gap:4px}
.cv-settings .cv-scale button{padding-inline:1px;font-variant-numeric:tabular-nums}
@container (max-width:410px){.cv-settings .cv-scale{grid-template-columns:repeat(4,minmax(0,1fr))}}
.cv-settings .cv-time{width:104px;height:31px}
.cv-settings .cv-search{width:100%;flex:1}
.cv-settings .cv-search::placeholder{color:var(--muted)}
.cv-settings .cv-hint,.cv-settings .cv-empty{font-size:11.5px;color:var(--muted)}
.cv-settings .cv-lines{margin:5px 0 1px;padding:4px 6px;max-height:246px;overflow:auto;border:1px solid var(--edge);border-radius:11px;
	scrollbar-width:thin;scrollbar-color:var(--thumb) transparent}
.cv-settings .cv-lines .cv-row{padding:0}
.cv-settings .cv-lines .cv-row:hover,.cv-settings .cv-lines>.cv-line:hover{background:var(--hover);border-radius:7px}
.cv-settings .cv-grp{font-size:11.5px;font-weight:600;padding:5px;color:var(--muted)}
.cv-settings .cv-line{display:flex;gap:9px;align-items:center;flex:1;cursor:pointer;margin:0;padding:6px 5px;font-size:12px;color:var(--ink)}
.cv-settings .cv-line input{flex:none;cursor:pointer;width:14px;height:14px}
.cv-settings .cv-foot{padding:9px 17px;color:var(--muted);font-size:11.5px;background:var(--paper);border-top:1px solid var(--edge);overflow:auto;max-height:26vh;flex:none}
.cv-settings .cv-foot button{margin-left:6px}
@container (max-width:380px){
	.cv-settings .cv-body{padding:10px 8px}
	.cv-settings .cv-block{padding:9px 10px}
	.cv-settings .cv-nav{padding:4px;flex-wrap:wrap}
	.cv-settings .cv-nav button{font-size:11px}
	.cv-settings .cv-chip{padding:5px 7px}
	.cv-settings .cv-row{flex-wrap:wrap;gap:5px}
	.cv-settings .cv-row>.cv-chips{justify-content:flex-start}
	.cv-settings .cv-time{padding:5px 3px;width:94px}
	.cv-settings .cv-head{padding:10px;gap:5px}
	.cv-settings .cv-theme svg{width:23px;height:23px}
	.cv-settings .cv-x{margin-left:0}
}
@media(prefers-reduced-motion:reduce){.cv-settings .cv-switch,.cv-settings .cv-switch:before{transition:none}}
@media(max-height:380px){
	.cv-settings .cv-sub{display:none}
	.cv-settings .cv-head{padding:5px 12px}
	.cv-settings .cv-x{margin-left:2px}
}
`;
//#endregion

  function ensurePanelStyles() {
    if (document.getElementById('columbina-voice-panel-style')) return;
    var style = document.createElement('style');
    style.id = 'columbina-voice-panel-style';
    style.textContent = settingsCss() + `
.cv-settings .cv-log{font-size:12px;margin-top:4px}
.cv-settings .cv-log summary{cursor:pointer;color:var(--link);padding:4px 0;font-weight:600}
.cv-settings .cv-log summary:focus-visible{outline:2px solid var(--link);outline-offset:2px}
.cv-settings .cv-log ol{max-height:154px;overflow:auto;margin:6px 0 0;padding:0;scrollbar-width:thin;
  font-variant-numeric:tabular-nums;user-select:text}
.cv-settings .cv-log li{display:grid;grid-template-columns:minmax(4.2em,auto) 1fr auto;align-items:center;
  gap:8px;padding:6px 0;border-top:1px solid var(--edge)}
.cv-settings .cv-log li span{color:var(--muted);font-size:11px}
.cv-settings .cv-log li b{font-weight:500;color:var(--link);text-align:right}
`;
    document.head.appendChild(style);
  }

  function langChips(kind) {
    var cur = kind === 'voice' ? voiceLang
      : (kind === 'sub' ? subLang : (kind === 'panel' ? panelLang : menuLang));
    var html = LANGS.map(function (code) {
      return '<button class="cv-chip' + (code === cur ? ' on' : '') + '" data-act="lang" data-kind="' +
        kind + '" data-v="' + code + '">' + LANG_NAME[code] + '</button>';
    }).join('');
    if (kind === 'panel') {
      // 面板语言多一个「跟随菜单」：空串表示跟随，菜单换语言时面板跟着换。
      html = '<button class="cv-chip' + (cur === '' ? ' on' : '') + '" data-act="lang" data-kind="panel" data-v="">' +
        panelTr('跟随菜单') + '</button>' + html;
    }
    return html;
  }

  function scaleChips() {
    return SCALE_CHOICES.map(function (k) {
      var pct = Math.round(k * 100) + '%';
      return '<button class="cv-chip' + (Math.abs(k - scalePref) < 0.001 ? ' on' : '') +
        '" data-act="scale" data-v="' + k + '">' + pct + '</button>';
    }).join('');
  }

  function skinChips() {
    if (!skins || skins.length < 2) return '<span class="cv-val">' + panelTr('只有一套形象') + '</span>';
    return skins.map(function (s) {
      return '<button class="cv-chip' + (s.id === skinId ? ' on' : '') + '" data-act="skin" data-v="' +
        cvEscape(s.id) + '">' + cvEscape(panelTr(s.name)) + '</button>';
    }).join('');
  }

  var lineFilter = '';
  var linePress = null;
  var lineCompositionInput = null;

  function lineResultsHTML() {
    var query = lineFilter.trim().toLowerCase();
    var lang = panelLangNow();
    var groups = new Map();
    for (var i = 0; i < panelLineList.length; i++) {
      var line = panelLineList[i];
      var title = line.label || lineTextOf(line, subLang);
      var translated = trText(title, lang);
      var text = lineTextOf(line, subLang);
      var localized = lang !== 'zh' && line.t ? (line.t[lang] || '') : '';
      if (query && !translated.toLowerCase().includes(query) && !localized.toLowerCase().includes(query) &&
        !text.toLowerCase().includes(query)) continue;
      var tab = line.tab || '其他';
      if (!groups.has(tab)) groups.set(tab, []);
      var shown = lang === 'zh' ? title : truncateText(translated === title && localized ? localized : translated, 22);
      var preview = panelTr('试听');
      groups.get(tab).push(
        '<div class="cv-row" style="padding:0"><label class="cv-line" title="' + cvEscape(text) +
        '"><input type="checkbox" data-act="line" data-idx="' + line.index +
        (lineAllowed(line) ? '" checked' : '"') + '><span>' + cvEscape(shown) + '</span></label>' +
        '<button type="button" class="cv-mini" style="white-space:nowrap" data-act="line-preview" data-idx="' + line.index +
        '" aria-label="' + cvEscape(preview + ' ' + shown) + '">' + cvEscape(preview) + '</button></div>'
      );
    }
    var html = [];
    groups.forEach(function (rows, tab) {
      html.push('<div class="cv-grp">' + cvEscape(panelTr(tab)) + '</div>', rows.join(''));
    });
    return html.length ? html.join('') : '<div class="cv-empty">' + panelTr('没有匹配的台词') + '</div>';
  }

  function linesBlock() {
    var searchLabel = cvEscape(panelTr('搜索台词标题或正文'));
    return [
      '<div class="cv-row"><input class="cv-search" id="cv-line-search" type="search" aria-label="' + searchLabel +
        '" placeholder="' + searchLabel + '" value="' + cvEscape(lineFilter) + '">',
      '<button type="button" class="cv-mini" id="cv-line-clear" data-act="line-clear"' +
        (lineFilter ? '' : ' hidden') + '>' + panelTr('清除搜索') + '</button></div>',
      '<div class="cv-row" style="padding-top:2px"><span class="cv-lab">' + panelTr('只念勾选的句子') + '</span>',
      '<span id="cv-line-bulk"' + (lineFilter.trim() ? ' hidden' : '') + '>',
      '<button type="button" class="cv-mini" data-act="lines-all">' + panelTr('全选') + '</button>',
      '<button type="button" class="cv-mini" data-act="lines-none">' + panelTr('全不选') + '</button></span></div>',
      '<div class="cv-lines" id="cv-line-results">' + lineResultsHTML() + '</div>'
    ].join('');
  }

  function updateLineFilter(input) {
    var next = String(input.value || '');
    if (next === lineFilter) return;
    lineFilter = next;
    // 失焦提交输入法候选时值可能变化，等当前结果完成鼠标点击再换节点。
    if (linePress) {
      linePress.refresh = true;
      return;
    }
    refreshLineResults();
  }

  function refreshLineResults() {
    var rows = document.getElementById('cv-line-results');
    var bulk = document.getElementById('cv-line-bulk');
    var clear = document.getElementById('cv-line-clear');
    if (rows) rows.innerHTML = lineResultsHTML();
    if (bulk) bulk.hidden = !!lineFilter.trim();
    if (clear) clear.hidden = !lineFilter;
  }

  function bindLinePress(overlay) {
    overlay.addEventListener('pointerdown', function (event) {
      if (!event.isPrimary || event.button !== 0 || !event.target.closest ||
          !event.target.closest('#cv-line-results .cv-line, #cv-line-results [data-act="line-preview"]')) return;
      linePress = { id: event.pointerId, refresh: !!(linePress && linePress.refresh) };
    });
    function finish(press) {
      if (!press || linePress !== press) return;
      linePress = null;
      if (press.refresh) refreshLineResults();
    }
    function release(event) {
      var press = linePress;
      if (!press || event.pointerId !== press.id || press.released) return;
      press.released = true;
      // pointerup 后还有 click 和 label 的默认勾选操作。
      setTimeout(function () { finish(press); }, 0);
    }
    function recoverRelease(event) {
      if (event.buttons === 0) release(event);
    }
    function onVisibilityChange() {
      if (document.hidden) finish(linePress);
    }
    // 指针离开后可能收不到抬手，重新聚焦搜索时结束上次按压。
    overlay.addEventListener('focusin', function (event) {
      if (event.target.id === 'cv-line-search') finish(linePress);
    });
    document.addEventListener('pointerup', release, true);
    document.addEventListener('pointercancel', release, true);
    document.addEventListener('pointermove', recoverRelease, true);
    document.addEventListener('visibilitychange', onVisibilityChange);
    return function () {
      linePress = null;
      document.removeEventListener('pointerup', release, true);
      document.removeEventListener('pointercancel', release, true);
      document.removeEventListener('pointermove', recoverRelease, true);
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }

  function playManualLine(index) {
    var line = lineList[index];
    if (line) playLine(line, true, null, 'manual');
    return line;
  }

  function cityLabel() {
    var g = weatherGeo || readStore(WEATHER_GEO_KEY);
    if (!g) return panelTr('还没认出城市');
    return g.cityZh || g.city || '';
  }

  // ---------- 设置面板：待机动作（可搜索勾选） ----------
  var idleFilter = '';
  function cvEscape(s) {
    return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
  }
  function idleModeRow() {
    var modes = [['curated', '精选'], ['all', '全部动作'], ['custom', '自己选']];
    return '<div class="cv-row"><span class="cv-lab">' + panelTr('模式') + '</span><div class="cv-chips">' +
      modes.map(function (m) {
        return '<button class="cv-chip' + (idlePref.mode === m[0] ? ' on' : '') + '" data-act="idle-mode" data-v="' +
          m[0] + '">' + panelTr(m[1]) + '</button>';
      }).join('') + '</div></div>';
  }
  function idleListHTML() {
    var skin = currentSkin();
    var pool = skinPool(skin);
    var picks = idlePicksOf(skin);
    var q = idleFilter.toLowerCase();
    var rows = [];
    for (var i = 0; i < pool.length; i++) {
      var name = pool[i];
      var label = stripAnimPrefix(name, skin);
      // 动作切片名是素材文件名，只有中文；面板语言不是中文时走 ACTION_I18N 查表
      var shown = panelTr(label);
      if (q && label.toLowerCase().indexOf(q) < 0 && name.toLowerCase().indexOf(q) < 0 &&
          shown.toLowerCase().indexOf(q) < 0) continue;
      var on = picks.indexOf(name) >= 0;
      rows.push('<label class="cv-line" title="' + cvEscape(name) + '"><input type="checkbox" data-act="idle-pick" data-v="' +
        cvEscape(name) + '"' + (on ? ' checked' : '') + '><span>' + cvEscape(shown) + '</span></label>');
    }
    if (!rows.length) return '<div class="cv-empty">' + panelTr('没有匹配「') + cvEscape(idleFilter) + panelTr('」的动作') + '</div>';
    return rows.join('');
  }
  function idleCountText() {
    return idleModeText() + panelTr('（这套共 ') + skinPool(currentSkin()).length + panelTr(' 段）');
  }
  function refreshIdleList() {
    var list = document.getElementById('cv-idle-list');
    if (list) list.innerHTML = idleListHTML();
    var count = document.getElementById('cv-idle-count');
    if (count) count.textContent = idleCountText();
  }

  // 素材自检：桌宠自己看不见目录，只能问宿主（/voice/health、/voice/repair）。
  var assetsInfo = null;
  var assetsBusy = '';
  var assetsNote = '';

  function assetsMb(bytes) {
    var n = Number(bytes) || 0;
    return n > 0 ? (n / 1048576).toFixed(1) + ' MB' : '0 MB';
  }

  function assetsRows() {
    if (!assetsInfo) {
      var hint = assetsBusy ? panelTr(assetsBusy) + '…' : panelTr(assetsNote ? '暂时无法检查语音包' : '还没检查');
      return '<div class="cv-row"><span class="cv-lab">' + panelTr('状态') + '</span>' +
        '<span class="cv-val" style="flex:1;text-align:left">' + cvEscape(hint) + '</span></div>';
    }
    var voice = assetsInfo.voice || {};
    var webm = assetsInfo.webm || {};
    var memes = assetsInfo.memes || {};
    var voiceSummary = voice.error
      ? panelTr('暂时无法检查语音包')
      : (voice.ready ? panelTr('已就绪') : panelTr('缺失')) +
        ' · ' + (voice.files || 0) + ' ' + panelTr('段') + ' · ' + assetsMb(voice.bytes);
    var rows = [
      '<div class="cv-row"><span class="cv-lab">' + panelTr('语音包') + '</span>' +
        '<span class="cv-val" style="flex:1;text-align:left">' + cvEscape(voiceSummary) + '</span></div>'
    ];
    if (voice.languages) {
      [['zh', '中文配音'], ['ja', '日语配音'], ['en', '英语配音']].forEach(function (entry) {
        var group = voice.languages[entry[0]];
        if (!group) return;
        var summary = group.present + '/' + group.expected;
        var titles = group.missing.map(panelTr);
        if (titles.length) {
          summary += ' · ' + panelTr('缺少') + ' ' + titles.join(', ');
          if (group.expected - group.present > titles.length) summary += '…';
        }
        rows.push('<div class="cv-row"><span class="cv-lab">' + panelTr(entry[1]) + '</span>' +
          '<span class="cv-val" style="flex:1;text-align:left">' + cvEscape(summary) + '</span></div>');
      });
    }
    rows.push(
      '<div class="cv-row"><span class="cv-lab">' + panelTr('动作切片') + '</span>' +
        '<span class="cv-val" style="flex:1;text-align:left">' + (webm.count || 0) + ' ' + panelTr('段') + ' · ' + assetsMb(webm.bytes) + '</span></div>',
      '<div class="cv-row"><span class="cv-lab">' + panelTr('表情包') + '</span>' +
        '<span class="cv-val" style="flex:1;text-align:left">' + (memes.count || 0) + ' ' + panelTr('张') + ' · ' + assetsMb(memes.bytes) + '</span></div>'
    );
    return rows.join('');
  }

  function refreshAssets() {
    var box = document.getElementById('cv-assets');
    if (box) box.innerHTML = assetsRows();
    var note = document.getElementById('cv-assets-note');
    if (note) note.textContent = assetsNote || (assetsBusy ? panelTr(assetsBusy) + '…' : panelTr('还没检查过'));
    var chk = document.getElementById('cv-assets-check');
    if (chk) {
      chk.textContent = assetsBusy === '检查中' ? panelTr('检查中') + '…' : panelTr('检查素材');
      chk.disabled = Boolean(assetsBusy);
    }
    var rep = document.getElementById('cv-assets-repair');
    if (rep) {
      rep.textContent = assetsBusy === '修复中' ? panelTr('修复中') + '…' : panelTr('一键修复');
      rep.disabled = Boolean(assetsBusy);
    }
  }

  function sayQuiet(text) {
    try {
      showBubble(text, 2200, true);
    } catch (e) { /* 气泡失败不影响结果 */ }
  }

  var assetsEpoch = 0;
  var assetsPoll;
  function stopAssetsCheck() {
    // 关闭面板只停止观察。安装由宿主管理，重开时重新检查。
    assetsEpoch++;
    clearTimeout(assetsPoll);
    assetsBusy = assetsNote = '';
    assetsInfo = null;
  }

  async function assetsFetch(repair, polling) {
    if (assetsBusy && !polling) return;
    var epoch = assetsEpoch;
    assetsBusy = repair || polling ? '修复中' : '检查中';
    assetsInfo = null;
    assetsNote = '';
    refreshAssets();
    try {
      var response;
      if (repair) {
        // 桥接等待 45 秒后返回 502，宿主可能仍在下载。只查进度，不重复 POST。
        response = await fetch(API_BASE + 'voice/repair', { method: 'POST', cache: 'no-store' }).catch(function () { return null; });
        if (epoch !== assetsEpoch) return;
        if (response && response.status === 502) response = null;
      }
      if (!response) response = await fetch(API_BASE + 'voice/health', { cache: 'no-store' });
      if (!response.ok) throw new Error('HTTP ' + response.status);
      var data = await response.json();
      if (epoch !== assetsEpoch) return;
      if (data && data.busy) {
        assetsBusy = '修复中';
        refreshAssets();
        assetsPoll = setTimeout(function () { assetsFetch(false, true); }, 2000);
        return;
      }
      assetsBusy = '';
      var v = data && data.voice || {};
      var w = data && data.webm || {};
      var m = data && data.memes || {};
      if (!v.error && typeof v.ready === 'boolean') assetsInfo = data;
      var stamp = new Date().toLocaleTimeString('zh-CN', { hour12: false });
      if (!assetsInfo) {
        assetsNote = panelTr('暂时无法检查语音包');
        sayQuiet(assetsNote);
      } else if (repair || polling) {
        if (v.ready) clearFailedOfficialFiles();
        var result = v.ready
          ? (data.repaired ? '语音包已修好' : '语音包已齐全')
          : '修复未完成，仍有语音缺失';
        assetsNote = panelTr(result) + ' · ' + stamp;
        sayQuiet(panelTr(result));
      } else {
        assetsNote = panelFmtArgs('已检查 {when} · 语音包 {v} 段 / 动作 {w} 段 / 表情 {m} 张', {
          when: stamp, v: v.files || 0, w: w.count || 0, m: m.count || 0,
        });
        sayQuiet('素材自检完成：语音包 ' + (v.files || 0) + ' 段');
      }
    } catch (err) {
      if (epoch !== assetsEpoch) return;
      assetsBusy = '';
      assetsNote = panelTr('请求失败：') + (err && err.message ? err.message : String(err));
      sayQuiet(panelTr('暂时无法检查语音包'));
    }
    refreshAssets();
  }

  function panelSwitch(action, label, on) {
    return '<button class="cv-switch' + (on ? ' on' : '') + '" data-act="' + action +
      '" role="switch" aria-checked="' + !!on + '" aria-label="' + cvEscape(panelTr(label)) + '"></button></div>';
  }

  // 只同步当前控件，保留键盘焦点、滚动位置和已生成的台词列表。
  function syncPanelSwitch(action, on) {
    var button = panelEl.querySelector('[data-act="' + action + '"]');
    if (!button || button.getAttribute('aria-checked') === String(on)) return;
    button.classList.toggle('on', on);
    button.setAttribute('aria-checked', String(on));
  }

  function syncPanelVolume() {
    syncPanelSwitch('mute', mutedPref);
    var slider = panelEl.querySelector('[data-act="volume"]');
    if (slider && slider.value !== String(volumePct())) slider.value = String(volumePct());
    document.getElementById('cv-vol-val').textContent = volumeLabel();
  }

  function refreshPlaybackLog() {
    var list = panelEl?.querySelector('.cv-log[open] ol');
    if (!list) return;
    var labels = {
      reply: '回复', line: '台词', speak: '点播', whisper: '原声片段',
      playing: '开始播放', 'wait-audio': '等待上一段', 'wait-cooldown': '等待间隔',
      replaced: '气泡已换或已收起', hidden: '窗口已隐藏', invisible: '气泡不可见',
      outside: '气泡在窗外', work: '工作提示优先', 'no-match': '无匹配片段',
    };
    list.innerHTML = playbackEvents.slice().reverse().map(function (row) {
      var source = panelTr(labels[row.source]) + (row.reply ? ' #' + row.reply : '');
      var action = panelTr(labels[row.event]) + (row.id != null ? ' · ' + row.id : '');
      return '<li><span>+' + (row.ms / 1000).toFixed(1) + 's</span>' + cvEscape(source) +
        '<b>' + cvEscape(action) + '</b></li>';
    }).join('') || '<li>' + panelTr('暂无播放记录') + '</li>';
  }

  function renderPanel() {
    if (!panelEl) return;
    var target = document.getElementById('cv-body');
    if (!target) return;
    bindPetTheme(panelEl.querySelector('.cv-card'), panelEl.querySelector('.cv-theme'), panelLangNow());
    panelEl.querySelector('.cv-title').textContent = panelTr('哥伦比娅 · 设置');
    panelEl.querySelector('.cv-sub').textContent = panelTr('右键桌宠可再次打开');
    panelEl.querySelector('.cv-foot').textContent = panelTr('改动即时生效 · 只记在本机偏好里');
    panelEl.querySelector('.cv-x').setAttribute('aria-label', panelTr('关闭'));
    panelEl.querySelectorAll('[data-jump]').forEach(function (button, i) {
      button.textContent = panelTr(settingsLinks[i][1]);
    });
    var keepScroll = target.scrollTop; // 重建会把滚动位置清零，先记下来
    var logOpen = target.querySelector('.cv-log')?.open;
    target.innerHTML = [
      '<section class="cv-block">',
      '<div class="cv-sec" data-sec="voice">' + panelTr('原声碎碎念') + '</div>',
      '<div class="cv-row"><span class="cv-lab">' + panelTr('定时播放') + '</span>',
      panelSwitch('enabled', '定时播放', enabled),
      '<div class="cv-row"><span class="cv-lab">' + panelTr('间隔') + '</span>',
      '<input type="range" aria-label="' + panelTr('间隔') + '" min="60" max="180" step="15" value="' + intervalSec + '" data-act="interval">',
      '<span class="cv-val" id="cv-int-val">' + intervalSec + ' ' + panelTr('秒') + '</span></div>',
      '<div class="cv-hint">' + panelTr('AI 碎碎念不发声，定时生成会调用模型。') + '<br>' + panelTr('开关在 DSH 设置 → 桌宠配置。') + '</div>',
      '</section><section class="cv-block">',
      '<div class="cv-sec" data-sec="volume">' + panelTr('音量') + '</div>',
      '<div class="cv-row"><span class="cv-lab">' + panelTr('音量') + '</span>',
      '<input type="range" aria-label="' + panelTr('音量') + '" min="0" max="100" step="5" value="' + volumePct() + '" data-act="volume">',
      '<span class="cv-val" id="cv-vol-val">' + volumeLabel() + '</span></div>',
      '<div class="cv-row"><span class="cv-lab">' + panelTr('静音') + '</span>',
      panelSwitch('mute', '静音', mutedPref),
      '<details class="cv-log"' + (logOpen ? ' open' : '') + '><summary>' + panelTr('播放记录') + '</summary>',
      '<div class="cv-hint">' + panelTr('仅本次运行 · 不含对话正文') + '</div><ol></ol></details>',
      '</section><section class="cv-block">',
      '<div class="cv-sec" data-sec="quiet">' + panelTr('夜间勿扰') + '</div>',
      '<div class="cv-row"><span class="cv-lab">' + panelTr('勿扰') + '</span>',
      panelSwitch('quiet', '勿扰', quietPref.on),
      '<div class="cv-hint">' + panelTr('这段时间不主动开口（手动点台词照常播）') + '</div>',
      '<div class="cv-row"><span class="cv-lab">' + panelTr('时段') + '</span>',
      '<div class="cv-actions"><input class="cv-time" type="time" aria-label="' + panelTr('开始时间') + '" step="60" data-act="quiet-start" value="' + hhmmText(quietPref.start) + '">',
      '<span class="cv-val" style="min-width:12px">–</span>',
      '<input class="cv-time" type="time" aria-label="' + panelTr('结束时间') + '" step="60" data-act="quiet-end" value="' + hhmmText(quietPref.end) + '"></div></div>',
      '<div class="cv-hint" id="cv-quiet-val">' + quietLabel() + '</div>',
      '</section><section class="cv-block">',
      '<div class="cv-sec" data-sec="lang">' + panelTr('语言') + '</div>',
      '<div class="cv-row"><span class="cv-lab">' + panelTr('配音') + '</span><div class="cv-chips">' + langChips('voice') + '</div></div>',
      '<div class="cv-row"><span class="cv-lab">' + panelTr('字幕') + '</span><div class="cv-chips">' + langChips('sub') + '</div></div>',
      '<div class="cv-row"><span class="cv-lab">' + panelTr('菜单') + '</span><div class="cv-chips">' + langChips('menu') + '</div></div>',
      '<div class="cv-row"><span class="cv-lab">' + panelTr('面板') + '</span><div class="cv-chips">' + langChips('panel') + '</div></div>',
      '</section><section class="cv-block">',
      '<div class="cv-sec" data-sec="scale">' + panelTr('模型大小') + '</div>',
      '<div class="cv-scale">' + scaleChips() + '</div>',
      '</section><section class="cv-block">',
      '<div class="cv-sec">' + panelTr('2D live 形象') + '</div>',
      '<div class="cv-row"><div class="cv-chips" style="flex:1;justify-content:flex-start">' + skinChips() + '</div></div>',
      '</section><section class="cv-block">',
      '<div class="cv-sec" data-sec="idle">' + panelTr('待机动作') + '</div>',
      idleModeRow(),
      '<div class="cv-row"><span class="cv-lab">' + panelTr('当前') + '</span><span class="cv-val" id="cv-idle-count" style="flex:1;text-align:left">' +
        cvEscape(idleCountText()) + '</span></div>',
      '<div class="cv-row"><span class="cv-lab">' + panelTr('批量') + '</span>',
      '<button class="cv-mini" data-act="idle-all">' + panelTr('全选') + '</button>',
      '<button class="cv-mini" data-act="idle-none">' + panelTr('全不选') + '</button>',
      '<button class="cv-mini" data-act="idle-curated">' + panelTr('还原精选') + '</button></div>',
      '<input class="cv-search" id="cv-idle-search" type="text" placeholder="' + panelTr('搜索动作名（呆 / 哭 / 睡觉 …）') + '" value="' + cvEscape(idleFilter) + '">',
      '<div class="cv-lines tall" id="cv-idle-list">' + idleListHTML() + '</div>',
      '</section><section class="cv-block">',
      '<div class="cv-sec" data-sec="assets">' + panelTr('语音包与素材') + '</div>',
      '<div id="cv-assets">' + assetsRows() + '</div>',
      '<div class="cv-row"><button class="cv-mini" id="cv-assets-check" data-act="assets-check">' + panelTr('检查素材') + '</button>',
      '<button class="cv-mini" id="cv-assets-repair" data-act="assets-repair">' + panelTr('一键修复') + '</button></div>',
      '<div class="cv-row"><span class="cv-lab">' + panelTr('结果') + '</span>' +
        '<span class="cv-val" id="cv-assets-note" style="flex:1;text-align:left">' + panelTr('还没检查过') + '</span></div>',
      '</section><section class="cv-block">',
      '<div class="cv-sec" data-sec="lines">' + panelTr('原声台词') + '</div>',
      linesBlock(),
      '</section><section class="cv-block">',
      '<div class="cv-sec" data-sec="weather">' + panelTr('天气') + '</div>',
      '<div class="cv-row"><span class="cv-lab">' + panelTr('城市') + '</span><span class="cv-val" style="flex:1;text-align:left">' +
        cityLabel() + '</span></div>',
      '<div class="cv-row"><button class="cv-chip" data-act="weather-loc">' + panelTr('重新定位') + '</button>',
      '<button class="cv-chip" data-act="weather-today">' + panelTr('播报一次') + '</button></div>',
      '</section>',
    ].join('');
    target.querySelector('.cv-log')?.addEventListener('toggle', refreshPlaybackLog);
    if (logOpen) refreshPlaybackLog();
    refreshAssets();
    target.scrollTop = keepScroll;
  }

  // 只在打开面板或主动点快捷入口时跳段，修改选项后的重绘保留原位置。
  function showPanelSection(section) {
    jumpToSetting(document.getElementById('cv-body'), section);
    if (section === 'assets' && !assetsInfo && !assetsBusy) assetsFetch(false);
  }

  function panelPickLine(idx, on) {
    if (allowedLines === null) {
      allowedLines = {};
      for (var i = 0; i < lineList.length; i++) allowedLines[lineList[i].index] = true;
    }
    if (on) allowedLines[idx] = true;
    else delete allowedLines[idx];
    var all = true;
    for (var j = 0; j < lineList.length; j++) {
      if (allowedLines[lineList[j].index] !== true) { all = false; break; }
    }
    if (all) allowedLines = null;
    writeLocalPrefs();
  }

  function panelInput(event) {
    var el = event.target;
    if (!el) return;
    if (el.id === 'cv-line-search') {
      // 候选未上屏时保留上一次确认的结果，包括失焦先发来不带组合标记的 change。
      if (lineCompositionInput !== el && !event.isComposing && event.inputType !== 'insertCompositionText') {
        updateLineFilter(el);
      }
      return;
    }
    if (el.id === 'cv-idle-search') {
      idleFilter = String(el.value || '').trim();
      var list = document.getElementById('cv-idle-list');
      if (list) list.innerHTML = idleListHTML();
      return;
    }
    var act = el.getAttribute ? el.getAttribute('data-act') : null;
    if (act === 'interval') {
      // 和音量滑杆一样：拖到哪儿就生效到哪儿，不重建面板（否则松手那一下面板会跳）
      intervalSec = clampInterval(el.value);
      writeLocalPrefs();
      scheduleWhisper(intervalMs());
      var intVal = document.getElementById('cv-int-val');
      if (intVal) intVal.textContent = intervalSec + ' ' + panelTr('秒');
      return;
    }
    if (act === 'volume') {
      // 拖动过程中就生效（不重渲染面板，否则滑杆会在拖到一半被重建、手一松就跳回去）
      var pct = Number(el.value);
      if (!isFinite(pct)) return;
      pct = Math.min(100, Math.max(0, pct));
      volumePref = pct / 100;
      if (pct > 0) mutedPref = false;
      saveVolumePrefs();
      applyVolume();
      syncPanelVolume();
      return;
    }
    if (act === 'quiet-start' || act === 'quiet-end') {
      var m = parseHhmm(el.value);
      if (m === null) return;
      if (act === 'quiet-start') quietPref.start = m;
      else quietPref.end = m;
      saveQuietPrefs();
      var note = document.getElementById('cv-quiet-val');
      if (note) note.textContent = quietLabel();
      return;
    }
  }

  function panelClick(event) {
    var el = event.target && event.target.closest ? event.target.closest('[data-act]') : null;
    if (!el) return;
    var act = el.getAttribute('data-act');
    if (act === 'close') { closeSettingsOverlay(); return; }
    if (act === 'jump') {
      showPanelSection(el.getAttribute('data-jump'));
      return;
    }
    if (act === 'enabled') {
      enabled = !enabled;
      writeLocalPrefs();
      scheduleWhisper(intervalMs());
      syncPanelSwitch('enabled', enabled);
      return;
    }
    if (act === 'mute') {
      mutedPref = !mutedPref;
      saveVolumePrefs();
      applyVolume();
      syncPanelVolume();
      return;
    }
    if (act === 'quiet') {
      quietPref.on = !quietPref.on;
      saveQuietPrefs();
      syncPanelSwitch('quiet', quietPref.on);
      document.getElementById('cv-quiet-val').textContent = quietLabel();
      return;
    }
    if (act === 'interval') {
      if (clampInterval(el.value) === intervalSec) return; // 拖动时已经处理过，别白重建一次
      intervalSec = clampInterval(el.value);
      writeLocalPrefs();
      scheduleWhisper(intervalMs());
      renderPanel();
      return;
    }
    if (act === 'lang') {
      var kind = el.getAttribute('data-kind');
      var code = normLang(el.getAttribute('data-v'), 'zh');
      if (kind === 'voice') voiceLang = code;
      else if (kind === 'sub') subLang = code;
      else if (kind === 'panel') panelLang = normPanelLang(el.getAttribute('data-v'), '');
      else menuLang = code;
      writeLocalPrefs(kind);
      renderPanel();
      return;
    }
    if (act === 'scale') {
      scalePref = clampScale(Number(el.getAttribute('data-v')));
      writeLocalPrefs();
      applyScale(scalePref);
      renderPanel();
      return;
    }
    if (act === 'skin') {
      applySkin(el.getAttribute('data-v'));
      renderPanel();
      return;
    }
    if (act === 'idle-mode') {
      idlePref.mode = el.getAttribute('data-v');
      saveIdlePrefs();
      applyIdlePool({ replay: true });
      renderPanel();
      return;
    }
    if (act === 'idle-pick') {
      var pickSkin = currentSkin();
      var pickName = el.getAttribute('data-v');
      if (pickSkin) {
        if (!idlePref.picks) idlePref.picks = {};
        var head = (idlePref.picks[pickSkin.id] || []).slice();
        var at = head.indexOf(pickName);
        if (at >= 0) head.splice(at, 1); else head.push(pickName);
        idlePref.picks[pickSkin.id] = head;
        idlePref.mode = 'custom';
        saveIdlePrefs();
        applyIdlePool({ replay: true });
        refreshIdleList();
      }
      return;
    }
    if (act === 'idle-all' || act === 'idle-none') {
      var bulkSkin = currentSkin();
      if (bulkSkin) {
        if (!idlePref.picks) idlePref.picks = {};
        idlePref.picks[bulkSkin.id] = act === 'idle-all' ? skinPool(bulkSkin).slice() : [];
        idlePref.mode = 'custom';
        saveIdlePrefs();
        applyIdlePool({ replay: true });
        renderPanel();
      }
      return;
    }
    if (act === 'idle-curated') {
      var backSkin = currentSkin();
      if (backSkin && idlePref.picks) idlePref.picks[backSkin.id] = [];
      idlePref.mode = 'curated';
      saveIdlePrefs();
      applyIdlePool({ replay: true });
      renderPanel();
      return;
    }
    if (act === 'assets-check') {
      assetsFetch(false);
      return;
    }
    if (act === 'assets-repair') {
      assetsFetch(true);
      return;
    }
    if (act === 'line-preview') {
      playManualLine(Number(el.getAttribute('data-idx')));
      return;
    }
    if (act === 'line-clear') {
      var search = document.getElementById('cv-line-search');
      if (search) {
        search.value = '';
        updateLineFilter(search);
        search.focus();
      }
      return;
    }
    if (act === 'line') {
      panelPickLine(Number(el.getAttribute('data-idx')), !!el.checked);
      return;
    }
    if (act === 'lines-all' || act === 'lines-none') {
      if (lineFilter.trim()) return;
      allowedLines = act === 'lines-all' ? null : {};
      writeLocalPrefs();
      renderPanel();
      return;
    }
    if (act === 'weather-loc') {
      if (panelBusy) return;
      panelBusy = true;
      bumpWeatherDisplay();
      readWeather({ fresh: true, geo: true }).then(function () {
        panelBusy = false;
        renderPanel();
      }).catch(function () {
        panelBusy = false;
        renderPanel();
      });
      return;
    }
    if (act === 'weather-today') {
      speakWeather({ geo: !weatherGeo, manual: true });
      return;
    }
  }


  // 面板打开期间把卡片矩形登记成可点区域：其余透明区继续穿透，不挡桌面/主界面滚动
  function setPanelBusy(on, dragging) {
    try {
      var sprite = getSprite();
      if (!sprite) return;
      sprite.panelDragging = !!dragging;
      if (sprite.settingsPanelOpen !== !!on) {
        sprite.settingsPanelOpen = !!on;
        sprite.sendBounds?.(sprite.pos.x, sprite.pos.y);
      }
      if (typeof sprite.syncInputBusy === 'function') sprite.syncInputBusy();
      else if (typeof sprite.syncInputRegions === 'function') sprite.syncInputRegions();
    } catch (error) {
      console.warn('[columbina-voice] 面板交互区登记失败', error);
    }
  }


  function closeSettingsOverlay() {
    stopAssetsCheck();
    if (panelEl && panelEl.__cvCleanup) { try { panelEl.__cvCleanup(); } catch (error) {} }
    if (panelEl && panelEl.parentNode) panelEl.parentNode.removeChild(panelEl);
    panelEl = null;
    lineFilter = '';
    lineCompositionInput = null;
    setPanelBusy(false);
  }

  function openSettingsOverlay(section) {
    ensurePanelStyles();
    if (panelEl) { renderPanel(); showPanelSection(section); return; }
    panelEl = document.createElement('div');
    panelEl.id = PANEL_ID;
    panelEl.className = 'cv-settings';
    panelEl.addEventListener('mousedown', function (event) {
      if (event.target === panelEl) closeSettingsOverlay();
    });
    panelEl.innerHTML = [
      '<div class="cv-card" role="dialog" aria-labelledby="cv-title">',
      '<div class="cv-head"><div><span class="cv-title" id="cv-title"></span><i class="cv-sub"></i></div>',
      '<button class="cv-theme" type="button"></button><button class="cv-x" data-act="close">×</button></div>',
      '<div class="cv-nav">' + settingsLinks.map(function (link) {
        return '<button data-act="jump" data-jump="' + link[0] + '"></button>';
      }).join('') + '</div>',
      '<div class="cv-body" id="cv-body"></div><div class="cv-foot"></div></div>',
    ].join('');
    panelEl.addEventListener('click', panelClick);
    panelEl.addEventListener('input', panelInput);
    panelEl.addEventListener('compositionstart', function (event) {
      if (event.target.id === 'cv-line-search') lineCompositionInput = event.target;
    });
    panelEl.addEventListener('compositionend', function (event) {
      if (event.target.id !== 'cv-line-search') return;
      lineCompositionInput = null;
      updateLineFilter(event.target);
    });
    panelEl.addEventListener('keydown', function (event) {
      if (event.key !== 'Enter' || !event.target || event.target.id !== 'cv-line-search') return;
      event.stopPropagation();
      if (!event.isComposing && event.keyCode !== 229) event.preventDefault();
    });
    // type=time 在部分路径下只发 change（不发 input），两个都接上才不会漏掉用户改的时段
    panelEl.addEventListener('change', panelInput);
    document.body.appendChild(panelEl);
    renderPanel();
    function onKey(ev) {
      if (ev.key === 'Escape') { document.removeEventListener('keydown', onKey); closeSettingsOverlay(); }
    }
    document.addEventListener('keydown', onKey);
    var unbindDrag = bindPanelDrag(panelEl.querySelector('.cv-card'), panelEl.querySelector('.cv-head'),
      function (dragging) { setPanelBusy(true, dragging); });
    setPanelBusy(true);
    // 键盘关闭 + 点面板外关闭：桌宠窗口平时不抢焦点，这里只在面板打开期间临时抢一次
    try {
      var bridge = window.petBridge;
      if (bridge && typeof bridge.focusWindow === 'function') bridge.focusWindow();
      window.focus();
    } catch (error) { /* 拿不到焦点也不影响鼠标操作 */ }
    var outside = function (event) {
      if (!panelEl) return;
      if (panelEl.contains(event.target)) return;
      closeSettingsOverlay();
    };
    document.addEventListener('pointerdown', outside, true);
    var onBlur = function () { closeSettingsOverlay(); };
    window.addEventListener('blur', onBlur);
    var cleanupLinePress = bindLinePress(panelEl);
    panelEl.__cvCleanup = function () {
      cleanupLinePress();
      document.removeEventListener('pointerdown', outside, true);
      window.removeEventListener('blur', onBlur);
      document.removeEventListener('keydown', onKey);
      unbindDrag();
    };
    showPanelSection(section);
  }

  /**
   * 菜单里的「打开设置」：直接用桌宠内置面板。
   * 以前把请求转给主题宿主再弹主题的面板，主题关掉/没装时这条路就断了；
   * 内置面板不依赖任何宿主，主题装没装都能开。
   */
  function openSettingsPanel(section) {
    document.getElementById('columbina-usage')?.close();
    var target = ['lang', 'scale', 'idle', 'assets', 'volume', 'quiet', 'lines', 'weather'].includes(section) ? section : 'voice';
    try {
      openSettingsOverlay(target);
      return true;
    } catch (error) {
      console.warn('[columbina-voice] 打开设置面板失败', error);
      return false;
    }
  }

  function idleTime() {
    var sprite = getSprite();
    installWorkGuard(sprite);
    var pool = stickersForSkin(stickerList, currentSkin());
    if (!sprite || !pool.length) return false;
    var pick = pool[Math.floor(Math.random() * pool.length)];
    var text = String(pick.text || '');
    var ms = Math.min(6500, 3600 + text.length * 110);
    lastText = text;
    subtitleUntil = Date.now() + ms + 260;   // 表情包配文也占着气泡，工作提示别来抢
    holdWorkBubble(sprite, ms);
    try {
      if (typeof sprite.showWhisper === 'function') {
        // 只传本地索引中的动作名，气泡和角色共用同一段素材。
        showOwnWhisper(sprite, text, ms, false, pick.clip);
      }
    } catch (e) {
      console.warn('[columbina-voice] 表情包时刻气泡失败', e);
    }
    try {
      if (typeof sprite.playOnce === 'function') sprite.playOnce(pick.clip);
    } catch (e) {
      /* 素材缺了就只留气泡 */
    }
    return true;
  }

  // ---------- 右键菜单：原声台词 ----------
  /** 把索引里的 menu 变成 dsh-pet 的菜单树：原声台词 → 组 → 其一/其二…（叶子带 __columbinaLine） */
  function buildMenuBranch() {
    var spec = bank.menu || [];
    var groups = [];
    for (var i = 0; i < spec.length; i++) {
      var group = spec[i];
      var items = [];
      for (var k = 0; k < group[1].length; k++) {
        var pair = group[1][k];
        var line = lineList[pair[1]];
        if (!line) continue;
        /* 台词标题（pair[0]）只有中文一份，但 TITLE_I18N 里有对应的日文/英文标题；
         * 菜单里照中文那套「标题 + 正文摘要」显示，才好分辨是哪一句。 */
        /* 摘要跟随菜单语言：中文菜单用字幕语言（中文正文），日文/英文菜单用本语言正文，
         * 否则菜单切到日英后右边那行提示仍是中文。 */
        var menuBodyLang = menuLang === 'zh' ? subLang : menuLang;
        var textHint = truncateText(lineTextOf(line, menuBodyLang), menuLang === 'zh' ? 11 : 14);
        var titleText = trText(pair[0], menuLang);
        items.push({
          label: titleText,
          hint: textHint,
          action: 'columbina-line',
          __columbinaLine: pair[1],
        });
      }
      if (items.length) groups.push({ label: group[0], children: items });
    }
    if (!groups.length) return null;
    return { label: '原声台词', children: groups };
  }

  /** 右键菜单里的省电模式：闲着 30 秒后暂停循环播放的待机动图。 */
  function buildPowerBranch() {
    return {
      label: '省电模式',
      hint: powerPref
        ? trText('开') + ' · ' + trText('闲着 30 秒后暂停待机动图')
        : trText('关') + ' · ' + trText('一直播'),
      children: [
        {
          label: powerPref ? '关闭省电' : '开启省电',
          hint: powerPref ? trText('动画照常播') : trText('定格待机动图，省 CPU / 电量'),
          action: 'columbina-power',
          __columbinaPowerToggle: true,
        },
      ],
    };
  }

  /** 右键菜单里的待机动作：精选 / 全部 / 自己勾。 */
  /** 「语音包与素材」：直接开设置面板的那一段（面板打开时会自动查一次）。 */
  function buildAssetsBranch() {
    return {
      label: '语音包与素材',
      hint: '自检 / 修复',
      children: [
        { label: '打开面板', hint: '检查素材、缺了一键修复', __columbinaOpenSettings: 'assets' },
      ],
    };
  }

  function buildIdleBranch() {
    var skin = currentSkin();
    var pool = skinPool(skin);
    var picks = idlePicksOf(skin);
    var modes = [
      ['curated', '精选（推荐）', '中性待机，不会随机哭/坐牢'],
      ['all', '当前形象全部动作', '共 ' + pool.length + ' 段，剧情动作也会出现'],
      ['custom', '自己选…', picks.length ? ('已选 ' + picks.length + ' 段') : '在下面逐个勾'],
    ];
    var children = modes.map(function (m) {
      var hintText = m[0] === 'all' ? fmtText('共 {n} 段，剧情动作也会出现', pool.length)
        : m[0] === 'custom' ? (picks.length ? fmtText('已选 {n} 段', picks.length) : trText('在下面逐个勾'))
        : trText(m[2]);
      return {
        label: m[1],
        hint: (idlePref.mode === m[0] ? trText('当前') + ' · ' : '') + hintText,
        action: 'columbina-idle',
        __columbinaIdleMode: m[0],
      };
    });
    if (idlePref.mode === 'custom' && pool.length) {
      children.push({
        label: '选择动作…',
        hint: '打开设置面板，可搜索勾选',
        __columbinaOpenSettings: 'idle',
      });
    }
    return { label: '待机动作', hint: idleModeText(), children: children };
  }

  /** 右键菜单里的夜间勿扰：开关 + 几个常用时段。 */
  function buildQuietBranch() {
    var presets = [
      [22 * 60, 7 * 60],
      [23 * 60, 8 * 60],
      [0, 9 * 60],
      [1 * 60, 10 * 60],
    ];
    return {
      label: '夜间勿扰',
      hint: quietPref.on ? trText('开') + ' · ' + quietText() : trText('关'),
      children: [
        {
          label: quietPref.on ? '关闭勿扰' : '开启勿扰',
          hint: quietPref.on ? trText('现在会说话') : trText('这段时间不主动开口'),
          action: 'columbina-quiet',
          __columbinaQuietToggle: true,
        },
      ].concat(presets.map(function (range) {
        var current = quietPref.start === range[0] && quietPref.end === range[1];
        return {
          label: hhmmText(range[0]) + '–' + hhmmText(range[1]),
          hint: current ? trText('当前') : '',
          action: 'columbina-quiet',
          __columbinaQuietStart: range[0],
          __columbinaQuietEnd: range[1],
        };
      })).concat([{
        // 任意时段：跳进设置面板的「夜间勿扰」那一段，用两个时间输入框自己填
        label: '自定义时段…',
        hint: '在设置面板里填时分',
        __columbinaOpenSettings: 'quiet',
      }]),
    };
  }

  /** 右键菜单里的音量：静音开关 + 五档音量。 */
  function buildVolumeBranch() {
    var choices = [0.2, 0.4, 0.6, 0.8, 1];
    return {
      label: '音量',
      hint: mutedPref ? trText('静音') : Math.round(volumePref * 100) + '%',
      children: [
        {
          label: mutedPref ? trText('静音：开') : trText('静音：关'),
          hint: trText('点一下切换'),
          action: 'columbina-volume',
          __columbinaMute: true,
        },
      ].concat(choices.map(function (value) {
        return {
          label: Math.round(value * 100) + '%',
          hint: (!mutedPref && Math.abs(value - volumePref) < 0.001) ? trText('当前') : '',
          action: 'columbina-volume',
          __columbinaVolume: value,
        };
      })).concat([{
        // 0–100% 任意值：跳进设置面板的「音量」那一段，用滑杆自己拖
        label: '自定义音量…',
        hint: '在设置面板里拖 0~100%',
        __columbinaOpenSettings: 'volume',
      }]),
    };
  }

  /** 右键菜单里的碎碎念快捷设置（长期设置仍在 设置 → 哥伦比娅 · 语音）。 */
  function buildWhisperBranch() {
    var intervals = [60, 75, 90, 105, 120, 150, 180];
    if (intervals.indexOf(clampInterval(intervalSec)) < 0) intervals.push(clampInterval(intervalSec));
    intervals.sort(function (a, b) { return a - b; });
    return {
      label: '原声碎碎念',
      hint: '开关 / 间隔 / 选台词',
      children: [
        {
          label: trText(enabled ? '原声碎碎念：开' : '原声碎碎念：关'),
          hint: trText('点一下切换'),
          action: 'columbina-whisper-toggle',
          __columbinaWhisperToggle: true,
        },
        {
          label: '间隔',
          hint: secondsText(clampInterval(intervalSec)),
          children: intervals.map(function (sec) {
            return {
              label: secondsText(sec),
              hint: sec === clampInterval(intervalSec) ? trText('当前') : '',
              action: 'columbina-whisper-interval',
              __columbinaInterval: sec,
            };
          }),
        },
        {
          label: '选择台词…',
          hint: '打开设置面板',
          __columbinaOpenSettings: 'whisper',
        },
      ],
    };
  }

  /**
   * 包住 PetShared.mountContextMenu：往树末追加「原声台词」分支，
   * 并在 onAction 里截住带 __columbinaLine 的叶子（菜单已经在 onAction 之前自己关掉了，
   * 见 shared-core.js:1049 `close(); onAction(node);`），其余叶子原样交给 sprite.onMenuAction。
   */
  function installMenu() {
    var S = window.PetShared;
    if (!S || typeof S.mountContextMenu !== 'function') return false;
    if (S.__columbinaMenuPatched) return true;
    var orig = S.mountContextMenu;
    S.mountContextMenu = function (opts) {
      try {
        if (opts && Array.isArray(opts.tree)) {
          var skinBranch = buildSkinBranch();
          var animBranch = buildAnimIntervalBranch();
          var branch = buildMenuBranch();
          var whisperBranch = buildWhisperBranch();
          opts.tree = opts.tree.map(function (n) { return polishNode(n, skinPrefix()); });
          // 顺序：对话 → 切换间隔 → 2D live 形象。
          // 原来形象挤在「显示位置 / 重载配置」后面，连着三个带箭头的项既容易误点、又显得拥挤。
          var extras = [];
          if (animBranch) extras.push(animBranch);
          if (skinBranch) extras.push(skinBranch);
          extras.push(buildLangBranch());
          extras.push(buildScaleBranch());
          extras.push(buildWeatherBranch());
          extras.push(buildVolumeBranch());
          extras.push(buildQuietBranch());
          extras.push(buildPowerBranch());
          extras.push(buildAssetsBranch());
          extras.push({ label: trText('设置面板'), hint: trText('检查、勾选、修复都在这里'), __columbinaOpenSettings: 'voice' });
          extras.push(buildIdleBranch());
          if (extras.length) {
            var chatAt = -1;
            for (var s = 0; s < opts.tree.length; s++) {
              if (opts.tree[s] && opts.tree[s].action === 'chat') { chatAt = s; break; }
            }
            if (chatAt >= 0) opts.tree.splice.apply(opts.tree, [chatAt + 1, 0].concat(extras));
            else opts.tree = opts.tree.concat(extras);
          }
          var balanceAt = opts.tree.findIndex(function (n) { return n && n.action === 'show-balance'; });
          opts.tree.splice(balanceAt + 1, 0, { label: '用量中心', __columbinaUsage: true });
          var tail = [];
          if (branch) tail.push(branch);
          if (whisperBranch) tail.push(whisperBranch);
          if (tail.length) opts.tree = opts.tree.concat(tail);
          // 菜单文案随「菜单语言」翻译（动作/分类/事件组、我们自己的分支都在这里过一遍）
          for (var t = 0; t < opts.tree.length; t++) translateTree(opts.tree[t]);
        }
        if (opts && typeof opts.onAction === 'function') {
          var inner = opts.onAction;
          opts.onAction = function (node) {
            if (node && node.__columbinaUsage) {
              if (panelEl) closeSettingsOverlay();
              openColumbinaUsage({ base: BASE, language: panelLangNow(), onOpen: setPanelBusy });
              return;
            }
            if (node && typeof node.__columbinaOpenSettings === 'string') {
              openSettingsPanel(node.__columbinaOpenSettings);
              return undefined;
            }
            if (node && node.__columbinaIdle) {
              idleTime();
              return undefined;
            }
            if (node && typeof node.__columbinaLine === 'number') {
              /* 菜单点播也算手动：失败过的文件照样重试，和公开入口共用同一条路（6.2sol 第七批复核第 4 条） */
              playManualLine(node.__columbinaLine);
              return undefined;
            }
            if (node && node.__columbinaPowerToggle) {
              powerPref = !powerPref;
              savePowerPrefs();
              syncPowerMode();
              showBubble(powerPref ? '省电模式：开' : '省电模式：关', 2200, true);
              return undefined;
            }
            if (node && typeof node.__columbinaIdleMode === 'string') {
              idlePref.mode = node.__columbinaIdleMode;
              saveIdlePrefs();
              applyIdlePool({ replay: true });
              showBubble('待机动作：' + idleModeText(), 2200, true);
              return undefined;
            }
            if (node && typeof node.__columbinaIdlePick === 'string') {
              var idleSkin = currentSkin();
              var pickName = node.__columbinaIdlePick;
              if (idleSkin) {
                if (!idlePref.picks) idlePref.picks = {};
                var pickedArr = (idlePref.picks[idleSkin.id] || []).slice();
                var pickAt = pickedArr.indexOf(pickName);
                if (pickAt >= 0) pickedArr.splice(pickAt, 1); else pickedArr.push(pickName);
                idlePref.picks[idleSkin.id] = pickedArr;
                idlePref.mode = 'custom';
                saveIdlePrefs();
                applyIdlePool();
                showBubble(pickedArr.length ? ('待机动作勾选 ' + pickedArr.length + ' 段') : '一段都没选，先用精选', 1500, true);
              }
              return undefined;
            }
            if (node && node.__columbinaQuietToggle) {
              quietPref.on = !quietPref.on;
              saveQuietPrefs();
              showBubble(quietPref.on ? '夜间勿扰：开 · ' + quietText() : '夜间勿扰：关', 2600, true);
              return undefined;
            }
            if (node && typeof node.__columbinaQuietStart === 'number' && typeof node.__columbinaQuietEnd === 'number') {
              quietPref.start = node.__columbinaQuietStart;
              quietPref.end = node.__columbinaQuietEnd;
              quietPref.on = true;
              saveQuietPrefs();
              showBubble('夜间勿扰：' + quietText(), 2600, true);
              return undefined;
            }
            if (node && node.__columbinaMute) {
              mutedPref = !mutedPref;
              saveVolumePrefs();
              applyVolume();
              showBubble(mutedPref ? '已静音' : '声音回来了', 2200, true);
              return undefined;
            }
            if (node && typeof node.__columbinaVolume === 'number') {
              volumePref = Math.min(1, Math.max(0, node.__columbinaVolume));
              mutedPref = false;
              saveVolumePrefs();
              applyVolume();
              showBubble('音量 ' + Math.round(volumePref * 100) + '%', 1800, true);
              return undefined;
            }
            if (node && node.__columbinaWhisperToggle) {
              enabled = !enabled;
              writeLocalPrefs();
              scheduleWhisper(intervalMs());
              return undefined;
            }
            if (node && typeof node.__columbinaSkin === 'string') {
              applySkin(node.__columbinaSkin);
              return undefined;
            }
            if (node && typeof node.__columbinaLangKind === 'string' && typeof node.__columbinaLang === 'string') {
              var kind = node.__columbinaLangKind;
              var lang = normLang(node.__columbinaLang, 'zh');
              if (kind === 'voice') voiceLang = lang;
              else if (kind === 'sub') subLang = lang;
              else menuLang = lang;
              writeLocalPrefs(kind);
              return undefined;
            }
            if (node && typeof node.__columbinaScale === 'number') {
              scalePref = clampScale(node.__columbinaScale);
              writeLocalPrefs();
              applyScale(scalePref);
              return undefined;
            }
            if (node && node.__columbinaWeather === 'relocate') {
              /* 这次重定位自己的展示号：定位和反查都可能慢到被下一次点击顶掉，
                 回来开口之前先确认号还在（否则旧城市的「你在上海」会盖掉新的）。 */
              var relocateShow = bumpWeatherDisplay();
              var rl = normLang(subLang, 'zh');
              showBubble(rl === 'ja' ? 'あなたがどこにいるのか、見てみるね…'
                : rl === 'en' ? 'Let me see where you are…'
                  : '让我看看你在哪…', 15000, true);
              locate(true).then(localizeCity).then(function (geo) {
                if (!weatherDisplayOwned(relocateShow)) return;
                showBubble(weatherLocText({ city: geo.cityZh || geo.city }), 3600, true);
                readWeather({ fresh: true, geo: false }).catch(function () { /* 后台预热失败就算了 */ });
              }).catch(function () {
                if (!weatherDisplayOwned(relocateShow)) return;
                showBubble(weatherFailText(), 3600, true);
              });
              return undefined;
            }
            if (node && node.__columbinaWeather === 'today') {
              speakWeather({ geo: !weatherGeo, manual: true });
              return undefined;
            }
            if (node && typeof node.__columbinaAnimInterval === 'number') {
              writeAnimInterval(node.__columbinaAnimInterval);
              return undefined;
            }
            if (node && typeof node.__columbinaInterval === 'number') {
              intervalSec = clampInterval(node.__columbinaInterval);
              writeLocalPrefs();
              scheduleWhisper(intervalMs());
              return undefined;
            }
            return inner.apply(this, arguments);
          };
        }
      } catch (e) {
        console.warn('[columbina-voice] 菜单注入失败', e);
      }
      return orig.call(S, opts);
    };
    S.__columbinaMenuPatched = true;
    return true;
  }

  // ---------- 原声碎碎念：按场合挑一段，字幕与语音同源 ----------
  function scenePool(scene) {
    var labels = SCENE_POOLS[scene] || SCENE_POOLS.musing;
    var out = [];
    var seen = new Set();
    for (var i = 0; i < labels.length; i++) {
      var list = byLabel.get(labels[i]) || [];
      for (var k = 0; k < list.length; k++) {
        var c = list[k];
        if (seen.has(c.id)) continue;
        seen.add(c.id);
        if (c.duration < POOL_MIN_MS / 1000 || c.duration > POOL_MAX_MS / 1000) continue;
        out.push(c);
      }
    }
    return out;
  }

  function recentSet() {
    var s = {};
    for (var i = 0; i < recent.length; i++) s[recent[i]] = 1;
    return s;
  }

  function pickFrom(pool, seen) {
    var fresh = pool.filter(function (c) { return !seen[c.id]; });
    var base = fresh.length ? fresh : pool;
    if (!base.length) return null;
    return base[Math.floor(Math.random() * base.length)];
  }

  /** 场景里挑一段：靠前的标签权重更高（3/2/1），标签内仍然随机，避开最近念过的 */
  function pickWhisper(scene) {
    var labels = SCENE_POOLS[scene] || SCENE_POOLS.musing;
    var bag = [];
    for (var i = 0; i < labels.length; i++) {
      var weight = i === 0 ? 3 : i === 1 ? 2 : 1;
      for (var k = 0; k < weight; k++) bag.push(labels[i]);
    }
    var seen = recentSet();
    for (var attempt = 0; attempt < 6 && bag.length; attempt++) {
      var idx = Math.floor(Math.random() * bag.length);
      var label = bag[idx];
      var list = (byLabel.get(label) || []).filter(function (c) {
        return c.duration >= POOL_MIN_MS / 1000 && c.duration <= POOL_MAX_MS / 1000;
      });
      // 碎片台词：3 字以下太像噪音（「钱」「问号」），放宽到 4 字起
      var nice = list.filter(function (c) { return c.text.length >= 4 && c.text.length <= 26; });
      var hit = pickFrom(nice.length ? nice : list, seen);
      if (hit && hit.text !== lastText) return hit;
      bag.splice(idx, 1); // 这个标签不合适，换下一个
    }
    return null;
  }

  function sceneByClock() {
    var d = new Date();
    var h = d.getHours();
    var r = Math.random();
    if (h >= 23 || h < 5) {
      if (r < 0.45) return 'goodnight';
      if (r < 0.8) return 'night';
      return 'musing';
    }
    if (h >= 5 && h < 9) {
      if (r < 0.35) return 'greet';
      if (r < 0.55) return 'musing';
      return 'memory';
    }
    if (r < 0.06) return 'night';
    if (r < 0.16) return 'ask';
    if (r < 0.26) return 'friend';
    if (r < 0.34) return 'memory';
    if (r < 0.42) return 'play';
    return 'musing';
  }

  var whisperTimer = null;
  var nextWhisperAt = 0;
  var scheduledVisible = false;
  var firstDisplay = true;
  var pageAway = false;

  function isScheduledVisible() {
    return !pageAway && !document.hidden && !nativeWindow?.hidden;
  }

  function cancelWhisperTimer() {
    if (whisperTimer) clearTimeout(whisperTimer.id);
    whisperTimer = null;
    nextWhisperAt = 0;
  }

  function syncScheduledVisibility() {
    var visible = isScheduledVisible();
    if (visible === scheduledVisible) return;
    scheduledVisible = visible;
    syncSettingsRetry();
    if (!visible) {
      cancelWhisperTimer();
      revokeAuto();
      return;
    }
    // 初次真正显示才开始首轮。恢复时重新等完整间隔，不追读隐藏期间的轮次。
    scheduleWhisper(firstDisplay ? 12000 + Math.random() * 10000 : undefined);
    firstDisplay = false;
  }

  function bindScheduledVisibility() {
    function onPage(event) {
      pageAway = event.type === 'pagehide';
      if (pageAway && event.persisted === false) return unbind();
      syncScheduledVisibility();
    }
    function unbind() {
      document.removeEventListener('visibilitychange', syncScheduledVisibility);
      nativeWindow?.removeEventListener('visibilitychange', syncScheduledVisibility);
      window.removeEventListener('pagehide', onPage);
      window.removeEventListener('pageshow', onPage);
      pageAway = true;
      settingsDone = true;
      detachSettingsScript();
      syncScheduledVisibility();
    }
    document.addEventListener('visibilitychange', syncScheduledVisibility);
    nativeWindow?.addEventListener('visibilitychange', syncScheduledVisibility);
    window.addEventListener('pagehide', onPage);
    window.addEventListener('pageshow', onPage);
    syncScheduledVisibility();
    return unbind;
  }

  var lastWhisperMs = 0;

  /** 一轮碎碎念之间的等待：设置里的间隔 + 一点抖动（60–180 秒）。 */
  function intervalMs() {
    return clampInterval(intervalSec) * 1000;
  }

  function scheduleWhisper(delay) {
    cancelWhisperTimer();
    if (!enabled || !isScheduledVisible()) return revokeAuto();
    var ms = typeof delay === 'number' ? delay : intervalMs() + Math.random() * 15000;
    nextWhisperAt = Date.now() + ms;
    var ticket = whisperTimer = {};
    ticket.id = setTimeout(function () { runWhisper(ticket); }, ms);
  }

  /** 桌宠正在播「工作状态」动画 = 主人正在干活，这时候先别说话 */
  function inWorkStatus() {
    var sprite = getSprite();
    if (!sprite) return false;
    // dsh-pet 在 onWorkTick 里写 sprite.workState（thinking / working / result / waiting / success / error），
    // 空闲时为 null —— 这个才是「主人正在干活」的真信号。
    if (typeof sprite.workState === 'string' && sprite.workState) return true;
    var pool = (sprite.animations && sprite.animations.events && sprite.animations.events.workStatus) || [];
    if (!pool.length) return false;
    return pool.indexOf(sprite.anim) >= 0;
  }

  function runWhisper(ticket) {
    if (ticket !== whisperTimer) return;
    cancelWhisperTimer();
    if (!enabled || !isScheduledVisible()) return;
    // 干活途中也让碎碎念照常冒出来：工作气泡常驻，但它只是被临时借走一会儿（见 holdWorkBubble），
    // 所以这里只挡「我们的整句台词 / 正在播音」和「别人正在显示的对话回复」。
    if (lineLocked() || speaking) return scheduleWhisper(6000 + Math.random() * 8000);
    if (bubbleVisible() && !inWorkStatus()) return scheduleWhisper(6000 + Math.random() * 8000);
    var scene = sceneByClock();
    lastWhisperMs = 0;
    revokeAuto();
    activeAuto = { revoked: false, cancelAudio: null, take: 0 };
    whisper(scene, false, activeAuto);
    // 念完之后再开始等：长台词不会刚读完就接下一轮
    scheduleWhisper(intervalMs() + lastWhisperMs + Math.round(Math.random() * 12000));
  }

  /** 说一句：完整原声按勾选范围抽取，只有不限定台词的中文模式会混入短片。 */
  function whisper(scene, force, auto) {
    if (!force && inQuietWindow()) return null;   // 夜间勿扰：不主动说话
    if (!force && inWorkStatus()) return null;
    if (!force && (lineLocked() || speaking)) return null;   // 整句/原声台词优先，碎碎念让路
    var key = scene || 'musing';
    var shouldSpeak = auto ? function () { return autoIsCurrent(auto); } : null;
    // 非中文配音：碎片池是中文的，不能搬过来——只念这个语言的官方原声台词
    if (normLang(voiceLang, 'zh') !== 'zh') {
      var poolAny = [];
      for (var ai = 0; ai < lineList.length; ai++) {
        if (lineAllowed(lineList[ai]) && lineFileOf(lineList[ai], voiceLang)) poolAny.push(lineList[ai]);
      }
      if (!poolAny.length) return null;
      var anyLine = poolAny[Math.floor(Math.random() * poolAny.length)];
      lastWhisperMs = Math.round(lineDurOf(anyLine, voiceLang) * 1000);
      markLine(anyLine);
      return playLine(anyLine, true, shouldSpeak, undefined, auto);
    }
    // 设置里勾了「只念选中的台词」时，碎片一律不念（否则勾选就没意义）
    var onlySelected = allowedLines !== null;
    // 官方原声整句优先：七成八念 wiki 上的正式台词，剩下两成二才用短视频里切出来的碎片
    // （早期是 55/45，用户反馈「碎碎念被片段污染、官方原声变少了」，这里提高整句占比）
    if (onlySelected || Math.random() < 0.78) {
      var line = pickWhisperLine(key);
      if (line) {
        lastWhisperMs = Math.round((lineDurOf(line, voiceLang) || 3) * 1000);
        markLine(line);
        return playLine(line, true, shouldSpeak, undefined, auto);
      }
    }
    if (onlySelected) return null;          // 只念选中的台词，碎片不掺
    var clip = pickWhisper(key);
    // 没有文字的碎片不念 —— 出声却没字幕，是最难解释给用户看的那种"莫名其妙"
    if (!clip || !String(clip.text || '').trim()) return null;
    var ms = Math.max(2800, Math.round(clip.duration * 1000) + 900);
    lastWhisperMs = ms;
    if (!autoIsCurrent(auto)) return null;
    var shown = showBubble(clip.text, ms);
    if (shown && auto) auto.take = ownBubbleTake;
    if (!shown && !getSprite()) {
      // 拿不到 sprite 时只出声（例如排障环境），至少别静默失败
      console.warn('[columbina-voice] 拿不到 PetSprite，只播声音不弹字幕');
    }
    markRecent(clip);
    enqueue(function () {
      if (!autoIsCurrent(auto)) return;
      stopAudio();
      return playClip(clip, function () {
        if (!autoIsCurrent(auto)) return false;
        recordPlayback('playing', 'whisper', clip.id);
      }, null, auto);
    });
    return clip;
  }

  // ---------- 对话回复 → 说话 ----------
  var nativeWindow = typeof petWindowVisibility === 'undefined' ? null : petWindowVisibility;
  var replyTimer = null;
  var latestReply = null;
  var replySeq = 0;
  var playbackEvents = [];
  var playbackStart = Date.now();

  // 只保留本窗口最近的事件，不保存对话、字幕、账号或请求地址。
  function recordPlayback(event, source, id, reply) {
    var sprite = getSprite();
    playbackEvents.push({
      ms: Date.now() - playbackStart, event: event, source: source, id: id ?? null,
      reply: reply ? reply.seq : null, windowHidden: !!nativeWindow?.hidden,
      pageHidden: !!document.hidden, bubbleOn: !!sprite?.whisperOn,
    });
    if (playbackEvents.length > 48) playbackEvents.shift();
    if (panelEl) refreshPlaybackLog();
  }

  function discardReply(reply, why) {
    if (!reply.done) {
      reply.done = true;
      recordPlayback(why, 'reply', null, reply);
    }
    return false;
  }

  // 排队、缓冲、两段间都可能撤下或换成同文的新气泡，认创建时的 view。
  function replyCurrent(reply) {
    if (reply.done) return false;
    if (nativeWindow?.hidden || document.hidden) return discardReply(reply, 'hidden');
    var sprite = getSprite();
    if (reply !== latestReply || !sprite?.whisperOn || sprite.whisperView !== reply.view) {
      return discardReply(reply, 'replaced');
    }
    if (inWorkStatus()) return discardReply(reply, 'work');
    var el = sprite.bubble;
    if (!el || !el.classList.contains('is-on') || el.textContent.trim() !== reply.view[0]?.text?.trim() ||
        !el.checkVisibility({ visibilityProperty: true, opacityProperty: true })) return discardReply(reply, 'invisible');
    var rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0 || rect.right <= 0 || rect.bottom <= 0 ||
        rect.left >= innerWidth || rect.top >= innerHeight) return discardReply(reply, 'outside');
    return true;
  }

  function checkBubble(reply) {
    if (!replyCurrent(reply)) return;
    // 不抢正在播放的声音。队列结束时只重查最后一个还在屏幕上的回复。
    if (speaking) {
      recordPlayback('wait-audio', 'reply', null, reply);
      queue.then(function () { checkBubble(reply); });
      return;
    }
    var remaining = Math.max(lastAt + COOLDOWN_MS, lineLockUntil) - Date.now();
    if (remaining > 0) {
      recordPlayback('wait-cooldown', 'reply', null, reply);
      replyTimer = setTimeout(function () { checkBubble(reply); }, remaining);
      return;
    }
    var text = reply.view[0].text.trim();
    var clips = selectClips(text);
    if (!clips.length) return discardReply(reply, 'no-match');
    lastText = text;
    lastAt = Date.now();
    playClips(clips, reply);
    scheduleWhisper();
  }

  function onBubbleChange() {
    var view = getSprite()?.whisperView;
    if (!view || view === latestReply?.view) return;
    clearTimeout(replyTimer);
    if (latestReply) discardReply(latestReply, 'replaced');
    // 只展示的 AI 碎碎念也会顶掉上一条聊天，先撤掉旧排队，再跳过这条。
    if (showingOwnBubble || view === ownBubbleView || view[0]?.source === 'ai-whisper') {
      latestReply = null;
      return;
    }
    var reply = latestReply = { view: view, seq: ++replySeq };
    if (nativeWindow?.hidden || document.hidden) return discardReply(reply, 'hidden');
    replyTimer = setTimeout(function () { checkBubble(reply); }, STABLE_MS);
  }

  function onReplyVisibility() {
    if (!nativeWindow?.hidden && !document.hidden) return;
    clearTimeout(replyTimer);
    // 即使很快恢复，也不能补播隐藏前排队的切片或隐藏期间收到的回复。
    if (latestReply) discardReply(latestReply, 'hidden');
  }

  function watchReplies() {
    document.addEventListener('pet:whisper', onBubbleChange);
    document.addEventListener('visibilitychange', onReplyVisibility);
    nativeWindow?.addEventListener('visibilitychange', onReplyVisibility);
    onBubbleChange();
  }

  // ---------- 对外接口 ----------
  window.__columbinaVoice = {
    get enabled() { return enabled; },
    get skin() { return skinId; },
    get skins() { return skins.map(function (s) { return s.id + ':' + s.name; }); },
    setSkin: function (id) { return applySkin(id); },
    idleTime: function () { return idleTime(); },
    openSettings: function (section) { return openSettingsPanel(section); },
    get lang() { return { voice: voiceLang, sub: subLang, menu: menuLang, panel: panelLang }; },
    setLang: function (kind, lang) {
      var L = normLang(lang, 'zh');
      if (kind === 'voice') voiceLang = L;
      else if (kind === 'sub') subLang = L;
      else if (kind === 'menu') menuLang = L;
      else if (kind === 'panel') panelLang = normPanelLang(lang || '', '');
      else return window.__columbinaVoice.lang;
      writeLocalPrefs(kind);
      return window.__columbinaVoice.lang;
    },
    get scale() { return scalePref; },
    setScale: function (k) {
      scalePref = clampScale(k);
      writeLocalPrefs();
      applyScale(scalePref);
      return scalePref;
    },
    scaleChoices: SCALE_CHOICES.slice(),
    langs: LANGS.slice(),
    stickers: stickerList.length,
    stickerPool: function () { return stickersForSkin(stickerList, currentSkin()).length; },
    animInterval: function (ms) {
      if (typeof ms === 'number') return writeAnimInterval(ms);
      return animIntervalMs;
    },
    animIntervalChoices: ANIM_INTERVAL_CHOICES.slice(),
    get speaking() { return speaking; },
    playbackLog: function () { return playbackEvents.map(function (entry) { return { ...entry }; }); },
    get clips() { return bank.clips.length; },
    get lines() { return lineList.length; },
    get last() { return lastText; },
    get current() {
      return current
        ? { t: current.currentTime, dur: current.duration, paused: current.paused, src: current.currentSrc || current.src }
        : null;
    },
    get nextInMs() { return Math.max(0, nextWhisperAt - Date.now()); },
    setEnabled: function (on) {
      enabled = !!on;
      if (!enabled) stopAudio();
      scheduleWhisper();
      return enabled;
    },
    speak: function (text) {
      var clips = selectClips(text);
      playClips(clips);
      return clips.map(function (c) { return c.id; });
    },
    whisper: function (scene, force) {
      var item = whisper(scene, force);
      if (!item) return null;
      return item.ids ? 'line:' + item.index : item.id;
    },
    weather: function (force) {
      return speakWeather({ geo: force === 'geo', manual: true });
    },
    weatherInfo: function (force) {
      if (force === 'geo') bumpWeatherDisplay();
      return readWeather({ fresh: !!force, geo: force === 'geo' });
    },
    holdWork: function (ms) { var sp = getSprite(); if (!sp) return false; holdWorkBubble(sp, ms); return true; },
    playLine: function (idx) {
      var line = playManualLine(idx);
      return line ? subtitleOf(line) : null;
    },
    menu: function () {
      return (bank.menu || []).map(function (group) {
        return group[0] + '：' + group[1].map(function (pair) {
          var line = lineList[pair[1]];
          return pair[0] + '=' + (line ? subtitleOf(line) : '（缺）');
        }).join('／');
      });
    },
    plan: function (text) {
      return selectClips(text).map(function (c) { return c.id; });
    },
    pool: function (scene) {
      return scenePool(scene).map(function (c) { return c.id + '|' + c.text; });
    },
    stop: function () {
      stopAudio();
    },
    state: function () {
      return {
        enabled: enabled,
        speaking: speaking,
        clips: bank.clips.length,
        lines: lineList.length,
        menu: !!(window.PetShared && window.PetShared.__columbinaMenuPatched),
        last: lastText,
        recent: recent.slice(-10),
        skin: skinId,
        skinName: (currentSkin() && currentSkin().name) || '',
        lang: { voice: voiceLang, sub: subLang, menu: menuLang, panel: panelLang },
        scale: scalePref,
        scene: sceneByClock(),
        nextInMs: Math.max(0, nextWhisperAt - Date.now()),
        settings: {
          enabled: enabled,
          intervalSec: clampInterval(intervalSec),
          lines: allowedLines === null ? null : Object.keys(allowedLines).length,
          settingsAt: settingsAt,
          localAt: localAt,
        },
        sprite: !!getSprite(),
        bubble: bubbleVisible(),
      };
    },
  };

  // ---------- 启动 ----------
  watchReplies();

  // 菜单补丁：PetShared 已就绪（shared-core.js 比本脚本先加载）；万一没挂上再补几次
  if (!installMenu()) {
    var menuTries = 0;
    var menuTimer = setInterval(function () {
      if (installMenu() || ++menuTries > 20) clearInterval(menuTimer);
    }, 500);
  }

  // 恢复上次选的形象 / 语言 / 模型大小（桌宠 sprite 可能比本脚本晚初始化，失败就重试几轮）
  readSkinPref();
  applySettings(readLocalPrefs(), true);
  readVolumePrefs();
  readQuietPrefs();
  readPowerPrefs();
  readIdlePrefs();
  (nativeWindow || document).addEventListener('visibilitychange', syncIdleVisibility);
  syncPowerMode();
  (function restoreSkin(tries) {
    var ready = applySkin(skinId, { persist: false });
    if (ready) {
      try { applyScale(scalePref); } catch (e) { /* 缩放失败不影响其余功能 */ }
      return;
    }
    if (tries >= 20) return;
    setTimeout(function () { restoreSkin(tries + 1); }, 500);
  })(0);

  // 先按本地开关安排首句，再检查随包默认值。
  bindScheduledVisibility();
  loadSettings();
  console.info(
    '[columbina-voice] 就绪：' + bank.clips.length + ' 段切片，' + lineList.length + ' 句台词，' +
    (bank.menu || []).length + ' 类原声台词，' + Object.keys(SCENE_POOLS).length + ' 个场合'
  );
})();
