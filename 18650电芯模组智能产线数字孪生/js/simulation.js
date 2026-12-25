/* ============================================================
 * simulation.js — 生产仿真引擎（Task 5 / Agent D）
 * 纯 JS 状态机，实现 window.TW.Sim：
 *   工位占用 / 倍速链积放（最小间距） / 多模组在制
 *   启动暂停 / 0.25–4 倍速 / 4 情景等比缩放
 *   上/下一工序单步 / 单模组高亮追踪 / 5 个动作特写
 * 依赖（全部做存在性兜底）：
 *   THREE、TWEEN、TW.Config、TW.Models、TW.Materials、TW.Scene、TW.Line
 * ============================================================ */
window.TW = window.TW || {};

TW.Sim = (function () {
  'use strict';

  var C = TW.Config;

  /* ---------- 常量 ---------- */
  var SPEEDS = [0.25, 0.5, 1, 2, 4];
  var PALLET_H = 0.08;             // 工装板厚度（模块叠放基准）
  var STEP_MOVE = 0.5;             // 单步位移时长（真实秒）
  var STEP_WORK = 1.6;             // 单步演示压缩处理时长（真实秒）
  var EXIT_MOVE = 1.0;             // 下线移向 AGV 的时长
  var EXIT_DELAY = 1.5;            // 到达 AGV 后移除延时（真实秒）
  var EPS = 1e-4;
  var WALK_SEG = 140;              // 已走过路径线采样段数
  var BASE_SEG = 200;              // 整线暗色路径线采样段数

  /* refs 部件名同义词（Models 未按约定命名时仍能取到） */
  var REF_ALIAS = {
    turntable: ['turntable', 'turn', 'rotate', 'sorter'],
    pusher:    ['pusher', 'push', 'cylinder', 'rod'],
    cellTray:  ['celltray', 'tray', 'lift'],
    pressHead: ['presshead', 'head', 'punch', 'ram'],
    flipClamp: ['flipclamp', 'clamp', 'gripper'],
    flipRing:  ['flipring', 'rotator']
  };

  /* ---------- 内部状态 ---------- */
  var registry = null;
  var lastReg = null;         // 上一次采纳的 registry（迟到注册时触发重排）
  var inited = false;
  var running = false;
  var speed = 1;
  var scenario = C.scenarioByKey(C.DEFAULT_SCENARIO);
  var scenarioCT = scenario.ct;

  var routePoints = [];       // [{x,z}]
  var routeCum = [];          // 累计弧长
  var routeLength = 32.2;

  /* 折返翻转段（路线第 2 段）弧长范围 + 桁架缓存：仅驱动视觉，不触碰状态机 */
  var flipSegS = null;       // {north, south, mid}，推导失败兜底 13.4/19.4/16.4
  var trussCache = null;     // {group, refs}，只 traverse 一次
  var FLIP_LIFT = 0.35;      // 翻转段桁架搬运抬起量（m）：updateVisuals 与 updateTruss 必须一致

  var stationList = [];       // 按 s 升序：{id,name,ct,s,group,bottleneck}
  var occ = [];               // 与 stationList 对应的工位占用：null | {moduleId,timer}

  var modules = [];           // 在制模组
  var exiting = [];           // 已下线、正在移向 AGV 的模组
  var nextId = 1;
  var output = 0;
  var simTime = 0;            // 工程秒（按情景换算）
  var lastOfflineTime = null;
  var ctSamples = [];
  var measuredCT = scenarioCT;

  var root = null;            // 模组挂载根节点
  var domBound = false;
  var updateListeners = [];
  var broadcastAcc = 0;
  var pickerSig = '';

  var trackedId = null;
  var trackedMeshes = [];
  var trackGroup = null;
  var trackWalkLine = null;
  var trackWalkPos = null;
  var trackInfoAcc = 0;

  var stepTask = null;        // 单步任务
  var action = null;          // 当前动作特写
  var ringGeo = null;
  var ringMat = null;

  /* ---------- 视觉特效状态（只影响观感，不参与节拍/统计口径） ---------- */
  var FX_LAMP_TICK = 0.25;          // 信号灯 4Hz 刷新
  var fxAcc = 1;                    // 首帧立即刷新一次
  var PRESS_IDS = { S4: 0.09, S5: 0.07, S8: 0.06, S11: 0.06 };  // 压头下压幅度 0.05–0.09m
  var WELD_IDS = ['S7', 'S10'];
  var fxStations = [];              // 缓存的工位特效节点，避免每帧 traverse
  var beltScrollBound = false;      // 皮带贴图只注册一次
  var scanHandle = null;
  var scanCreated = false;
  var scanOn = false;
  var trackGlowT = 0;
  var tmpVec = null;

  function getTmpVec() {
    if (!tmpVec && window.THREE) tmpVec = new THREE.Vector3();
    return tmpVec;
  }

  /* 所有 FX 调用统一入口：FX 缺失或内部抛错时静默跳过 */
  function fxCall(name) {
    if (!window.TW || !TW.FX || typeof TW.FX[name] !== 'function') return null;
    var args = Array.prototype.slice.call(arguments, 1);
    try { return TW.FX[name].apply(TW.FX, args); } catch (e) { return null; }
  }

  /* ========== 基础工具 ========== */

  function isFiniteNum(v) {
    return typeof v === 'number' && isFinite(v);
  }

  function toast(msg) {
    if (TW.Bus && TW.Bus.emit) TW.Bus.emit('ui:toast', msg);
  }

  function safeGet(fn, fallback) {
    try { return fn(); } catch (e) { return fallback; }
  }

  function clamp(v, a, b) { return v < a ? a : (v > b ? b : v); }

  /* ========== 线路几何 ========== */

  /* 兜底折线：与 Config 工位坐标严格自洽（总长约 31.2m） */
  function fallbackRoute() {
    return [
      { x: 1.6, z: 2.0 },
      { x: 15.0, z: 2.0 },
      { x: 15.0, z: 8.0 },
      { x: 3.2, z: 8.0 }
    ];
  }

  function normalizePoint(p) {
    if (!p) return null;
    if (p.isVector3) return { x: p.x, z: p.z };
    if (isFiniteNum(p.x) && isFiniteNum(p.z)) return { x: p.x, z: p.z };
    if (Array.isArray(p) && p.length >= 2) {
      return { x: p[0], z: p.length >= 3 ? p[2] : p[1] };
    }
    return null;
  }

  function setupRoute() {
    var src = null;
    if (registry && Array.isArray(registry.route) && registry.route.length >= 2) src = registry.route;
    if (!src) src = fallbackRoute();

    routePoints = [];
    src.forEach(function (p) {
      var n = normalizePoint(p);
      if (n) routePoints.push(n);
    });
    if (routePoints.length < 2) {
      routePoints = fallbackRoute();
    }

    routeCum = [0];
    for (var i = 1; i < routePoints.length; i++) {
      var a = routePoints[i - 1], b = routePoints[i];
      var d = Math.sqrt((b.x - a.x) * (b.x - a.x) + (b.z - a.z) * (b.z - a.z));
      routeCum.push(routeCum[i - 1] + d);
    }
    var total = routeCum[routeCum.length - 1];
    routeLength = (registry && isFiniteNum(registry.routeLength) && registry.routeLength > 0)
      ? registry.routeLength : total;
    /* 路线点不足 32.2 时按比例拉伸 s 采样，避免越界 */
    if (total <= 0) routeLength = 32.2;
    flipSegS = null;   /* registry 重排后重算翻转段范围 */
  }

  /* 弧长 -> 坐标 + 切线 */
  function sampleRoute(s) {
    if (routePoints.length < 2) return { x: 0, z: 0, dx: 1, dz: 0 };
    s = clamp(s, 0, routeLength);
    var cumMax = routeCum[routeCum.length - 1] || 0;
    var sOnPath = routeLength > 0 ? s / routeLength * cumMax : 0;
    sOnPath = clamp(sOnPath, 0, cumMax);

    var lo = 0, hi = routeCum.length - 1;
    while (hi - lo > 1) {
      var mid = (lo + hi) >> 1;
      if (routeCum[mid] <= sOnPath) lo = mid; else hi = mid;
    }
    var a = routePoints[lo], b = routePoints[lo + 1];
    var segLen = routeCum[lo + 1] - routeCum[lo];
    var t = segLen > 0 ? (sOnPath - routeCum[lo]) / segLen : 0;
    t = clamp(t, 0, 1);
    var dx = b.x - a.x, dz = b.z - a.z;
    var len = Math.sqrt(dx * dx + dz * dz) || 1;
    return {
      x: a.x + (b.x - a.x) * t,
      z: a.z + (b.z - a.z) * t,
      dx: dx / len,
      dz: dz / len
    };
  }

  /* 取路线第 segIdx（1-based）段的 s 范围（与 sampleRoute 同口径：按 routeLength 缩放）。
     推导失败返回 null，调用方兜底。 */
  function routeSegS(segIdx) {
    if (!routeCum || routeCum.length < segIdx + 1) return null;
    var cumMax = routeCum[routeCum.length - 1] || 0;
    if (cumMax <= 0) return null;
    var scale = routeLength > 0 ? routeLength / cumMax : 1;
    return {
      start: routeCum[segIdx - 1] * scale,
      end:   routeCum[segIdx] * scale
    };
  }

  /* 折返翻转段 s 范围（北列末端→南列始端，路线第 2 段）；推导失败兜底 13.4/19.4 */
  function getFlipSegS() {
    if (flipSegS) return flipSegS;
    var seg = routeSegS(2);
    if (seg && isFiniteNum(seg.start) && isFiniteNum(seg.end) && seg.end > seg.start) {
      flipSegS = { north: seg.start, south: seg.end, mid: (seg.start + seg.end) / 2 };
    } else {
      flipSegS = { north: 13.4, south: 19.4, mid: 16.4 };
    }
    return flipSegS;
  }

  /* (x,z) -> 最近弧长（用于 registry 未给 s 的工位） */
  function projectToS(px, pz) {
    if (routePoints.length < 2) return 0;
    var bestD = Infinity, bestS = 0;
    for (var i = 1; i < routePoints.length; i++) {
      var a = routePoints[i - 1], b = routePoints[i];
      var vx = b.x - a.x, vz = b.z - a.z;
      var len2 = vx * vx + vz * vz || 1;
      var t = ((px - a.x) * vx + (pz - a.z) * vz) / len2;
      t = clamp(t, 0, 1);
      var qx = a.x + vx * t, qz = a.z + vz * t;
      var d = (px - qx) * (px - qx) + (pz - qz) * (pz - qz);
      if (d < bestD) {
        bestD = d;
        bestS = (routeCum[i - 1] + (routeCum[i] - routeCum[i - 1]) * t) /
          ((routeCum[routeCum.length - 1] || 1)) * routeLength;
      }
    }
    return bestS;
  }

  /* ========== 工位表 ========== */

  function setupStations() {
    var raw = (registry && Array.isArray(registry.stations) && registry.stations.length)
      ? registry.stations : C.STATIONS.map(function (s) { return { id: s.id }; });

    var list = raw.map(function (rs, i) {
      var cfg = C.stationById(rs.id) || C.STATIONS[i] || {};
      var sVal = rs.s;
      if (!isFiniteNum(sVal)) {
        var cx = isFiniteNum(rs.x) ? rs.x : cfg.x;
        var cz = isFiniteNum(rs.z) ? rs.z : cfg.z;
        if (isFiniteNum(rs.center && rs.center.x)) { cx = rs.center.x; cz = rs.center.z; }
        sVal = (isFiniteNum(cx) && isFiniteNum(cz)) ? projectToS(cx, cz) : i;
      }
      return {
        id: rs.id || cfg.id,
        name: rs.name || cfg.name || rs.id,
        ct: isFiniteNum(rs.ct) ? rs.ct : (isFiniteNum(cfg.ct) ? cfg.ct : 10),
        s: sVal,
        group: rs.group || rs.object || null,
        bottleneck: !!cfg.bottleneck
      };
    });

    list.sort(function (a, b) { return a.s - b.s; });
    stationList = list;
    occ = stationList.map(function () { return null; });
  }

  /* registry 迟到时的迁移：保留产量/在制，重排工位弧长 */
  function remapModules() {
    /* 集成修正：setupStations 会重置 occ，这里按在制模组重建工位占用，
       避免 registry 晚到后 processing 模组永久卡死 */
    var placed = stationList.map(function () { return null; });
    modules.forEach(function (m) {
      if (m.targetIdx >= 0 && m.targetIdx < stationList.length && m.state === 'processing') {
        m.s = stationList[m.targetIdx].s;
        placed[m.targetIdx] = { moduleId: m.id, timer: isFiniteNum(m.age) ? m.age : 0 };
      }
    });
    occ = placed;
    updateVisuals();
  }

  /* ========== 模组构建 ========== */

  function buildPallet() {
    if (TW.Models && typeof TW.Models.buildPallet === 'function') {
      var g = safeGet(function () { return TW.Models.buildPallet(); }, null);
      if (g && g.isObject3D) { g.userData._modelsOwned = true; return g; }
    }
    var geo = new THREE.BoxGeometry(C.DIMS.pallet, PALLET_H, C.DIMS.pallet);
    var mesh = new THREE.Mesh(geo, TW.Materials && TW.Materials.get ? TW.Materials.get('pallet') : new THREE.MeshStandardMaterial({ color: C.COLORS.pallet }));
    return mesh;
  }

  function buildModuleModel() {
    if (TW.Models && typeof TW.Models.buildModule === 'function') {
      var g = safeGet(function () { return TW.Models.buildModule(); }, null);
      if (g && g.isObject3D) { g.userData._modelsOwned = true; return g; }
    }
    var dim = C.DIMS.module;
    var geo = new THREE.BoxGeometry(dim.w, dim.h, dim.d);
    var mesh = new THREE.Mesh(geo, TW.Materials && TW.Materials.get ? TW.Materials.get('cell') : new THREE.MeshStandardMaterial({ color: C.COLORS.cell }));
    mesh.position.y = dim.h / 2;
    var grp = new THREE.Group();
    grp.add(mesh);
    return grp;
  }

  function ensureRing() {
    if (!ringGeo) {
      ringGeo = new THREE.RingGeometry(0.21, 0.235, 24);
      ringGeo.userData.twShared = true;
      ringMat = new THREE.MeshBasicMaterial({
        color: C.COLORS.accent,
        side: THREE.DoubleSide,
        transparent: true,
        opacity: 0.95
      });
      ringMat.userData.twShared = true;
    }
  }

  function createModule(s, isProcessing) {
    var id = nextId++;
    var group = new THREE.Group();
    group.userData.isModule = true;
    group.userData.moduleId = id;

    var pallet = buildPallet();
    pallet.position.y = C.DIMS.conveyorTop;
    group.add(pallet);

    var mod = buildModuleModel();
    mod.position.y = C.DIMS.conveyorTop + PALLET_H;
    group.add(mod);
    /* 保存模组部件引用，供 updateVisuals 按 doneCount 渐进显示 */
    var modRefs = (mod && mod.userData && mod.userData.refs) || null;

    ensureRing();
    var ring = new THREE.Mesh(ringGeo, ringMat);
    ring.rotation.x = -Math.PI / 2;
    ring.position.y = C.DIMS.conveyorTop + 0.005;
    ring.visible = false;
    ring.userData._isRing = true;
    group.add(ring);

    var m = {
      id: id,
      group: group,
      ring: ring,
      modRefs: modRefs,
      flipAngle: 0,           /* 模组当前翻转角（rad），0=正极朝上，PI=负极朝上 */
      s: s,
      state: isProcessing ? 'processing' : 'transit',
      targetIdx: 0,
      doneCount: 0,
      age: 0,
      /* 在途浮动（幅度 ≤3mm） */
      floatAmp: 0,
      floatPhase: Math.random() * Math.PI * 2,
      prevS: s
    };
    modules.push(m);
    if (root) root.add(group);
    return m;
  }

  function createInitialModules() {
    var n = Math.min(C.SIM.initialWip, stationList.length);
    for (var i = 0; i < n; i++) {
      var st = stationList[i];
      var m = createModule(st.s, true);
      m.targetIdx = i;
      /* 初始在制模组的 doneCount = 已完成工位数 = 工位索引，
         使各工位立即呈现对应工序的部件（渐进式构建可见） */
      m.doneCount = i;
      /* 错峰计时：各站进度不同，避免同时完成 */
      var timer = st.ct * (0.1 + 0.12 * i);
      m.age = timer;
      occ[i] = { moduleId: m.id, timer: timer };
    }
    updateVisuals();
  }

  function findModule(id) {
    for (var i = 0; i < modules.length; i++) {
      if (modules[i].id === id || String(modules[i].id) === String(id)) return modules[i];
    }
    return null;
  }

  function removeFromList(list, item) {
    var i = list.indexOf(item);
    if (i >= 0) list.splice(i, 1);
  }

  /* ========== 场景根节点 ========== */

  function resolveRoot() {
    if (root && root.isObject3D) return root;
    var r = registry || (TW.Line && TW.Line.registry);
    if (r && r.root && r.root.isObject3D) { root = r.root; }
    else if (r && r.group && r.group.isObject3D) { root = r.group; }
    else if (TW.Scene && TW.Scene.scene && TW.Scene.scene.isObject3D) { root = TW.Scene.scene; }
    else if (TW.Scene && typeof TW.Scene.getScene === 'function') {
      var sc = safeGet(function () { return TW.Scene.getScene(); }, null);
      if (sc && sc.isObject3D) root = sc;
    }
    if (root) {
      modules.forEach(function (m) { if (!m.group.parent) root.add(m.group); });
      if (trackGroup && !trackGroup.parent) root.add(trackGroup);
    }
    return root;
  }

  /* ========== 仿真主循环 ========== */

  function update(dt) {
    if (!inited) init();
    if (!inited) return;

    dt = dt || 0;
    dt = clamp(dt, 0, 0.08);      // 防切页后大跳

    resolveRoot();

    if (stepTask) {
      updateStepTask(dt);
    } else if (running) {
      var dtLogic = dt * speed * (35 / Math.max(1, scenarioCT));
      var dtEng = dtLogic * (scenarioCT / 35);
      simTime += dtEng;
      advance(dtLogic, dtEng);
    }

    updateExiting(running ? dt : 0);
    updateVisuals(dt);
    updateTruss(dt);
    updateFX(dt);
    updateTrack(dt);
    broadcast(dt);
  }

  function advance(dtLogic, dtEng) {
    var minGap = C.DIMS.minGap;

    /* 1) 在途模组前进 + 全部模组在制计时 */
    modules.forEach(function (m) {
      m.age += dtEng;
      if (m.state === 'transit') m.s += C.SIM.baseSpeed * dtLogic;
    });

    /* 2) 工位加工计时，到时释放 */
    for (var i = 0; i < stationList.length; i++) {
      var o = occ[i];
      if (!o) continue;
      o.timer += dtLogic;
      if (o.timer >= stationList[i].ct) {
        var done = findModule(o.moduleId);
        occ[i] = null;
        if (done) {
          done.state = 'transit';
          done.doneCount++;
          done.targetIdx = i + 1;
        }
      }
    }

    /* 3) 到达空闲工位 -> 进入加工 */
    for (var j = 0; j < stationList.length; j++) {
      if (occ[j]) continue;
      var st = stationList[j];
      var cand = null;
      for (var k = 0; k < modules.length; k++) {
        var mm = modules[k];
        if (mm.state !== 'transit') continue;
        if (mm.targetIdx !== j) continue;
        if (mm.s >= st.s - EPS) {
          if (!cand || mm.s > cand.s) cand = mm;
        }
      }
      if (cand) {
        /* 集成修正：入站前先检查前方工件间距，避免"刚入站就被后方锚定"造成 0.4m 贴死 */
        var ahead = null;
        for (var q2 = 0; q2 < modules.length; q2++) {
          var am = modules[q2];
          if (am === cand) continue;
          if (am.s > st.s && (!ahead || am.s < ahead.s)) ahead = am;
        }
        if (ahead && ahead.s - st.s < minGap) {
          if (cand.s > ahead.s - minGap) cand.s = Math.max(0, ahead.s - minGap);
        } else {
          cand.s = st.s;
          cand.state = 'processing';
          occ[j] = { moduleId: cand.id, timer: 0 };
        }
      }
    }

    /* 4) 倍速链积放：工位忙时，后续模组不得越过 工位.s - minGap */
    modules.forEach(function (m) {
      if (m.state !== 'transit') return;
      var idx = m.targetIdx;
      if (idx >= 0 && idx < stationList.length && occ[idx]) {
        var limit = stationList[idx].s - minGap;
        if (m.s > limit) m.s = Math.max(0, limit);
      }
    });

    /* 5) 间距约束：沿 s 降序，保证 s_i <= s_{i-1} - minGap（禁穿模/超车） */
    var sorted = modules.slice().sort(function (a, b) { return b.s - a.s; });
    for (var n = 1; n < sorted.length; n++) {
      var maxS = sorted[n - 1].s - minGap;
      if (sorted[n].s > maxS) sorted[n].s = Math.max(0, maxS);
    }
    /* 加工中的模组锚定在工位弧长上 */
    modules.forEach(function (m) {
      if (m.state === 'processing' && m.targetIdx >= 0 && m.targetIdx < stationList.length) {
        m.s = stationList[m.targetIdx].s;
      }
    });

    /* 6) 走完全线 -> 下线 */
    modules.slice().forEach(function (m) {
      if (m.targetIdx >= stationList.length && m.s >= routeLength) offlineModule(m);
    });

    /* 7) 入口补料：入口 0.6m 内无工件才生成 */
    if (modules.length < C.SIM.maxModules) {
      var near = false;
      for (var q = 0; q < modules.length; q++) {
        if (modules[q].s < 0.6) { near = true; break; }
      }
      if (!near) createModule(0, false);
    }
  }

  /* ========== 下线与 AGV 交接 ========== */

  function recordCT() {
    if (lastOfflineTime === null) { lastOfflineTime = simTime; return; }
    var interval = simTime - lastOfflineTime;
    lastOfflineTime = simTime;
    if (interval <= 0) return;
    ctSamples.push(interval);
    if (ctSamples.length > 3) ctSamples.shift();
    var sum = 0;
    ctSamples.forEach(function (v) { sum += v; });
    var avg = sum / ctSamples.length;
    /* 指数平滑 */
    measuredCT = 0.65 * measuredCT + 0.35 * avg;
  }

  function offlineModule(m) {
    if (m.state === 'done') return;
    m.state = 'done';
    removeFromList(modules, m);
    output++;
    recordCT();

    if (trackedId !== null && m.id === trackedId) {
      untrack();
      toast('追踪模组 #' + m.id + ' 已下线');
    }

    var pos = m.group ? m.group.position : null;
    if (m.ring) m.ring.visible = false;
    exiting.push({
      m: m,
      t: 0,
      from: pos ? { x: pos.x, z: pos.z } : { x: sampleRoute(routeLength).x, z: sampleRoute(routeLength).z },
      to: { x: 3.2, z: 8.0 }
    });
  }

  function updateExiting(dt) {
    for (var i = exiting.length - 1; i >= 0; i--) {
      var e = exiting[i];
      e.t += dt;
      var k = clamp(e.t / EXIT_MOVE, 0, 1);
      if (e.m.group) {
        e.m.group.position.x = e.from.x + (e.to.x - e.from.x) * k;
        e.m.group.position.z = e.from.z + (e.to.z - e.from.z) * k;
        e.m.group.position.y = 0;
      }
      if (e.t >= EXIT_DELAY) {
        if (e.m.group && e.m.group.parent) e.m.group.parent.remove(e.m.group);
        disposeGroup(e.m.group);
        exiting.splice(i, 1);
      }
    }
  }

  /* 仅释放本模块自建几何；Models 产出可能共享几何，直接移除不 dispose */
  function disposeGroup(g) {
    if (!g || !g.isObject3D) return;
    /* Models 工厂产出的部件可能复用几何/材质，检测到即跳过释放，避免连锁破坏 */
    var modelsOwned = false;
    g.traverse(function (o) {
      if (!modelsOwned && o.userData && o.userData._modelsOwned) modelsOwned = true;
    });
    if (modelsOwned) return;
    var sharedMats = [];
    if (TW.Materials && TW.Materials.all) {
      var all = TW.Materials.all();
      Object.keys(all).forEach(function (k) { sharedMats.push(all[k]); });
    }
    g.traverse(function (o) {
      if (!o.isMesh && !o.isLine) return;
      if (o.geometry && !(o.geometry.userData && o.geometry.userData.twShared)) {
        try { o.geometry.dispose(); } catch (err) { /* 忽略 */ }
      }
      var mats = Array.isArray(o.material) ? o.material : [o.material];
      mats.forEach(function (mt) {
        if (mt && sharedMats.indexOf(mt) < 0 && !(mt.userData && mt.userData.twShared)) {
          try { mt.dispose(); } catch (err) { /* 忽略 */ }
        }
      });
    });
  }

  /* ========== 视觉同步 ========== */

  /* 按 doneCount 切换模组部件可见性 + 翻转组角度
     doneCount 映射：3→下支架 4→电芯 5→上支架 6→正汇流排 7→正焊点
                   8→正绝缘板 9→翻转 10→负汇流排 11→负焊点 12→负绝缘板 */
  function updateModuleParts(m, dt) {
    if (!m.modRefs) return;
    var r = m.modRefs;
    var dc = m.doneCount;
    var vis = function (part, on) {
      if (part && part.visible !== on) part.visible = on;
    };
    vis(r.lowerBracket, dc >= 3);
    vis(r.cells, dc >= 4);
    vis(r.upperBracket, dc >= 5);
    vis(r.posBusbar, dc >= 6);
    vis(r.posInsulator, dc >= 8);
    vis(r.negBusbar, dc >= 10);
    vis(r.negInsulator, dc >= 12);
    /* 焊点发光：焊接完成后常亮（焊接中由火花特效体现） */
    var posOn = dc >= 7;
    var negOn = dc >= 11;
    if (r.posWelds) {
      r.posWelds.visible = posOn;
      if (posOn) {
        r.posWelds.children.forEach(function (dot) {
          if (dot.material) dot.material.opacity = 0.85;
        });
      }
    }
    if (r.negWelds) {
      r.negWelds.visible = negOn;
      if (negOn) {
        r.negWelds.children.forEach(function (dot) {
          if (dot.material) dot.material.opacity = 0.85;
        });
      }
    }
    /* 翻转：越过折返翻转段中点（sMid）才快速翻到 PI（负极朝上），
       不再 smeared 整个翻转段；doneCount>=9 时翻后保持，不回退。 */
    if (r.stack) {
      var fseg = getFlipSegS();
      var targetFlip = (dc >= 9 || m.s >= fseg.mid) ? Math.PI : 0;
      var diff = targetFlip - m.flipAngle;
      while (diff > Math.PI) diff -= Math.PI * 2;
      while (diff < -Math.PI) diff += Math.PI * 2;
      var maxTurn = 8 * (dt || 0);   // 提速：~0.4s 完成 180°
      var step = Math.max(-maxTurn, Math.min(maxTurn, diff * Math.min(1, (dt || 0) * 8)));
      m.flipAngle += step;
      r.stack.rotation.x = m.flipAngle;
    }
  }

  function updateVisuals(dt) {
    var d = isFiniteNum(dt) ? dt : 0;
    for (var i = 0; i < modules.length; i++) {
      var m = modules[i];
      if (!m.group) continue;
      var p = sampleRoute(m.s);
      /* 在途浮动：s 不再前进（积放挡住/到站）时幅度衰减到 0，避免贴地滑行 */
      var moved = m.state === 'transit' && (m.s - m.prevS) > 1e-5;
      var ampTarget = moved ? 0.003 : 0;
      m.floatAmp += (ampTarget - m.floatAmp) * Math.min(1, d * 6);
      if (m.floatAmp < 1e-5) m.floatAmp = 0;
      m.floatPhase += d * (2.2 + speed * 1.5);
      m.prevS = m.s;
      /* 翻转段（TF 折返）：工件改由桁架搬运，覆盖视觉位置——x/z 沿路线第 2 段，
         y 额外抬起 0.35m（中段最高），不再贴传送带面滑行。只改视觉，不改 m.s / 状态机。 */
      var fsegV = getFlipSegS();
      var flipBob = m.floatAmp * Math.sin(m.floatPhase);
      if (m.s >= fsegV.north && m.s <= fsegV.south) {
        var ft = clamp((m.s - fsegV.north) / (fsegV.south - fsegV.north), 0, 1);
        var lift = FLIP_LIFT * Math.sin(Math.PI * ft);
        m.group.position.set(15.0, lift + flipBob, 2.0 + 6.0 * ft);
      } else {
        m.group.position.set(p.x, flipBob, p.z);
      }
      if (p.dx !== 0 || p.dz !== 0) {
        /* 拐角处平滑换向：按 9/s 的角速度逼近目标朝向，避免工装板瞬间 90° 跳转 */
        var targetRot = -Math.atan2(p.dz, p.dx);
        var diff = targetRot - m.group.rotation.y;
        while (diff > Math.PI) diff -= Math.PI * 2;
        while (diff < -Math.PI) diff += Math.PI * 2;
        /* 限制最大角速度 7 rad/s，低帧率下也不会一步转 90° */
        var maxTurn = 7 * d;
        var stepRot = Math.max(-maxTurn, Math.min(maxTurn, diff * Math.min(1, d * 12)));
        m.group.rotation.y += stepRot;
      }
      /* 模组渐进式部件显示 + 翻转 */
      updateModuleParts(m, d);
    }
  }

  /* ========== 视觉特效驱动（皮带 / 信号灯 / 火花 / 光幕 / 压装） ========== */

  /* 一次性建立工位特效缓存；registry 迟到重排时可重复调用（幂等） */
  function setupFX() {
    var vis = C.VISUAL || {};

    /* 1) 皮带贴图滚动：模块内 flag 防重，只注册一次 */
    if (!beltScrollBound && vis.beltScroll) {
      var MT = TW.Materials;
      var tex = (MT && typeof MT.beltTexture === 'function')
        ? safeGet(function () { return MT.beltTexture(); }, null)
        : null;
      if (tex) {
        fxCall('scrollTexture', tex, 0.55);
        beltScrollBound = true;
      }
    }

    /* 2) 缓存 refs / 灯组 / 压头基准位置（后续不再 traverse） */
    var prevById = {};
    for (var p0 = 0; p0 < fxStations.length; p0++) prevById[fxStations[p0].id] = fxStations[p0];
    fxStations = [];
    for (var i = 0; i < stationList.length; i++) {
      var st = stationList[i];
      var group = st.group;
      if (!group || !group.isObject3D) continue;
      var raw = (group.userData && group.userData.refs) || {};
      var refs = collectRefs(st.id);
      var old = prevById[st.id];
      var e = {
        idx: i,
        id: st.id,
        group: group,
        lamps: (raw.lamps && raw.lamps.green && raw.lamps.amber && raw.lamps.red) ? raw.lamps : null,
        lampState: '',
        pressHead: PRESS_IDS[st.id] ? (refs.pressHead || null) : null,
        pressBaseY: 0,
        pressAmp: PRESS_IDS[st.id] || 0,
        pressOff: 0,
        cellTray: (st.id === 'S4') ? (refs.cellTray || null) : null,
        trayBaseY: 0,
        trayOff: 0,
        weldHead: (WELD_IDS.indexOf(st.id) >= 0) ? (refs.weldHead || null) : null,
        weldGantry: (WELD_IDS.indexOf(st.id) >= 0) ? (refs.gantry || null) : null,
        weldBaseX: 0,
        weldBaseY: 0,
        weldBaseZ: 0,
        weldGantryBaseX: 0,
        sparkGet: null,
        sparkOn: false,
        gripper: refs.gripper || null,
        gripperBaseY: 0,
        gripperOff: 0,
        gantry: refs.cameraGantry || null
      };
      if (old) {
        /* 重排时沿用原基准，避免把"压到一半"的 y 当新基准造成漂移 */
        e.pressBaseY = old.pressBaseY;
        e.pressOff = old.pressOff;
        e.trayBaseY = old.trayBaseY;
        e.trayOff = old.trayOff;
        e.weldBaseX = old.weldBaseX;
        e.weldBaseY = old.weldBaseY;
        e.weldBaseZ = old.weldBaseZ;
        e.weldGantryBaseX = old.weldGantryBaseX;
        e.gripperBaseY = old.gripperBaseY;
        e.gripperOff = old.gripperOff;
      } else {
        if (e.pressHead) e.pressBaseY = e.pressHead.position.y;
        if (e.cellTray) e.trayBaseY = e.cellTray.position.y;
        if (e.weldHead) {
          e.weldBaseX = e.weldHead.position.x;
          e.weldBaseY = e.weldHead.position.y;
          e.weldBaseZ = e.weldHead.position.z;
        }
        if (e.weldGantry) e.weldGantryBaseX = e.weldGantry.position.x;
        if (e.gripper) e.gripperBaseY = e.gripper.position.y;
      }
      if (e.weldHead) {
        e.sparkGet = (function (head) {
          return function () {
            var v = getTmpVec();
            if (!head || !v) return null;
            head.getWorldPosition(v);
            return v;
          };
        })(e.weldHead);
      }
      fxStations.push(e);
    }

    setupScanSweep();
    updateLamps(true);
    updateSparks(running || !!stepTask);
    syncFxPause();
  }

  /* 分选扫描光幕：只在 S1 创建一次 */
  function setupScanSweep() {
    if (scanCreated) return;
    if (!C.VISUAL || !C.VISUAL.scanBeam) { scanCreated = true; return; }
    var s1 = null;
    for (var i = 0; i < fxStations.length; i++) {
      if (fxStations[i].id === 'S1') { s1 = fxStations[i]; break; }
    }
    if (!s1 || !s1.gantry) return;
    s1.gantry.updateMatrixWorld(true);
    var v = getTmpVec();
    if (!v) return;
    s1.gantry.getWorldPosition(v);
    scanHandle = fxCall('scanSweep',
      { x: v.x, y: v.y, z: v.z },
      { w: 0.85, h: 1.05, span: 0.5 });
    /* scanSweep 默认 active=true：创建后立即关闭，只在 S1 加工时点亮 */
    if (scanHandle && typeof scanHandle.setActive === 'function') {
      try { scanHandle.setActive(false); } catch (e) { /* 忽略 */ }
    }
    scanOn = false;
    scanCreated = true;
  }

  function setScanActive(on) {
    on = !!on;
    if (!scanHandle || on === scanOn) return;
    scanOn = on;
    if (typeof scanHandle.setActive === 'function') {
      try { scanHandle.setActive(on); } catch (e) { /* 忽略 */ }
    }
  }

  /* 信号灯：加工中绿 / 上游排队红 / 空闲黄呼吸，4Hz 刷新且状态不变不重设 */
  function updateLamps(force) {
    if (C.VISUAL && C.VISUAL.beaconBlink === false) return;   // 开关关闭则不接管灯态
    for (var i = 0; i < fxStations.length; i++) {
      var e = fxStations[i];
      if (!e.lamps) continue;
      var st = stationList[e.idx];
      var busy = !!occ[e.idx];
      var queued = false;
      if (st) {
        for (var k = 0; k < modules.length; k++) {
          var m = modules[k];
          if (m.state !== 'transit' || m.targetIdx !== e.idx) continue;
          var d = st.s - m.s;
          if (d >= -EPS && d <= 0.6) { queued = true; break; }
        }
      }
      var state = queued ? 'queue' : (busy ? 'busy' : 'idle');
      if (!force && state === e.lampState) continue;
      e.lampState = state;
      if (state === 'busy') {
        fxCall('beacon', e.lamps.green, 'run');
        fxCall('beacon', e.lamps.amber, 'off');
        fxCall('beacon', e.lamps.red, 'off');
      } else if (state === 'queue') {
        fxCall('beacon', e.lamps.green, 'off');
        fxCall('beacon', e.lamps.amber, 'off');
        fxCall('beacon', e.lamps.red, 'warn');   // warn = 闪烁，对应"堵塞警示"
      } else {
        fxCall('beacon', e.lamps.green, 'off');
        fxCall('beacon', e.lamps.amber, 'run');   // run = 呼吸，对应"空闲黄灯呼吸"
        fxCall('beacon', e.lamps.red, 'off');
      }
    }
  }

  /* 焊接火花：S7 / S10 加工时持续流，结束/暂停即停 */
  function updateSparks(active) {
    var vis = C.VISUAL || {};
    for (var i = 0; i < fxStations.length; i++) {
      var e = fxStations[i];
      if (!e.weldHead) continue;
      var need = !!active && !!occ[e.idx] && !!vis.weldSparks && !!e.sparkGet;
      if (need) {
        if (!e.sparkOn) {
          fxCall('startSparkStream', e.id, e.sparkGet, 26);
          e.sparkOn = true;
        }
      } else if (e.sparkOn) {
        fxCall('stopSparkStream', e.id);
        e.sparkOn = false;
      }
    }
  }

  function stopAllSparks() {
    for (var i = 0; i < fxStations.length; i++) {
      var e = fxStations[i];
      if (!e.sparkOn) continue;
      fxCall('stopSparkStream', e.id);
      e.sparkOn = false;
    }
  }

  /* 扫描光幕：仅 S1 加工时开启（句柄只创建一次） */
  function updateScanActive(active) {
    if (!scanHandle) return;
    var s1 = null;
    for (var i = 0; i < fxStations.length; i++) {
      if (fxStations[i].id === 'S1') { s1 = fxStations[i]; break; }
    }
    setScanActive(!!active && !!s1 && !!occ[s1.idx]);
  }

  function actionOnStation(id) {
    return !!(action && action.def && action.def.station === id);
  }

  /* 压装下压：按该站 timer 相位走 sin 曲线，未加工时平滑回初始 y */
  function animatePress(e, dt) {
    var head = e.pressHead;
    if (!head) return;
    if (actionOnStation(e.id)) { e.pressOff = 0; return; }   // 特写由 TWEEN 接管
    var target = 0;
    var o = occ[e.idx];
    if (o && e.pressAmp > 0) {
      var t = o.timer;
      if (stepTask && stepTask.idx === e.idx && stepTask.phase === 'work') {
        var ct = (stationList[e.idx] && stationList[e.idx].ct) || 1;
        t += stepTask.workT * (ct / STEP_WORK);
      }
      var period = 0.9;
      var k = (t % period) / period;
      /* 压机循环：快速下降 20% → 保压 60% → 快速回程 20%（保压时压头基本不动） */
      var dFrac = 0.2, hFrac = 0.6, rFrac = 0.2;
      var amp = e.pressAmp;
      if (k < dFrac) {
        var dp = k / dFrac;
        target = -amp * (1 - Math.cos(dp * Math.PI / 2));           // 0 → -amp（ease-out 快下）
      } else if (k < dFrac + hFrac) {
        target = -amp;                                             // 保压，基本不动
      } else {
        var rp = (k - dFrac - hFrac) / rFrac;
        target = -amp * Math.cos(rp * Math.PI / 2);                // -amp → 0（ease-in 回程）
      }
    }
    e.pressOff += (target - e.pressOff) * Math.min(1, dt * 16);
    if (Math.abs(e.pressOff - target) < 1e-4) e.pressOff = target;
    head.position.y = e.pressBaseY + e.pressOff;
  }

  /* S4 电芯托盘：加工前 30% 上抬 0.04m 再回落 */
  function animateTray(e, dt) {
    var tray = e.cellTray;
    if (!tray) return;
    if (actionOnStation(e.id)) { e.trayOff = 0; return; }    // 特写由 TWEEN 接管
    var target = 0;
    var o = occ[e.idx];
    if (o) {
      var ct = (stationList[e.idx] && stationList[e.idx].ct) || 1;
      var t = o.timer;
      if (stepTask && stepTask.idx === e.idx && stepTask.phase === 'work') {
        t += stepTask.workT * (ct / STEP_WORK);
      }
      var p = clamp(t / ct, 0, 1);
      if (p < 0.3) target = 0.20 * Math.sin(Math.PI * p / 0.3);
    }
    e.trayOff += (target - e.trayOff) * Math.min(1, dt * 18);
    if (Math.abs(e.trayOff - target) < 1e-4) e.trayOff = target;
    tray.position.y = e.trayBaseY + e.trayOff;
  }

  /* 焊头 XY 扫描：焊接时龙门沿 X 移动，焊头沿 Z 扫描，模拟 50 点顺序焊
     同时焊头下降接近工件（Y 轴），体现"真正加工" */
  function animateWeld(e, dt) {
    if (!e.weldHead) return;
    if (actionOnStation(e.id)) return;   // 特写由 TWEEN 接管
    var o = occ[e.idx];
    var t = o ? o.timer : 0;
    if (!o) return;   // 未加工时不移动，避免覆盖动作特写复位
    if (stepTask && stepTask.idx === e.idx && stepTask.phase === 'work') {
      var ct = (stationList[e.idx] && stationList[e.idx].ct) || 1;
      t += stepTask.workT * (ct / STEP_WORK);
    }
    var ctVal = (stationList[e.idx] && stationList[e.idx].ct) || 1;
    var p = clamp(t / ctVal, 0, 1);
    /* X 方向：5 列往返扫描，幅度 ±0.08m（覆盖模组宽度方向） */
    var xAmp = 0.08;
    var xPhase = (t * 1.6) % (Math.PI * 2);
    var xOff = Math.sin(xPhase) * xAmp;
    /* Z 方向：每行步进，幅度 ±0.04m（覆盖模组深度方向） */
    var zAmp = 0.04;
    var zPhase = (t * 0.8) % (Math.PI * 2);
    var zOff = Math.sin(zPhase) * zAmp;
    /* Y 方向：前 15% 下降 0.07m 接近工件，后 15% 回升 */
    var yOff = 0;
    if (p < 0.15) {
      yOff = -0.07 * (p / 0.15);
    } else if (p > 0.85) {
      yOff = -0.07 * ((1 - p) / 0.15);
    } else {
      yOff = -0.07;
    }

    if (e.weldGantry) {
      e.weldGantry.position.x = e.weldGantryBaseX + xOff;
    }
    e.weldHead.position.x = e.weldBaseX + xOff;
    e.weldHead.position.z = e.weldBaseZ + zOff;
    e.weldHead.position.y = e.weldBaseY + yOff;
  }

  /* 抓手上下运动：取放工位加工时抓手下降接近工件再回升 */
  function animateGripper(e, dt) {
    if (!e.gripper) return;
    if (actionOnStation(e.id)) { e.gripperOff = 0; return; }   // 特写由 TWEEN 接管
    var o = occ[e.idx];
    if (!o) return;   // 未加工时不移动
    var target = 0;
    var ct = (stationList[e.idx] && stationList[e.idx].ct) || 1;
    var t = o.timer;
    if (stepTask && stepTask.idx === e.idx && stepTask.phase === 'work') {
      t += stepTask.workT * (ct / STEP_WORK);
    }
    /* 下降 0.18m 取放，占 CT 的 40%~70% 时间段 */
    var p = clamp(t / ct, 0, 1);
    if (p > 0.15 && p < 0.7) {
      var k = (p - 0.15) / 0.55;
      target = -0.18 * (0.5 - 0.5 * Math.cos(k * Math.PI));
    }
    e.gripperOff += (target - e.gripperOff) * Math.min(1, dt * 12);
    if (Math.abs(e.gripperOff - target) < 1e-4) e.gripperOff = target;
    e.gripper.position.y = e.gripperBaseY + e.gripperOff;
  }

  /* 暂停联动：动作特写播放期间不暂停视觉层 */
  function syncFxPause() {
    var paused = !running && !action;
    fxCall('setPaused', paused);
    if (paused) {
      stopAllSparks();
      setScanActive(false);
    }
  }

  function updateFX(dt) {
    if (!fxStations.length) return;
    var d = isFiniteNum(dt) ? dt : 0;

    /* 每帧：压头 / 托盘 / 焊头 / 抓手（仅对应工位有 refs，其余直接跳过） */
    for (var i = 0; i < fxStations.length; i++) {
      var e = fxStations[i];
      if (e.pressHead) animatePress(e, d);
      if (e.cellTray) animateTray(e, d);
      if (e.weldHead) animateWeld(e, d);
      if (e.gripper) animateGripper(e, d);
    }

    fxAcc += d;
    if (fxAcc < FX_LAMP_TICK) return;
    fxAcc = 0;

    var active = running || !!stepTask;
    updateLamps(false);
    updateScanActive(active);
    updateSparks(active);
  }

  /* ========== 单步 ========== */

  function pickStepModule() {
    if (trackedId !== null) {
      var t = findModule(trackedId);
      if (t) return t;
    }
    var best = null;
    modules.forEach(function (m) {
      if (!best || m.s > best.s) best = m;
    });
    return best;
  }

  function step(dir) {
    pause();
    var m = pickStepModule();
    if (!m) { toast('当前无可步进的在制模组'); return; }

    /* 取消上一个未完成的单步（清理其占用的工位，避免产生幽灵占用） */
    if (stepTask) {
      if (stepTask.idx >= 0 && occ[stepTask.idx] &&
          occ[stepTask.idx].moduleId === stepTask.m.id) {
        occ[stepTask.idx] = null;
      }
      if (stepTask.m && stepTask.m.state === 'processing') {
        stepTask.m.state = 'transit';
      }
      stepTask = null;
    }

    var last = stationList.length - 1;
    var idx;
    if (dir === 'prev') {
      /* 以物理位置为准：找到模组当前身位所处的（或已驶过的）工位，再退一格 */
      var behind = 0;
      for (var b = 0; b < stationList.length; b++) {
        if (stationList[b].s <= m.s + 1e-3) behind = b;
      }
      idx = behind - 1;
    } else {
      idx = (m.state === 'processing') ? m.targetIdx + 1 : m.targetIdx;
    }
    idx = clamp(idx, 0, last);

    /* 释放旧工位 + 目标工位（若被其他模组占用则后移让位） */
    for (var i = 0; i < stationList.length; i++) {
      if (occ[i] && occ[i].moduleId === m.id) occ[i] = null;
    }
    var other = occ[idx];
    if (other && other.moduleId !== m.id) {
      var o = findModule(other.moduleId);
      if (o) {
        o.state = 'transit';
        o.s = Math.max(0, stationList[idx].s - C.DIMS.minGap);
        if (o.targetIdx < idx) o.targetIdx = idx;
      }
      occ[idx] = null;
    }

    m.state = 'transit';
    m.targetIdx = idx;
    stepTask = {
      m: m,
      idx: idx,
      fromS: m.s,
      toS: stationList[idx].s,
      t: 0,
      phase: 'move',
      workT: 0
    };
  }

  function updateStepTask(dt) {
    var t = stepTask;
    var m = t.m;
    if (!m) { stepTask = null; return; }

    if (t.phase === 'move') {
      t.t += dt;
      var k = clamp(t.t / STEP_MOVE, 0, 1);
      m.s = t.fromS + (t.toS - t.fromS) * k;
      if (k >= 1) {
        m.s = t.toS;
        m.state = 'processing';
        t.phase = 'work';
        t.workT = 0;
        occ[t.idx] = { moduleId: m.id, timer: 0 };
      }
      return;
    }

    /* 视觉演示：压缩为 1.6s */
    t.workT += dt;
    if (t.workT >= STEP_WORK) {
      occ[t.idx] = null;
      m.state = 'transit';
      m.targetIdx = t.idx + 1;
      m.doneCount++;
      var name = stationList[t.idx] ? stationList[t.idx].name : ('#' + (t.idx + 1));
      toast('已步进到：' + name);
      stepTask = null;
    }
  }

  /* ========== 追踪 ========== */

  function track(moduleId) {
    if (!inited) init();
    resolveRoot();
    var m = findModule(moduleId);
    if (!m) { toast('该模组不存在或已下线'); return false; }

    if (trackedId !== null) untrack();

    trackedId = m.id;
    trackedMeshes = [];
    if (m.group) {
      m.group.traverse(function (o) {
        if (!o.isMesh && !o.isInstancedMesh) return;
        if (o.userData && o.userData._isRing) return;
        var hot = TW.Materials && TW.Materials.highlight ? TW.Materials.highlight() : null;
        if (!hot) return;
        if (!o.userData._origMat) o.userData._origMat = o.material;
        o.material = hot;
        trackedMeshes.push(o);
      });
    }
    if (m.ring) m.ring.visible = true;

    /* 选中反馈：模组脚下一次性脉冲环（不跟随移动） */
    if (m.group) {
      fxCall('pulseRing', m.group.position.x, 0.02, m.group.position.z, 0.32, 0xff7a1a);
    }
    trackGlowT = 0;

    /* 与左侧"在制模组"选择器保持同步 */
    var picker = document.getElementById('module-select');
    if (picker) picker.value = String(m.id);

    buildTrackLines(m);
    showTrackBar(m);
    return true;
  }

  function untrack() {
    trackedMeshes.forEach(function (o) {
      if (o && o.userData && o.userData._origMat) {
        o.material = o.userData._origMat;
        delete o.userData._origMat;
      }
    });
    trackedMeshes = [];

    var m = trackedId !== null ? findModule(trackedId) : null;
    if (m && m.ring) m.ring.visible = false;
    modules.forEach(function (mm) { if (mm.ring) mm.ring.visible = false; });

    if (trackGroup) {
      if (trackGroup.parent) trackGroup.parent.remove(trackGroup);
      trackGroup.traverse(function (o) {
        if (o.geometry && !(o.geometry.userData && o.geometry.userData.twShared)) {
          try { o.geometry.dispose(); } catch (e) { /* 忽略 */ }
        }
        if (o.material && o.material.userData && o.material.userData._trackOwned) {
          try { o.material.dispose(); } catch (e) { /* 忽略 */ }
        }
      });
    }
    trackGroup = null;
    trackWalkLine = null;
    trackWalkPos = null;
    trackedId = null;

    /* 追踪高亮呼吸复位，避免影响其他使用点 */
    var hot = TW.Materials && TW.Materials.highlight ? TW.Materials.highlight() : null;
    if (hot) hot.emissiveIntensity = 0.3;
    trackGlowT = 0;

    var bar = document.getElementById('track-bar');
    if (bar) bar.classList.add('hidden');
  }

  function buildTrackLines(m) {
    ensureRing();
    trackGroup = new THREE.Group();

    var y = C.DIMS.conveyorTop + 0.045;

    /* 整条 route 暗色底线 */
    var basePos = new Float32Array((BASE_SEG + 1) * 3);
    for (var i = 0; i <= BASE_SEG; i++) {
      var p = sampleRoute(routeLength * i / BASE_SEG);
      basePos[i * 3] = p.x;
      basePos[i * 3 + 1] = y;
      basePos[i * 3 + 2] = p.z;
    }
    var baseGeo = new THREE.BufferGeometry();
    baseGeo.setAttribute('position', new THREE.BufferAttribute(basePos, 3));
    var baseMat = new THREE.LineBasicMaterial({ color: 0x2b4a66, transparent: true, opacity: 0.9 });
    baseMat.userData._trackOwned = true;
    var baseLine = new THREE.Line(baseGeo, baseMat);
    baseLine.raycast = function () {};      // 路径线不参与拾取
    trackGroup.add(baseLine);

    /* 已走过段橙色（动态重采样） */
    trackWalkPos = new Float32Array((WALK_SEG + 1) * 3);
    var walkGeo = new THREE.BufferGeometry();
    walkGeo.setAttribute('position', new THREE.BufferAttribute(trackWalkPos, 3));
    var walkMat = new THREE.LineBasicMaterial({ color: C.COLORS.accent, transparent: true, opacity: 1 });
    walkMat.userData._trackOwned = true;
    trackWalkLine = new THREE.Line(walkGeo, walkMat);
    trackWalkLine.frustumCulled = false;
    trackWalkLine.raycast = function () {};  // 路径线不参与拾取
    trackGroup.add(trackWalkLine);

    trackGroup.userData._trackOverlay = true;
    if (root) root.add(trackGroup);

    updateWalkLine(m.s);
  }

  function updateWalkLine(s) {
    if (!trackWalkLine || !trackWalkPos) return;
    s = clamp(s, 0, routeLength);
    var y = C.DIMS.conveyorTop + 0.05;
    for (var i = 0; i <= WALK_SEG; i++) {
      var p = sampleRoute(s * i / WALK_SEG);
      trackWalkPos[i * 3] = p.x;
      trackWalkPos[i * 3 + 1] = y;
      trackWalkPos[i * 3 + 2] = p.z;
    }
    var attr = trackWalkLine.geometry.getAttribute('position');
    attr.needsUpdate = true;
    trackWalkLine.geometry.setDrawRange(0, WALK_SEG + 1);
    trackWalkLine.geometry.computeBoundingSphere();
  }

  function showTrackBar(m) {
    var bar = document.getElementById('track-bar');
    if (bar) bar.classList.remove('hidden');
    updateTrackText(m);
  }

  function updateTrackText(m) {
    var title = document.getElementById('track-title');
    var info = document.getElementById('track-info');
    if (title) title.textContent = '模组 #' + m.id + ' · 50 节 10×5 / 4.5kg';

    var stName = '在途';
    if (m.state === 'processing' && m.targetIdx >= 0 && m.targetIdx < stationList.length) {
      stName = stationList[m.targetIdx].name;
    } else if (m.targetIdx >= 0 && m.targetIdx < stationList.length) {
      stName = stationList[m.targetIdx].name + '（在途）';
    }
    if (info) {
      info.textContent = '当前工位：' + stName +
        ' · 已完成 ' + m.doneCount + '/' + stationList.length + ' 作业工位' +
        ' · 在制 ' + m.age.toFixed(1) + 's';
    }
  }

  function updateTrack(dt) {
    if (trackedId === null) return;
    var m = findModule(trackedId);
    if (!m) { untrack(); return; }

    updateWalkLine(m.s);

    trackInfoAcc += dt;
    trackGlowT += dt;
    if (trackInfoAcc >= 0.1) {
      trackInfoAcc = 0;
      updateTrackText(m);
      /* 追踪高亮 0.55–0.95 缓慢呼吸（共享 hot 材质，仅在追踪期间改写） */
      var hot = TW.Materials && TW.Materials.highlight ? TW.Materials.highlight() : null;
      if (hot) hot.emissiveIntensity = 0.3 + 0.08 * Math.sin(trackGlowT * 1.6);
    }
  }

  /* ========== 5 个动作特写 ========== */

  function findStationGroup(stationId) {
    for (var i = 0; i < stationList.length; i++) {
      if (stationList[i].id === stationId) return stationList[i].group;
    }
    var reg = registry || (TW.Line && TW.Line.registry);
    if (reg && Array.isArray(reg.stations)) {
      for (var j = 0; j < reg.stations.length; j++) {
        if (reg.stations[j].id === stationId) {
          return reg.stations[j].group || reg.stations[j].object || null;
        }
      }
    }
    return null;
  }

  /* flip 动作兜底：找工位内名称含 flip/翻转 的子组（不含工位本身） */
  function findFlipGroup(stationId) {
    var g = findStationGroup(stationId);
    if (!g) return null;
    var found = null;
    g.traverse(function (o) {
      if (found || o === g) return;
      var nm = (o.name || '').toLowerCase();
      if (nm.indexOf('flip') >= 0 || nm.indexOf('翻转') >= 0) found = o;
    });
    return found;
  }

  function nameMatches(obj, key) {
    var nm = (obj.name || '').toLowerCase();
    if (!nm) return false;
    var aliases = REF_ALIAS[key] || [key.toLowerCase()];
    for (var i = 0; i < aliases.length; i++) {
      if (nm.indexOf(aliases[i]) >= 0) return true;
    }
    return false;
  }

  function collectRefs(stationId) {
    var refs = {};
    var group = findStationGroup(stationId);
    if (!group) return refs;

    var src = group.userData && group.userData.refs;
    if (src) {
      Object.keys(src).forEach(function (k) {
        var v = src[k];
        var o = (v && v.isObject3D) ? v : (v && v.object && v.object.isObject3D ? v.object : null);
        if (o) refs[k] = o;
      });
    }

    var keys = Object.keys(REF_ALIAS);
    group.traverse(function (o) {
      keys.forEach(function (k) {
        if (refs[k]) return;
        if (nameMatches(o, k)) refs[k] = o;
      });
    });

    /* userData.parts 兜底 */
    var parts = group.userData && group.userData.parts;
    if (Array.isArray(parts)) {
      parts.forEach(function (p) {
        if (!p) return;
        var mesh = p.mesh || p.object;
        var key = p.key || p.refKey;
        if (mesh && mesh.isObject3D && key && !refs[key]) refs[key] = mesh;
      });
    }
    return refs;
  }

  function findAGV() {
    var reg = registry || (TW.Line && TW.Line.registry);
    if (reg) {
      if (reg.agv && reg.agv.isObject3D) return reg.agv;
      if (reg.agvs && reg.agvs.length && reg.agvs[0].isObject3D) return reg.agvs[0];
    }
    var r = resolveRoot();
    if (!r) return null;
    var byName = null;
    if (r.getObjectByName) {
      byName = r.getObjectByName('AGV') || r.getObjectByName('agv');
    }
    if (byName) return byName;
    var byLayer = null;
    r.traverse(function (o) {
      if (byLayer) return;
      if (o.userData && o.userData.layer === 'agv' && o.type === 'Group') byLayer = o;
    });
    return byLayer;
  }

  /* 查找列端桁架（userData.kind==='truss'），命中后缓存，避免每帧 traverse */
  function findTruss() {
    if (trussCache && trussCache.group && trussCache.group.parent) return trussCache;
    var r = resolveRoot();
    if (!r) return null;
    var found = null;
    r.traverse(function (o) {
      if (found) return;
      if (o.userData && o.userData.kind === 'truss' && o.type === 'Group') found = o;
    });
    if (found) {
      trussCache = { group: found, refs: (found.userData && found.userData.refs) || {} };
      return trussCache;
    }
    return null;
  }

  /* 驱动桁架搬运翻转段工件：小车 + 抓手 + 吊柱 + 夹指协同，让"桁架吊着工件"物理可见。
     - 有工件：trolley/gripHead 沿 z 跟随工件走行，gripHead 下降到工件上方，吊柱伸缩连接，夹指夹紧；
     - 无工件：全部缓动回驻车（小车 z=0、抓手 y=2.52 抬起、夹指张开、吊柱缩短）。
     - 动作特写接管抓手升降期间（actionOnStation('TF')）让渡 gripHead.y，但 z/吊柱/夹指仍由本函数驱动。 */
  function updateTruss(dt) {
    var tc = findTruss();
    if (!tc || !tc.refs) return;
    var refs = tc.refs;
    var d = isFiniteNum(dt) ? dt : 0;
    var fseg = getFlipSegS();

    /* 几何常量（与 models.js buildTransferTruss 对齐） */
    var TROLLEY_BOTTOM_Y = 2.62;  // 小车底：trolley 中心 2.71 - 半高 0.09
    var GRIP_TOP_HALF = 0.03;     // 抓手顶板半高 0.06/2
    var GRIP_PARK_Y = 2.52;       // 抓手驻车高度

    var target = null;
    for (var i = 0; i < modules.length; i++) {
      var mm = modules[i];
      if (!mm.group) continue;
      if (mm.s < fseg.north || mm.s > fseg.south) continue;
      if (!target || mm.s > target.s) target = mm;
    }

    var actionHere = actionOnStation('TF');
    var trolley = refs.trolley;
    var gripHead = refs.gripHead;
    var mast = refs.mast;
    var fL = refs.gripFingerL, fR = refs.gripFingerR;

    /* 伸缩吊柱：上端贴小车底，下端贴抓手顶板，长度随抓手升降变化 */
    var syncMast = function () {
      if (!mast || !gripHead) return;
      var topY = gripHead.position.y + GRIP_TOP_HALF;
      var len = TROLLEY_BOTTOM_Y - topY;
      mast.position.z = gripHead.position.z;
      mast.position.y = (TROLLEY_BOTTOM_Y + topY) / 2;
      mast.scale.y = Math.max(0.01, len);
    };

    if (target) {
      var t = clamp((target.s - fseg.north) / (fseg.south - fseg.north), 0, 1);
      var gripZ = -3 + 6 * t;
      if (trolley) trolley.position.z = gripZ;
      if (gripHead) {
        gripHead.position.z = gripZ;                              /* 抓手跟随小车走行 */
        if (!actionHere) gripHead.position.y = 1.0 + FLIP_LIFT * Math.sin(Math.PI * t);
      }
      syncMast();
      if (fL) fL.position.x = -0.105;   /* 夹指夹紧：抱住模组 x 两侧（半宽 0.10） */
      if (fR) fR.position.x = 0.105;
    } else {
      var k = Math.min(1, d * 4);
      if (trolley) trolley.position.z += (0 - trolley.position.z) * k;
      if (gripHead) {
        gripHead.position.z += (0 - gripHead.position.z) * k;
        if (!actionHere) gripHead.position.y += (GRIP_PARK_Y - gripHead.position.y) * k;
      }
      syncMast();
      if (fL) fL.position.x = -0.13;    /* 夹指松开（驻车张开） */
      if (fR) fR.position.x = 0.13;
    }
  }

  /* 记录 refs 原始变换，便于复位 */
  function snapshotRefs(refs) {
    var snap = [];
    Object.keys(refs).forEach(function (k) {
      var o = refs[k];
      if (!o || !o.isObject3D) return;
      snap.push({
        obj: o,
        pos: { x: o.position.x, y: o.position.y, z: o.position.z },
        rot: { x: o.rotation.x, y: o.rotation.y, z: o.rotation.z }
      });
    });
    return snap;
  }

  function resetRefs(snap) {
    if (!snap) return;
    snap.forEach(function (s) {
      s.obj.position.set(s.pos.x, s.pos.y, s.pos.z);
      s.obj.rotation.set(s.rot.x, s.rot.y, s.rot.z);
    });
  }

  /* 单轴往返补间（去 -> 回），dur 为总时长
     注：当前 TWEEN 版本 .delay()/.chain() 不稳定，改用 setTimeout + repeat/yoyo
     延迟启动时捕获 action.token，action 被 reset 后不再触发，避免设备错位 */
  function pulse(obj, field, axis, delta, dur, delay, tweens) {
    if (!obj || !window.TWEEN) return;
    var target = obj[field];
    if (!target || !isFiniteNum(target[axis])) return;
    var half = Math.max(80, Math.round(dur / 2));
    var token = action && action.token;

    var startFn = function () {
      if (!action || action.token !== token) return;   /* 动作已切换/复位，放弃 */
      var start = target[axis];
      var props = {};
      props[axis] = start + delta;
      var t = new TWEEN.Tween(target).to(props, half)
        .easing(TWEEN.Easing.Quadratic.InOut)
        .repeat(1).yoyo(true);
      t.start();
      if (tweens) tweens.push(t);
    };

    if (delay && delay > 0) {
      setTimeout(startFn, delay);
    } else {
      startFn();
    }
  }

  /* 单轴单向补间（去不回），用于需要保压停顿 / 多段时序的动作；
     与 pulse 同样用 setTimeout + token 校验，规避 TWEEN .delay()/.chain() 不稳定 */
  function slideTo(obj, field, axis, delta, dur, delay, tweens) {
    if (!obj || !window.TWEEN) return;
    var target = obj[field];
    if (!target || !isFiniteNum(target[axis])) return;
    var d = Math.max(60, Math.round(dur));
    var token = action && action.token;
    var startFn = function () {
      if (!action || action.token !== token) return;
      var start = target[axis];
      var props = {};
      props[axis] = start + delta;
      var t = new TWEEN.Tween(target).to(props, d)
        .easing(TWEEN.Easing.Quadratic.InOut);
      t.start();
      if (tweens) tweens.push(t);
    };
    if (delay && delay > 0) {
      setTimeout(startFn, delay);
    } else {
      startFn();
    }
  }

  function focusStation(stationId) {
    if (TW.Scene && typeof TW.Scene.focusStation === 'function') {
      try { TW.Scene.focusStation(stationId); } catch (e) { /* 忽略 */ }
    }
  }

  function saveCamera() {
    if (TW.Scene && typeof TW.Scene.getCameraState === 'function') {
      return safeGet(function () { return TW.Scene.getCameraState(); }, null);
    }
    return null;
  }

  function restoreCamera(cam) {
    if (!cam) return;
    if (TW.Scene && typeof TW.Scene.restoreCameraState === 'function') {
      try { TW.Scene.restoreCameraState(cam); return; } catch (e) { /* 尝试兜底 */ }
    }
    /* 兜底：直接写回相机与控制器目标（若 Scene 暴露） */
    var camera = TW.Scene && (TW.Scene.camera || (TW.Scene.getCamera && safeGet(function () { return TW.Scene.getCamera(); }, null)));
    var controls = TW.Scene && (TW.Scene.controls || (TW.Scene.getControls && safeGet(function () { return TW.Scene.getControls(); }, null)));
    if (camera && cam.position) {
      camera.position.set(cam.position.x, cam.position.y, cam.position.z);
      if (controls && cam.target) {
        controls.target.set(cam.target.x, cam.target.y, cam.target.z);
        if (controls.update) controls.update();
      }
    }
  }

  function clearActionTimer() {
    if (action && action.timer) {
      clearTimeout(action.timer);
      action.timer = null;
    }
  }

  /* 停止/复位当前动作；keepCamera 用于切换到新动作前 */
  function resetAction(keepCamera) {
    if (!action) return;
    clearActionTimer();
    if (window.TWEEN && action.tweens) {
      action.tweens.forEach(function (tw) {
        if (tw && tw.stop) { try { tw.stop(); } catch (e) { /* 忽略 */ } }
      });
    }
    resetRefs(action.snap);
    action = null;
    syncFxPause();
    if (!keepCamera) {
      restoreCamera(actionCam);
      actionCam = null;
    }
  }

  var actionCam = null;

  function finishAction(token) {
    if (!action || action.token !== token) return;
    resetAction(false);
  }

  function playAction(key) {
    if (!inited) init();
    var def = C.actionByKey(key);
    if (!def) { toast('未知动作：' + key); return false; }

    /* 先完整复位上一个动作（含相机），再保存当前机位并聚焦新工位 */
    if (action) resetAction(false);

    actionCam = saveCamera();
    focusStation(def.station);

    var refs = collectRefs(def.station);
    if (key === 'agvDock') refs._agv = findAGV();
    if (key === 'flip' && !refs.flipClamp && !refs.flipRing) {
      refs._flipGroup = findFlipGroup(def.station);
    }
    if (key === 'flip') {
      /* 把桁架抓手/小车/吊柱/夹指纳入本次动作 refs，便于复位；走行/吊柱伸缩仍由 updateTruss 接管 */
      var _tc = findTruss();
      if (_tc && _tc.refs) {
        if (_tc.refs.gripHead) refs._trussGripHead = _tc.refs.gripHead;
        if (_tc.refs.trolley) refs._trussTrolley = _tc.refs.trolley;
        if (_tc.refs.mast) refs._trussMast = _tc.refs.mast;
        if (_tc.refs.gripFingerL) refs._trussGripFingerL = _tc.refs.gripFingerL;
        if (_tc.refs.gripFingerR) refs._trussGripFingerR = _tc.refs.gripFingerR;
      }
    }
    var snap = snapshotRefs(refs);
    var tweens = [];
    var dur = isFiniteNum(def.dur) ? def.dur : 4000;

    /* 先建立本次动作会话：pulse 的延迟启动需要比对 token，
       若在 pulse 之后才赋值 action，token 会取到 null 导致延迟脉冲永不触发 */
    var token = {};
    action = { key: key, def: def, snap: snap, tweens: tweens, token: token, timer: null };

    if (key === 'sortTurn') {
      pulse(refs.turntable, 'rotation', 'y', Math.PI, dur, 0, tweens);
      pulse(refs.pusher, 'position', 'z', 0.15, dur * 0.6, dur * 0.2, tweens);
    } else if (key === 'trayLoad' || key === 'lowerBracket' || key === 'posBusbar' || key === 'negBusbar') {
      /* 取放类：抓手下降 0.18m 取放 */
      pulse(refs.gripper, 'position', 'y', -0.18, dur * 0.7, 0, tweens);
    } else if (key === 'cellInsert') {
      pulse(refs.cellTray, 'position', 'y', 0.20, dur * 0.6, 0, tweens);
      pulse(refs.pressHead, 'position', 'y', -0.10, dur * 0.6, dur * 0.25, tweens);
    } else if (key === 'clampPress' || key === 'posInsul' || key === 'negInsul') {
      /* 压装类：取放头取料→放料，压头快速下降→保压→快速回程（非瞬上瞬下） */
      var pressAmp = (key === 'clampPress') ? -0.12 : -0.08;
      var pressHead = refs.pressHead;
      var hasPick = !!(refs.pickHead);

      if (hasPick) {
        var ph = refs.pickHead;
        var dy = -0.10;       // 取 / 放升降量
        var dx = 0.70;        // 料仓 → 压装位 X 位移
        var dz = -0.30;       // 料仓 → 压装位 Z 位移
        /* 取料：下降 → 回升 */
        slideTo(ph, 'position', 'y',  dy, dur * 0.12, 0,         tweens);
        slideTo(ph, 'position', 'y', -dy, dur * 0.12, dur * 0.12, tweens);
        /* 走行到压装位上方：X + Z 联动 */
        slideTo(ph, 'position', 'x',  dx, dur * 0.16, dur * 0.26, tweens);
        slideTo(ph, 'position', 'z',  dz, dur * 0.16, dur * 0.26, tweens);
        /* 放料：下降 → 回升 */
        slideTo(ph, 'position', 'y',  dy, dur * 0.12, dur * 0.44, tweens);
        slideTo(ph, 'position', 'y', -dy, dur * 0.12, dur * 0.58, tweens);
        /* 回程到料仓上方 */
        slideTo(ph, 'position', 'x', -dx, dur * 0.18, dur * 0.72, tweens);
        slideTo(ph, 'position', 'z', -dz, dur * 0.18, dur * 0.72, tweens);
      }

      /* 压头：快速下降 20% → 保压 60% → 快速回程 20% */
      var pressStart = hasPick ? dur * 0.50 : dur * 0.10;
      var pressPhase = hasPick ? dur * 0.40 : dur * 0.80;
      var downT = Math.max(80, Math.round(pressPhase * 0.20));
      var holdT = Math.max(0, Math.round(pressPhase * 0.60));
      var upT   = Math.max(80, Math.round(pressPhase * 0.20));
      if (pressHead) {
        slideTo(pressHead, 'position', 'y',  pressAmp, downT, pressStart,                tweens);
        slideTo(pressHead, 'position', 'y', -pressAmp, upT,   pressStart + downT + holdT, tweens);
      }
    } else if (key === 'posWeld' || key === 'negWeld') {
      /* 焊接类：焊头 XY 扫描 + 下压 */
      pulse(refs.weldHead, 'position', 'y', -0.06, dur * 0.4, dur * 0.1, tweens);
      pulse(refs.weldHead, 'position', 'x', 0.08, dur * 0.5, dur * 0.15, tweens);
      pulse(refs.weldHead, 'position', 'z', 0.04, dur * 0.6, dur * 0.2, tweens);
      if (refs.gantry) {
        pulse(refs.gantry, 'position', 'x', 0.08, dur * 0.5, dur * 0.15, tweens);
      }
    } else if (key === 'flip') {
      var fingersOK = !!(refs.flipFingerL && refs.flipFingerR);
      var bothFlip = !!(refs.flipClamp && refs.flipRing && refs.flipClamp !== refs.flipRing);
      var flipObj = refs.flipClamp || refs.flipRing || refs._flipGroup;
      if (fingersOK) {
        /* 时序（全部用 slideTo/pulse 的 delay=内部 setTimeout + token 校验，
           不使用 TWEEN .delay()/.chain()）：
           t=0    夹爪夹紧（指块向 0 各移 0.03）+ 桁架抓手头降到工作位 y=1.0
           t=300  翻转环/夹爪绕 x 转 π（1s，yoyo 回 0）
           t=1400 夹爪松开（指块回原位） */
        slideTo(refs.flipFingerL, 'position', 'z',  0.03, 250, 0,    tweens);
        slideTo(refs.flipFingerR, 'position', 'z', -0.03, 250, 0,    tweens);
        var gh = refs._trussGripHead;
        if (gh) {
          var ghDy = 1.0 - gh.position.y;
          if (Math.abs(ghDy) > 1e-4) slideTo(gh, 'position', 'y', ghDy, 300, 0, tweens);
        }
        if (bothFlip) {
          pulse(refs.flipClamp, 'rotation', 'x', Math.PI, 1000, 300, tweens);
          pulse(refs.flipRing,  'rotation', 'x', Math.PI, 1000, 300, tweens);
        } else {
          pulse(flipObj, 'rotation', 'x', Math.PI, 1000, 300, tweens);
        }
        slideTo(refs.flipFingerL, 'position', 'z', -0.03, 250, 1400, tweens);
        slideTo(refs.flipFingerR, 'position', 'z',  0.03, 250, 1400, tweens);
      } else if (bothFlip) {
        pulse(refs.flipClamp, 'rotation', 'x', Math.PI, dur, 0, tweens);
        pulse(refs.flipRing,  'rotation', 'x', Math.PI, dur, 0, tweens);
      } else {
        pulse(flipObj, 'rotation', 'x', Math.PI, dur, 0, tweens);
      }
    } else if (key === 'agvDock') {
      /* 从停靠位 x≈3.2 驶到缓存线端部 x≈4.6，形成可见对接行程 */
      pulse(refs._agv, 'position', 'x', 1.4, dur, 0, tweens);
    }

    syncFxPause();     // 动作特写期间不暂停视觉层（皮带继续走）

    if (!snap.length) {
      /* refs 缺失：仍然聚焦并提示 */
      toast('该工位未暴露动画部件，仅聚焦：' + def.name);
    }

    /* 无 TWEEN 时仍按 dur 自动复位 */
    action.timer = setTimeout(function () { finishAction(token); }, dur + 60);

    if (TW.Bus && TW.Bus.emit) {
      TW.Bus.emit('action:play', { key: key, name: def.name, desc: def.desc });
    }
    return true;
  }

  /* ========== 状态广播 ========== */

  function getState() {
    if (!inited) init();
    var outModules = [];
    for (var i = 0; i < modules.length; i++) {
      var m = modules[i];
      var sid = null;
      if (m.targetIdx >= 0 && m.targetIdx < stationList.length) sid = stationList[m.targetIdx].id;
      outModules.push({
        id: m.id,
        s: m.s,
        state: m.state,
        stationId: sid
      });
    }
    return {
      running: running,
      speed: speed,
      scenario: scenario.key,
      scenarioCT: scenarioCT,
      lineCT: scenarioCT,
      measuredCT: measuredCT,
      bottleneck: '正极/负极焊接 35s',
      balance: C.BALANCE,
      output: output,
      wip: modules.length,
      oee: C.SIM.oee,
      trackedId: trackedId,
      simTime: simTime,
      modules: outModules
    };
  }

  function broadcast(dt) {
    var st = getState();
    for (var i = 0; i < updateListeners.length; i++) {
      try { updateListeners[i](st); } catch (e) { console.error('[Sim] onUpdate', e); }
    }
    broadcastAcc += dt;
    var hz = C.SIM.kpiHz || 4;
    if (broadcastAcc >= 1 / hz) {
      broadcastAcc = 0;
      refreshModulePicker(st);
      if (TW.Bus && TW.Bus.emit) TW.Bus.emit('sim:state', st);
    }
  }

  /* 在制模组选择器：列表按 id+工位签名变化才重建，避免打断用户选择 */
  function stationNameById(id) {
    for (var i = 0; i < stationList.length; i++) {
      if (stationList[i].id === id) return stationList[i].name;
    }
    return id || '在途';
  }

  function refreshModulePicker(st) {
    var sel = document.getElementById('module-select');
    if (!sel) return;
    var ms = (st && st.modules) || [];
    var sig = ms.map(function (m) { return m.id + ':' + (m.stationId || '-'); }).join(',');
    if (sig !== pickerSig) {
      pickerSig = sig;
      var prev = sel.value;
      sel.innerHTML = '';
      if (!ms.length) {
        var empty = document.createElement('option');
        empty.value = '';
        empty.textContent = '无在制模组';
        sel.appendChild(empty);
      } else {
        ms.forEach(function (m) {
          var opt = document.createElement('option');
          opt.value = String(m.id);
          opt.textContent = '模组 #' + m.id + ' · ' +
            (m.stationId ? stationNameById(m.stationId) : '在途');
          sel.appendChild(opt);
        });
      }
      if (prev) {
        for (var i = 0; i < sel.options.length; i++) {
          if (sel.options[i].value === prev) { sel.value = prev; break; }
        }
      }
    }
    if (trackedId !== null) sel.value = String(trackedId);
    var btn = document.getElementById('btn-track-selected');
    if (btn) btn.disabled = ms.length === 0;
  }

  /* ========== 对外控制 ========== */

  function init(reg) {
    var incoming = reg || (TW.Line && TW.Line.registry) || null;
    if (incoming) registry = incoming;

    if (inited) {
      /* registry 迟到（先用兜底折线跑了起来）：重排线路与工位，保留产量/在制 */
      if (incoming && incoming !== lastReg) {
        lastReg = incoming;
        setupRoute();
        setupStations();
        remapModules();
        setupFX();
      }
      bindDOM();
      return true;
    }

    lastReg = registry;
    setupRoute();
    setupStations();
    resolveRoot();
    createInitialModules();
    setupFX();
    measuredCT = scenarioCT;
    bindDOM();
    inited = true;
    return true;
  }

  function start() {
    if (!inited) init();
    running = true;
    syncFxPause();
    if (TW.Bus && TW.Bus.emit) TW.Bus.emit('sim:state', getState());
  }

  function pause() {
    running = false;
    syncFxPause();
  }

  function toggle() {
    if (running) pause(); else start();
    return running;
  }

  function isRunning() { return running; }

  function setSpeed(x) {
    var v = Number(x);
    if (!isFinite(v)) return speed;
    /* 仅接受预设档位，其余归一化到最近档 */
    if (SPEEDS.indexOf(v) < 0) {
      var best = SPEEDS[0], bd = Infinity;
      SPEEDS.forEach(function (s) {
        var d = Math.abs(s - v);
        if (d < bd) { bd = d; best = s; }
      });
      v = best;
    }
    speed = v;
    return speed;
  }

  function getSpeed() { return speed; }

  function setScenario(key) {
    var sc = C.scenarioByKey(key);
    if (!sc) return false;
    scenario = sc;
    scenarioCT = sc.ct;
    /* 重置测速平滑，不重置产量/在制品 */
    measuredCT = sc.ct;
    ctSamples = [];
    lastOfflineTime = null;
    if (TW.Bus && TW.Bus.emit) TW.Bus.emit('sim:state', getState());
    return true;
  }

  function getScenario() { return scenario; }
  function getScenarioCT() { return scenarioCT; }

  function onUpdate(cb) {
    if (typeof cb !== 'function') return function () {};
    updateListeners.push(cb);
    return function () {
      var i = updateListeners.indexOf(cb);
      if (i >= 0) updateListeners.splice(i, 1);
    };
  }

  /* ========== DOM 绑定 ========== */

  function bindDOM() {
    if (domBound) return;
    domBound = true;

    var bar = document.getElementById('action-buttons');
    if (bar) {
      var btns = bar.querySelectorAll('button[data-action]');
      Array.prototype.forEach.call(btns, function (btn) {
        btn.addEventListener('click', function () {
          playAction(btn.getAttribute('data-action'));
        });
      });
    }

    var close = document.getElementById('btn-track-close');
    if (close) close.addEventListener('click', function () { untrack(); });

    var sel = document.getElementById('module-select');
    var trackBtn = document.getElementById('btn-track-selected');
    if (trackBtn) {
      trackBtn.addEventListener('click', function () {
        if (sel && sel.value) track(sel.value);
        else toast('暂无在制模组');
      });
    }
  }

  /* ========== 启动绑定（DOM 已就绪时） ========== */

  if (document.readyState !== 'loading') {
    bindDOM();
  } else {
    document.addEventListener('DOMContentLoaded', bindDOM);
  }

  /* ========== 契约导出 ========== */
  return {
    init: init,
    start: start,
    pause: pause,
    toggle: toggle,
    isRunning: isRunning,
    setSpeed: setSpeed,
    getSpeed: getSpeed,
    setScenario: setScenario,
    getScenario: getScenario,
    getScenarioCT: getScenarioCT,
    step: step,
    track: track,
    untrack: untrack,
    playAction: playAction,
    getState: getState,
    onUpdate: onUpdate,
    update: update
  };
})();
