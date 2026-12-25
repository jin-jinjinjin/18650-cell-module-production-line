/* ============================================================
 * dashboard.js — 节拍数据看板（Task 6）
 * 6 项 KPI + 13 工位 ECharts 柱状图 + 4 情景切换 + 场地约束卡。
 * 所有数字来自 TW.Config，不复制第二套口径；无 Sim 时静默降级。
 * ============================================================ */
window.TW = window.TW || {};

TW.Dashboard = (function () {
  'use strict';

  var Config = TW.Config || {};
  var SimCfg = Config.SIM || {};
  var KPI_INTERVAL = 1000 / (SimCfg.kpiHz || 4);       // KPI 4Hz
  var CHART_INTERVAL = 1000 / (SimCfg.chartHz || 1);   // 图表 1Hz

  var D = {
    chart: null,
    scenario: Config.DEFAULT_SCENARIO || 'middle',
    opts: {},
    inited: false,
    lastKpi: 0,
    lastChart: 0,
    chartDirty: true,
    lastState: null,
    resizePending: false,
    ro: null,
    chartReady: false
  };

  /* ---------------- 基础工具 ---------------- */
  function byId(id) { return document.getElementById(id); }

  function safe(fn) {
    try { fn(); } catch (e) { console.warn('[Dashboard]', e); }
  }

  function num(v, def) {
    var n = Number(v);
    return isFinite(n) ? n : def;
  }

  function setText(id, text) {
    var el = byId(id);
    if (el) el.textContent = text;
  }

  /* 保留 KPI 的“数值 + span 单位”结构，只替换数值文本 */
  function setKpiValue(id, text) {
    var el = byId(id);
    if (!el) return;
    var span = null;
    for (var i = 0; i < el.children.length; i++) {
      if (el.children[i].tagName === 'SPAN') { span = el.children[i]; break; }
    }
    if (!span) { el.textContent = text; return; }
    for (var j = 0; j < el.childNodes.length; j++) {
      if (el.childNodes[j].nodeType === 3) { el.childNodes[j].nodeValue = text; return; }
    }
    el.insertBefore(document.createTextNode(text), span);
  }

  /* ---------------- KPI 微动效 ---------------- */
  var KPI_TWEEN_MS = 350;
  var KPI_BARS = {};            // 数值 id -> 填充条元素
  var kpiTweens = {};
  var flashTimer = null;
  var lastOutputTarget = null;

  /* 参考上限：只决定微条宽度，不参与业务口径计算 */
  var KPI_REF = {
    'kpi-ct': 77,
    'kpi-balance': 100,
    'kpi-output': 20,           // 实际取 max(当前产量, 20)
    'kpi-wip': 14,
    'kpi-oee': 100
  };

  function nowMs() {
    return (window.performance && performance.now) ? performance.now() : Date.now();
  }

  function easeOutCubic(t) { return 1 - Math.pow(1 - t, 3); }

  function cardOf(el) {
    while (el && el !== document.body) {
      if (el.classList && el.classList.contains('kpi')) return el;
      el = el.parentNode;
    }
    return null;
  }

  /* 动态给 6 个 .kpi 插入 <i class="kpi-bar"><i></i></i>，不改 HTML */
  function ensureKpiBars() {
    var cards = document.querySelectorAll('#dashboard .kpi');
    Array.prototype.forEach.call(cards, function (card) {
      if (card.querySelector('.kpi-bar')) return;
      var outer = document.createElement('i');
      outer.className = 'kpi-bar';
      var inner = document.createElement('i');
      outer.appendChild(inner);
      card.appendChild(outer);
      var val = card.querySelector('.kpi-value');
      if (val && val.id) KPI_BARS[val.id] = inner;
    });
  }

  function setKpiBar(id, ratio) {
    var bar = KPI_BARS[id];
    if (!bar) return;
    var p = Math.max(0, Math.min(100, ratio * 100));
    bar.style.width = p.toFixed(1) + '%';
  }

  function animateKpi(id, target) {
    var rec = kpiTweens[id];
    if (!rec) {
      var el = byId(id);
      var seed = el ? parseFloat(el.textContent) : 0;
      rec = kpiTweens[id] = {
        id: id, value: isFinite(seed) ? seed : 0,
        from: 0, to: 0, t0: 0, running: false
      };
    }
    if (Math.abs(rec.to - target) < 1e-9 && !rec.running) {
      setKpiValue(id, target.toFixed(1));
      return;
    }
    rec.from = rec.value;
    rec.to = target;
    rec.t0 = nowMs();
    if (!rec.running) {
      rec.running = true;
      requestAnimationFrame(function (ts) { stepKpi(rec, ts); });
    }
  }

  function stepKpi(rec, ts) {
    var t = Math.min(1, (ts - rec.t0) / KPI_TWEEN_MS);
    var v = rec.from + (rec.to - rec.from) * easeOutCubic(t);
    rec.value = v;
    setKpiValue(rec.id, v.toFixed(1));
    if (t < 1) {
      requestAnimationFrame(function (next) { stepKpi(rec, next); });
    } else {
      rec.running = false;
      rec.value = rec.to;
      setKpiValue(rec.id, rec.to.toFixed(1));
    }
  }

  function flashOutput() {
    var el = byId('kpi-output');
    if (!el) return;
    el.classList.remove('flash');
    void el.offsetWidth;
    el.classList.add('flash');
    if (flashTimer) clearTimeout(flashTimer);
    flashTimer = setTimeout(function () {
      el.classList.remove('flash');
      flashTimer = null;
    }, 500);
  }

  function scenarioOf() {
    var key = D.scenario || Config.DEFAULT_SCENARIO || 'middle';
    if (typeof Config.scenarioByKey === 'function') return Config.scenarioByKey(key);
    var list = Config.SCENARIOS || [];
    for (var i = 0; i < list.length; i++) if (list[i].key === key) return list[i];
    return list[0] || { key: 'middle', name: '中值', ct: 60, output: 380 };
  }

  /* ---------------- 场地约束卡 ---------------- */
  function renderConstraints() {
    var d = Config.DIMS || {};
    var area = num(d.planArea, 141);
    var areaLimit = num(d.areaLimit, 200);
    var h = num(d.maxHeight, 3.5);
    var hLimit = num(d.heightLimit, 5);

    setText('area-val', area.toFixed(1) + ' / ' + areaLimit.toFixed(0) + ' ㎡');
    setText('area-margin', '余量 ' + (areaLimit - area).toFixed(1) + ' ㎡');
    setText('height-val', h.toFixed(1) + ' / ' + hLimit.toFixed(1) + ' m');
    setText('height-margin', '余量 ' + (hLimit - h).toFixed(1) + ' m');

    var bar = byId('area-bar');
    if (bar) bar.style.width = (area / areaLimit * 100).toFixed(1) + '%';
  }

  /* ---------------- KPI ---------------- */
  function renderKpi(state) {
    var scn = scenarioOf();

    var ct = (state && state.measuredCT != null) ? num(state.measuredCT, scn.ct) : num(scn.ct, 60);
    animateKpi('kpi-ct', ct);
    setKpiBar('kpi-ct', ct / KPI_REF['kpi-ct']);

    var bct = num(Config.BOTTLENECK_CT, 35);
    setText('kpi-bottleneck', '正极/负极焊接 ' + bct.toFixed(1) + 's');
    setKpiBar('kpi-bottleneck', bct / 100);

    var balance = num(Config.BALANCE, 51.9);
    animateKpi('kpi-balance', balance);
    setKpiBar('kpi-balance', balance / KPI_REF['kpi-balance']);

    var out = state ? Math.max(0, Math.round(num(state.output, 0))) : 0;
    if (lastOutputTarget !== null && out !== lastOutputTarget) flashOutput();
    lastOutputTarget = out;
    animateKpi('kpi-output', out);
    setKpiBar('kpi-output', out / Math.max(out, KPI_REF['kpi-output']));

    var wip = state ? Math.max(0, Math.round(num(state.wip, 0))) : 0;
    animateKpi('kpi-wip', wip);
    setKpiBar('kpi-wip', wip / KPI_REF['kpi-wip']);

    var oee = num(SimCfg.oee, 80.0);
    animateKpi('kpi-oee', oee);
    setKpiBar('kpi-oee', oee / KPI_REF['kpi-oee']);

    /* 瓶颈工位常亮 hot；实测节拍 > 60s 时线节拍卡也 hot（留 0.5s 回差防抖） */
    var ctCard = cardOf(byId('kpi-ct'));
    if (ctCard) {
      if (!ctCard.classList.contains('hot')) {
        if (ct > 60) ctCard.classList.add('hot');
      } else if (ct < 59.5) {
        ctCard.classList.remove('hot');
      }
    }
    var bCard = cardOf(byId('kpi-bottleneck'));
    if (bCard) bCard.classList.add('hot');
  }

  /* ---------------- 柱状图 ---------------- */
  /* 上下渐变：正常蓝 / 瓶颈红 / 折返灰蓝（保留原瓶颈红与折返灰蓝端点） */
  function verticalGradient(top, bottom, mid) {
    if (!window.echarts || !echarts.graphic || !echarts.graphic.LinearGradient) return bottom;
    var stops = [{ offset: 0, color: top }];
    if (mid) stops.push({ offset: 0.55, color: mid });
    stops.push({ offset: 1, color: bottom });
    return new echarts.graphic.LinearGradient(0, 0, 0, 1, stops);
  }

  function barFill(st) {
    if (!st) return verticalGradient('#2f6f9e', '#5ab0e8');
    if (st.bottleneck) return verticalGradient('#8f2f2f', '#e05252');
    if (st.aux || st.process === false) return verticalGradient('#4a5f70', '#7f97ad', '#5f7891');
    return verticalGradient('#2f6f9e', '#5ab0e8');
  }

  function barFillEmphasis(st) {
    if (st && st.bottleneck) return verticalGradient('#b23c3c', '#ff6b6b');
    if (st && (st.aux || st.process === false)) return verticalGradient('#5c7385', '#a3b8c9', '#7d94a8');
    return verticalGradient('#3d8ac0', '#8fd2ff');
  }

  function barGlow(st) {
    if (st && st.bottleneck) return 'rgba(224,82,82,.55)';
    if (st && (st.aux || st.process === false)) return 'rgba(127,151,173,.45)';
    return 'rgba(90,176,232,.55)';
  }

  function buildOption() {
    var scn = scenarioOf();
    var scale = num(scn.ct, 35) / num(Config.BOTTLENECK_CT, 35);  // CT 等比缩放
    var names = [];
    var data = [];
    var stations = Config.STATIONS || [];

    stations.forEach(function (st) {
      names.push(st.short);
      data.push({
        value: Number((st.ct * scale).toFixed(1)),
        itemStyle: { color: barFill(st), borderRadius: [3, 3, 0, 0] },
        emphasis: {
          itemStyle: {
            color: barFillEmphasis(st),
            shadowBlur: 14,
            shadowColor: barGlow(st),
            shadowOffsetY: 2
          }
        }
      });
    });

    return {
      animationDuration: 400,
      animationDurationUpdate: 320,
      animationEasingUpdate: 'cubicOut',
      backgroundColor: 'transparent',
      textStyle: { fontFamily: '"Microsoft YaHei", "PingFang SC", sans-serif' },
      grid: { left: 4, right: 8, top: 30, bottom: 4, containLabel: true },
      tooltip: {
        trigger: 'axis',
        axisPointer: { type: 'shadow' },
        backgroundColor: 'rgba(10, 26, 42, .95)',
        borderColor: '#2f5f88',
        borderWidth: 1,
        textStyle: { color: '#dce7f1', fontSize: 11 },
        extraCssText: 'backdrop-filter: blur(6px); box-shadow: 0 8px 24px rgba(0,0,0,.45);',
        formatter: function (params) {
          var p = params && params[0];
          var st = stations[p.dataIndex];
          if (!st) return '';
          var isBottleneck = !!st.bottleneck;
          return '<div style="font-weight:700;color:#eaf4ff;margin-bottom:3px">'
            + st.no + ' · ' + st.name + '</div>'
            + '<div>CT：' + Number(p.value).toFixed(1) + ' s</div>'
            + '<div>是否瓶颈：' + (isBottleneck
              ? '<span style="color:#ff9b9b">是</span>'
              : '否') + '</div>';
        }
      },
      xAxis: {
        type: 'category',
        data: names,
        axisLine: { lineStyle: { color: 'rgba(92,146,190,.35)' } },
        axisTick: { show: false },
        axisLabel: { color: '#8AA3B8', fontSize: 9, rotate: 40, interval: 0, margin: 6 }
      },
      yAxis: {
        type: 'value',
        name: 'CT (s)',
        // 保证 60s 目标线在各情景下都可见
        max: function (v) { return Math.max(60, Math.ceil(v.max / 10) * 10); },
        nameTextStyle: { color: '#8AA3B8', fontSize: 9 },
        axisLabel: { color: '#8AA3B8', fontSize: 9 },
        axisLine: { show: false },
        axisTick: { show: false },
        splitLine: { lineStyle: { color: 'rgba(92,146,190,.18)' } }
      },
      series: [{
        type: 'bar',
        barWidth: '55%',
        data: data,
        label: {
          show: true,
          position: 'top',
          color: '#8AA3B8',
          fontSize: 9,
          formatter: function (p) { return Number(p.value).toFixed(1); }
        },
        markLine: {
          silent: true,
          symbol: ['none', 'none'],
          lineStyle: { color: '#ffb066', type: 'dashed', width: 1.2, opacity: .85 },
          label: {
            show: true,
            position: 'insideEndTop',
            formatter: '目标 60s',
            color: '#ffb066',
            fontSize: 9
          },
          data: [{ yAxis: 60 }]
        }
      }]
    };
  }

  function ensureChart() {
    if (D.chart) return D.chart;
    if (!window.echarts) return null;
    var host = byId('ct-chart');
    if (!host) return null;
    try {
      D.chart = echarts.init(host, null, { renderer: 'canvas' });
      D.chart.on('click', onChartClick);
    } catch (e) {
      D.chart = null;
    }
    return D.chart;
  }

  function drawChart() {
    var chart = ensureChart();
    if (!chart) return;
    try {
      var option = buildOption();
      if (!D.chartReady) {
        chart.setOption(option, { notMerge: true, lazyUpdate: false });
        D.chartReady = true;
      } else {
        // 保留更新动画：不整图重建
        chart.setOption(option, { notMerge: false, lazyUpdate: true });
      }
      D.chartDirty = false;
    } catch (e) {
      console.warn('[Dashboard] chart', e);
    }
  }

  function onChartClick(p) {
    var st = (Config.STATIONS || [])[p.dataIndex];
    if (!st) return;
    if (TW.Scene && typeof TW.Scene.focusStation === 'function') {
      safe(function () { TW.Scene.focusStation(st.id); });
    }
    if (TW.Bus && typeof TW.Bus.emit === 'function') TW.Bus.emit('station:focus', st.id);
    if (typeof D.opts.onStationClick === 'function') {
      safe(function () { D.opts.onStationClick(st.id); });
    }
  }

  /* ---------------- 情景切换 ---------------- */
  function syncScenarioButtons() {
    var bar = byId('scenario-bar');
    if (!bar) return;
    var btns = bar.querySelectorAll('button[data-scenario]');
    Array.prototype.forEach.call(btns, function (b) {
      if (b.dataset.scenario === D.scenario) b.classList.add('active');
      else b.classList.remove('active');
    });
  }

  function applyScenarioNote() {
    var scn = scenarioOf();
    var el = byId('scenario-note');
    var text = scn.name + ' ' + scn.ct + 's · 班产约 ' + scn.output + ' 件';
    if (!el) { setText('scenario-note', text); return; }
    el.textContent = text;
    /* 120ms 淡入（直接改 style，不依赖 CSS） */
    el.style.transition = 'none';
    el.style.opacity = '0';
    el.style.transform = 'translateY(4px)';
    void el.offsetWidth;
    el.style.transition = 'opacity 120ms ease-out, transform 120ms ease-out';
    el.style.opacity = '1';
    el.style.transform = 'translateY(0)';
  }

  function setScenario(key) {
    var scn = scenarioOf();
    if (key) {
      if (typeof Config.scenarioByKey === 'function') scn = Config.scenarioByKey(key);
      else {
        var hit = null;
        (Config.SCENARIOS || []).forEach(function (s) { if (s.key === key) hit = s; });
        if (hit) scn = hit;
      }
    }
    D.scenario = scn.key;

    if (TW.Sim && typeof TW.Sim.setScenario === 'function') {
      safe(function () { TW.Sim.setScenario(scn.key); });
    }

    syncScenarioButtons();
    applyScenarioNote();
    animateKpi('kpi-ct', num(scn.ct, 60));
    setKpiBar('kpi-ct', num(scn.ct, 60) / KPI_REF['kpi-ct']);

    // 情景变更立即重绘柱状图（CT 等比缩放），沿用 ECharts 320ms 更新动画
    D.chartDirty = true;
    D.lastChart = Date.now();
    drawChart();
  }

  function bindScenarioBar() {
    var bar = byId('scenario-bar');
    if (!bar || bar.dataset.dashBound) return;
    bar.dataset.dashBound = '1';
    bar.addEventListener('click', function (e) {
      var el = e.target;
      while (el && el !== bar && !(el.dataset && el.dataset.scenario)) el = el.parentNode;
      if (el && el.dataset && el.dataset.scenario) setScenario(el.dataset.scenario);
    });
  }

  /* ---------------- 尺寸自适应 ---------------- */
  function scheduleResize() {
    if (D.resizePending) return;
    D.resizePending = true;
    requestAnimationFrame(function () {
      D.resizePending = false;
      if (D.chart) safe(function () { D.chart.resize(); });
    });
  }

  function bindResize() {
    window.addEventListener('resize', scheduleResize);
    var host = byId('ct-chart');
    if (window.ResizeObserver && host) {
      try {
        D.ro = new ResizeObserver(scheduleResize);
        D.ro.observe(host);
      } catch (e) { /* 不支持时仅保留 window resize */ }
    }
    scheduleResize();
  }

  /* ---------------- 对外接口 ---------------- */
  function init(opts) {
    if (opts) D.opts = opts;

    if (D.inited) {
      renderKpi(D.lastState);
      drawChart();
      return;
    }
    D.inited = true;

    bindScenarioBar();
    renderConstraints();
    syncScenarioButtons();
    ensureKpiBars();
    renderKpi(null);

    applyScenarioNote();

    if (ensureChart()) {
      drawChart();
      bindResize();
    }

    // 仿真状态：唯一通道 sim:state；另兼容 Sim.onUpdate
    if (TW.Bus && typeof TW.Bus.on === 'function') {
      TW.Bus.on('sim:state', function (st) { update(st); });
    }
    if (TW.Sim && typeof TW.Sim.onUpdate === 'function') {
      safe(function () { TW.Sim.onUpdate(update); });
    }

    // 启动即取一次 Sim 状态（无 Sim 时静默保持默认值）
    /* 集成修正：产线尚未装配时不得触发 Sim 提前 init（否则工位占用会被重置） */
    if (TW.Sim && TW.Line && TW.Line.registry && typeof TW.Sim.getState === 'function') {
      safe(function () {
        var st = TW.Sim.getState();
        if (st && typeof st === 'object') update(st);
      });
    }
  }

  function update(state) {
    if (state && typeof state === 'object') D.lastState = state;

    /* 集成修正：情景若由 Sim 外部切换（演示/脚本），看板同步文案与按钮 */
    if (state && state.scenario && state.scenario !== D.scenario) {
      D.scenario = state.scenario;
      syncScenarioButtons();
      applyScenarioNote();
      D.chartDirty = true;
      D.lastChart = Date.now();
      drawChart();
    }

    var now = Date.now();

    if (now - D.lastKpi >= KPI_INTERVAL) {
      D.lastKpi = now;
      renderKpi(D.lastState);
    }
    if (D.chartDirty && now - D.lastChart >= CHART_INTERVAL) {
      D.lastChart = now;
      drawChart();
    }
  }

  function getScenario() { return D.scenario; }

  /* 模块加载即完成首屏默认填充（main 再调 init 为幂等） */
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', function () { init(); });
  } else {
    init();
  }

  return {
    init: init,
    update: update,
    setScenario: setScenario,
    getScenario: getScenario
  };
})();
