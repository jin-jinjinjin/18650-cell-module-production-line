/* ============================================================
 * main.js — 启动装配与 UI 接线（Task 7）
 * 顺序：Scene.init → Line.build → 图层 DOM → Interaction.init
 *       → Sim.init → Dashboard.init → 绑定播放条/视角 → Scene.start
 * 唯一主循环在 Scene.start 内；本文件只提供 onFrame 回调。
 * ============================================================ */
window.TW = window.TW || {};

/* ---------------- 轻量 UI 服务（契约 TW.UI） ---------------- */
TW.UI = (function () {
  let toastTimer = null;
  let clean = false;

  function toast(msg) {
    const el = document.getElementById('toast');
    if (!el) return;
    el.textContent = String(msg);
    el.classList.add('show');
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { el.classList.remove('show'); }, 2200);
  }

  function cleanMode(on) {
    clean = (on === undefined) ? !clean : !!on;
    document.body.classList.toggle('clean', clean);
    if (clean) toast('纯净模式已开启，按 Esc 退出');
    return clean;
  }

  function infoCard(data) {
    if (window.TW.Interaction && typeof TW.Interaction.showInfo === 'function') {
      TW.Interaction.showInfo(data);
    }
  }

  return {
    toast: toast,
    cleanMode: cleanMode,
    isClean: function () { return clean; },
    infoCard: infoCard
  };
})();

