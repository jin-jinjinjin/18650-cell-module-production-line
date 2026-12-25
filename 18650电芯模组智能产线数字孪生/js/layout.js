/* ============================================================
 * layout.js — 整线装配与分区标线
 * 输出 TW.Line 注册表（契约见 Task 3）：
 *   build(scene) -> registry
 *   registry: root / stations / zones / conveyors / fences / racks /
 *             agv / markers / constraint / route / routeLength / layerMap
 *   stationByS(s) / stationAt(x,z)
 * 坐标唯一来源：TW.Config.DIMS / TW.Config.STATIONS。
 * ============================================================ */
window.TW = window.TW || {};

TW.Line = (function () {
  const C = TW.Config.COLORS;
  const D = TW.Config.DIMS;

  function mat(name) {
    return TW.Materials && TW.Materials.get ? TW.Materials.get(name) : new THREE.MeshBasicMaterial({ color: C.steel });
  }

  /* 调用 TW.Models 的工厂；缺失或异常时返回 null，由本文件降级几何兜底 */
  function safeModel(fnName) {
    const M = window.TW.Models;
    if (!M || typeof M[fnName] !== 'function') return null;
    try {
      return M[fnName].apply(M, Array.prototype.slice.call(arguments, 1)) || null;
    } catch (e) {
      console.error('[Line] TW.Models.' + fnName + ' 失败：', e);
      return null;
    }
  }

  /* ---------------- Canvas 本地标牌 ---------------- */

  function cssColor(hex) {
    const s = ('000000' + (hex >>> 0).toString(16)).slice(-6);
    return '#' + s;
  }

  function roundRect(ctx, x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.lineTo(x + w - r, y);
    ctx.quadraticCurveTo(x + w, y, x + w, y + r);
    ctx.lineTo(x + w, y + h - r);
    ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
    ctx.lineTo(x + r, y + h);
    ctx.quadraticCurveTo(x, y + h, x, y + h - r);
    ctx.lineTo(x, y + r);
    ctx.quadraticCurveTo(x, y, x + r, y);
    ctx.closePath();
  }

  /* 纯本地 Canvas 纹理，不依赖任何外部图片 */
  function labelTexture(text, sub, strokeHex) {
    const W = 512;
    const H = sub ? 168 : 128;
    const cv = document.createElement('canvas');
    cv.width = W;
    cv.height = H;
    const ctx = cv.getContext('2d');

    ctx.clearRect(0, 0, W, H);
    ctx.fillStyle = 'rgba(7,19,31,0.86)';
    roundRect(ctx, 5, 5, W - 10, H - 10, 16);
    ctx.fill();
    ctx.lineWidth = 3;
    ctx.strokeStyle = strokeHex || '#4c9bd6';
    roundRect(ctx, 5, 5, W - 10, H - 10, 16);
    ctx.stroke();

    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = '#e2ecf5';
    ctx.font = 'bold ' + (sub ? 44 : 54) + 'px "Microsoft YaHei","PingFang SC",sans-serif';
    ctx.fillText(text, W / 2, sub ? 62 : H / 2);

    if (sub) {
      ctx.fillStyle = '#8fb4cf';
      ctx.font = '26px "Microsoft YaHei","PingFang SC",sans-serif';
      ctx.fillText(sub, W / 2, 120);
    }

    const tex = new THREE.CanvasTexture(cv);
    tex.minFilter = THREE.LinearFilter;
    tex.magFilter = THREE.LinearFilter;
    tex.generateMipmaps = false;
    tex.needsUpdate = true;
    return tex;
  }

  /* 地面平贴标牌 */
  function groundLabel(text, sub, width, colorHex) {
    const tex = labelTexture(text, sub, cssColor(colorHex));
    const ratio = sub ? 168 / 512 : 128 / 512;
    const geo = new THREE.PlaneGeometry(width, width * ratio);
    const mesh = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({
      map: tex, transparent: true, depthWrite: false, side: THREE.DoubleSide
    }));
    mesh.rotation.x = -Math.PI / 2;
    mesh.position.y = 0.03;
    mesh.name = '标牌-' + text;
    return mesh;
  }

  /* 悬浮 Sprite 标牌（面向相机） */
  function makeSprite(text, sub, width, colorHex) {
    const tex = labelTexture(text, sub, cssColor(colorHex));
    const ratio = sub ? 168 / 512 : 128 / 512;
    const sp = new THREE.Sprite(new THREE.SpriteMaterial({
      map: tex, transparent: true, depthWrite: false
    }));
    sp.scale.set(width, width * ratio, 1);
    sp.name = '标牌-' + text;
    return sp;
  }

  /* ---------------- 地面 / 标线 / 设施辅助（视觉升级） ---------------- */

  let rackTagSheet = null;

  /* 仓位号：单张 8 格图集 + UV 偏移，避免 8 张独立 Canvas */
  function rackTagTexture(i) {
    if (!rackTagSheet) {
      const W = 192;
      const H = 64;
      const N = 8;
      const cv = document.createElement('canvas');
      cv.width = W * N;
      cv.height = H;
      const ctx = cv.getContext('2d');
      for (let k = 0; k < N; k++) {
        const ox = k * W;
        ctx.fillStyle = 'rgba(8,22,34,0.92)';
        ctx.fillRect(ox + 3, 3, W - 6, H - 6);
        ctx.strokeStyle = '#e8a72b';
        ctx.lineWidth = 2;
        ctx.strokeRect(ox + 3, 3, W - 6, H - 6);
        ctx.fillStyle = '#f0d79a';
        ctx.font = 'bold 34px "Microsoft YaHei","PingFang SC",sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText((k < 4 ? 'N' : 'S') + ((k % 4) + 1), ox + W / 2, H / 2 + 1);
      }
      rackTagSheet = new THREE.CanvasTexture(cv);
      rackTagSheet.needsUpdate = true;
    }
    const t = rackTagSheet.clone();
    t.offset.set(i / 8, 0);
    t.repeat.set(1 / 8, 1);
    t.needsUpdate = true;
    return t;
  }

  /* 地面贴花：统一朝上、贴地、noPick */
  function groundPatch(w, d, material, x, z, y) {
    const m = new THREE.Mesh(new THREE.PlaneGeometry(w, d), material);
    m.rotation.x = -Math.PI / 2;
    m.position.set(x, (typeof y === 'number') ? y : 0.01, z);
    m.userData.layer = 'markers';
    m.userData.noPick = true;
    return m;
  }

  /* 新增盒体：自动继承父级图层，保证每个网格都有合法 layer */
  function addBox(parent, w, h, d, key, x, y, z) {
    const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat(key));
    m.position.set(x || 0, y || 0, z || 0);
    m.userData.layer = (parent.userData && parent.userData.layer) || 'markers';
    parent.add(m);
    return m;
  }

  /* ---------------- 浅灰工业地坪 / 通道 / 警示纹理（全部程序化） ---------------- */

  let concreteTex = null;
  /* 混凝土地坪：白色基底 + 灰色颗粒（由材质 color 0xc8ccce 着色） */
  function concreteTexture() {
    if (concreteTex) return concreteTex;
    const s = 256;
    const cv = document.createElement('canvas');
    cv.width = cv.height = s;
    const ctx = cv.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, s, s);
    for (let i = 0; i < 2800; i++) {
      const a = 0.02 + Math.random() * 0.05;
      ctx.fillStyle = 'rgba(96,104,108,' + a.toFixed(3) + ')';
      ctx.fillRect(Math.random() * s, Math.random() * s, 1 + Math.random() * 2, 1 + Math.random() * 2);
    }
    for (let i = 0; i < 14; i++) {
      const x = Math.random() * s;
      const y = Math.random() * s;
      const r = 24 + Math.random() * 70;
      const rad = ctx.createRadialGradient(x, y, 0, x, y, r);
      rad.addColorStop(0, 'rgba(120,126,130,0.06)');
      rad.addColorStop(1, 'rgba(120,126,130,0)');
      ctx.fillStyle = rad;
      ctx.fillRect(x - r, y - r, r * 2, r * 2);
    }
    concreteTex = new THREE.CanvasTexture(cv);
    concreteTex.wrapS = concreteTex.wrapT = THREE.RepeatWrapping;
    concreteTex.repeat.set(10, 7);
    concreteTex.anisotropy = 4;
    concreteTex.needsUpdate = true;
    return concreteTex;
  }

  let hazardStripeMat = null;
  /* 黄黑斜纹：护栏底座 / AGV 停靠区 */
  function hazardStripeMaterial() {
    if (hazardStripeMat) return hazardStripeMat;
    const s = 64;
    const cv = document.createElement('canvas');
    cv.width = cv.height = s;
    const ctx = cv.getContext('2d');
    ctx.fillStyle = '#2b2e30';
    ctx.fillRect(0, 0, s, s);
    ctx.save();
    ctx.translate(s / 2, s / 2);
    ctx.rotate(-Math.PI / 4);
    ctx.fillStyle = '#e8b427';
    for (let i = -s; i < s; i += 20) ctx.fillRect(i, -s, 10, s * 2);
    ctx.restore();
    const t = new THREE.CanvasTexture(cv);
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.repeat.set(3, 1);
    t.anisotropy = 4;
    t.needsUpdate = true;
    hazardStripeMat = new THREE.MeshStandardMaterial({
      map: t, roughness: 0.8, metalness: 0.06
    });
    return hazardStripeMat;
  }

  let walkIconTex = null;
  /* 白色人形标线：Canvas 简笔人形 */
  function walkIconTexture() {
    if (walkIconTex) return walkIconTex;
    const s = 128;
    const cv = document.createElement('canvas');
    cv.width = cv.height = s;
    const ctx = cv.getContext('2d');
    ctx.clearRect(0, 0, s, s);
    ctx.strokeStyle = '#ffffff';
    ctx.fillStyle = '#ffffff';
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    ctx.arc(s * 0.5, s * 0.2, s * 0.085, 0, Math.PI * 2);
    ctx.fill();
    ctx.lineWidth = s * 0.085;
    ctx.beginPath();
    ctx.moveTo(s * 0.5, s * 0.31);
    ctx.lineTo(s * 0.5, s * 0.62);
    ctx.stroke();
    ctx.lineWidth = s * 0.065;
    ctx.beginPath();
    ctx.moveTo(s * 0.5, s * 0.40); ctx.lineTo(s * 0.30, s * 0.53);
    ctx.moveTo(s * 0.5, s * 0.40); ctx.lineTo(s * 0.70, s * 0.53);
    ctx.moveTo(s * 0.5, s * 0.62); ctx.lineTo(s * 0.36, s * 0.86);
    ctx.moveTo(s * 0.5, s * 0.62); ctx.lineTo(s * 0.64, s * 0.86);
    ctx.stroke();
    walkIconTex = new THREE.CanvasTexture(cv);
    walkIconTex.anisotropy = 4;
    walkIconTex.needsUpdate = true;
    return walkIconTex;
  }

  /* 小面积文字牌（贴在柜体 / 箱体正面） */
  function frontLabel(text, width, colorHex) {
    const tex = labelTexture(text, null, cssColor(colorHex));
    const mesh = new THREE.Mesh(
      new THREE.PlaneGeometry(width, width * 128 / 512),
      new THREE.MeshBasicMaterial({ map: tex, transparent: true, depthWrite: false })
    );
    mesh.userData.layer = 'rack';
    mesh.userData.noPick = true;
    return mesh;
  }

  /* 接触阴影 + 烘焙投影：FX 未初始化时静默跳过 */
  function addContact(cx, cz, w, d) {
    if (TW.Config.VISUAL && TW.Config.VISUAL.contactShadow === false) return;
    if (!window.TW.FX) return;
    try {
      if (typeof TW.FX.bakedShadow === 'function') TW.FX.bakedShadow(cx, cz, w, d, 0.42);
      else if (typeof TW.FX.contactShadow === 'function') TW.FX.contactShadow(cx, cz, w, d, 0.42);
    } catch (e) {
      /* FX 未就绪：跳过，不影响装配 */
    }
  }

  /* 顶灯地面光斑：与桥架灯具位置对齐 */
  function addLightPool(cx, cz, r) {
    if (!window.TW.FX || typeof TW.FX.lightPool !== 'function') return;
    try { TW.FX.lightPool(cx, cz, r || 1.15, 0xa9d4f5, 0.075); } catch (e) { /* 忽略 */ }
  }

  /* ---------------- 降级几何（TW.Models 未就绪时兜底） ---------------- */

  function fallbackConveyor(len) {
    const g = new THREE.Group();
    const belt = new THREE.Mesh(new THREE.BoxGeometry(len, 0.04, 0.56), mat('conveyorDark'));
    belt.position.y = 0.73;
    belt.name = '输送带';
    g.add(belt);

    [-1, 1].forEach(function (sign) {
      const rail = new THREE.Mesh(new THREE.BoxGeometry(len, 0.1, 0.05), mat('steelDark'));
      rail.position.set(0, 0.72, sign * 0.31);
      rail.name = '侧导轨';
      g.add(rail);
    });

    const legCount = Math.max(2, Math.round(len / 2));
    for (let i = 0; i < legCount; i++) {
      const x = -len / 2 + (len / (legCount - 1)) * i;
      [-1, 1].forEach(function (sign) {
        const leg = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.72, 0.06), mat('steelDark'));
        leg.position.set(x, 0.36, sign * 0.24);
        leg.name = '支腿';
        g.add(leg);
      });
    }
    return g;
  }

  function fallbackFence(len) {
    const g = new THREE.Group();
    const panel = new THREE.Mesh(new THREE.BoxGeometry(len, 1.55, 0.03), mat('fence'));
    panel.position.y = 0.95;
    panel.name = '围栏网片';
    g.add(panel);

    const top = new THREE.Mesh(new THREE.BoxGeometry(len, 0.06, 0.06), mat('fence'));
    top.position.y = 1.75;
    top.name = '上横梁';
    g.add(top);

    const count = Math.max(2, Math.round(len / 1.8) + 1);
    for (let i = 0; i < count; i++) {
      const x = -len / 2 + (len / (count - 1)) * i;
      const post = new THREE.Mesh(new THREE.BoxGeometry(0.06, 1.8, 0.06), mat('steelDark'));
      post.position.set(x, 0.9, 0);
      post.name = '立柱';
      g.add(post);
    }
    return g;
  }

  function fallbackRack(type) {
    const g = new THREE.Group();
    for (let i = 0; i < 3; i++) {
      const shelf = new THREE.Mesh(new THREE.BoxGeometry(0.82, 0.03, 0.66), mat('rack'));
      shelf.position.y = 0.3 + i * 0.45;
      shelf.name = '层板';
      g.add(shelf);
    }
    [-1, 1].forEach(function (sx) {
      [-1, 1].forEach(function (sz) {
        const post = new THREE.Mesh(new THREE.BoxGeometry(0.05, 1.4, 0.05), mat('steelDark'));
        post.position.set(sx * 0.38, 0.7, sz * 0.3);
        post.name = '立柱';
        g.add(post);
      });
    });
    g.name = '料仓-' + (type || '');
    return g;
  }

  function fallbackAGV() {
    const g = new THREE.Group();
    const body = new THREE.Mesh(new THREE.BoxGeometry(1.1, 0.26, 0.7), mat('agv'));
    body.position.y = 0.2;
    body.name = 'AGV车体';
    g.add(body);

    const deck = new THREE.Mesh(new THREE.BoxGeometry(1.0, 0.04, 0.62), mat('steelDark'));
    deck.position.y = 0.35;
    deck.name = '顶升台面';
    g.add(deck);

    [-1, 1].forEach(function (sign) {
      const wheel = new THREE.Mesh(new THREE.CylinderGeometry(0.1, 0.1, 0.08, 12), mat('dark'));
      wheel.rotation.x = Math.PI / 2;
      wheel.position.set(sign * 0.38, 0.1, 0);
      wheel.name = '驱动轮';
      g.add(wheel);
    });
    return g;
  }

  /* 占位工位：仅在 TW.Models.buildStation 缺失时使用 */
  function fallbackStation(st) {
    const g = new THREE.Group();
    g.name = st.name;

    const frame = new THREE.Mesh(new THREE.BoxGeometry(1.15, 0.7, 0.85), mat('frame'));
    frame.position.y = 0.35;
    frame.name = '机架';
    frame.userData.layer = 'shell';
    g.add(frame);

    const table = new THREE.Mesh(new THREE.BoxGeometry(1.25, 0.06, 0.95), mat('steelDark'));
    table.position.y = 0.72;
    table.name = '工作台面';
    g.add(table);

    const beacon = new THREE.Mesh(new THREE.CylinderGeometry(0.045, 0.045, 0.2, 8), mat(st.bottleneck ? 'warn' : 'info'));
    beacon.position.set(0.48, 0.85, -0.32);
    beacon.name = '工位指示';
    g.add(beacon);

    /* 机械臂（占位） */
    const arm = new THREE.Group();
    arm.name = '机械臂';
    arm.userData.layer = 'robot';
    arm.position.set(-0.4, 0.74, 0.28);
    const armBase = new THREE.Mesh(new THREE.CylinderGeometry(0.07, 0.07, 0.18, 8), mat('robotJoint'));
    armBase.position.y = 0.09;
    armBase.name = '基座';
    arm.add(armBase);
    const armLink = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.5, 0.05), mat('robot'));
    armLink.position.set(0.08, 0.38, 0);
    armLink.rotation.z = -0.35;
    armLink.name = '臂杆';
    arm.add(armLink);
    const gripper = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.05, 0.16), mat('pallet'));
    gripper.position.set(0.16, 0.62, 0);
    gripper.name = '抓手';
    arm.add(gripper);
    g.add(arm);

    /* 桁架（占位） */
    const gantry = new THREE.Group();
    gantry.name = '桁架';
    gantry.userData.layer = 'gantry';
    [-0.55, 0.55].forEach(function (sx) {
      const col = new THREE.Mesh(new THREE.BoxGeometry(0.05, 2.4, 0.05), mat('frame'));
      col.position.set(sx, 1.2, -0.38);
      col.name = '桁架立柱';
      gantry.add(col);
    });
    const beam = new THREE.Mesh(new THREE.BoxGeometry(1.3, 0.05, 0.05), mat('frame'));
    beam.position.set(0, 2.4, -0.38);
    beam.name = '桁架横梁';
    gantry.add(beam);
    g.add(gantry);

    if (!Array.isArray(g.userData.parts)) g.userData.parts = [];
    return g;
  }

  /* ---------------- 厂房建筑 / 环境要素（低面数） ---------------- */

  /* 白色钢结构厂房：墙板 + H 型钢柱 + 深灰桁架 + 采光带
     全部盒体/平面，约 0.1 万三角面；南墙低矮、东西墙上部半透明，避免遮挡视线 */
  function buildFactoryShell() {
    const g = new THREE.Group();
    g.name = '厂房建筑';
    g.userData.layer = 'shell';

    const wallMat = new THREE.MeshStandardMaterial({ color: 0xeef1f2, roughness: 0.86, metalness: 0.04 });
    const glassMat = new THREE.MeshStandardMaterial({
      color: 0xf7fafb, roughness: 0.25, metalness: 0.02,
      transparent: true, opacity: 0.15, side: THREE.DoubleSide, depthWrite: false
    });
    const colMat = new THREE.MeshStandardMaterial({ color: 0xf5f7f8, roughness: 0.55, metalness: 0.2 });
    const trussMat = new THREE.MeshStandardMaterial({ color: 0x3a3f42, roughness: 0.62, metalness: 0.34 });
    const skyMat = new THREE.MeshStandardMaterial({
      color: 0xffffff, emissive: 0xffffff, emissiveIntensity: 0.5,
      transparent: true, opacity: 0.36, side: THREE.DoubleSide, depthWrite: false
    });

    function sb(w, h, d, m, x, y, z) {
      const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), m);
      mesh.position.set(x, y, z);
      mesh.userData.layer = 'shell';
      g.add(mesh);
      return mesh;
    }

    const X0 = 0.0, X1 = 16.0, Z0 = 0.0, Z1 = 10.4, H = 4.6;
    const XC = (X0 + X1) / 2, ZC = (Z0 + Z1) / 2;
    const W = X1 - X0, D = Z1 - Z0;

    /* 四面墙：北墙整高，南墙低矮（面向主相机），东西墙上部为半透明白玻 */
    sb(W + 0.3, H, 0.12, wallMat, XC, H / 2, Z0 - 0.06);
    sb(W + 0.3, 1.1, 0.12, wallMat, XC, 0.55, Z1 + 0.06);
    sb(0.12, 1.2, D + 0.24, wallMat, X0 - 0.06, 0.6, ZC);
    sb(0.03, 3.4, D + 0.24, glassMat, X0 - 0.06, 2.9, ZC);
    sb(0.12, 1.2, D + 0.24, wallMat, X1 + 0.06, 0.6, ZC);
    sb(0.03, 3.4, D + 0.24, glassMat, X1 + 0.06, 2.9, ZC);

    /* H 型钢柱：南北两侧各 4 根，间距约 5.3m，柱高 6m */
    const colX = [X0, 5.33, 10.67, X1];
    [Z0 - 0.12, Z1 + 0.12].forEach(function (z) {
      colX.forEach(function (x) {
        sb(0.04, H, 0.24, colMat, x - 0.09, H / 2, z);
        sb(0.04, H, 0.24, colMat, x + 0.09, H / 2, z);
        sb(0.18, H, 0.05, colMat, x, H / 2, z);
      });
    });

    /* 屋面桁架：4 榀，上下弦 + 竖杆 + 斜腹杆 */
    colX.forEach(function (x) {
      sb(0.12, 0.12, D + 0.24, trussMat, x, 4.50, ZC);
      sb(0.12, 0.12, D + 0.24, trussMat, x, 4.90, ZC);
      const n = 4;
      for (let i = 0; i <= n; i++) {
        sb(0.075, 0.40, 0.075, trussMat, x, 4.70, Z0 + (D / n) * i);
      }
      for (let i = 0; i < n; i++) {
        const diag = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.06, 0.95), trussMat);
        diag.position.set(x, 4.70, Z0 + (D / n) * (i + 0.5));
        diag.rotation.x = (i % 2 === 0 ? 1 : -1) * Math.atan2(0.40, D / n);
        diag.userData.layer = 'shell';
        g.add(diag);
      }
    });

    /* 檩条（沿 X 通长） */
    [Z0 + D * 0.25, ZC, Z0 + D * 0.75].forEach(function (z) {
      sb(W + 0.2, 0.1, 0.1, trussMat, XC, 4.94, z);
    });

    /* 屋面采光带：沿屋脊及两侧布置，半透明白色发光面 */
    [Z0 + D * 0.25, ZC, Z0 + D * 0.75].forEach(function (z) {
      const sky = new THREE.Mesh(new THREE.PlaneGeometry(W - 0.4, 0.9), skyMat);
      sky.rotation.x = -Math.PI / 2;
      sky.position.set(XC, 4.95, z);
      sky.userData.layer = 'shell';
      sky.userData.noPick = true;
      g.add(sky);
    });

    return g;
  }

  /* 工人：胶囊体（圆柱）+ 球头 + 安全帽，浅蓝 / 灰工作服 */
  function buildWorker(x, z, rotY, shirtHex) {
    const g = new THREE.Group();
    g.name = '工人';
    g.position.set(x, 0, z);
    g.rotation.y = rotY || 0;
    g.userData.layer = 'shell';

    const shirt = new THREE.MeshStandardMaterial({ color: shirtHex || 0x8fb3d0, roughness: 0.85, metalness: 0.02 });
    const pants = new THREE.MeshStandardMaterial({ color: 0x4a5155, roughness: 0.9, metalness: 0.02 });
    const skin = new THREE.MeshStandardMaterial({ color: 0xd9b79a, roughness: 0.8, metalness: 0.02 });
    const helmet = new THREE.MeshStandardMaterial({ color: 0xe8b427, roughness: 0.55, metalness: 0.08 });

    function part(mesh) { mesh.userData.layer = 'shell'; g.add(mesh); return mesh; }

    [-1, 1].forEach(function (s) {
      const leg = new THREE.Mesh(new THREE.BoxGeometry(0.11, 0.8, 0.13), pants);
      leg.position.set(s * 0.085, 0.4, 0);
      part(leg);
    });

    const body = new THREE.Mesh(new THREE.CylinderGeometry(0.17, 0.2, 0.62, 8), shirt);
    body.position.y = 1.11;
    part(body);

    [-1, 1].forEach(function (s) {
      const arm = new THREE.Mesh(new THREE.BoxGeometry(0.09, 0.55, 0.1), shirt);
      arm.position.set(s * 0.25, 1.12, 0);
      arm.rotation.z = s * 0.08;
      part(arm);
    });

    const head = new THREE.Mesh(new THREE.SphereGeometry(0.105, 8, 6), skin);
    head.position.y = 1.53;
    part(head);

    const cap = new THREE.Mesh(new THREE.SphereGeometry(0.118, 8, 5, 0, Math.PI * 2, 0, Math.PI / 2), helmet);
    cap.position.y = 1.55;
    part(cap);

    return g;
  }

  /* 叉车：车体 + 护顶架 + 门架 + 货叉，橙色 */
  function buildForklift(x, z, rotY) {
    const g = new THREE.Group();
    g.name = '叉车';
    g.position.set(x, 0, z);
    g.rotation.y = rotY || 0;
    g.userData.layer = 'agv';

    const orange = new THREE.MeshStandardMaterial({ color: 0xe8730c, roughness: 0.6, metalness: 0.18 });
    const dark = new THREE.MeshStandardMaterial({ color: 0x3a3f42, roughness: 0.8, metalness: 0.15 });
    const metal = new THREE.MeshStandardMaterial({ color: 0x8f989d, roughness: 0.5, metalness: 0.55 });

    function part(mesh) { mesh.userData.layer = 'agv'; g.add(mesh); return mesh; }
    function bx(w, h, d, m, px, py, pz) {
      const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), m);
      mesh.position.set(px, py, pz);
      return part(mesh);
    }

    bx(1.15, 0.46, 0.74, orange, 0, 0.45, 0);
    bx(0.42, 0.4, 0.72, orange, -0.4, 0.86, 0);
    bx(0.34, 0.16, 0.42, dark, -0.12, 0.9, 0);

    /* 护顶架 */
    [[-0.42, -0.28], [-0.42, 0.28], [0.3, -0.28], [0.3, 0.28]].forEach(function (p) {
      bx(0.055, 0.92, 0.055, metal, p[0], 1.32, p[1]);
    });
    bx(0.86, 0.06, 0.68, metal, -0.06, 1.8, 0);

    /* 门架与货叉 */
    [-1, 1].forEach(function (s) {
      bx(0.07, 1.5, 0.07, metal, 0.6, 1.05, s * 0.24);
    });
    bx(0.06, 0.12, 0.56, metal, 0.6, 1.78, 0);
    [-1, 1].forEach(function (s) {
      bx(0.95, 0.05, 0.11, metal, 1.12, 0.12, s * 0.2);
    });

    /* 车轮 */
    [[-0.38, -0.34], [0.32, -0.34], [-0.38, 0.34], [0.32, 0.34]].forEach(function (p) {
      const wheel = new THREE.Mesh(new THREE.CylinderGeometry(0.18, 0.18, 0.12, 10), dark);
      wheel.rotation.x = Math.PI / 2;
      wheel.position.set(p[0], 0.18, p[1]);
      part(wheel);
    });

    return g;
  }

  /* 检修楼梯：踏步 + 侧板 + 黄色扶手，原点为最低一级，沿 -Z 升高 */
  function buildStairs(x, z, rotY) {
    const g = new THREE.Group();
    g.name = '检修楼梯';
    g.position.set(x, 0, z);
    g.rotation.y = rotY || 0;
    g.userData.layer = 'shell';

    const tread = new THREE.MeshStandardMaterial({ color: 0x9aa2a6, roughness: 0.7, metalness: 0.35 });
    const rail = new THREE.MeshStandardMaterial({ color: 0xe8b427, roughness: 0.6, metalness: 0.2 });
    const frame = new THREE.MeshStandardMaterial({ color: 0x7f878b, roughness: 0.65, metalness: 0.4 });

    function part(mesh) { mesh.userData.layer = 'shell'; g.add(mesh); return mesh; }
    function bx(w, h, d, m, px, py, pz, rx) {
      const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), m);
      mesh.position.set(px, py, pz);
      if (rx) mesh.rotation.x = rx;
      return part(mesh);
    }

    const N = 8;
    const rise = 0.15;
    const run = 0.26;
    for (let i = 0; i < N; i++) {
      bx(0.72, 0.05, run, tread, 0, rise * (i + 1) - 0.025, -run * i);
    }
    const len = Math.hypot(run * N, rise * N);
    const tilt = Math.atan2(rise, run);
    [-1, 1].forEach(function (s) {
      bx(0.05, 0.16, len, frame, s * 0.36, rise * N / 2, -run * N / 2, tilt);
    });
    for (let i = 0; i <= N; i += 2) {
      [-1, 1].forEach(function (s) {
        bx(0.035, 0.9, 0.035, rail, s * 0.38, rise * i + 0.45, -run * i);
      });
    }
    [-1, 1].forEach(function (s) {
      bx(0.035, 0.035, len, rail, s * 0.38, rise * N / 2 + 0.9, -run * N / 2, tilt);
    });
    bx(0.8, 0.06, 0.6, tread, 0, rise * N, -run * N - 0.3);

    return g;
  }

  /* ---------------- 路线与弧长 ---------------- */

  function buildRoute() {
    const route = [
      { x: D.lineStartX, z: D.northZ },       // 北列起点 (1.6, 2.0)
      { x: D.lineEndX, z: D.northZ },         // 北列末端 (15.0, 2.0)
      { x: D.foldX, z: D.southZ },            // 列端折返下行 (15.0, 8.0)
      { x: D.southEndX, z: D.southZ }         // 南列末端 (3.2, 8.0)
    ];

    const segs = [];
    let total = 0;
    for (let i = 0; i < route.length - 1; i++) {
      const a = route[i];
      const b = route[i + 1];
      const len = Math.sqrt((b.x - a.x) * (b.x - a.x) + (b.z - a.z) * (b.z - a.z));
      segs.push({ a: a, b: b, len: len, startS: total });
      total += len;
    }
    return { route: route, segs: segs, length: total };
  }

  /* 把 (x,z) 投影到路线折线，返回最近点弧长 */
  function projectOnRoute(x, z, routeInfo) {
    let best = { s: 0, d2: Infinity };
    routeInfo.segs.forEach(function (seg) {
      const dx = seg.b.x - seg.a.x;
      const dz = seg.b.z - seg.a.z;
      const denom = dx * dx + dz * dz;
      let t = denom > 0 ? ((x - seg.a.x) * dx + (z - seg.a.z) * dz) / denom : 0;
      t = Math.max(0, Math.min(1, t));
      const px = seg.a.x + dx * t;
      const pz = seg.a.z + dz * t;
      const d2 = (x - px) * (x - px) + (z - pz) * (z - pz);
      if (d2 < best.d2) best = { s: seg.startS + seg.len * t, d2: d2 };
    });
    return Math.round(best.s * 1000) / 1000;
  }

  /* ---------------- 图层收集 ---------------- */

  const LAYER_KEYS = ['fence', 'rack', 'shell', 'markers', 'conveyor', 'robot', 'gantry', 'agv'];

  function inferLayer(name) {
    if (!name) return null;
    if (/外壳|护罩|防护|罩壳|机架|机柜/.test(name)) return 'shell';
    if (/机器人|机械臂|臂杆|抓手|吸爪/.test(name)) return 'robot';
    if (/桁架|龙门|天轨|横梁/.test(name)) return 'gantry';
    return null;
  }

  function collectLayers(root) {
    const map = {};
    LAYER_KEYS.forEach(function (k) { map[k] = []; });

    root.traverse(function (o) {
      /* 工位根节点本身不归层，避免关闭"设备外壳"时整台工位消失 */
      if (o.userData && o.userData.stationId) return;

      let layer = o.userData && o.userData.layer;
      if (!layer && (o.isMesh || o.isSprite || o.isLine)) layer = inferLayer(o.name);
      if (layer && map[layer]) {
        o.userData.layer = layer;
        map[layer].push(o);
      }
    });
    return map;
  }

  /* ---------------- 主装配 ---------------- */

  function build(scene) {
    const root = new THREE.Group();
    root.name = '整线根节点';
    scene.add(root);

    const stations = [];
    const zones = [];
    const conveyors = [];
    const fences = [];
    const racks = [];
    let agv = null;

    const routeInfo = buildRoute();
    const route = routeInfo.route;
    /* 几何合计：13.4 + 6.0 + 11.8 = 31.2 m（按折线实测弧长返回，供仿真直接使用） */
    const routeLength = Math.round(routeInfo.length * 1000) / 1000;

    /* ----- 地面与网格 ----- */
    /* 主地面：浅灰混凝土地坪（程序化颗粒），覆盖整座厂房 */
    const groundMat = new THREE.MeshStandardMaterial({
      map: concreteTexture(),
      color: 0xc8ccce,
      roughness: 0.88,
      metalness: 0.03
    });
    const ground = new THREE.Mesh(new THREE.PlaneGeometry(17.0, 11.6), groundMat);
    ground.name = '场地地面';
    ground.rotation.x = -Math.PI / 2;
    ground.position.set(D.siteW / 2, 0, D.siteD / 2);
    ground.receiveShadow = true;
    root.add(ground);

    /* 环境底板：浅灰混凝土场坪，消除"漂浮模型"感 */
    const envBase = new THREE.Mesh(
      new THREE.PlaneGeometry(30, 18),
      new THREE.MeshStandardMaterial({ color: 0xb7bcbe, roughness: 0.95, metalness: 0.02 })
    );
    envBase.name = '环境底板';
    envBase.rotation.x = -Math.PI / 2;
    envBase.position.set(D.siteW / 2, -0.03, D.siteD / 2);
    envBase.userData.layer = 'markers';
    envBase.userData.noPick = true;
    root.add(envBase);

    /* 地面细网格：极淡浅灰，仅作尺度参照 */
    const grid = new THREE.GridHelper(D.siteW, 32, C.grid, C.grid);
    grid.name = '地面细网格';
    grid.position.set(D.siteW / 2, 0.008, D.siteD / 2);
    grid.scale.set(1, 1, D.siteD / D.siteW);
    grid.material.transparent = true;
    grid.material.opacity = 0.16;
    grid.material.depthWrite = false;

    /* 设备包络线（15.2 × 9.4m，x 0.4–15.6 / z 0.4–9.8） */
    const outlinePts = [
      new THREE.Vector3(0.4, 0.02, 0.4),
      new THREE.Vector3(15.6, 0.02, 0.4),
      new THREE.Vector3(15.6, 0.02, 9.8),
      new THREE.Vector3(0.4, 0.02, 9.8)
    ];
    const outline = new THREE.LineLoop(
      new THREE.BufferGeometry().setFromPoints(outlinePts),
      new THREE.LineBasicMaterial({ color: 0x7f878b, transparent: true, opacity: 0.55 })
    );
    outline.name = '设备包络线';

    /* ----- 地面分区标线（5 个 zone group） ----- */
    const markers = new THREE.Group();
    markers.name = '地面分区标线';
    markers.userData.layer = 'markers';
    markers.add(grid);
    markers.add(outline);
    root.add(markers);

    /* ----- 主通道黄色标线（两列之间，Z≈4.1–5.9，加宽至 1.8m） ----- */
    const AISLE_Z = 5.0;
    const AISLE_X0 = 0.7;
    const AISLE_X1 = 13.2;
    const AISLE_W = AISLE_X1 - AISLE_X0;
    const AISLE_CX = (AISLE_X0 + AISLE_X1) / 2;

    [4.1, 5.9].forEach(function (z) {
      const edge = groundPatch(AISLE_W, 0.08, new THREE.MeshStandardMaterial({
        color: C.safety,
        roughness: 0.72,
        metalness: 0.04
      }), AISLE_CX, z, 0.016);
      edge.name = '通道黄边线';
      markers.add(edge);
    });

    /* ----- 绿色人行通道（沿南北外侧各一条，宽 1.2m） ----- */
    const walkMat = new THREE.MeshStandardMaterial({
      color: C.walkway, roughness: 0.9, metalness: 0.02,
      transparent: true, opacity: 0.92
    });
    [1.05, 9.15].forEach(function (z) {
      const strip = groundPatch(12.7, 1.2, walkMat, 7.05, z, 0.014);
      strip.name = '绿色人行通道';
      markers.add(strip);
    });

    /* 白色人形标线：人行通道内均匀布置 */
    const iconMat = new THREE.MeshBasicMaterial({
      map: walkIconTexture(), transparent: true, depthWrite: false, opacity: 0.85
    });
    [[2.6, 1.05], [5.4, 1.05], [8.4, 1.05], [11.4, 1.05],
     [3.6, 9.15], [7.2, 9.15], [10.8, 9.15]].forEach(function (p) {
      const icon = new THREE.Mesh(new THREE.PlaneGeometry(0.55, 0.55), iconMat);
      icon.rotation.x = -Math.PI / 2;
      icon.position.set(p[0], 0.022, p[1]);
      icon.name = '人形标线';
      icon.userData.layer = 'markers';
      icon.userData.noPick = true;
      markers.add(icon);
    });

    /* 通道中央流向箭头（+X 方向，角度约定 cosθ / -sinθ） */
    if ((!TW.Config.VISUAL || TW.Config.VISUAL.flowArrows !== false) &&
        window.TW.FX && typeof TW.FX.flowArrow === 'function') {
      for (let ax = 1.6; ax <= 12.6; ax += 2.0) {
        try {
          TW.FX.flowArrow(ax, AISLE_Z, 0.34, 0);
        } catch (e) {
          /* FX 未就绪：跳过 */
        }
      }
    }

    const ZONE_LABEL_OFFSET = {
      infeed: [-2.2, 0, 1.5],
      positive: [0, 0, 1.5],
      fold: [0, 0, 1.6],
      negative: [0, 0, -1.4],
      outfeed: [0, 0, -1.6]
    };

    D.zones.forEach(function (z) {
      const color = C[z.color] !== undefined ? C[z.color] : C.markerZoneA;
      const group = new THREE.Group();
      group.name = z.name;
      group.userData.layer = 'markers';
      group.userData.zoneKey = z.key;

      const cx = z.x + z.w / 2;
      const cz = z.z + z.d / 2;
      group.position.set(cx, 0, cz);

      const plane = new THREE.Mesh(
        new THREE.PlaneGeometry(z.w, z.d),
        new THREE.MeshBasicMaterial({
          color: color, transparent: true, opacity: 0.085, depthWrite: false, side: THREE.DoubleSide
        })
      );
      plane.rotation.x = -Math.PI / 2;
      plane.position.y = 0.012;
      plane.name = z.name + '色块';
      plane.userData.noPick = true;
      group.add(plane);

      const hw = z.w / 2;
      const hd = z.d / 2;
      const edge = new THREE.LineLoop(
        new THREE.BufferGeometry().setFromPoints([
          new THREE.Vector3(-hw, 0.02, -hd),
          new THREE.Vector3(hw, 0.02, -hd),
          new THREE.Vector3(hw, 0.02, hd),
          new THREE.Vector3(-hw, 0.02, hd)
        ]),
        new THREE.LineBasicMaterial({ color: color, transparent: true, opacity: 0.7 })
      );
      edge.name = z.name + '边线';
      group.add(edge);

      /* 四角角标括号：每角两条 0.5m 短线，替代实心块 */
      const BR = 0.5;
      const bPts = [];
      [[-hw, -hd, 1, 1], [hw, -hd, -1, 1], [hw, hd, -1, -1], [-hw, hd, 1, -1]].forEach(function (c) {
        bPts.push(new THREE.Vector3(c[0], 0.021, c[1]), new THREE.Vector3(c[0] + c[2] * BR, 0.021, c[1]));
        bPts.push(new THREE.Vector3(c[0], 0.021, c[1]), new THREE.Vector3(c[0], 0.021, c[1] + c[3] * BR));
      });
      const brackets = new THREE.LineSegments(
        new THREE.BufferGeometry().setFromPoints(bPts),
        new THREE.LineBasicMaterial({ color: color, transparent: true, opacity: 0.9 })
      );
      brackets.name = z.name + '角标';
      brackets.userData.layer = 'markers';
      brackets.userData.noPick = true;
      group.add(brackets);

      const off = ZONE_LABEL_OFFSET[z.key] || [0, 0, 0];
      const label = groundLabel(z.name, z.area + ' ㎡ · 表 4-1 预估', 2.0, color);
      label.position.set(off[0], 0.03, off[2]);
      group.add(label);

      markers.add(group);

      zones.push({
        key: z.key,
        name: z.name,
        area: z.area,
        group: group,
        center: new THREE.Vector3(cx, 0, cz)
      });
    });

    /* ----- 200㎡ / 5m 约束包络 + 3.5m 高度标尺 ----- */
    const constraint = new THREE.Group();
    constraint.name = '200㎡/5m约束包络';
    constraint.userData.layer = 'markers';

    /* 包络线框：底面 + 四角立柱清晰，顶面刻意极淡，避免"玻璃天花板"压住画面 */
    const cx0 = D.siteW / 2, cz0 = D.siteD / 2;
    const halfX = 10, halfZ = 5, H = 5;
    const bottomPts = [];
    const topPts = [];
    const corners = [
      [-halfX, -halfZ], [halfX, -halfZ], [halfX, halfZ], [-halfX, halfZ]
    ];
    for (let i = 0; i < 4; i++) {
      const a = corners[i], b = corners[(i + 1) % 4];
      bottomPts.push(new THREE.Vector3(cx0 + a[0], 0, cz0 + a[1]), new THREE.Vector3(cx0 + b[0], 0, cz0 + b[1]));
      topPts.push(new THREE.Vector3(cx0 + a[0], H, cz0 + a[1]), new THREE.Vector3(cx0 + b[0], H, cz0 + b[1]));
      bottomPts.push(new THREE.Vector3(cx0 + a[0], 0, cz0 + a[1]), new THREE.Vector3(cx0 + a[0], H, cz0 + a[1]));
    }

    const envBottom = new THREE.LineSegments(
      new THREE.BufferGeometry().setFromPoints(bottomPts),
      new THREE.LineDashedMaterial({ color: C.info, dashSize: 0.34, gapSize: 0.22, transparent: true, opacity: 0.30 })
    );
    envBottom.computeLineDistances();
    envBottom.name = '200㎡约束底面';
    constraint.add(envBottom);

    const envTop = new THREE.LineSegments(
      new THREE.BufferGeometry().setFromPoints(topPts),
      new THREE.LineDashedMaterial({ color: C.info, dashSize: 0.34, gapSize: 0.22, transparent: true, opacity: 0.07 })
    );
    envTop.computeLineDistances();
    envTop.name = '200㎡约束顶面';
    constraint.add(envTop);

    const envTag = makeSprite('200㎡ / 5m 约束包络', '20 × 10 × 5 m', 2.9, C.info);
    envTag.position.set(D.siteW / 2, 5.18, D.siteD / 2);
    constraint.add(envTag);

    /* 3.5m 最高点标尺（西北角） */
    const rulerX = 0.35;
    const rulerZ = 0.35;
    const rulerPts = [
      new THREE.Vector3(rulerX, 0, rulerZ), new THREE.Vector3(rulerX, 3.5, rulerZ),
      new THREE.Vector3(rulerX, 1.0, rulerZ), new THREE.Vector3(rulerX + 0.5, 1.0, rulerZ),
      new THREE.Vector3(rulerX, 2.0, rulerZ), new THREE.Vector3(rulerX + 0.5, 2.0, rulerZ),
      new THREE.Vector3(rulerX, 3.0, rulerZ), new THREE.Vector3(rulerX + 0.5, 3.0, rulerZ),
      new THREE.Vector3(rulerX - 0.35, 0, rulerZ), new THREE.Vector3(rulerX + 0.35, 0, rulerZ)
    ];
    const ruler = new THREE.LineSegments(
      new THREE.BufferGeometry().setFromPoints(rulerPts),
      new THREE.LineBasicMaterial({ color: C.ok, transparent: true, opacity: 0.9 })
    );
    ruler.name = '3.5m高度标尺';
    constraint.add(ruler);

    const heightTag = makeSprite('3.5 m', '设计最高点 / 限高 5 m', 1.5, C.ok);
    heightTag.position.set(rulerX + 1.0, 3.72, rulerZ);
    constraint.add(heightTag);

    markers.add(constraint);

    /* ----- 输送线 ----- */
    /* 输送线：与桁架抓手对接的东端/南端不封端板，保证过料面连续 */
    const conveyorSpecs = [
      { name: '北列主线输送', x: 8.3, z: D.northZ, len: 13.4, opts: { endB: false } },
      { name: '南列主线输送', x: 9.1, z: D.southZ, len: 11.8, opts: { endA: false, endB: false } },
      { name: '下线缓存辊筒线', x: 3.2, z: D.southZ, len: 1.8, y: 0.015 }
    ];

    let cacheLine = null;
    conveyorSpecs.forEach(function (spec) {
      const g = safeModel('buildConveyor', spec.len, spec.opts) || fallbackConveyor(spec.len);
      g.name = spec.name;
      g.position.set(spec.x, spec.y || 0, spec.z);
      if (spec.rotY) g.rotation.y = spec.rotY;
      g.userData.layer = 'conveyor';
      root.add(g);
      conveyors.push(g);
      if (spec.name === '下线缓存辊筒线') cacheLine = g;
    });

    /* 缓存辊筒线两端：挡停器 + 满位指示（红色发光体） */
    if (cacheLine) {
      [-1, 1].forEach(function (sign) {
        const x = sign * 0.96;
        const stop = addBox(cacheLine, 0.05, 0.16, 0.5, 'accent', x, 0.79, 0);
        stop.name = '缓存线挡停器';
        const lamp = addBox(cacheLine, 0.035, 0.035, 0.035, 'lampRed', x, 0.9, 0.26);
        lamp.name = '缓存满位指示';
      });

      const cacheBB = new THREE.Box3().setFromObject(cacheLine);
      if (!cacheBB.isEmpty()) {
        addContact(
          (cacheBB.min.x + cacheBB.max.x) / 2,
          (cacheBB.min.z + cacheBB.max.z) / 2,
          (cacheBB.max.x - cacheBB.min.x) * 1.15,
          (cacheBB.max.z - cacheBB.min.z) * 1.15
        );
      }
    }

    /* ----- 13 工位 ----- */
    TW.Config.STATIONS.forEach(function (st) {
      const g = safeModel('buildStation', st) || fallbackStation(st);
      g.name = st.name;
      g.position.set(st.x, 0, st.z);
      /* 设备正面（模型 +Z）统一朝中间通道：北列 0，南列 180°，TF 保持 0 */
      g.rotation.y = (st.side === 'S') ? Math.PI : 0;
      g.userData.stationId = st.id;
      root.add(g);

      const parts = (g.userData && Array.isArray(g.userData.parts)) ? g.userData.parts : [];
      const center = new THREE.Vector3(st.x, 1.0, st.z);
      const s = projectOnRoute(st.x, st.z, routeInfo);

      let zoneKey = '';
      for (let i = 0; i < D.zones.length; i++) {
        const z = D.zones[i];
        if (st.x >= z.x && st.x <= z.x + z.w && st.z >= z.z && st.z <= z.z + z.d) {
          zoneKey = z.key;
          break;
        }
      }
      g.userData.zone = zoneKey;   // 供 L2 单元拆解按分区外移

      stations.push(Object.assign({}, st, {
        group: g,
        parts: parts,
        center: center,
        s: s,
        zone: zoneKey
      }));
    });

    /* ----- 工位设备外框（虚线）+ 接触阴影 ----- */
    stations.forEach(function (st) {
      const bb = new THREE.Box3().setFromObject(st.group);
      if (bb.isEmpty()) return;

      const x0 = bb.min.x - 0.075;
      const x1 = bb.max.x + 0.075;
      const z0 = bb.min.z - 0.075;
      const z1 = bb.max.z + 0.075;
      const fy = 0.016;
      const frame = new THREE.LineSegments(
        new THREE.BufferGeometry().setFromPoints([
          new THREE.Vector3(x0, fy, z0), new THREE.Vector3(x1, fy, z0),
          new THREE.Vector3(x1, fy, z0), new THREE.Vector3(x1, fy, z1),
          new THREE.Vector3(x1, fy, z1), new THREE.Vector3(x0, fy, z1),
          new THREE.Vector3(x0, fy, z1), new THREE.Vector3(x0, fy, z0)
        ]),
        new THREE.LineDashedMaterial({
          color: 0x2f6f9e, dashSize: 0.16, gapSize: 0.1,
          transparent: true, opacity: 0.5, linewidth: 0.02
        })
      );
      frame.computeLineDistances();
      frame.name = st.name + '设备外框';
      frame.userData.layer = 'markers';
      frame.userData.noPick = true;
      markers.add(frame);

      addContact(
        (bb.min.x + bb.max.x) / 2,
        (bb.min.z + bb.max.z) / 2,
        (bb.max.x - bb.min.x) * 1.15,
        (bb.max.z - bb.min.z) * 1.15
      );
    });

    /* ----- 线边料仓（北列外缘 z≈0.2 / 南列外缘 z≈10.0，人行通道外侧） ----- */
    const rackSpecs = [
      { type: 'cell', x: 2.4, z: 0.2 },
      { type: 'cell', x: 5.0, z: 0.2 },
      { type: 'bracket', x: 8.0, z: 0.2 },
      { type: 'busbar', x: 11.2, z: 0.2 },
      { type: 'insulator', x: 5.4, z: 10.0 },
      { type: 'busbar', x: 8.6, z: 10.0 },
      { type: 'bracket', x: 11.8, z: 10.0 },
      { type: 'insulator', x: 14.4, z: 10.0 }
    ];

    rackSpecs.forEach(function (spec, i) {
      const g = safeModel('buildRack', spec.type) || fallbackRack(spec.type);
      g.name = '料仓-' + spec.type + '-' + (i + 1);
      g.position.set(spec.x, 0, spec.z);
      g.userData.layer = 'rack';
      root.add(g);
      racks.push(g);
    });

    /* ----- 料仓：托盘堆叠 + 仓位号 + 接触阴影 ----- */
    rackSpecs.forEach(function (spec, i) {
      const g = racks[i];
      if (!g) return;
      const south = spec.z > 4.95;
      const sf = south ? -1 : 1;

      for (let k = 0; k < 3; k++) {
        const plate = addBox(g, 0.34, 0.016, 0.34, 'pallet', 0, 0.012 + k * 0.018, 0.3 * sf);
        plate.name = '托盘堆叠';
      }

      const tag = new THREE.Mesh(
        new THREE.PlaneGeometry(0.2, 0.067),
        new THREE.MeshBasicMaterial({
          map: rackTagTexture(i), transparent: true, depthWrite: false, side: THREE.DoubleSide
        })
      );
      tag.position.set(0, 0.62, 0.235 * sf);
      if (south) tag.rotation.y = Math.PI;
      tag.name = '仓位号-' + (i + 1);
      tag.userData.layer = 'rack';
      tag.userData.noPick = true;
      g.add(tag);

      const bb = new THREE.Box3().setFromObject(g);
      if (!bb.isEmpty()) {
        addContact(
          (bb.min.x + bb.max.x) / 2,
          (bb.min.z + bb.max.z) / 2,
          (bb.max.x - bb.min.x) * 1.15,
          (bb.max.z - bb.min.z) * 1.15
        );
      }
    });

    /* ----- 列端桁架抓手（横跨南北两列，180° 翻转转运；模型由 models.js 提供，缺失则降级忽略） ----- */
    const truss = safeModel('buildTransferTruss');
    if (truss) {
      truss.position.set(15.0, 0, 5.0);
      truss.userData.layer = 'gantry';
      root.add(truss);
    }

    /* ----- 围栏 / 光栅（浅色立柱 + 横杆 + 黄黑斜纹底座） ----- */
    const fenceSpecs = [
      { name: '桁架北侧护栏', x: 15.0, z: 1.4, len: 1.4, rotY: 0 },
      { name: '桁架南侧护栏', x: 15.0, z: 8.6, len: 1.4, rotY: 0 },
      { name: '北列入口光栅', x: 0.6, z: D.northZ, len: 1.2, rotY: Math.PI / 2 },
      { name: '南列下线光栅', x: 4.2, z: D.southZ, len: 1.2, rotY: Math.PI / 2 }
    ];

    const railMat = new THREE.MeshStandardMaterial({
      color: 0xe3e7e9, roughness: 0.55, metalness: 0.25
    });

    fenceSpecs.forEach(function (spec) {
      const g = safeModel('buildFence', spec.len) || fallbackFence(spec.len);
      g.name = spec.name;
      g.position.set(spec.x, 0, spec.z);
      if (spec.rotY) g.rotation.y = spec.rotY;
      g.userData.layer = 'fence';
      root.add(g);
      fences.push(g);

      /* 模型内的深灰结构件替换为浅色 */
      g.traverse(function (o) {
        if (o.isMesh && o.material && o.material.name === 'steelDark') o.material = railMat;
      });

      /* 0.1m 黄黑斜纹底座 */
      const base = new THREE.Mesh(new THREE.BoxGeometry(spec.len, 0.1, 0.07), hazardStripeMaterial());
      base.position.set(0, 0.05, 0);
      base.name = '护栏黄黑底座';
      base.userData.layer = 'fence';
      g.add(base);

      /* 立柱加密至每 1.0m 一根（φ0.03）+ 顶部通长横梁 */
      const n = Math.max(2, Math.round(spec.len / 1.0));
      for (let i = 0; i <= n; i++) {
        const x = -spec.len / 2 + (spec.len / n) * i;
        const post = new THREE.Mesh(new THREE.CylinderGeometry(0.015, 0.015, 1.8, 6), railMat);
        post.position.set(x, 0.9, 0);
        post.name = '围栏立柱';
        post.userData.layer = 'fence';
        g.add(post);
      }
      const beam = new THREE.Mesh(new THREE.BoxGeometry(spec.len, 0.05, 0.05), railMat);
      beam.position.set(0, 1.84, 0);
      beam.name = '围栏顶梁';
      beam.userData.layer = 'fence';
      g.add(beam);
    });

    /* ----- 安全光栅立柱（主通道两端，各一对） ----- */
    [[0.45, 4.15], [0.45, 5.85], [13.3, 4.15], [13.3, 5.85]].forEach(function (p) {
      const g = new THREE.Group();
      g.name = '安全光栅立柱';
      g.position.set(p[0], 0, p[1]);
      g.userData.layer = 'fence';
      addBox(g, 0.2, 0.12, 0.2, 'hazard', 0, 0.06, 0);
      addBox(g, 0.06, 1.3, 0.06, 'cabinetDark', 0, 0.77, 0);
      addBox(g, 0.026, 1.1, 0.026, 'lampRed', 0, 0.8, 0.034);
      addBox(g, 0.1, 0.05, 0.1, 'cabinetDark', 0, 1.44, 0);
      root.add(g);
    });

    /* ----- 折返区东侧检修门（两块薄板 + 门框 + 把手） ----- */
    const door = new THREE.Group();
    door.name = '检修门';
    door.position.set(16.02, 0, 4.6);
    door.rotation.y = Math.PI / 2;
    door.userData.layer = 'fence';
    addBox(door, 0.06, 1.95, 0.06, 'steelDark', -0.5, 0.975, 0);
    addBox(door, 0.06, 1.95, 0.06, 'steelDark', 0.5, 0.975, 0);
    addBox(door, 1.06, 0.06, 0.06, 'steelDark', 0, 1.92, 0);
    addBox(door, 0.44, 1.62, 0.025, 'panel', -0.235, 0.88, 0);
    addBox(door, 0.44, 1.62, 0.025, 'panel', 0.235, 0.88, 0);
    addBox(door, 0.03, 0.18, 0.03, 'chrome', -0.03, 1.0, 0.035);
    root.add(door);

    /* ----- 下线 AGV 停靠位 ----- */
    agv = safeModel('buildAGV') || fallbackAGV();
    agv.name = 'AGV 停靠位';
    agv.position.set(3.2, 0, D.southZ);
    agv.userData.layer = 'agv';
    root.add(agv);

    const agvTag = makeSprite('AGV 停靠位', 'x≈3.2 / z≈8.0', 1.7, C.agv);
    agvTag.position.set(3.2, 1.35, D.southZ);
    agvTag.userData.layer = 'agv';
    root.add(agvTag);

    /* 停靠区：黄黑警示斜纹地面 + 接触阴影 */
    const agvHazard = groundPatch(1.6, 1.2, hazardStripeMaterial(), 3.2, D.southZ, 0.008);
    agvHazard.name = 'AGV停靠警示斜纹';
    markers.add(agvHazard);

    const agvBB = new THREE.Box3().setFromObject(agv);
    if (!agvBB.isEmpty()) {
      addContact(3.2, D.southZ,
        Math.max(0.6, (agvBB.max.x - agvBB.min.x) * 1.15),
        Math.max(0.5, (agvBB.max.z - agvBB.min.z) * 1.15));
    }

    /* ----- 西侧电控柜（分选端） ----- */
    [0.95, 1.75].forEach(function (x, i) {
      const g = new THREE.Group();
      g.name = '电控柜' + (i + 1);
      g.position.set(x, 0, 0.2);
      g.userData.layer = 'rack';

      addBox(g, 0.72, 0.1, 0.37, 'cabinetDark', 0, 0.05, 0);
      addBox(g, 0.7, 1.5, 0.35, 'cabinet', 0, 0.85, 0);
      addBox(g, 0.66, 1.34, 0.025, 'cabinetDark', 0, 0.86, 0.18);
      addBox(g, 0.03, 0.2, 0.03, 'chrome', 0.26, 0.95, 0.2);
      for (let k = 0; k < 6; k++) {
        addBox(g, 0.38, 0.012, 0.012, 'cabinetDark', -0.05, 0.26 + k * 0.04, 0.196);
      }
      addBox(g, 0.7, 0.04, 0.37, 'cabinetDark', 0, 1.62, 0);

      const scr = new THREE.Mesh(new THREE.PlaneGeometry(0.16, 0.1), mat('screen'));
      scr.position.set(-0.12, 1.38, 0.195);
      scr.name = '柜面发光屏';
      scr.userData.layer = 'rack';
      scr.userData.noPick = true;
      g.add(scr);

      root.add(g);
    });

    /* ----- 南列外侧工具柜 / 废料箱 ----- */
    const tool = new THREE.Group();
    tool.name = '工具柜';
    tool.position.set(1.95, 0, 9.95);
    tool.userData.layer = 'rack';
    addBox(tool, 0.6, 0.9, 0.4, 'cabinet', 0, 0.45, 0);
    addBox(tool, 0.62, 0.04, 0.42, 'cabinetDark', 0, 0.92, 0);
    addBox(tool, 0.56, 0.02, 0.02, 'chrome', 0, 0.62, -0.205);
    const toolTag = frontLabel('工具柜', 0.4, C.info);
    toolTag.position.set(0, 0.76, -0.206);
    toolTag.rotation.y = Math.PI;
    tool.add(toolTag);
    root.add(tool);

    const bin = new THREE.Group();
    bin.name = '废料箱';
    bin.position.set(2.75, 0, 9.93);
    bin.userData.layer = 'rack';
    addBox(bin, 0.45, 0.52, 0.45, 'dark', 0, 0.26, 0);
    addBox(bin, 0.47, 0.05, 0.47, 'safety', 0, 0.55, 0);
    const binTag = frontLabel('废料', 0.28, C.safety);
    binTag.position.set(0, 0.4, -0.228);
    binTag.rotation.y = Math.PI;
    bin.add(binTag);
    root.add(bin);

    /* ----- 南北两列桥架（y=2.9，8 段拼接 + 每 2.5m 吊架） ----- */
    [{ z: 1.0, x0: 0.8 }, { z: 9.05, x0: 0.8 }].forEach(function (spec) {
      const g = new THREE.Group();
      g.name = '线缆桥架';
      g.userData.layer = 'gantry';

      const SEG = 8;
      const SEG_LEN = 1.62;
      for (let i = 0; i < SEG; i++) {
        const cx = spec.x0 + SEG_LEN * (i + 0.5);
        addBox(g, SEG_LEN - 0.02, 0.02, 0.18, 'steelDark', cx, 2.9, spec.z);
        addBox(g, SEG_LEN - 0.02, 0.07, 0.02, 'steelDark', cx, 2.935, spec.z - 0.08);
        addBox(g, SEG_LEN - 0.02, 0.07, 0.02, 'steelDark', cx, 2.935, spec.z + 0.08);
        addBox(g, SEG_LEN - 0.14, 0.035, 0.055, 'dark', cx, 2.93, spec.z - 0.035);
        addBox(g, SEG_LEN - 0.14, 0.035, 0.045, 'dark', cx, 2.93, spec.z + 0.03);
      }

      for (let i = 0; i < 6; i++) {
        const hx = 1.3 + i * 2.3;
        addBox(g, 0.03, 0.55, 0.03, 'steelDark', hx, 3.185, spec.z);
        addBox(g, 0.12, 0.03, 0.22, 'steelDark', hx, 2.885, spec.z);
      }

      /* 桁架高度通长吊梁，吊架不悬空 */
      addBox(g, 13.2, 0.05, 0.05, 'steelDark', 7.3, 3.45, spec.z);

      root.add(g);
    });

    /* ----- 工位顶部线性灯（只做发光面，不加灯源） ----- */
    TW.Config.STATIONS.forEach(function (st) {
      const g = new THREE.Group();
      g.name = '工位灯-' + st.id;
      g.position.set(st.x, 3.05, st.z);
      g.userData.layer = 'gantry';

      const body = addBox(g, 0.9, 0.06, 0.05, 'steelDark', 0, 0, 0);
      body.name = '灯体';

      const face = new THREE.Mesh(new THREE.PlaneGeometry(0.8, 0.12), mat('screen'));
      face.rotation.x = Math.PI / 2;
      face.position.y = -0.034;
      face.name = '灯发光面';
      face.userData.layer = 'gantry';
      face.userData.noPick = true;
      g.add(face);

      /* 灯下地面光斑：让"有照明"这件事在地面上可见 */
      addLightPool(st.x, st.z, 1.25);

      root.add(g);
    });

    /* ----- 厂房建筑（墙板 / H 型柱 / 桁架 / 采光带） ----- */
    const shell = buildFactoryShell();
    shell.userData.layer = 'shell';
    root.add(shell);

    /* ----- 环境要素：工人 / 叉车 / 检修楼梯 ----- */
    root.add(buildWorker(2.4, 4.9, Math.PI * 0.5, 0x8fb3d0));
    root.add(buildWorker(7.8, 4.5, -Math.PI * 0.5, 0xb7bec2));
    root.add(buildWorker(11.6, 9.15, Math.PI, 0x8fb3d0));
    root.add(buildWorker(6.2, 1.0, 0, 0xb7bec2));
    root.add(buildForklift(4.2, 4.55, 0));
    root.add(buildStairs(15.35, 8.9, 0));

    /* ----- 图层集合（覆盖 8 个 key） ----- */
    const layerMap = collectLayers(root);

    const registry = {
      root: root,
      stations: stations,
      zones: zones,
      conveyors: conveyors,
      fences: fences,
      racks: racks,
      agv: agv,
      markers: markers,
      constraint: constraint,
      route: route,
      routeLength: routeLength,
      layerMap: layerMap
    };

    api.registry = registry;
    api.route = route;
    api.routeLength = routeLength;
    return registry;
  }

  /* ---------------- 弧长 / 就近查询 ---------------- */

  function stationByS(s) {
    const reg = api.registry;
    if (!reg || !reg.stations) return null;
    for (let i = 0; i < reg.stations.length; i++) {
      if (Math.abs(reg.stations[i].s - s) <= 0.4) return reg.stations[i];
    }
    return null;
  }

  function stationAt(x, z) {
    const reg = api.registry;
    if (!reg || !reg.stations) return null;
    let best = null;
    let bestD2 = Infinity;
    reg.stations.forEach(function (st) {
      const d2 = (st.x - x) * (st.x - x) + (st.z - z) * (st.z - z);
      if (d2 < bestD2) { bestD2 = d2; best = st; }
    });
    return best;
  }

  const api = {
    build: build,
    registry: null,
    route: [],
    routeLength: 0,
    stationByS: stationByS,
    stationAt: stationAt
  };

  return api;
})();
