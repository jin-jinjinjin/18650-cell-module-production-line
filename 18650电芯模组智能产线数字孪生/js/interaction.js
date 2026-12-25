/* ============================================================
 * interaction.js — 拾取 / 图层显隐 / 三级拆解 / 中文标签
 *                  零件信息卡 / 自制夹具库 / 选中高亮
 * 契约：window.TW.Interaction
 * 依赖：TW.Config / TW.Materials / TW.Models(parts) / TW.Scene
 *       TW.Line.registry / TW.Sim(可选) / TW.Fixtures(可选)
 * 约束：经典 script，无 ES Module；不改他人文件；不新增依赖。
 * ============================================================ */
(function () {
  'use strict';

  window.TW = window.TW || {};

  var V3 = THREE.Vector3;

  /* ---------- 常量（几何参数为交互侧演示值，非工艺数据） ---------- */
  var CLICK_MAX_MOVE = 5;        // 指针位移阈值（px）
  var PART_TWEEN = 600;          // 单部件爆炸时长（ms）
  var PART_STAGGER = 25;         // 部件错峰（ms）
  var ZONE_TWEEN = 500;          // L2 分区外移时长（ms）
  var LABEL_MAX = 80;            // 零件标签上限
  var PART_LABEL_SIZE = [0.16, 0.045];
  var ZONE_LABEL_SIZE = [0.34, 0.095];
  var FIXTURE_SPIN = 0.35;       // 转台角速度 rad/s

  /* L2 分区外移向量（北列 -Z，南列 +Z，折返 +X+Y） */
  var ZONE_OFFSET = {
    infeed:   [0, 0, -0.5],
    positive: [0, 0, -0.5],
    fold:     [0.5, 0.3, 0],
    negative: [0, 0, 0.5],
    outfeed:  [0, 0, 0.5]
  };

  /* ---------- 模块状态 ---------- */
  var registry = null;
  var level = 1;
  var selectedStationId = null;
  var layerState = {};
  var partState = { stationId: null, ordered: [], explodedCount: 0 };
  var partLabels = [];
  var zoneLabels = [];
  var highlightRecs = [];
  var playState = null;
  var bound = false;
  var pointerBound = false;
  var downPos = null;
  var lastHoverAt = 0;
  var raycaster = new THREE.Raycaster();
  var ndc = new THREE.Vector2();

  /* 夹具库展示状态 */
  var fixture = {
    open: false,
    group: null,
    rotator: null,
    holder: null,
    model: null,
    currentId: null,
    raf: 0,
    lastRaf: 0,
    lastBusAt: 0,
    busOff: null
  };

  /* ============================================================
   * 通用工具
   * ============================================================ */
  function getRegistry() {
    if (window.TW.Line && TW.Line.registry) return TW.Line.registry;
    return registry;
  }

  function getRoot() {
    var reg = getRegistry();
    return (reg && reg.root) ? reg.root : null;
  }

  function sceneCtx() {
    var S = window.TW.Scene;
    if (!S) return null;
    if (S.ctx) return S.ctx;
    if (typeof S.getContext === 'function') { try { return S.getContext(); } catch (e) {} }
    return null;
  }

  function getScene() {
    var S = window.TW.Scene;
    if (S && S.scene) return S.scene;
    var ctx = sceneCtx();
    if (ctx && ctx.scene) return ctx.scene;
    var root = getRoot();
    if (root && root.parent && root.parent.isScene) return root.parent;
    return null;
  }

  function getCamera() {
    var S = window.TW.Scene;
    if (!S) return null;
    if (S.camera) return S.camera;
    if (typeof S.getCamera === 'function') { try { return S.getCamera(); } catch (e) {} }
    if (S.ctx && S.ctx.camera) return S.ctx.camera;
    var ctx = sceneCtx();
    if (ctx && ctx.camera) return ctx.camera;
    return null;
  }

  function getCanvas() {
    var S = window.TW.Scene;
    if (S && S.renderer && S.renderer.domElement) return S.renderer.domElement;
    if (S && typeof S.getRenderer === 'function') {
      try {
        var r = S.getRenderer();
        if (r && r.domElement) return r.domElement;
      } catch (e) {}
    }
    return document.querySelector('#viewport canvas');
  }

  function toast(msg) {
    if (window.TW.UI && typeof TW.UI.toast === 'function') {
      try { TW.UI.toast(msg); return; } catch (e) {}
    }
    var el = document.getElementById('toast');
    if (!el) return;
    el.textContent = msg;
    el.classList.add('show');
    clearTimeout(el._twTimer);
    el._twTimer = setTimeout(function () { el.classList.remove('show'); }, 1800);
  }

  function readVec(v) {
    if (!v) return null;
    if (v.isVector3) return v.clone();
    if (Array.isArray(v)) return new V3(Number(v[0]) || 0, Number(v[1]) || 0, Number(v[2]) || 0);
    if (typeof v === 'object' && 'x' in v) {
      return new V3(Number(v.x) || 0, Number(v.y) || 0, Number(v.z) || 0);
    }
    return null;
  }

  function homePosOf(obj) {
    if (!obj.userData) obj.userData = {};
    if (!obj.userData._homePos) obj.userData._homePos = obj.position.clone();
    return obj.userData._homePos;
  }

  function stopPosTween(obj) {
    if (!obj || !obj.userData) return;
    var tw = obj.userData._tw;
    if (tw) { try { tw.stop(); } catch (e) {} }
    obj.userData._tw = null;
  }

  function tweenPosition(obj, target, dur, delay, onDone) {
    stopPosTween(obj);
    if (!window.TWEEN) {
      obj.position.copy(target);
      if (onDone) onDone();
      return null;
    }
    var from = obj.position.clone();
    var proxy = { t: 0 };
    var tw = new TWEEN.Tween(proxy)
      .to({ t: 1 }, dur)
      .delay(delay || 0)
      .easing(TWEEN.Easing.Quadratic.Out)
      .onUpdate(function () { obj.position.lerpVectors(from, target, proxy.t); })
      .onComplete(function () {
        obj.position.copy(target);
        obj.userData._tw = null;
        if (onDone) onDone();
      });
    obj.userData._tw = tw;
    tw.start();
    return tw;
  }

  function stationList() {
    var reg = getRegistry();
    var arr = reg && reg.stations;
    if (arr && !Array.isArray(arr)) {
      arr = Object.keys(arr).map(function (k) {
        var v = arr[k];
        if (v && v.group) return v;
        return { id: k, group: v };
      });
    }
    var list = (arr || []).filter(function (s) { return s && s.group; });
    if (!list.length) {
      var root = reg && reg.root;
      if (root) {
        root.children.forEach(function (child) {
          if (child.userData && child.userData.stationId) {
            list.push({ id: child.userData.stationId, group: child });
          }
        });
      }
    }
    return list;
  }

  function getStation(id) {
    if (!id) return null;
    var list = stationList();
    for (var i = 0; i < list.length; i++) {
      if (list[i].id === id) return list[i];
    }
    return null;
  }

  function stationCfg(id) {
    if (window.TW.Config && TW.Config.stationById) {
      try { return TW.Config.stationById(id); } catch (e) {}
    }
    return null;
  }

  function markersArray() {
    var reg = getRegistry();
    var out = [];
    /* 优先使用 layout 提供的 5 个分区标线组，避免抬升整片地面网格 */
    if (reg && Array.isArray(reg.zones) && reg.zones.length) {
      reg.zones.forEach(function (z) {
        if (z && z.group && z.group.isObject3D) out.push(z.group);
      });
      if (out.length) return out;
    }
    function push(v) {
      if (!v) return;
      if (v.isObject3D) { if (out.indexOf(v) < 0) out.push(v); return; }
      if (Array.isArray(v)) { v.forEach(push); return; }
      if (typeof v === 'object') { Object.keys(v).forEach(function (k) { push(v[k]); }); }
    }
    if (reg && reg.markers) push(reg.markers);
    var root = reg && reg.root;
    if (root) {
      root.traverse(function (o) {
        if (o === root || !o.userData || o.userData.layer !== 'markers') return;
        if (out.indexOf(o) >= 0) return;
        var nested = false;
        var p = o.parent;
        while (p) {
          if (out.indexOf(p) >= 0) { nested = true; break; }
          p = p.parent;
        }
        if (!nested) out.push(o);
      });
    }
    return out;
  }

  /* ============================================================
   * 图层显隐
   * ============================================================ */
  function applyLayer(node, key, visible) {
    if (!node) return false;
    if (node.userData && node.userData.layer === key) {
      node.visible = !!visible;
      return true;
    }
    var hit = false;
    var kids = node.children || [];
    for (var i = 0; i < kids.length; i++) {
      if (applyLayer(kids[i], key, visible)) hit = true;
    }
    return hit;
  }

  function setLayer(key, visible) {
    layerState[key] = !!visible;
    var root = getRoot();
    if (!root) return;
    var kids = root.children || [];
    for (var i = 0; i < kids.length; i++) {
      applyLayer(kids[i], key, !!visible);
    }
  }

  /* ============================================================
   * 高亮（克隆材质，绝不改 TW.Materials 共享材质）
   * ============================================================ */
  function clearHighlight() {
    highlightRecs.forEach(function (rec) {
      try {
        if (rec.mesh.material === rec.cloned) rec.mesh.material = rec.orig;
        if (rec.cloned && rec.cloned.dispose) rec.cloned.dispose();
      } catch (e) {}
    });
    highlightRecs = [];
  }

  function highlightTree(rootObj, color, intensity) {
    clearHighlight();
    if (!rootObj || !rootObj.traverse) return;
    var count = 0;
    rootObj.traverse(function (o) {
      if (!o.isMesh || !o.material || count >= 240) return;
      if (Array.isArray(o.material)) return;
      var orig = o.material;
      var cloned = orig.clone();
      if (cloned.emissive && cloned.emissive.setHex) {
        cloned.emissive.setHex(color);
        cloned.emissiveIntensity = intensity;
      }
      o.material = cloned;
      highlightRecs.push({ mesh: o, orig: orig, cloned: cloned });
      count++;
    });
  }

  /* ============================================================
   * 中文 Sprite 标签
   * ============================================================ */
  function roundRectPath(ctx, x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.lineTo(x + w - r, y);
    ctx.arcTo(x + w, y, x + w, y + r, r);
    ctx.lineTo(x + w, y + h - r);
    ctx.arcTo(x + w, y + h, x + w - r, y + h, r);
    ctx.lineTo(x + r, y + h);
    ctx.arcTo(x, y + h, x, y + h - r, r);
    ctx.lineTo(x, y + r);
    ctx.arcTo(x, y, x + r, y, r);
    ctx.closePath();
  }

  function makeLabelSprite(text, worldW, worldH) {
    var cv = document.createElement('canvas');
    cv.width = 512;
    cv.height = 144;
    var ctx = cv.getContext('2d');
    ctx.clearRect(0, 0, 512, 144);
    roundRectPath(ctx, 8, 8, 496, 128, 28);
    ctx.fillStyle = 'rgba(10, 26, 44, 0.92)';
    ctx.fill();
    ctx.lineWidth = 4;
    ctx.strokeStyle = 'rgba(255, 122, 26, 0.82)';
    ctx.stroke();

    var font = 58;
    ctx.font = 'bold ' + font + 'px "Microsoft YaHei", "PingFang SC", sans-serif';
    while (font > 24 && ctx.measureText(text).width > 448) {
      font -= 3;
      ctx.font = 'bold ' + font + 'px "Microsoft YaHei", "PingFang SC", sans-serif';
    }
    ctx.fillStyle = '#ffffff';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, 256, 74);

    var tex = new THREE.CanvasTexture(cv);
    tex.minFilter = THREE.LinearFilter;
    tex.magFilter = THREE.LinearFilter;
    tex.needsUpdate = true;

    var mat = new THREE.SpriteMaterial({
      map: tex,
      depthTest: false,
      transparent: true,
      opacity: 0.96
    });
    var sp = new THREE.Sprite(mat);
    sp.scale.set(worldW || PART_LABEL_SIZE[0], worldH || PART_LABEL_SIZE[1], 1);
    sp.renderOrder = 30;
    return sp;
  }

  function disposeSprite(sp) {
    if (!sp) return;
    if (sp.parent) sp.parent.remove(sp);
    if (sp.material) {
      if (sp.material.map) sp.material.map.dispose();
      sp.material.dispose();
    }
  }

  function labelParent() {
    return getRoot() || getScene();
  }

  function worldToLabelParent(worldVec) {
    var parent = labelParent();
    if (parent) {
      parent.updateMatrixWorld(true);
      parent.worldToLocal(worldVec);
    }
    return worldVec;
  }

  /* ---------- 零件标签 ---------- */
  function clearPartLabels(stationId) {
    var keep = [];
    partLabels.forEach(function (sp) {
      var sid = sp.userData.stationId;
      if (stationId && sid !== stationId) { keep.push(sp); return; }
      if (sp.userData.partRef) sp.userData.partRef._label = null;
      disposeSprite(sp);
    });
    partLabels = keep;
  }

  function addPartLabel(st, part) {
    if (!st || !part || !part.mesh) return null;
    if (part._label) return part._label;
    if (partLabels.length >= LABEL_MAX) return null;

    var finalLocal = homePosOf2(part).add(explodeVecOf(part, st, part._idx || 0));
    var parentObj = part.mesh.parent || st.group;
    parentObj.updateMatrixWorld(true);
    var world = finalLocal.clone();
    parentObj.localToWorld(world);
    world.y += 0.12;                       // 标签在部件上方 0.12m
    world = worldToLabelParent(world);

    var sp = makeLabelSprite(part.name || '零件', PART_LABEL_SIZE[0], PART_LABEL_SIZE[1]);
    sp.position.copy(world);
    sp.userData.partRef = part;
    sp.userData.stationId = st.id;
    var parent = labelParent();
    if (!parent) { disposeSprite(sp); return null; }
    parent.add(sp);
    partLabels.push(sp);
    part._label = sp;
    return sp;
  }

  function removePartLabel(part) {
    if (!part || !part._label) return;
    var sp = part._label;
    var idx = partLabels.indexOf(sp);
    if (idx >= 0) partLabels.splice(idx, 1);
    part._label = null;
    disposeSprite(sp);
  }

  /* ---------- 分区标签（仅 L2） ---------- */
  function clearZoneLabels() {
    zoneLabels.forEach(disposeSprite);
    zoneLabels = [];
  }

  function addZoneLabels() {
    var parent = labelParent();
    if (!parent || !window.TW.Config) return;
    var zones = TW.Config.DIMS.zones || [];
    zones.forEach(function (z) {
      var world = new V3(z.x + z.w / 2, 0.58, z.z + z.d / 2);
      world = worldToLabelParent(world);
      var sp = makeLabelSprite(z.name, ZONE_LABEL_SIZE[0], ZONE_LABEL_SIZE[1]);
      sp.position.copy(world);
      sp.userData.noPick = true;
      parent.add(sp);
      zoneLabels.push(sp);
    });
  }

  /* ============================================================
   * 部件数据与爆炸向量
   * ============================================================ */
  function ensureParts(st) {
    if (!st || !st.group) return [];
    var g = st.group;
    if (!g.userData) g.userData = {};
    var parts = g.userData.parts;
    if (!parts || !parts.length) {
      var regParts = st.parts || (st.userData && st.userData.parts);
      if (regParts && regParts.length) {
        parts = regParts;
        g.userData.parts = parts;
      }
    }
    if ((!parts || !parts.length) && !g.userData._partsDerived) {
      g.userData._partsDerived = true;
      var derived = [];
      g.traverse(function (o) {
        if (o === g) return;
        if (o.userData && o.userData.partName) {
          derived.push({ name: o.userData.partName, func: '', spec: '', mesh: o });
        }
      });
      if (derived.length) {
        parts = derived;
        g.userData.parts = derived;
      }
    }
    if (!parts || !parts.length) return [];

    var usable = [];
    parts.forEach(function (p, i) {
      if (!p || !p.mesh || !p.mesh.isObject3D) return;
      p._idx = i;
      if (!p.home) p.home = p.mesh.position.clone();
      if (p._exploded === undefined) p._exploded = false;
      usable.push(p);
    });
    return usable;
  }

  function homePosOf2(part) {
    var h = readVec(part.home);
    if (h) return h;
    return part.mesh.position.clone();
  }

  function explodeVecOf(part, st, index) {
    if (part._ev) return part._ev;
    var v = readVec(part.explode) || readVec(part.explodeOffset) ||
      readVec(part.mesh.userData && part.mesh.userData.explodeOffset) ||
      readVec(part.mesh.userData && part.mesh.userData.explode);
    if (!v) {
      /* 兜底：按包围盒中心方向向外 0.35–0.6m */
      var dir;
      try {
        st.group.updateMatrixWorld(true);
        var box = new THREE.Box3().setFromObject(part.mesh);
        var c = box.getCenter(new V3());
        st.group.worldToLocal(c);
        dir = c.clone();
        dir.y += 0.05;
        if (dir.length() < 0.08) {
          dir.set(Math.cos(index * 2.399), 0.5, Math.sin(index * 2.399));
        }
        dir.normalize();
        var dist = 0.35 + 0.25 * ((index % 3) / 2);
        v = dir.multiplyScalar(dist);
        v.y = Math.abs(v.y) + 0.05;
      } catch (e) {
        v = new V3(Math.cos(index * 2.399) * 0.45, 0.25, Math.sin(index * 2.399) * 0.45);
      }
    }
    part._ev = v.clone();
    return part._ev;
  }

  function initPartState(st, parts) {
    if (partState.stationId !== st.id) {
      partState = { stationId: st.id, ordered: parts, explodedCount: 0 };
    }
    return partState;
  }

  function explodeOne(st, part, delay) {
    stopPosTween(part.mesh);
    part._exploded = true;
    var target = homePosOf2(part).add(explodeVecOf(part, st, part._idx || 0));
    tweenPosition(part.mesh, target, PART_TWEEN, delay || 0, function () {
      if (part._exploded && partState.stationId === st.id) addPartLabel(st, part);
    });
  }

  function assembleOne(st, part, delay) {
    stopPosTween(part.mesh);
    part._exploded = false;
    removePartLabel(part);
    tweenPosition(part.mesh, homePosOf2(part), 480, delay || 0, null);
  }

  function assembleParts(st, animate) {
    if (!st || !st.group) return;
    var parts = ensureParts(st);
    parts.forEach(function (p, i) {
      stopPosTween(p.mesh);
      p._exploded = false;
      removePartLabel(p);
      if (animate) {
        tweenPosition(p.mesh, homePosOf2(p), 480, i * PART_STAGGER, null);
      } else {
        p.mesh.position.copy(homePosOf2(p));
      }
    });
    if (partState.stationId === st.id) partState.explodedCount = 0;
    clearPartLabels(st.id);
  }

  function assembleAllPartsInstant() {
    stationList().forEach(function (st) {
      var parts = ensureParts(st);
      parts.forEach(function (p) {
        stopPosTween(p.mesh);
        p._exploded = false;
        p.mesh.position.copy(homePosOf2(p));
      });
    });
    clearPartLabels();
    partState = { stationId: null, ordered: [], explodedCount: 0 };
  }

  /* ============================================================
   * 三级拆解
   * ============================================================ */
  function setActiveLevel(n) {
    var list = document.querySelectorAll('#level-buttons button[data-level]');
    for (var i = 0; i < list.length; i++) {
      var on = Number(list[i].dataset.level) === n;
      list[i].classList.toggle('active', on);
    }
  }

  function setHint(text) {
    var el = document.getElementById('explode-hint');
    if (el) el.textContent = text;
  }

  function stopPlayback() {
    if (!playState) return;
    clearInterval(playState.timer);
    playState = null;
    var a = document.getElementById('btn-assemble');
    var b = document.getElementById('btn-disassemble');
    if (a) a.classList.remove('active');
    if (b) b.classList.remove('active');
  }

  function hideInfo() {
    var card = document.getElementById('info-card');
    if (card) card.classList.add('hidden');
  }

  function resetStationsInstant() {
    stationList().forEach(function (st) {
      stopPosTween(st.group);
      st.group.position.copy(homePosOf(st.group));
    });
  }

  function moveStation(st, offset, dur, delay, instant) {
    if (!st || !st.group) return;
    var home = homePosOf(st.group);
    var target = home.clone().add(offset);
    if (instant) {
      stopPosTween(st.group);
      st.group.position.copy(target);
    } else {
      tweenPosition(st.group, target, dur, delay, null);
    }
  }

  function resetMarkersInstant() {
    markersArray().forEach(function (m) {
      stopPosTween(m);
      m.position.copy(homePosOf(m));
    });
  }

  function moveMarkers(offsetY, dur, instant) {
    markersArray().forEach(function (m) {
      var home = homePosOf(m);
      var target = home.clone();
      target.y += offsetY;
      if (instant) {
        stopPosTween(m);
        m.position.copy(target);
      } else {
        tweenPosition(m, target, dur, 0, null);
      }
    });
  }

  function zoneKeyOf(st) {
    var ud = st.group.userData || {};
    if (ud.zone) return ud.zone;
    var cfg = stationCfg(st.id);
    var type = (cfg && cfg.type) || ud.type || '';
    switch (type) {
      case 'sort': case 'tray': return 'infeed';
      case 'flip': return 'fold';
      case 'unload': return 'outfeed';
      case 'busbarNeg': case 'weldNeg': case 'insulNeg': return 'negative';
      default:
        if (type) return 'positive';
        return (cfg && cfg.side === 'S') ? 'negative' : 'positive';
    }
  }

  function enterZoneView() {
    stopPlayback();
    assembleAllPartsInstant();
    clearHighlight();
    hideInfo();
    selectedStationId = null;
    resetStationsInstant();
    resetMarkersInstant();

    level = 2;
    setActiveLevel(2);
    setHint('5 个功能分区外移并抬升；分区名称标线随之上移，选择 L1 可复位。');

    var list = stationList();
    list.forEach(function (st, i) {
      var key = zoneKeyOf(st);
      var off = ZONE_OFFSET[key] || [0, 0, 0];
      moveStation(st, new V3(off[0], off[1], off[2]), ZONE_TWEEN, i * 18, false);
    });
    moveMarkers(0.2, ZONE_TWEEN, false);
    addZoneLabels();
  }

  function resetToLineView() {
    stopPlayback();
    assembleAllPartsInstant();
    clearHighlight();
    hideInfo();
    clearZoneLabels();
    selectedStationId = null;
    level = 1;
    setActiveLevel(1);
    setHint('单击设备进入单机拆解；单击零件查看信息。');

    stationList().forEach(function (st) {
      moveStation(st, new V3(0, 0, 0), 400, 0, false);
    });
    moveMarkers(0, 400, false);
  }

  function exitZonesInstant() {
    clearZoneLabels();
    resetStationsInstant();
    resetMarkersInstant();
  }

  function focusStation(st) {
    var S = window.TW.Scene;
    if (!S) return;
    try {
      if (typeof S.focusStation === 'function') { S.focusStation(st.id); return; }
    } catch (e) {}
    if (st.group && typeof S.focusObject === 'function') {
      try { S.focusObject(st.group, 2.6); } catch (e2) {}
    }
  }

  function explodeParts(st) {
    var parts = ensureParts(st);
    if (!parts.length) {
      var cfg = stationCfg(st.id);
      showInfo({
        name: cfg ? cfg.name : '工位 ' + st.id,
        station: cfg ? cfg.name : '',
        func: cfg ? cfg.desc : '设备模型未提供部件拆解数据。',
        spec: cfg ? ('CT ' + cfg.ct + ' s') : '—'
      });
      toast('该设备未提供部件拆解数据');
      return;
    }
    var state = initPartState(st, parts);
    if (state.explodedCount >= parts.length) return;
    parts.forEach(function (p, i) {
      if (p._exploded) return;
      explodeOne(st, p, i * PART_STAGGER);
    });
    state.explodedCount = parts.length;
  }

  function explodeStation(stationId) {
    var st = getStation(stationId);
    if (!st) { toast('未找到工位 ' + stationId); return; }
    if (selectedStationId && selectedStationId !== st.id) {
      var old = getStation(selectedStationId);
      if (old) assembleParts(old, false);
    }
    stopPlayback();
    exitZonesInstant();
    clearHighlight();
    hideInfo();
    selectedStationId = st.id;
    level = 3;
    setActiveLevel(3);
    setHint('单机拆解：点击部件标签查看名称与参数；可用上一/下一部件单步拆装。');
    highlightTree(st.group, 0xff7a1a, 0.32);
    focusStation(st);
    explodeParts(st);
  }

  function assembleStation(stationId) {
    var id = stationId || selectedStationId;
    var st = getStation(id);
    if (!st) { toast('请先单击设备选择工位'); return; }
    stopPlayback();
    assembleParts(st, true);
  }

  function ensureL3Station() {
    if (level !== 3 || !selectedStationId) {
      toast('请先单击设备进入单机拆解');
      return null;
    }
    var st = getStation(selectedStationId);
    if (!st) { toast('当前工位不可用'); return null; }
    return st;
  }

  function stepNext() {
    var st = ensureL3Station();
    if (!st) return;
    var parts = ensureParts(st);
    if (!parts.length) { toast('该设备未提供部件拆解数据'); return; }
    var state = initPartState(st, parts);
    if (state.explodedCount >= parts.length) { toast('已全部拆解'); return; }
    var part = parts[state.explodedCount];
    explodeOne(st, part, 0);
    state.explodedCount += 1;
  }

  function stepPrev() {
    var st = ensureL3Station();
    if (!st) return;
    var parts = ensureParts(st);
    if (!parts.length) { toast('该设备未提供部件拆解数据'); return; }
    var state = initPartState(st, parts);
    if (state.explodedCount <= 0) { toast('已全部装配'); return; }
    var part = parts[state.explodedCount - 1];
    assembleOne(st, part, 0);
    state.explodedCount -= 1;
  }

  function startPlayback(dir) {
    if (playState) { stopPlayback(); return; }
    var st = ensureL3Station();
    if (!st) return;
    var parts = ensureParts(st);
    if (!parts.length) { toast('该设备未提供部件拆解数据'); return; }
    var state = initPartState(st, parts);
    if (dir === 'assemble' && state.explodedCount === 0) { toast('已全部装配'); return; }
    if (dir === 'disassemble' && state.explodedCount >= parts.length) { toast('已全部拆解'); return; }

    var btn = document.getElementById(dir === 'assemble' ? 'btn-assemble' : 'btn-disassemble');
    if (btn) btn.classList.add('active');

    playState = {
      dir: dir,
      timer: setInterval(function () {
        if (!playState) return;
        var s = ensureL3Station();
        if (!s) { stopPlayback(); return; }
        if (dir === 'assemble') {
          if (partState.explodedCount <= 0) { stopPlayback(); return; }
          stepPrev();
        } else {
          if (partState.explodedCount >= partState.ordered.length) { stopPlayback(); return; }
          stepNext();
        }
      }, 60)
    };
  }

  function setLevel(n) {
    n = Number(n);
    if (n === 1) { resetToLineView(); return; }
    if (n === 2) { enterZoneView(); return; }
    if (n === 3) {
      if (!selectedStationId) {
        toast('请先单击设备进入单机拆解');
        return;
      }
      explodeStation(selectedStationId);
    }
  }

  /* ============================================================
   * 信息卡
   * ============================================================ */
  function isFixturePart(part, data) {
    if (!part) return false;
    if (part.isFixture || part.category === 'fixture' || part.type === 'fixture') return true;
    if (typeof data.type === 'string' && data.type.indexOf('夹具') >= 0) return true;
    var fixtures = (window.TW.Config && TW.Config.FIXTURES) || [];
    for (var i = 0; i < fixtures.length; i++) {
      if (fixtures[i].name === part.name) return true;
    }
    return false;
  }

  function showInfo(data) {
    data = data || {};
    var card = document.getElementById('info-card');
    var titleEl = document.getElementById('info-title');
    var bodyEl = document.getElementById('info-body');
    if (!card || !titleEl || !bodyEl) return;

    var name = data.name || '零件';
    titleEl.textContent = name;
    bodyEl.innerHTML = '';

    function row(k, v) {
      if (v === undefined || v === null || v === '') return;
      var d = document.createElement('div');
      d.className = 'info-row';
      var kk = document.createElement('span');
      kk.className = 'k';
      kk.textContent = k;
      var vv = document.createElement('span');
      vv.className = 'v';
      vv.textContent = String(v);
      d.appendChild(kk);
      d.appendChild(vv);
      bodyEl.appendChild(d);
    }

    var typeText = data.type || (isFixturePart(data.part, data) ? '自制夹具' : '设备部件');

    row('名称', name);
    row('所属设备', data.station || '—');
    row('参数', data.spec || '—');
    row('类型', typeText);

    if (data.func) {
      var f = document.createElement('div');
      f.className = 'info-func';
      f.textContent = '功能：' + data.func;
      bodyEl.appendChild(f);
    }

    card.classList.remove('hidden');
  }

  /* ============================================================
   * 拾取
   * ============================================================ */
  function inspectObject(obj) {
    var chain = [];
    var n = obj;
    while (n) {
      if (n.userData && n.userData.noPick) return { blocked: true };
      chain.push(n);
      n = n.parent;
    }

    var partRef = null;
    var partName = null;
    var partNode = null;
    var stationId = null;
    var moduleUd = null;
    var moduleNode = null;

    chain.forEach(function (node) {
      var ud = node.userData;
      if (!ud) return;
      if (!partRef && ud.partRef) partRef = ud.partRef;
      if (!partName && ud.partName) { partName = ud.partName; partNode = node; }
      if (!stationId && ud.stationId) stationId = ud.stationId;
      if (!moduleUd && ud.isModule) { moduleUd = ud; moduleNode = node; }
    });

    var station = getStation(stationId);

    var part = partRef;
    if (!part && partName) {
      var parts = station ? ensureParts(station) : [];
      for (var i = 0; i < parts.length; i++) {
        if (parts[i].name === partName || parts[i].mesh === partNode) { part = parts[i]; break; }
      }
      if (!part) {
        part = { name: partName, mesh: partNode, func: '', spec: '' };
      }
    }

    return {
      blocked: false,
      part: part || null,
      partNode: partNode,
      station: station,
      stationId: stationId,
      moduleUd: moduleUd,
      moduleNode: moduleNode
    };
  }

  function pickHits(ev) {
    var camera = getCamera();
    var canvas = getCanvas();
    var root = getRoot();
    if (!camera || !canvas || !root) return [];
    var rect = canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return [];
    ndc.x = ((ev.clientX - rect.left) / rect.width) * 2 - 1;
    ndc.y = -((ev.clientY - rect.top) / rect.height) * 2 + 1;
    raycaster.setFromCamera(ndc, camera);
    try {
      return raycaster.intersectObjects(root.children, true);
    } catch (e) {
      return [];
    }
  }

  function handlePartClick(info) {
    var part = info.part;
    if (!part) return;
    var cfg = info.station ? stationCfg(info.station.id) : null;
    showInfo({
      name: part.name || '零件',
      station: cfg ? cfg.name : (info.station ? info.station.id : ''),
      func: part.func || (cfg ? cfg.desc : ''),
      spec: part.spec || (cfg ? ('CT ' + cfg.ct + ' s') : ''),
      part: part,
      type: part.type && part.type !== 'fixture' ? part.type : ''
    });
    if (part.mesh) highlightTree(part.mesh, 0xe8730c, 0.5);
  }

  function handleModuleClick(info) {
    var ud = info.moduleUd || {};
    var id = ud.moduleId || ud.trackId || ud.id || (info.moduleNode && info.moduleNode.name);
    if (!id) return;
    if (window.TW.Sim && typeof TW.Sim.track === 'function') {
      try { TW.Sim.track(id); return; } catch (e) {}
    }
    toast('仿真模块未就绪，暂无法追踪模组 ' + id);
  }

  function handleClick(hits) {
    if (!hits.length) return;

    /* 取最靠近相机的"可拾取"命中：跳过传送带/地面等无语义网格 */
    var info = null;
    for (var i = 0; i < hits.length; i++) {
      var cand = inspectObject(hits[i].object);
      if (cand.blocked) continue;
      if (cand.moduleUd || cand.part || cand.station) { info = cand; break; }
    }
    if (!info) return;

    /* 1) 在制模组：优先追踪 */
    if (info.moduleUd) { handleModuleClick(info); return; }

    /* 2) 零件：L3 且同一设备时看信息；否则先进入该设备的拆解 */
    if (info.part) {
      var sameStation = info.station && info.station.id === selectedStationId;
      if (level >= 3 && sameStation) { handlePartClick(info); return; }
      if (info.station) { explodeStation(info.station.id); return; }
      handlePartClick(info);
      return;
    }

    /* 3) 设备：L1 点击播放工序动画特写（聚焦 + 设备动作）；L2/L3 拆解 */
    if (info.station) {
      if (level <= 1) { playStationAction(info.station.id); return; }
      explodeStation(info.station.id); return;
    }
  }

  /* 播放工位工序动画特写（从 C.ACTIONS 中按 station 查找） */
  function playStationAction(stationId) {
    if (!stationId) return;
    var actions = (window.C && C.ACTIONS) || (TW && TW.Config && TW.Config.ACTIONS) || [];
    var act = null;
    for (var i = 0; i < actions.length; i++) {
      if (actions[i].station === stationId) { act = actions[i]; break; }
    }
    if (act && TW.Sim && typeof TW.Sim.playAction === 'function') {
      try { TW.Sim.playAction(act.key); } catch (e) { /* 忽略 */ }
    } else if (TW.Sim && typeof TW.Sim.playAction === 'function') {
      /* 无专用动作时仍聚焦 */
      if (TW.Scene && typeof TW.Scene.focusStation === 'function') {
        try { TW.Scene.focusStation(stationId); } catch (e) { /* 忽略 */ }
      }
    }
  }

  function isClickable(obj) {
    var info = inspectObject(obj);
    if (info.blocked) return false;
    return !!(info.part || info.station || info.moduleUd);
  }

  function onPointerDown(ev) {
    if (fixture.open) return;
    if (ev.pointerType === 'mouse' && ev.button !== 0) return;
    downPos = { x: ev.clientX, y: ev.clientY };
  }

  function onPointerUp(ev) {
    if (fixture.open) { downPos = null; return; }
    var d = downPos;
    downPos = null;
    if (!d) return;
    var dx = ev.clientX - d.x;
    var dy = ev.clientY - d.y;
    if (Math.sqrt(dx * dx + dy * dy) >= CLICK_MAX_MOVE) return;
    handleClick(pickHits(ev));
  }

  function onPointerMove(ev) {
    if (fixture.open || downPos) return;
    var now = Date.now();
    if (now - lastHoverAt < 90) return;
    lastHoverAt = now;
    var canvas = getCanvas();
    if (!canvas) return;
    var hits = pickHits(ev);
    var hit = false;
    for (var i = 0; i < hits.length; i++) {
      if (isClickable(hits[i].object)) { hit = true; break; }
    }
    canvas.style.cursor = hit ? 'pointer' : '';
  }

  function attachPointer() {
    if (pointerBound) return;
    var host = document.getElementById('viewport');
    if (!host) return;
    pointerBound = true;
    host.addEventListener('pointerdown', onPointerDown);
    host.addEventListener('pointerup', onPointerUp);
    host.addEventListener('pointermove', onPointerMove);
  }

  /* ============================================================
   * 自制夹具库
   * ============================================================ */
  function isSharedMaterial(mat) {
    if (!mat || !window.TW.Materials) return false;
    try {
      var all = TW.Materials.all ? TW.Materials.all() : {};
      var keys = Object.keys(all);
      for (var i = 0; i < keys.length; i++) {
        if (all[keys[i]] === mat) return true;
      }
    } catch (e) {}
    return false;
  }

  function disposeTree(rootObj, disposeMaterials) {
    if (!rootObj || !rootObj.traverse) return;
    rootObj.traverse(function (o) {
      if (o.geometry && typeof o.geometry.dispose === 'function') o.geometry.dispose();
      if (disposeMaterials && o.material) {
        var mats = Array.isArray(o.material) ? o.material : [o.material];
        mats.forEach(function (m) {
          if (m && !isSharedMaterial(m) && typeof m.dispose === 'function') m.dispose();
        });
      }
    });
  }

  function buildFixtureStage() {
    var scene = getScene();
    if (!scene) { toast('三维场景未就绪，无法打开夹具库'); return null; }

    var g = new THREE.Group();
    g.name = '自制夹具展示台';
    g.position.set(9, 0, 4.65);

    var rotator = new THREE.Group();
    var disc = new THREE.Mesh(
      new THREE.CylinderGeometry(0.9, 0.9, 0.06, 48),
      TW.Materials.get('dark')
    );
    disc.position.y = 0.03;
    rotator.add(disc);

    var holder = new THREE.Group();
    holder.position.y = 0.15;
    rotator.add(holder);

    g.add(rotator);

    var grid = new THREE.GridHelper(2.6, 26, TW.Config.COLORS.grid, TW.Config.COLORS.grid);
    grid.position.y = 0.003;
    if (grid.material) {
      grid.material.transparent = true;
      grid.material.opacity = 0.55;
    }
    g.add(grid);

    scene.add(g);
    fixture.group = g;
    fixture.rotator = rotator;
    fixture.holder = holder;
    return g;
  }

  function buildFixtureList() {
    var host = document.getElementById('fixture-list');
    if (!host) return;
    host.innerHTML = '';
    var fixtures = (window.TW.Config && TW.Config.FIXTURES) || [];
    fixtures.forEach(function (f) {
      var item = document.createElement('div');
      item.className = 'fixture-item';
      item.dataset.fixture = f.id;
      var b = document.createElement('b');
      b.textContent = f.id;
      var span = document.createElement('span');
      span.textContent = f.name;
      item.appendChild(b);
      item.appendChild(span);
      item.addEventListener('click', function () { selectFixture(f.id); });
      host.appendChild(item);
    });
  }

  function updateFixtureInfo(f) {
    var nameEl = document.getElementById('fixture-name');
    var metaEl = document.getElementById('fixture-meta');
    if (!nameEl || !metaEl) return;
    nameEl.textContent = f.id + ' · ' + f.name;
    metaEl.innerHTML = '';
    [['功能', f.func], ['参数', f.spec], ['材料', f.material], ['工艺', f.process]].forEach(function (kv) {
      if (!kv[1]) return;
      var d = document.createElement('div');
      var k = document.createElement('span');
      k.className = 'k';
      k.textContent = kv[0] + '：';
      var v = document.createElement('span');
      v.textContent = kv[1];
      d.appendChild(k);
      d.appendChild(v);
      metaEl.appendChild(d);
    });
  }

  function removeFixtureModel() {
    if (!fixture.model) return;
    if (fixture.holder) fixture.holder.remove(fixture.model);
    /* 夹具材质来自 TW.Materials，只释放几何，不释放共享材质 */
    disposeTree(fixture.model, false);
    fixture.model = null;
  }

  function selectFixture(id) {
    if (!fixture.open) return;
    var f = (window.TW.Config && TW.Config.fixtureById) ? TW.Config.fixtureById(id) : null;
    if (!f) return;
    if (fixture.currentId === id && fixture.model) {
      updateFixtureInfo(f);
      markFixtureActive(id);
      return;
    }
    removeFixtureModel();
    fixture.currentId = id;

    var model = null;
    if (window.TW.Fixtures && typeof TW.Fixtures.get === 'function') {
      try { model = TW.Fixtures.get(id); } catch (e) { model = null; }
    }
    if (!model) {
      model = new THREE.Mesh(
        new THREE.BoxGeometry(0.42, 0.42, 0.42),
        TW.Materials.get('warn')
      );
      model.position.y = 0.21;
      toast('夹具模型暂缺，显示占位方块（' + f.id + '）');
    }
    fixture.model = model;
    if (fixture.holder) fixture.holder.add(model);

    updateFixtureInfo(f);
    markFixtureActive(id);

    if (window.TW.Scene && typeof TW.Scene.focusObject === 'function' && fixture.group) {
      try { TW.Scene.focusObject(fixture.group, 2.4); } catch (e) {}
    }
  }

  function markFixtureActive(id) {
    var host = document.getElementById('fixture-list');
    if (!host) return;
    var items = host.querySelectorAll('.fixture-item');
    for (var i = 0; i < items.length; i++) {
      items[i].classList.toggle('active', items[i].dataset.fixture === id);
    }
  }

  function rotateStage(sec) {
    if (!fixture.rotator) return;
    fixture.rotator.rotation.y += FIXTURE_SPIN * sec;
  }

  function startFixtureLoop() {
    if (window.TW.Bus && typeof TW.Bus.on === 'function') {
      fixture.busOff = TW.Bus.on('frame', function (dt) {
        if (!fixture.open) return;
        fixture.lastBusAt = Date.now();
        var sec = Number(dt) || 0;
        if (sec > 0.5) sec = sec / 1000;
        if (sec > 0) rotateStage(sec);
      });
    }
    /* Bus 无 frame 事件时用 rAF 兜底 */
    function tick(now) {
      if (!fixture.open) return;
      var gap = fixture.lastRaf ? now - fixture.lastRaf : 0;
      fixture.lastRaf = now;
      if (!fixture.lastBusAt || now - fixture.lastBusAt > 500) {
        rotateStage(Math.min(gap / 1000, 0.06));
      }
      fixture.raf = requestAnimationFrame(tick);
    }
    fixture.lastRaf = 0;
    fixture.raf = requestAnimationFrame(tick);
  }

  function openFixtureLibrary() {
    if (fixture.open) return;
    fixture.open = true;
    document.body.classList.add('fixture-mode');

    var root = getRoot();
    if (root) root.visible = false;

    stopPlayback();
    clearHighlight();
    hideInfo();

    var panel = document.getElementById('fixture-panel');
    var info = document.getElementById('fixture-info');
    if (panel) panel.classList.remove('hidden');
    if (info) info.classList.remove('hidden');

    fixture.currentId = null;
    buildFixtureStage();
    buildFixtureList();
    var first = ((window.TW.Config && TW.Config.FIXTURES) || [])[0];
    if (first) selectFixture(first.id);
    startFixtureLoop();
  }

  function closeFixtureLibrary() {
    if (!fixture.open) return;
    fixture.open = false;

    if (fixture.raf) { cancelAnimationFrame(fixture.raf); fixture.raf = 0; }
    if (fixture.busOff) { try { fixture.busOff(); } catch (e) {} fixture.busOff = null; }

    removeFixtureModel();
    if (fixture.group) {
      var scene = getScene();
      if (scene) scene.remove(fixture.group);
      disposeTree(fixture.group, true);
      fixture.group = null;
      fixture.rotator = null;
      fixture.holder = null;
    }

    document.body.classList.remove('fixture-mode');
    var panel = document.getElementById('fixture-panel');
    var info = document.getElementById('fixture-info');
    if (panel) panel.classList.add('hidden');
    if (info) info.classList.add('hidden');

    var root = getRoot();
    if (root) root.visible = true;

    fixture.currentId = null;
    if (window.TW.Scene && typeof TW.Scene.setView === 'function') {
      try { TW.Scene.setView('overview'); } catch (e) {}
    }
  }

  /* ============================================================
   * DOM 绑定
   * ============================================================ */
  function bindDOM() {
    if (bound) return;
    bound = true;

    var layerHost = document.getElementById('layer-list');
    if (layerHost) {
      layerHost.addEventListener('change', function (ev) {
        var inp = ev.target;
        if (inp && inp.dataset && inp.dataset.layer) {
          setLayer(inp.dataset.layer, inp.checked);
        }
      });
    }

    var levels = document.getElementById('level-buttons');
    if (levels) {
      levels.addEventListener('click', function (ev) {
        var btn = ev.target && ev.target.closest ? ev.target.closest('button[data-level]') : null;
        if (!btn) return;
        setLevel(Number(btn.dataset.level));
      });
    }

    var btnAssemble = document.getElementById('btn-assemble');
    if (btnAssemble) btnAssemble.addEventListener('click', function () { startPlayback('assemble'); });

    var btnDisassemble = document.getElementById('btn-disassemble');
    if (btnDisassemble) btnDisassemble.addEventListener('click', function () { startPlayback('disassemble'); });

    var btnPrev = document.getElementById('btn-part-prev');
    if (btnPrev) btnPrev.addEventListener('click', function () { stopPlayback(); stepPrev(); });

    var btnNext = document.getElementById('btn-part-next');
    if (btnNext) btnNext.addEventListener('click', function () { stopPlayback(); stepNext(); });

    var btnFixtures = document.getElementById('btn-fixtures');
    if (btnFixtures) btnFixtures.addEventListener('click', openFixtureLibrary);

    var btnFixtureBack = document.getElementById('btn-fixture-back');
    if (btnFixtureBack) btnFixtureBack.addEventListener('click', closeFixtureLibrary);

    var btnInfoClose = document.getElementById('btn-info-close');
    if (btnInfoClose) {
      btnInfoClose.addEventListener('click', function () {
        hideInfo();
        clearHighlight();
      });
    }

    /* 不绑定 #view-bar：由主控绑定 */
  }

  function initBases() {
    stationList().forEach(function (st) { homePosOf(st.group); });
    markersArray().forEach(function (m) { homePosOf(m); });
  }

  function init(reg) {
    if (reg) registry = reg;
    if (!registry && window.TW.Line) registry = TW.Line.registry || null;

    if (!window.TW.Config) return;

    (TW.Config.LAYERS || []).forEach(function (l) {
      if (layerState[l.key] === undefined) layerState[l.key] = l.on !== false;
    });

    initBases();
    bindDOM();
    attachPointer();

    level = 1;
    setActiveLevel(1);
    setHint('单击设备进入单机拆解；单击零件查看信息。');
  }

  /* ============================================================
   * 对外契约
   * ============================================================ */
  TW.Interaction = {
    init: init,
    setLayer: setLayer,
    setLevel: setLevel,
    explodeStation: explodeStation,
    assembleStation: assembleStation,
    stepNext: stepNext,
    stepPrev: stepPrev,
    showInfo: showInfo,
    openFixtureLibrary: openFixtureLibrary,
    closeFixtureLibrary: closeFixtureLibrary,
    getLevel: function () { return level; },
    getSelectedStation: function () { return selectedStationId; }
  };
})();
