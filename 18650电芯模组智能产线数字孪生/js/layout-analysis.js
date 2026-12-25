/* ============================================================
 * layout-analysis.js — 布局形态评估（方案级）
 * 目的：回答"双列蛇形是否最优"，并给出可执行的压缩建议
 * 说明：本模块只做方案级比较（中心线行程 / 包络占地 / 转向与
 *       翻转次数 / 上下线口关系 / 维修可达性），不替代 PQFactory
 *       的干涉扫描与整线节拍仿真。
 * 对外契约：
 *   TW.LayoutEval.init()
 *   TW.LayoutEval.open() / close() / isOpen()
 *   TW.LayoutEval.showGhost(on) / toggleGhost()
 *   TW.LayoutEval.getRecommendation() -> { travel, saved, pct }
 * ============================================================ */
window.TW = window.TW || {};

TW.LayoutEval = (function () {
  let bound = false;
  let ghostOn = false;
  let ghostGroup = null;

  const COMPACT_ROUTE = [
    { x: 1.6, z: 2.0 },
    { x: 15.0, z: 2.0 },
    { x: 15.0, z: 8.0 },
    { x: 3.2, z: 8.0 }
  ];

  function byId(id) { return document.getElementById(id); }

  function label(text, sub, width, color) {
    const w = 320, h = 128;
    const c = document.createElement('canvas');
    c.width = w; c.height = h;
    const g = c.getContext('2d');
    g.fillStyle = 'rgba(10,26,42,0.92)';
    g.strokeStyle = color || '#4c9bd6';
    g.lineWidth = 3;
    const r = 14;
    g.beginPath();
    g.moveTo(r, 2);
    g.lineTo(w - r, 2); g.quadraticCurveTo(w - 2, 2, w - 2, r);
    g.lineTo(w - 2, h - r); g.quadraticCurveTo(w - 2, h - 2, w - r, h - 2);
    g.lineTo(r, h - 2); g.quadraticCurveTo(2, h - 2, 2, h - r);
    g.lineTo(2, r); g.quadraticCurveTo(2, 2, r, 2);
    g.closePath();
    g.fill();
    g.stroke();
    g.fillStyle = '#e8f3fd';
    g.font = 'bold 44px "Microsoft YaHei", sans-serif';
    g.textAlign = 'center';
    g.fillText(text, w / 2, sub ? 58 : 78);
    if (sub) {
      g.fillStyle = '#8fb4d4';
      g.font = '26px "Microsoft YaHei", sans-serif';
      g.fillText(sub, w / 2, 98);
    }
    const tex = new THREE.CanvasTexture(c);
    tex.needsUpdate = true;
    const mat = new THREE.SpriteMaterial({ map: tex, transparent: true, depthTest: false });
    const sp = new THREE.Sprite(mat);
    sp.scale.set(width || 1.6, (width || 1.6) * h / w, 1);
    sp.userData.noPick = true;
    return sp;
  }

  function dashedLine(points, color, y) {
    const pts = points.map(function (p) { return new THREE.Vector3(p.x, y || 1.02, p.z); });
    const geo = new THREE.BufferGeometry().setFromPoints(pts);
    const mat = new THREE.LineDashedMaterial({
      color: color,
      dashSize: 0.30,
      gapSize: 0.18,
      transparent: true,
      opacity: 0.95,
      depthTest: false
    });
    const line = new THREE.Line(geo, mat);
    line.computeLineDistances();
    line.renderOrder = 9;
    line.userData.noPick = true;
    return line;
  }

  function buildGhost() {
    const scene = TW.Scene && TW.Scene.scene;
    if (!scene) return null;

    const g = new THREE.Group();
    g.name = '布局优化建议叠层';

    const reg = TW.Line && TW.Line.registry;
    const route = (reg && reg.route) ? reg.route : [
      { x: 1.6, z: 2.0 }, { x: 15.0, z: 2.0 },
      { x: 15.0, z: 8.0 }, { x: 3.2, z: 8.0 }
    ];

    g.add(dashedLine(route, 0xff8a4a, 1.04));
    g.add(dashedLine(COMPACT_ROUTE, 0x4ce08a, 1.10));

    const cur = label('现行 31.2 m', '桁架直跨，无 U 型弯', 1.9, '#ff8a4a');
    cur.position.set(8.0, 2.42, 2.0);
    g.add(cur);

    const cmp = label('目标 31.2 m', '已并入现行', 2.3, '#4ce08a');
    cmp.position.set(8.6, 1.92, 8.0);
    g.add(cmp);

    /* 冗余段标注：本版已压缩首尾空行程，无剩余冗余段，故不再绘制红色示意 */

    scene.add(g);
    return g;
  }

  function removeGhost() {
    if (!ghostGroup) return;
    const scene = TW.Scene && TW.Scene.scene;
    if (scene) scene.remove(ghostGroup);
    ghostGroup.traverse(function (o) {
      if (o.geometry) o.geometry.dispose();
      if (o.material) {
        if (o.material.map) o.material.map.dispose();
        o.material.dispose();
      }
    });
    ghostGroup = null;
  }

  function showGhost(on) {
    ghostOn = !!on;
    if (ghostOn) {
      removeGhost();
      ghostGroup = buildGhost();
      if (TW.Scene && TW.Scene.setView) TW.Scene.setView('overview', true);
    } else {
      removeGhost();
    }
    const btn = byId('btn-layout-ghost');
    if (btn) {
      btn.classList.toggle('active', ghostOn);
      btn.textContent = ghostOn ? '隐藏 3D 建议' : '在 3D 中显示建议';
    }
  }

  function toggleGhost() { showGhost(!ghostOn); }

  /* ---------------- 面板 ---------------- */

  function renderTable() {
    const host = byId('layout-table');
    const E = TW.Config.LAYOUT_EVAL;
    if (!host || !E) return;

    const stateText = {
      current: '现行',
      recommend: '推荐',
      backup: '备选',
      rejected: '不选'
    };

    let html = '';
    html += '<div class="le-row le-head">' +
      '<span class="le-name">方案</span>' +
      '<span>占地㎡</span><span>行程m</span><span>翻转</span><span>状态</span></div>';

    E.schemes.forEach(function (s) {
      const cls = 'le-row le-' + s.state;
      html += '<div class="' + cls + '">' +
        '<span class="le-name" title="' + s.verdict + '">' + s.name + '</span>' +
        '<span>' + s.footprint.toFixed(1) + '</span>' +
        '<span>' + s.travel.toFixed(1) + '</span>' +
        '<span>' + s.flips + '</span>' +
        '<span class="le-state">' + (stateText[s.state] || '') + '</span>' +
        '</div>';
    });

    host.innerHTML = html;

    const detail = byId('layout-detail');
    if (detail) {
      detail.innerHTML = E.schemes.map(function (s) {
        const cls = s.state === 'recommend' ? 'le-note recommend'
          : (s.state === 'rejected' ? 'le-note rejected' : 'le-note');
        return '<div class="' + cls + '"><b>' + s.name + '</b>' +
          '<span>AGV 端：' + s.agvEnd + ' · 维修：' + s.access + ' · 风险：' + s.risk + '</span>' +
          '<span>' + s.verdict + '</span></div>';
      }).join('');
    }

    const concl = byId('layout-conclusion');
    if (concl) concl.textContent = E.conclusion;
    const caveat = byId('layout-caveat');
    if (caveat) caveat.textContent = E.caveat;
    const note = byId('layout-note');
    if (note) note.textContent = E.note;
  }

  function open() {
    renderTable();
    document.body.classList.add('layout-mode');
    const p = byId('layout-panel');
    if (p) p.classList.remove('hidden');
    if (TW.Scene && TW.Scene.setView) TW.Scene.setView('overview', true);
  }

  function close() {
    document.body.classList.remove('layout-mode');
    const p = byId('layout-panel');
    if (p) p.classList.add('hidden');
    showGhost(false);
  }

  function isOpen() {
    const p = byId('layout-panel');
    return !!(p && !p.classList.contains('hidden'));
  }

  function init() {
    if (bound) return;
    bound = true;

    const btn = byId('btn-layout');
    if (btn) btn.addEventListener('click', function () {
      if (isOpen()) close(); else open();
    });

    const closeBtn = byId('btn-layout-close');
    if (closeBtn) closeBtn.addEventListener('click', close);

    const ghostBtn = byId('btn-layout-ghost');
    if (ghostBtn) ghostBtn.addEventListener('click', toggleGhost);

    renderTable();

    window.addEventListener('keydown', function (ev) {
      if (ev.key === 'Escape' && isOpen()) close();
    });
  }

  function getRecommendation() {
    const E = TW.Config.LAYOUT_EVAL || {};
    return {
      currentTravel: E.current ? E.current.travel : 31.2,
      compactTravel: E.compact ? E.compact.travel : 31.2,
      saved: E.compact ? E.compact.saved : 0,
      pct: E.compact ? E.compact.pct : 0
    };
  }

  return {
    init: init,
    open: open,
    close: close,
    isOpen: isOpen,
    showGhost: showGhost,
    toggleGhost: toggleGhost,
    getRecommendation: getRecommendation,
    renderTable: renderTable
  };
})();
