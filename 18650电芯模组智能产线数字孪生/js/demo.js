/* ============================================================
 * demo.js — 270s 自动演示时间轴（Task 6）
 * 墙钟计时 + requestAnimationFrame 驱动；倍速不改变演示时长。
 * 依赖 Scene/Sim 的 API 缺失时逐项兜底跳过，不中断时间轴。
 * ============================================================ */
window.TW = window.TW || {};

TW.Demo = (function () {
  'use strict';

  var Config = TW.Config || {};
  var DEMO = Config.DEMO || {};
  var SEGMENTS = DEMO.SEGMENTS || [];
  var TOTAL = DEMO.DURATION || (SEGMENTS.length ? SEGMENTS[SEGMENTS.length - 1].t1 : 270);

  var running = false;
  var rafId = null;
  var startAt = 0;
  var segIdx = -1;
  var savedSim = null;

  /* ---------------- 工具 ---------------- */
  function byId(id) { return document.getElementById(id); }

  function nowMs() {
    return (window.performance && performance.now) ? performance.now() : Date.now();
  }

  function setText(id, text) {
    var el = byId(id);
    if (el) el.textContent = text;
  }

  function setWidth(id, pct) {
    var el = byId(id);
    if (!el) return;
    var p = Number(pct);
    if (!isFinite(p)) p = 0;
    p = Math.max(0, Math.min(100, p));
    el.style.width = (Math.round(p * 1000) / 1000) + '%';
  }

  function pad2(n) { return n < 10 ? '0' + n : '' + n; }

  function formatTime(sec) {
    sec = Math.max(0, Math.ceil(sec));
    var m = Math.floor(sec / 60);
    var s = sec % 60;
    return m + ':' + pad2(s);
  }

  /* Scene / Sim 调用统一兜底 */
  function callScene(name, args) {
    if (!TW.Scene || typeof TW.Scene[name] !== 'function') return;
    try { TW.Scene[name].apply(TW.Scene, args || []); } catch (e) { console.warn('[Demo] Scene.' + name, e); }
  }

  function callSim(name, args) {
    if (!TW.Sim || typeof TW.Sim[name] !== 'function') return;
    try { TW.Sim[name].apply(TW.Sim, args || []); } catch (e) { console.warn('[Demo] Sim.' + name, e); }
  }

  /* ---------------- 字幕 ---------------- */
  var CAPTION_BASE = 'translateX(-50%)';
  var CAPTION_IN_MS = 220;      // 进入：淡入 + 上移 8px
  var CAPTION_OUT_MS = 120;     // 段间切换：先淡出
  var captionTimer = null;
  var captionSeq = 0;

  function captionEl() { return byId('demo-caption'); }

  function clearCaptionTimer() {
    if (captionTimer) {
      clearTimeout(captionTimer);
      captionTimer = null;
    }
  }

  function showCaption() {
    var el = captionEl();
    if (el) el.classList.remove('hidden');
  }

  function hideCaption() {
    var el = captionEl();
    if (!el) return;
    el.classList.add('hidden');
    el.style.opacity = '';
    el.style.transform = CAPTION_BASE;
  }

  /* 英文小标：优先分段自带 kicker，其次按视角映射 */
  var KICKER_BY_VIEW = {
    overview: 'LIVE OVERVIEW',
    sort: 'CELL SORTING',
    tray: 'TRAY ASSEMBLY',
    weldPos: 'SPOT WELDING',
    flip: 'FLIP & RETURN',
    agv: 'AGV BUFFER'
  };

  function setCaptionText(seg, idx, total) {
    setText('demo-step', pad2(idx + 1) + ' / ' + pad2(total));
    setText('demo-kicker', seg.kicker || KICKER_BY_VIEW[seg.view] || 'LIVE INTERACTION');
    setText('demo-title', seg.title || '');
    setText('demo-text', seg.caption || '');
  }

  /* 220ms 淡入 + 向上 8px（直接操作 style） */
  function fadeInCaption(el, dur) {
    if (!el) return;
    el.classList.remove('hidden');
    el.style.transition = 'none';
    el.style.opacity = '0';
    el.style.transform = CAPTION_BASE + ' translateY(8px)';
    void el.offsetWidth;
    el.style.transition = 'opacity ' + dur + 'ms ease-out, transform ' + dur + 'ms ease-out';
    el.style.opacity = '1';
    el.style.transform = CAPTION_BASE;
  }

  function applySegment(idx, total, animate, fromPrev) {
    var seg = SEGMENTS[idx];
    if (!seg) return;

    if (seg.view) callScene('setView', [seg.view, true]);
    if (seg.station) callScene('focusStation', [seg.station]);
    if (seg.action) callSim('playAction', [seg.action]);

    var el = captionEl();
    if (!el || !animate) {
      setCaptionText(seg, idx, total);
      if (el) {
        el.style.transition = 'none';
        el.style.opacity = '1';
        el.style.transform = CAPTION_BASE;
      }
      return;
    }

    clearCaptionTimer();
    var seq = ++captionSeq;

    if (fromPrev) {
      el.style.transition = 'opacity ' + CAPTION_OUT_MS + 'ms ease-out';
      el.style.opacity = '0';
      captionTimer = setTimeout(function () {
        captionTimer = null;
        if (seq !== captionSeq) return;
        setCaptionText(seg, idx, total);
        fadeInCaption(el, CAPTION_IN_MS);
      }, CAPTION_OUT_MS);
    } else {
      setCaptionText(seg, idx, total);
      fadeInCaption(el, CAPTION_IN_MS);
    }
  }

  /* 剩余时间 m:ss；最后 10s 变橙 */
  function setTimerText(remain) {
    setText('demo-timer', formatTime(remain));
    var el = byId('demo-timer');
    if (el) el.style.color = remain <= 10 ? '#ffb066' : '';
  }

  /* ---------------- 仿真状态保存 / 恢复 ---------------- */
  function captureSim() {
    var speed = 1;
    var wasRunning = false;
    var state = null;

    if (TW.Sim && typeof TW.Sim.getState === 'function') {
      try { state = TW.Sim.getState(); } catch (e) { state = null; }
    }
    if (state && typeof state === 'object') {
      if (typeof state.speed === 'number') speed = state.speed;
      if (typeof state.running === 'boolean') wasRunning = state.running;
      else if (typeof state.started === 'boolean') wasRunning = state.started;
    }
    if (state && typeof state.speed !== 'number') {
      var chip = document.querySelector('#speed-bar button.active');
      if (chip && chip.dataset && chip.dataset.speed) {
        speed = Number(chip.dataset.speed) || 1;
      }
    }
    // 兜底：播放按钮处于播放态则视为运行中
    var playBtn = byId('btn-play');
    if (playBtn && playBtn.classList.contains('playing')) wasRunning = true;

    return { speed: speed, running: wasRunning };
  }

  function restoreSim(sv) {
    if (!sv) return;
    callSim('setSpeed', [sv.speed]);
    if (sv.running) callSim('start');
    else callSim('pause');
  }

  /* ---------------- 时间轴 ---------------- */
  function segmentIndex(t) {
    for (var i = SEGMENTS.length - 1; i >= 0; i--) {
      if (t >= SEGMENTS[i].t0) return i;
    }
    return 0;
  }

  function tick(ts) {
    if (!running) return;

    var t = typeof ts === 'number' ? ts : nowMs();
    var elapsed = (t - startAt) / 1000;

    if (elapsed >= TOTAL) { finish(); return; }

    var idx = segmentIndex(elapsed);
    if (idx !== segIdx) {
      var fromPrev = segIdx >= 0;
      segIdx = idx;
      applySegment(idx, SEGMENTS.length, true, fromPrev);
    }

    setTimerText(TOTAL - elapsed);
    // 直接按累计 elapsed / DURATION 连续推进，避免分段跳变
    setWidth('demo-progress', elapsed / TOTAL * 100);
    rafId = requestAnimationFrame(tick);
  }

  function finish() {
    running = false;
    if (rafId != null) {
      try { cancelAnimationFrame(rafId); } catch (e) { /* ignore */ }
      rafId = null;
    }

    setText('demo-timer', '0:00');
    var timerEl = byId('demo-timer');
    if (timerEl) timerEl.style.color = '#ffb066';
    setWidth('demo-progress', 100);

    if (savedSim) {
      restoreSim(savedSim);
      savedSim = null;
    }

    /* 结束：字幕 200ms 淡出后再隐藏 */
    captionSeq++;
    clearCaptionTimer();
    var el = captionEl();
    if (el) {
      el.style.transition = 'opacity 200ms ease-out';
      el.style.opacity = '0';
      captionTimer = setTimeout(function () {
        captionTimer = null;
        hideCaption();
        segIdx = -1;
      }, 200);
    } else {
      segIdx = -1;
    }

    if (TW.Bus && typeof TW.Bus.emit === 'function') TW.Bus.emit('ui:toast', '演示结束');
  }

  /* ---------------- 对外接口 ---------------- */
  function start() {
    if (running) return;
    if (!SEGMENTS.length) return;

    savedSim = captureSim();
    callSim('setSpeed', [2]);
    callSim('start');

    running = true;
    startAt = nowMs();
    rafId = null;
    segIdx = 0;

    captionSeq++;
    clearCaptionTimer();

    setText('demo-timer', formatTime(TOTAL));
    var timerEl = byId('demo-timer');
    if (timerEl) timerEl.style.color = '';
    setWidth('demo-progress', 0);

    showCaption();
    applySegment(0, SEGMENTS.length, true, false);   // 首段直接淡入
    rafId = requestAnimationFrame(tick);
  }

  function stop() {
    running = false;
    if (rafId != null) {
      try { cancelAnimationFrame(rafId); } catch (e) { /* ignore */ }
      rafId = null;
    }
    captionSeq++;
    clearCaptionTimer();
    hideCaption();
    if (savedSim) {
      restoreSim(savedSim);
      savedSim = null;
    }
    segIdx = -1;
  }

  function isRunning() { return running; }

  function getElapsed() {
    if (!running) return 0;
    var e = (nowMs() - startAt) / 1000;
    if (e < 0) return 0;
    return e > TOTAL ? TOTAL : e;
  }

  /* ---------------- DOM 绑定 ---------------- */
  function bind() {
    var btnDemo = byId('btn-demo');
    if (btnDemo && !btnDemo.dataset.demoBound) {
      btnDemo.dataset.demoBound = '1';
      btnDemo.addEventListener('click', start);
    }
    var btnExit = byId('btn-demo-exit');
    if (btnExit && !btnExit.dataset.demoBound) {
      btnExit.dataset.demoBound = '1';
      btnExit.addEventListener('click', stop);
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', bind);
  } else {
    bind();
  }

  return {
    start: start,
    stop: stop,
    isRunning: isRunning,
    getElapsed: getElapsed
  };
})();
