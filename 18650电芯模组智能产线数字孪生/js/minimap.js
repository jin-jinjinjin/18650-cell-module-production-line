/* ============================================================
 * minimap.js — 布局雷达（2D 小地图）
 * 作用：随时知道"我在产线的哪个位置"，并可点选工位跳转
 * 契约：
 *   TW.Minimap.init()
 *   TW.Minimap.update()
 *   TW.Minimap.setVisible(on)
 * ============================================================ */
window.TW = window.TW || {};

TW.Minimap = (function () {
  let canvas = null;
  let ctx = null;
  let wrap = null;
  let bound = false;
  let acc = 0;
  let visible = true;

  const W = 208;
  const H = 116;
  const PAD = 9;
  const TOP = 14;

  function worldToMap(x, z, sx, sz, ox, oz) {
    return { x: ox + x * sx, y: oz + z * sz };
  }

  function create() {
    if (wrap) return;

    wrap = document.createElement('div');
    wrap.id = 'minimap-panel';
    wrap.innerHTML = '<div class="mm-head"><span>布局雷达</span><span class="mm-tag">18.0 × 9.3 m</span></div>';

    canvas = document.createElement('canvas');
    canvas.id = 'minimap';
    canvas.width = W * 2;
    canvas.height = H * 2;
    canvas.style.width = W + 'px';
    canvas.style.height = H + 'px';
    wrap.appendChild(canvas);
    document.body.appendChild(wrap);

    ctx = canvas.getContext('2d');
    ctx.scale(2, 2);

    canvas.addEventListener('click', onCanvasClick);
    canvas.addEventListener('mousemove', function (ev) {
      const hit = pickStation(ev);
      canvas.style.cursor = hit ? 'pointer' : 'default';
    });

    bound = true;
  }

  function layoutParams() {
    const sx = (W - PAD * 2) / 18.0;
    const sz = (H - PAD - TOP - 4) / 9.3;
    return { sx: sx, sz: sz, ox: PAD, oz: TOP + (H - TOP - PAD - 9.3 * sz) / 2 };
  }

  function pickStation(ev) {
    if (!TW.Config || !TW.Config.STATIONS) return null;
    const r = canvas.getBoundingClientRect();
    const mx = ev.clientX - r.left;
    const my = ev.clientY - r.top;
    const p = layoutParams();
    let best = null;
    let bestD = 999;
    for (let i = 0; i < TW.Config.STATIONS.length; i++) {
      const st = TW.Config.STATIONS[i];
      const m = worldToMap(st.x, st.z, p.sx, p.sz, p.ox, p.oz);
      const d = Math.hypot(m.x - mx, m.y - my);
      if (d < bestD) { bestD = d; best = st; }
    }
    return (bestD <= 11) ? best : null;
  }

  function onCanvasClick(ev) {
    const st = pickStation(ev);
    if (!st) return;
    if (TW.Scene && TW.Scene.focusStation) TW.Scene.focusStation(st.id);
    if (TW.Bus) TW.Bus.emit('ui:toast', '跳转工位：' + st.name);
  }

  function draw() {
    if (!ctx) return;
    const C = TW.Config;
    const p = layoutParams();

    ctx.clearRect(0, 0, W, H);
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, W, H);

    /* 场地包络：白底 + 细灰线 */
    ctx.strokeStyle = '#cfd5d9';
    ctx.lineWidth = 1;
    ctx.strokeRect(p.ox, p.oz, 16 * p.sx, 10.4 * p.sz);
    ctx.fillStyle = '#fbfcfd';
    ctx.fillRect(p.ox, p.oz, 16 * p.sx, 10.4 * p.sz);

    /* 物流路线 */
    const reg = TW.Line && TW.Line.registry;
    const route = (reg && reg.route) ? reg.route : [];
    if (route.length > 1) {
      ctx.beginPath();
      for (let i = 0; i < route.length; i++) {
        const m = worldToMap(route[i].x, route[i].z, p.sx, p.sz, p.ox, p.oz);
        if (i === 0) ctx.moveTo(m.x, m.y); else ctx.lineTo(m.x, m.y);
      }
      ctx.strokeStyle = '#4a5055';
      ctx.lineWidth = 1.2;
      ctx.stroke();
    }

    /* 工位点：深灰描边 + 白色填充 */
    for (let i = 0; i < C.STATIONS.length; i++) {
      const st = C.STATIONS[i];
      const m = worldToMap(st.x, st.z, p.sx, p.sz, p.ox, p.oz);
      ctx.beginPath();
      ctx.arc(m.x, m.y, st.bottleneck ? 3.2 : 2.5, 0, Math.PI * 2);
      ctx.fillStyle = '#ffffff';
      ctx.fill();
      ctx.strokeStyle = '#4a5055';
      ctx.lineWidth = st.bottleneck ? 1.8 : 1.1;
      ctx.stroke();
      if (st.bottleneck) {
        ctx.beginPath();
        ctx.arc(m.x, m.y, 5.4, 0, Math.PI * 2);
        ctx.strokeStyle = 'rgba(74, 80, 85, 0.35)';
        ctx.lineWidth = 1;
        ctx.stroke();
      }
    }

    /* 相机位置与视向 */
    const cam = TW.Scene && TW.Scene.camera;
    const ctr = TW.Scene && TW.Scene.controls;
    if (cam && ctr) {
      const cm = worldToMap(cam.position.x, cam.position.z, p.sx, p.sz, p.ox, p.oz);
      const fx = ctr.target.x - cam.position.x;
      const fz = ctr.target.z - cam.position.z;
      const len = Math.hypot(fx, fz) || 1;
      const ux = fx / len;
      const uz = fz / len;
      ctx.beginPath();
      ctx.moveTo(cm.x, cm.y);
      ctx.lineTo(cm.x + ux * 13 - uz * 4.2, cm.y + uz * 13 + ux * 4.2);
      ctx.lineTo(cm.x + ux * 13 + uz * 4.2, cm.y + uz * 13 - ux * 4.2);
      ctx.closePath();
      ctx.fillStyle = 'rgba(232, 115, 12, 0.18)';
      ctx.fill();
      ctx.strokeStyle = '#e8730c';
      ctx.lineWidth = 1;
      ctx.stroke();

      ctx.beginPath();
      ctx.arc(cm.x, cm.y, 2.2, 0, Math.PI * 2);
      ctx.fillStyle = '#e8730c';
      ctx.fill();
    }

    /* 指北 */
    ctx.fillStyle = '#6b7278';
    ctx.font = '8px Consolas, monospace';
    ctx.fillText('N', W - 12, 11);
    ctx.beginPath();
    ctx.moveTo(W - 9, 13);
    ctx.lineTo(W - 11, 18);
    ctx.lineTo(W - 7, 18);
    ctx.closePath();
    ctx.fill();
  }

  function init() {
    create();
    draw();
  }

  function update(dt) {
    if (!visible) return;
    acc += (dt || 0);
    if (acc < 0.1) return;
    acc = 0;
    draw();
  }

  function setVisible(on) {
    visible = !!on;
    if (wrap) wrap.style.display = visible ? '' : 'none';
  }

  return {
    init: init,
    update: update,
    setVisible: setVisible,
    isBound: function () { return bound; }
  };
})();