TW.Main = (function () {
  const $ = function (id) { return document.getElementById(id); };

  let started = false;
  let registry = null;
  let uiAcc = 0;
  let lastPlayState = null;
  let lastSpeed = null;
  let lastViewKey = 'overview';
  let lowFps = 0;
  let autoDowngraded = false;

  /* ---------------- 加载/错误提示 ---------------- */

  function hideLoading() {
    const el = $('loading');
    if (!el) return;
    el.classList.add('fade');
    setTimeout(function () { el.style.display = 'none'; }, 600);
  }

  function showError(msg) {
    const el = $('loading');
    if (el) {
      el.style.display = 'grid';
      el.classList.remove('fade');
    }
    const m = $('loading-msg');
    if (m) {
      m.className = 'loading-sub error';
      m.textContent = '初始化失败：' + msg;
    }
    console.error('[Main]', msg);
  }

  /* ---------------- 图层开关 DOM（由 Interaction 统一监听） ---------------- */

  function buildLayerPanel() {
    const host = $('layer-list');
    if (!host || host.dataset.built) return;
    host.dataset.built = '1';
    host.innerHTML = '';
    (TW.Config.LAYERS || []).forEach(function (layer) {
      const label = document.createElement('label');
      label.className = 'check-item';

      const input = document.createElement('input');
      input.type = 'checkbox';
      input.checked = layer.on !== false;
      input.dataset.layer = layer.key;

      const box = document.createElement('i');
      box.className = 'check-box';

      const span = document.createElement('span');
      span.textContent = layer.name;

      label.appendChild(input);
      label.appendChild(box);
      label.appendChild(span);
      host.appendChild(label);
    });
  }

  /* ---------------- 6 视角 ---------------- */

  function bindViews() {
    const bar = $('view-buttons');
    if (!bar) return;
    bar.addEventListener('click', function (ev) {
      const btn = ev.target && ev.target.closest ? ev.target.closest('button[data-view]') : null;
      if (!btn) return;
      const key = btn.dataset.view;
      if (!TW.Config.VIEWS[key]) return;
      lastViewKey = key;
      markActive(bar, 'view', key);
      if (window.TW.Scene && TW.Scene.setView) {
        try { TW.Scene.setView(key, true); } catch (e) { console.warn(e); }
      }
    });
  }

  function markActive(host, attr, value) {
    if (!host) return;
    const btns = host.querySelectorAll('button[data-' + attr + ']');
    Array.prototype.forEach.call(btns, function (b) {
      b.classList.toggle('active', b.dataset[attr] === String(value));
    });
  }

  /* ---------------- 播放条 ---------------- */

  function bindPlaybar() {
    const btnPlay = $('btn-play');
    if (btnPlay) {
      btnPlay.addEventListener('click', function () {
        if (!window.TW.Sim) return;
        const running = TW.Sim.toggle();
        syncPlayButton(running);
        if (running) TW.UI.toast('生产仿真已启动');
        else TW.UI.toast('生产仿真已暂停');
      });
    }

    const speedBar = $('speed-bar');
    if (speedBar) {
      speedBar.addEventListener('click', function (ev) {
        const btn = ev.target && ev.target.closest ? ev.target.closest('button[data-speed]') : null;
        if (!btn || !window.TW.Sim) return;
        const x = Number(btn.dataset.speed);
        TW.Sim.setSpeed(x);
        markActive(speedBar, 'speed', x);
      });
    }

    const prev = $('btn-step-prev');
    if (prev) prev.addEventListener('click', function () {
      if (window.TW.Sim) TW.Sim.step('prev');
      syncPlayButton(false);
    });

    const next = $('btn-step-next');
    if (next) next.addEventListener('click', function () {
      if (window.TW.Sim) TW.Sim.step('next');
      syncPlayButton(false);
    });

    const clean = $('btn-clean');
    if (clean) clean.addEventListener('click', function () { TW.UI.cleanMode(); });

    const shot = $('btn-shot');
    if (shot) shot.addEventListener('click', function () {
      if (!window.TW.Scene || !TW.Scene.screenshot) return;
      try {
        TW.Scene.screenshot();
        TW.UI.toast('已保存 2 倍分辨率截图');
      } catch (e) {
        TW.UI.toast('截图失败：' + e.message);
      }
    });

    window.addEventListener('keydown', function (ev) {
      if (ev.key === 'Escape' && TW.UI.isClean()) TW.UI.cleanMode(false);
    });
  }

  function syncPlayButton(running) {
    const btn = $('btn-play');
    if (!btn) return;
    btn.classList.toggle('playing', !!running);
    const icon = $('play-icon');
    const text = $('play-text');
    if (icon) icon.textContent = running ? '❚❚' : '▶';
    if (text) text.textContent = running ? '暂停' : '启动';
  }

  /* ---------------- 画质档位 ---------------- */

  function bindPan() {
    const btn = $('btn-pan');
    if (!btn || btn.dataset.bound) return;
    btn.dataset.bound = '1';
    btn.addEventListener('click', function () {
      if (!window.TW.Scene || !TW.Scene.setPanMode) return;
      const on = TW.Scene.setPanMode(!TW.Scene.isPanMode());
      TW.UI.toast(on ? '平移模式：按住左键拖动画面' : '已恢复：左键旋转 / 右键平移');
    });
  }

  function markQuality(key) {
    const bar = $('quality-bar');
    if (!bar) return;
    const list = bar.querySelectorAll('.q-chip');
    Array.prototype.forEach.call(list, function (b) {
      b.classList.toggle('active', b.dataset.quality === key);
    });
  }

  function bindQuality() {
    const bar = $('quality-bar');
    if (!bar || bar.dataset.bound) return;
    bar.dataset.bound = '1';
    const key = (TW.Scene && TW.Scene.getQuality) ? TW.Scene.getQuality() : 'balanced';
    markQuality(key);

    bar.addEventListener('click', function (ev) {
      const btn = ev.target && ev.target.closest ? ev.target.closest('.q-chip') : null;
      if (!btn) return;
      const q = btn.dataset.quality;
      if (TW.Scene && TW.Scene.setQuality) {
        try { TW.Scene.setQuality(q); } catch (e) { console.warn(e); }
      }
      markQuality(q);
    });
  }

  /* ---------------- dat.GUI 参数面板 ---------------- */

  function setupGui() {
    if (!window.dat || !dat.GUI) return;
    try {
      /* autoPlace:false → 停靠在左侧工具栈内，避免浮在 3D 画面上 */
      const gui = new dat.GUI({ width: 210, autoPlace: false });
      const host = $('left-stack');
      if (host) {
        gui.domElement.style.position = 'relative';
        gui.domElement.style.width = '100%';
        gui.domElement.style.height = 'auto';
        gui.domElement.style.marginBottom = '10px';
        host.appendChild(gui.domElement);
      } else {
        gui.domElement.style.position = 'fixed';
        gui.domElement.style.left = '276px';
        gui.domElement.style.top = '196px';
        gui.domElement.style.zIndex = '30';
        document.body.appendChild(gui.domElement);
      }

      const params = { autoRotate: false, markers: true, constraint: true, fps: true };

      gui.add(params, 'autoRotate').name('相机自动旋转').onChange(function (v) {
        const c = (TW.Scene && TW.Scene.controls) || null;
        if (c) { c.autoRotate = v; c.autoRotateSpeed = 0.55; }
      });

      gui.add(params, 'markers').name('功能分区标线').onChange(function (v) {
        if (window.TW.Interaction) TW.Interaction.setLayer('markers', v);
      });

      gui.add(params, 'constraint').name('200㎡ / 5m 包络').onChange(function (v) {
        const reg = TW.Line && TW.Line.registry;
        if (reg && reg.constraint) reg.constraint.visible = v;
      });

      gui.add(params, 'fps').name('显示帧率').onChange(function (v) {
        const el = $('frame-rate');
        if (el) el.style.display = v ? '' : 'none';
      });

      gui.add({
        reset: function () { TW.Scene.setView('overview', true); }
      }, 'reset').name('重置到整线鸟瞰');

      gui.open();
    } catch (e) {
      console.warn('[Main] dat.GUI 初始化失败', e);
    }
  }

  /* ---------------- 状态同步（播放按钮/倍速） ---------------- */

  function syncSimUI(state) {
    if (!state) return;
    if (lastPlayState !== state.running) {
      lastPlayState = state.running;
      syncPlayButton(state.running);
    }
    if (lastSpeed !== state.speed) {
      lastSpeed = state.speed;
      markActive($('speed-bar'), 'speed', state.speed);
    }
  }

  /* ---------------- 启动 ---------------- */

  function start() {
    if (started) return;
    started = true;

    buildLayerPanel();

    let ctx = null;
    try {
      ctx = TW.Scene.init($('viewport'));
    } catch (e) {
      showError('三维场景初始化异常：' + e.message);
      return;
    }
    if (!ctx || !ctx.renderer) {
      showError('WebGL 渲染器不可用，请使用 Chrome/Edge 并确认显卡加速已开启');
      return;
    }

    /* 特效层（火花 / 扫描光幕 / 信号灯 / 接触阴影 / 流向箭头） */
    try {
      TW.FX.init(ctx.scene, ctx.renderer);
    } catch (e) {
      console.warn('[Main] FX.init', e);
    }

    try {
      registry = TW.Line.build(ctx.scene);
    } catch (e) {
      showError('产线装配失败：' + e.message);
      return;
    }
    if (!registry || !registry.stations || registry.stations.length !== TW.Config.STATIONS.length) {
      showError('产线工位装配不完整（期望 13 个）');
      return;
    }

    /* 只让"大件"投影，控制阴影开销 */
    try {
      TW.Scene.optimizeShadows(registry.root);
    } catch (e) {
      console.warn('[Main] optimizeShadows', e);
    }

    /* 空气感（光锥 / 浮尘）与设备活态 */
    try {
      if (window.TW.Atmosphere) TW.Atmosphere.init(ctx.scene, registry);
    } catch (e) {
      console.warn('[Main] Atmosphere.init', e);
    }

    /* 布局雷达 */
    try {
      if (window.TW.Minimap) TW.Minimap.init();
    } catch (e) {
      console.warn('[Main] Minimap.init', e);
    }

    /* 交互（图层/拆解/拾取/夹具库） */
    try {
      TW.Interaction.init(registry);
    } catch (e) {
      console.warn('[Main] Interaction.init', e);
    }

    /* 仿真 */
    try {
      TW.Sim.init(registry);
    } catch (e) {
      console.warn('[Main] Sim.init', e);
    }

    /* 看板（幂等；订阅 sim:state） */
    try {
      TW.Dashboard.init({
        onStationClick: function (id) {
          if (window.TW.Scene && TW.Scene.focusStation) {
            try { TW.Scene.focusStation(id); } catch (e) { /* ignore */ }
          }
        }
      });
      TW.Dashboard.update(TW.Sim.getState());
    } catch (e) {
      console.warn('[Main] Dashboard.init', e);
    }

    bindViews();
    bindPlaybar();
    setupGui();
    bindQuality();
    bindPan();
    markActive($('speed-bar'), 'speed', 1);

    try {
      if (window.TW.LayoutEval) TW.LayoutEval.init();
    } catch (e) {
      console.warn('[Main] LayoutEval.init', e);
    }

    /* 状态灯 */
    const dot = $('live-dot');
    if (dot) dot.style.background = '#4cc38a';

    TW.Bus.on('fps', function (fps) {
      const el = $('frame-rate');
      if (el) el.textContent = 'FPS ' + fps;

      /* 自适应降级：连续低于 40fps 时自动降一档，只降不升，避免抖动 */
      if (autoDowngraded || !window.TW.Scene) return;
      if (fps < 40) lowFps++; else lowFps = 0;
      if (lowFps >= 8) {
        const cur = TW.Scene.getQuality();
        if (cur === 'performance') { autoDowngraded = true; return; }
        autoDowngraded = true;
        const next = (cur === 'high') ? 'balanced' : 'performance';
        try { TW.Scene.setQuality(next); } catch (e) { /* 忽略 */ }
        markQuality(next);
        TW.UI.toast('帧率偏低，已自动切换到「' + (next === 'balanced' ? '均衡' : '性能') + '」画质');
      }
    });

    TW.Bus.on('ui:toast', function (msg) { TW.UI.toast(msg); });

    TW.Bus.on('action:play', function (payload) {
      if (payload && payload.name) TW.UI.toast('动作特写：' + payload.name);
    });

    TW.Bus.on('station:focus', function (id) {
      const st = TW.Config.stationById(id);
      if (st) TW.UI.toast('聚焦工位：' + st.name);
    });

    /* 唯一主循环 */
    TW.Scene.start(function (dt) {
      var st = null;
      if (window.TW.Sim) {
        TW.Sim.update(dt);
        st = TW.Sim.getState();
      }
      if (window.TW.Atmosphere) {
        try { TW.Atmosphere.update(dt, st); } catch (e) { /* 忽略 */ }
      }
      if (window.TW.Minimap) {
        try { TW.Minimap.update(dt); } catch (e) { /* 忽略 */ }
      }
      uiAcc += dt;
      if (uiAcc >= 0.25) {
        uiAcc = 0;
        syncSimUI(st || TW.Sim.getState());
      }
    });

    hideLoading();

    /* 开场推近：从高位缓入整线鸟瞰 */
    if (TW.Config.VISUAL && TW.Config.VISUAL.intro && TW.Scene.playIntro) {
      setTimeout(function () {
        try { TW.Scene.playIntro(); } catch (e) { /* 忽略 */ }
      }, 260);
    }
  }

  return {
    start: start,
    getRegistry: function () { return registry; },
    getView: function () { return lastViewKey; }
  };
})();
