/* ============================================================
 * fixtures.js — 10 类自制夹具模型（Task 2 / Agent A）
 * 契约：window.TW.Fixtures
 *   get(id) -> THREE.Group | null      // id: 'F1'..'F10'
 *   list()  -> TW.Config.FIXTURES 浅拷贝
 *
 * 约定：
 *   - 每件夹具为独立 Group，原点在底面中心，可直接放到展示转台；
 *   - userData.fixtureId / fixtureName / parts[{name,func,spec,mesh,home,explode}]；
 *   - 单件尺寸 0.3–1.2m，3–6 个命名部件；
 *   - 材质沿用 TW.Materials.get()；铭牌为 Canvas 程序化贴图，无外部资源；
 *   参数文案取自 Config.FIXTURES（表 9-1），尺寸为演示近似。
 * ============================================================ */
window.TW = window.TW || {};

(function () {
  'use strict';

  const C = TW.Config;
  const MD = C.DIMS.module;

  /* ---------- 基础几何 ---------- */
  function box(w, h, d, matKey, x, y, z, rot) {
    const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), TW.Materials.get(matKey));
    m.position.set(x || 0, y || 0, z || 0);
    if (rot) m.rotation.set(rot[0] || 0, rot[1] || 0, rot[2] || 0);
    return m;
  }

  function cyl(r, h, matKey, x, y, z, rot, seg) {
    const m = new THREE.Mesh(
      new THREE.CylinderGeometry(r, r, h, seg || 10, 1),
      TW.Materials.get(matKey)
    );
    m.position.set(x || 0, y || 0, z || 0);
    if (rot) m.rotation.set(rot[0] || 0, rot[1] || 0, rot[2] || 0);
    return m;
  }

  function torus(R, tube, matKey, x, y, z, rot) {
    const m = new THREE.Mesh(new THREE.TorusGeometry(R, tube, 6, 14), TW.Materials.get(matKey));
    m.position.set(x || 0, y || 0, z || 0);
    if (rot) m.rotation.set(rot[0] || 0, rot[1] || 0, rot[2] || 0);
    return m;
  }

  function put(parent, mesh) { parent.add(mesh); return mesh; }

  function markLayer(root, layer) {
    root.traverse(function (o) {
      if (o.isMesh || o.isInstancedMesh) o.userData.layer = layer;
    });
    return root;
  }

  /* 部件注册：mesh 为 Group 直属子对象 */
  function regPart(g, mesh, name, func, spec, explode, layer) {
    if (!mesh.parent) g.add(mesh);      // 直属挂到夹具 Group
    mesh.userData.partName = name;
    mesh.userData.partFunc = func;
    mesh.userData.partSpec = spec;
    markLayer(mesh, layer || 'robot');
    const ex = new THREE.Vector3(explode[0] || 0, explode[1] || 0, explode[2] || 0);
    g.userData.parts.push({
      name: name, func: func, spec: spec, mesh: mesh,
      home: mesh.position.clone(),
      explode: ex,
      explodeOffset: ex
    });
    return mesh;
  }

  /* InstancedMesh 阵列（10×5 等） */
  function arrayMesh(cols, rows, pitchX, pitchZ, r, h, matKey, y, seg) {
    const geo = new THREE.CylinderGeometry(r, r, h, seg || 8, 1);
    const im = new THREE.InstancedMesh(geo, TW.Materials.get(matKey), cols * rows);
    const dummy = new THREE.Object3D();
    let i = 0;
    for (let ri = 0; ri < rows; ri++) {
      for (let ci = 0; ci < cols; ci++) {
        dummy.position.set(
          (ci - (cols - 1) / 2) * pitchX,
          0,
          (ri - (rows - 1) / 2) * pitchZ
        );
        dummy.rotation.set(0, 0, 0);
        dummy.scale.set(1, 1, 1);
        dummy.updateMatrix();
        im.setMatrixAt(i++, dummy.matrix);
      }
    }
    im.position.y = y || 0;
    im.instanceMatrix.needsUpdate = true;
    im.frustumCulled = false;
    return im;
  }

  /* 辊筒阵列（沿 Z 排布、轴沿 X） */
  function rollerRow(count, pitch, r, len, x, y, z0) {
    const geo = new THREE.CylinderGeometry(r, r, len, 8, 1);
    const im = new THREE.InstancedMesh(geo, TW.Materials.get('steelDark'), count);
    const dummy = new THREE.Object3D();
    for (let i = 0; i < count; i++) {
      dummy.position.set(x, y, z0 + i * pitch);
      dummy.rotation.set(0, 0, Math.PI / 2);
      dummy.scale.set(1, 1, 1);
      dummy.updateMatrix();
      im.setMatrixAt(i, dummy.matrix);
    }
    im.instanceMatrix.needsUpdate = true;
    im.frustumCulled = false;
    return im;
  }

  function newGroup() {
    const g = new THREE.Group();
    g.userData.parts = [];
    g.userData.refs = {};
    return g;
  }

  /* ---------- 夹具视觉细节：把手 / 螺栓 / 铭牌 / 防滑纹 ---------- */

  function det(parent, mesh) {
    parent.add(mesh);
    mesh.userData.layer = parent.userData.layer || 'robot';
    return mesh;
  }

  /* 铭牌：Canvas 程序化贴图（fixture id + 名称），无外部资源 */
  const tagCache = {};
  function tagTexture(text) {
    if (tagCache[text]) return tagCache[text];
    const W = 320, H = 96;
    const c = document.createElement('canvas');
    c.width = W; c.height = H;
    const g2 = c.getContext('2d');
    g2.fillStyle = '#162836';
    g2.fillRect(0, 0, W, H);
    g2.strokeStyle = '#5b7f9c';
    g2.lineWidth = 4;
    g2.strokeRect(3, 3, W - 6, H - 6);
    g2.fillStyle = '#dfeaf4';
    g2.textAlign = 'center';
    g2.textBaseline = 'middle';
    let fs = 40;
    g2.font = 'bold ' + fs + 'px "Microsoft YaHei","PingFang SC",sans-serif';
    while (fs > 16 && g2.measureText(text).width > W - 26) {
      fs -= 2;
      g2.font = 'bold ' + fs + 'px "Microsoft YaHei","PingFang SC",sans-serif';
    }
    g2.fillText(text, W / 2, H / 2 + 1);
    const t = new THREE.CanvasTexture(c);
    t.needsUpdate = true;
    tagCache[text] = t;
    return t;
  }

  function tagPlate(parent, text, w, h, x, y, z) {
    const mat = new THREE.MeshStandardMaterial({
      map: tagTexture(text),
      roughness: 0.5,
      metalness: 0.15,
      emissive: 0x24384a,
      emissiveIntensity: 0.35
    });
    const m = new THREE.Mesh(new THREE.PlaneGeometry(w, h), mat);
    m.position.set(x, y, z);
    m.name = '夹具铭牌';
    return det(parent, m);
  }

  /* 4 颗地脚 / 法兰螺栓（6 段矮圆柱） */
  function bolts(parent, cx, cy, cz, dx, dz) {
    [[-1, -1], [1, -1], [-1, 1], [1, 1]].forEach(function (s) {
      det(parent, cyl(0.008, 0.006, 'steelDark',
        cx + s[0] * dx, cy, cz + s[1] * dz, null, 6));
    });
  }

  /* U 形把手：横杆 + 两根立柱 */
  function handle(parent, x, y, z, len, alongX) {
    const half = len / 2 - 0.012;
    det(parent, box(alongX ? len : 0.012, 0.012, alongX ? 0.012 : len, 'steel', x, y + 0.035, z));
    [-1, 1].forEach(function (s) {
      det(parent, box(0.012, 0.035, 0.012, 'steelDark',
        x + (alongX ? s * half : 0), y + 0.0175, z + (alongX ? 0 : s * half)));
    });
  }

  /* 防滑纹：沿 Z 的细筋条 */
  function ribs(parent, n, x0, step, y, z, w, d) {
    for (let i = 0; i < n; i++) {
      det(parent, box(w, 0.0025, d, 'dark', x0 + i * step, y, z));
    }
  }

  /* ============================================================
   * F1 电芯 10 联真空吸爪（0.55×0.30×0.18）
   * ============================================================ */
  function buildF1(f) {
    const g = newGroup();

    const flange = put(g, box(0.12, 0.04, 0.12, 'steel', 0, 0.25, 0));
    put(flange, cyl(0.03, 0.08, 'steelDark', 0, -0.03, 0, null, 8));
    regPart(g, flange, '快换法兰', '与机器人末端快换对接，保证重复定位',
      '0.12×0.12m · 快换接口（演示近似）', [0, 0.3, 0], 'robot');

    const beam = put(g, box(0.5, 0.04, 0.06, 'steel', 0, 0.2, 0));
    put(beam, box(0.5, 0.02, 0.02, 'steelDark', 0, -0.03, 0));
    regPart(g, beam, '吸爪横梁', '承载 10 个吸头，间距 18.5–20mm 可调',
      '长 0.5m · 铝型材（演示近似）', [0, 0.2, 0], 'robot');

    const heads = box(0.48, 0.03, 0.05, 'steelDark', 0, 0.14, 0);
    for (let i = 0; i < 10; i++) {
      put(heads, cyl(0.008, 0.05, 'cellCap', -0.09 + i * 0.02, -0.04, 0, null, 6));
    }
    regPart(g, heads, '10 联吸头', '每次吸 10 枚电芯，兼容 Φ18',
      '10 个 POM 吸头 · 间距可调（待校核）', [0, -0.2, 0], 'robot');

    const port = put(g, cyl(0.012, 0.12, 'steelDark', 0.2, 0.2, 0, [0, 0, Math.PI / 2], 8));
    put(port, box(0.03, 0.03, 0.03, 'accent', 0.06, 0, 0));
    regPart(g, port, '真空接口', '接入真空发生器，-60kPa 吸附',
      'Φ24 快插 · 真空 -60kPa（演示近似）', [0.35, 0.1, 0], 'robot');

    /* 细节：法兰螺栓 / 搬把手 / 铭牌 / 吸头防滑纹 */
    bolts(flange, 0, 0.021, 0, 0.036, 0.036);
    handle(beam, -0.15, 0.02, 0, 0.16, true);
    tagPlate(beam, f.id + ' ' + f.name, 0.14, 0.04, 0.13, 0, 0.031);
    ribs(heads, 5, -0.16, 0.08, 0.017, 0, 0.004, 0.042);

    return g;
  }

  /* ============================================================
   * F2 电芯分选换向转盘（0.42×0.42×0.30）
   * ============================================================ */
  function buildF2(f) {
    const g = newGroup();

    const base = put(g, box(0.3, 0.05, 0.3, 'frame', 0, 0.025, 0));
    regPart(g, base, '机架底座', '转盘安装基座，固定于分选工位', '0.30×0.30×0.05m（演示近似）', [0, -0.2, 0], 'robot');

    const table = put(g, cyl(0.15, 0.04, 'steelDark', 0, 0.18, 0, null, 12));
    put(table, cyl(0.06, 0.08, 'steel', 0, 0.04, 0, null, 10));
    regPart(g, table, '回转台面', '承载电芯并回转 180°', 'Φ0.30m · 气动分度（演示近似）', [0, 0.25, 0], 'robot');

    const seat = box(0.05, 0.06, 0.18, 'steel', 0.04, 0.24, 0, [0, 0, 0.35]);
    put(seat, box(0.05, 0.06, 0.18, 'steel', -0.04, 0.24, 0, [0, 0, -0.35]));
    regPart(g, seat, 'V 型定位座', '电芯 V 型自定心，防止换向时滑移',
      '适配 Φ18×65 · 45 钢（演示近似）', [0.2, 0.15, 0], 'robot');

    const drive = put(g, box(0.16, 0.18, 0.16, 'press', 0.22, 0.12, 0));
    put(drive, cyl(0.025, 0.16, 'steelDark', -0.1, 0.06, 0, [0, 0, Math.PI / 2], 8));
    regPart(g, drive, '分度驱动', '伺服 / 气动分度，180° 换向',
      '0.2kW · 分度精度 ±0.5°（演示近似）', [0.35, 0.1, 0], 'robot');

    /* 细节：地脚螺栓 / 铭牌 / 搬把手 / 台面防尘圈 */
    bolts(base, 0, 0.026, 0, 0.115, 0.115);
    tagPlate(base, f.id + ' ' + f.name, 0.13, 0.04, 0, 0, 0.151);
    handle(base, 0.10, 0.025, -0.14, 0.10, true);
    det(base, torus(0.155, 0.006, 'dark', 0, 0.062, 0, [Math.PI / 2, 0, 0]));

    return g;
  }

  /* ============================================================
   * F3 不合格品分料理道（0.80×0.50×0.75）
   * ============================================================ */
  function buildF3(f) {
    const g = newGroup();

    const frame = put(g, box(0.8, 0.04, 0.5, 'frame', 0, 0.28, 0));
    [-0.35, 0.35].forEach(function (x) {
      [-0.2, 0.2].forEach(function (z) {
        put(frame, box(0.04, 0.56, 0.04, 'steelDark', x, -0.28, z));
      });
    });
    regPart(g, frame, '料道支架', '支撑双层滑槽与料箱', '0.80×0.50×0.60m · 铝型材（演示近似）', [0, -0.25, 0], 'rack');

    const chute1 = box(0.7, 0.04, 0.3, 'rack', 0.05, 0.42, 0, [-0.14, 0, 0]);
    put(chute1, box(0.7, 0.02, 0.03, 'steelDark', 0, 0.02, 0.15));
    put(chute1, box(0.7, 0.02, 0.03, 'steelDark', 0, 0.02, -0.15));
    regPart(g, chute1, '上层滑槽', '异常电芯一级滑落，槽宽按 Φ18 配',
      '槽宽 Φ18 + 间隙（待校核）', [0, 0.3, 0], 'rack');

    const chute2 = box(0.6, 0.04, 0.26, 'rack', 0.1, 0.22, 0.02, [-0.1, 0, 0]);
    regPart(g, chute2, '下层滑槽', '二级缓冲滑落，减少电芯冲击',
      '0.60×0.26m · 铝型材（演示近似）', [0, -0.2, 0], 'rack');

    const bin = put(g, box(0.26, 0.18, 0.24, 'rack', 0.24, 0.09, 0.14));
    put(bin, box(0.22, 0.02, 0.2, 'steelDark', 0, 0.1, 0));
    regPart(g, bin, '收集料箱', '离线收集不合格电芯，满料报警',
      '0.26×0.24×0.18m（演示近似）', [0.3, 0.1, 0.2], 'rack');

    const gate = box(0.04, 0.1, 0.3, 'steel', 0.38, 0.42, 0);
    regPart(g, gate, '分流挡板', '切换上层 / 下层料道',
      '气缸驱动 · 行程 0.1m（演示近似）', [0.3, 0.2, 0], 'robot');

    /* 细节：支架螺栓 / 料道搬把手 / 料箱铭牌 / 槽底防滑纹 */
    bolts(frame, 0, 0.022, 0, 0.36, 0.21);
    handle(chute1, 0.10, 0.0, -0.16, 0.18, true);
    tagPlate(bin, f.id + ' ' + f.name, 0.10, 0.03, 0, 0.02, 0.121);
    ribs(chute1, 3, -0.15, 0.15, 0.022, 0, 0.02, 0.10);

    return g;
  }

  /* ============================================================
   * F4 50 格电芯装盘托盘（0.30×0.22×0.08）
   * ============================================================ */
  function buildF4(f) {
    const g = newGroup();

    const body = put(g, box(0.26, 0.03, 0.16, 'pallet', 0, 0.015, 0));
    put(body, box(0.26, 0.01, 0.16, 'steelDark', 0, 0.02, 0));
    regPart(g, body, '托盘本体', '10×5 阵列承载，朝上防错',
      '0.26×0.16×0.03m · POM / 电木（演示近似）', [0, -0.15, 0], 'rack');

    const grid = arrayMesh(MD.cols, MD.rows, 0.0195, 0.0195, 0.0095, 0.02, 'steelDark', 0.045, 8);
    regPart(g, grid, '50 格阵列', '50 个格位，格距 18.5–20mm',
      '10×5 · 格距 19.5mm（建模值）', [0, 0.2, 0], 'rack');

    const pin = put(g, cyl(0.006, 0.03, 'steel', -0.12, 0.045, -0.07, null, 8));
    put(pin, cyl(0.006, 0.03, 'steel', 0.12, 0, 0.07, null, 8));
    regPart(g, pin, '定位销', '一面两销定位，保证装盘重复精度',
      'Φ12 · 销距 0.24m（演示近似）', [-0.2, 0.15, -0.1], 'rack');

    const edge = box(0.26, 0.02, 0.02, 'accent', 0, 0.05, 0.09);
    put(edge, box(0.02, 0.02, 0.16, 'accent', -0.13, 0, 0));
    regPart(g, edge, '防错挡边', '限制电芯朝向，正极朝上装盘',
      '0.26×0.02m · 铝合金（演示近似）', [0, 0.15, 0.2], 'rack');

    /* 细节：两侧搬把手 / 四角螺栓 / 铭牌 */
    handle(body, -0.125, 0.03, 0, 0.10, false);
    handle(body, 0.125, 0.03, 0, 0.10, false);
    bolts(body, 0, 0.032, 0, 0.11, 0.07);
    tagPlate(body, f.id + ' ' + f.name, 0.10, 0.028, 0, 0.018, 0.081);

    return g;
  }

  /* ============================================================
   * F5 下 / 上支架定位夹具（0.34×0.26×0.12）
   * ============================================================ */
  function buildF5(f) {
    const g = newGroup();

    const base = put(g, box(0.34, 0.04, 0.26, 'steelDark', 0, 0.02, 0));
    regPart(g, base, '夹具底板', '全流程定位基准，安装于工装板',
      '0.34×0.26×0.04m · 45 钢（演示近似）', [0, -0.15, 0], 'robot');

    const pin1 = put(g, cyl(0.012, 0.07, 'steel', -0.1, 0.075, -0.07, null, 10));
    regPart(g, pin1, '圆形主销', '主定位销，限制两个平移自由度',
      'Φ12 · 有效高 0.07m（待核实）', [-0.2, 0.15, 0], 'robot');

    const pin2 = put(g, cyl(0.01, 0.07, 'steel', 0.1, 0.075, 0.07, null, 10));
    regPart(g, pin2, '菱形副销', '副定位销，仅限制旋转自由度',
      'Φ10 · 菱形销（待核实）', [0.2, 0.15, 0], 'robot');

    const clamp = box(0.05, 0.06, 0.16, 'steel', 0.14, 0.1, 0);
    regPart(g, clamp, '快换夹紧块', '气动夹紧，30s 内完成快换',
      '夹紧力 0.3kN · 铝合金（演示近似）', [0.25, 0.1, 0], 'robot');

    const stop = box(0.26, 0.04, 0.03, 'steelDark', 0, 0.07, -0.11);
    regPart(g, stop, '定位挡块', '限制支架沿长边方向位置',
      '0.26×0.03m · 45 钢（演示近似）', [0, 0.1, -0.25], 'robot');

    /* 细节：搬把手 / 四角螺栓 / 铭牌 / 排屑槽 */
    handle(base, 0, 0.04, -0.13, 0.16, true);
    bolts(base, 0, 0.042, 0, 0.13, 0.09);
    tagPlate(base, f.id + ' ' + f.name, 0.13, 0.035, 0, 0.02, 0.131);
    det(base, box(0.26, 0.0025, 0.006, 'dark', 0, 0.041, -0.03));
    det(base, box(0.26, 0.0025, 0.006, 'dark', 0, 0.041, 0.03));

    return g;
  }

  /* ============================================================
   * F6 电芯整盘顶升压入治具（0.30×0.24×0.28）
   * ============================================================ */
  function buildF6(f) {
    const g = newGroup();

    const base = put(g, box(0.3, 0.04, 0.24, 'steelDark', 0, 0.02, 0));
    regPart(g, base, '治具底座', '顶升治具安装基座', '0.30×0.24×0.04m（演示近似）', [0, -0.15, 0], 'robot');

    const rods = arrayMesh(MD.cols, MD.rows, 0.018, 0.018, 0.0035, 0.1, 'steelDark', 0.11, 6);
    regPart(g, rods, '50 导柱阵列', '50 根导柱同步导向，整盘电芯垂直入孔',
      '50 根 Φ7 导柱 · 10×5（演示近似）', [0, 0.25, 0], 'robot');

    const plate = put(g, box(0.26, 0.03, 0.16, 'steel', 0, 0.18, 0));
    put(plate, box(0.2, 0.02, 0.1, 'steelDark', 0, 0.03, 0));
    regPart(g, plate, '浮动顶板', '浮顶缓冲，均压 50 枚电芯',
      '0.26×0.16m · 浮动量 5mm（演示近似）', [0, 0.2, 0], 'robot');

    const springs = put(g, cyl(0.012, 0.06, 'steelDark', -0.1, 0.08, -0.07, null, 8));
    put(springs, cyl(0.012, 0.06, 'steelDark', 0.1, 0, 0.07, null, 8));
    put(springs, cyl(0.012, 0.06, 'steelDark', -0.1, 0, 0.07, null, 8));
    put(springs, cyl(0.012, 0.06, 'steelDark', 0.1, 0, -0.07, null, 8));
    regPart(g, springs, '缓冲弹簧座', '吸收压入冲击，保护电芯',
      '4 组 · 刚度 120N/mm（演示近似）', [-0.2, 0.1, 0], 'robot');

    /* 细节：两侧搬把手 / 四角螺栓 / 铭牌 / 顶板防滑纹 */
    handle(base, -0.12, 0.04, 0, 0.10, false);
    handle(base, 0.12, 0.04, 0, 0.10, false);
    bolts(base, 0, 0.042, 0, 0.12, 0.09);
    tagPlate(base, f.id + ' ' + f.name, 0.12, 0.035, 0, 0.02, 0.121);
    ribs(plate, 3, -0.06, 0.06, 0.017, 0, 0.004, 0.10);

    return g;
  }

  /* ============================================================
   * F7 汇流排抓取 / 预定位抓手（0.30×0.22×0.28）
   * ============================================================ */
  function buildF7(f) {
    const g = newGroup();

    const flange = put(g, box(0.1, 0.04, 0.1, 'steel', 0, 0.24, 0));
    put(flange, cyl(0.025, 0.08, 'steelDark', 0, -0.03, 0, null, 8));
    regPart(g, flange, '快换法兰', '机器人末端快换接口', '0.10×0.10m（演示近似）', [0, 0.3, 0], 'robot');

    const body = put(g, box(0.24, 0.08, 0.14, 'steel', 0, 0.16, 0));
    put(body, box(0.2, 0.02, 0.1, 'steelDark', 0, -0.04, 0));
    regPart(g, body, '抓手本体', '仿形吸附汇流排，件重 400g',
      '0.24×0.14m · 铝合金 + POM（演示近似）', [0, 0.2, 0], 'robot');

    const pads = put(g, box(0.2, 0.02, 0.03, 'steel', 0, 0.11, 0.04));
    put(pads, box(0.2, 0.02, 0.03, 'steel', 0, 0, -0.04));
    put(pads, box(0.03, 0.02, 0.11, 'steel', -0.08, 0, 0));
    regPart(g, pads, '仿形吸盘组', '三点仿形吸附，防止薄片变形',
      '3 个吸盘 · -40kPa（演示近似）', [0, -0.15, 0], 'robot');

    const magnet = put(g, box(0.04, 0.06, 0.04, 'warn', 0.11, 0.16, 0));
    regPart(g, magnet, '磁吸辅助', '磁吸防止汇流排掉落，与真空冗余',
      '2 组磁铁 · 保持力 5N（演示近似）', [0.3, 0.1, 0], 'robot');

    const pins = put(g, cyl(0.006, 0.04, 'steelDark', -0.08, 0.1, 0.05, null, 8));
    put(pins, cyl(0.006, 0.04, 'steelDark', 0.08, 0, -0.05, null, 8));
    regPart(g, pins, '预定位销', '与支架孔预定位，提高放置精度',
      'Φ12 · 预定位精度 ±0.1mm（演示近似）', [0, 0.05, 0.2], 'robot');

    /* 细节：法兰螺栓 / 搬把手 / 铭牌 / 真空接头 */
    bolts(flange, 0, 0.021, 0, 0.030, 0.030);
    handle(body, 0.06, 0.04, 0, 0.08, true);
    tagPlate(body, f.id + ' ' + f.name, 0.10, 0.03, -0.03, 0, 0.071);
    det(body, cyl(0.008, 0.04, 'steelDark', 0.09, 0.05, 0, [0, 0, Math.PI / 2], 6));
    det(body, cyl(0.011, 0.012, 'accent', 0.112, 0.05, 0, [0, 0, Math.PI / 2], 6));

    return g;
  }

  /* ============================================================
   * F8 绝缘板压装模（0.30×0.24×0.24）
   * ============================================================ */
  function buildF8(f) {
    const g = newGroup();

    const seat = put(g, box(0.3, 0.05, 0.24, 'press', 0, 0.22, 0));
    regPart(g, seat, '上模座', '与伺服压机连接，传递压装力',
      '0.30×0.24×0.05m · 铝合金（演示近似）', [0, 0.3, 0], 'robot');

    const plate = put(g, box(0.28, 0.03, 0.22, 'steel', 0, 0.13, 0));
    regPart(g, plate, '均压板', '均压压装，避免绝缘板局部压裂',
      '0.28×0.22m · 电木 + 铝合金（演示近似）', [0, 0.15, 0], 'robot');

    const springs = put(g, cyl(0.014, 0.06, 'steelDark', -0.1, 0.17, -0.08, null, 8));
    put(springs, cyl(0.014, 0.06, 'steelDark', 0.1, 0, 0.08, null, 8));
    put(springs, cyl(0.014, 0.06, 'steelDark', -0.1, 0, 0.08, null, 8));
    put(springs, cyl(0.014, 0.06, 'steelDark', 0.1, 0, -0.08, null, 8));
    regPart(g, springs, '弹簧浮动接头', '4 组浮动，均压补偿装配公差',
      '4 组 · 压缩量 3mm（演示近似）', [-0.2, 0.15, 0], 'robot');

    const guide = put(g, cyl(0.01, 0.12, 'steel', -0.12, 0.1, 0, null, 8));
    put(guide, cyl(0.01, 0.12, 'steel', 0.12, 0, 0, null, 8));
    regPart(g, guide, '导向柱', '压装导向，防止绝缘板偏转',
      'Φ20 · 2 根（演示近似）', [0, -0.1, 0.2], 'robot');

    const quick = put(g, box(0.08, 0.04, 0.08, 'steelDark', 0, 0.27, 0));
    put(quick, cyl(0.02, 0.04, 'accent', 0, 0.03, 0, null, 8));
    regPart(g, quick, '快换接口', '压装模快换，换型 ≤30s',
      '0.08×0.08m · 快换盘（演示近似）', [0.2, 0.25, 0], 'robot');

    /* 细节：两侧搬把手 / 四角螺栓 / 铭牌 / 模座防滑纹 */
    handle(seat, -0.11, 0.03, 0, 0.10, false);
    handle(seat, 0.11, 0.03, 0, 0.10, false);
    bolts(seat, 0, 0.027, 0, 0.12, 0.09);
    tagPlate(seat, f.id + ' ' + f.name, 0.11, 0.03, 0, 0.0, 0.121);
    ribs(seat, 3, -0.06, 0.06, 0.027, 0, 0.004, 0.12);

    return g;
  }

  /* ============================================================
   * F9 夹抱式在线翻转机（0.90×0.80×1.00）
   * ============================================================ */
  function buildF9(f) {
    const g = newGroup();

    const base = put(g, box(0.9, 0.08, 0.8, 'frame', 0, 0.04, 0));
    [-0.38, 0.38].forEach(function (x) {
      [-0.3, 0.3].forEach(function (z) {
        put(base, box(0.06, 0.35, 0.06, 'steelDark', x, 0.22, z));
      });
    });
    regPart(g, base, '机架底座', '翻转机安装基座，保持输送面高度',
      '0.90×0.80×0.08m · 型钢（演示近似）', [0, -0.25, 0], 'robot');

    const lift = put(g, box(0.8, 0.06, 0.6, 'conveyorDark', 0, 0.4, 0));
    put(lift, cyl(0.035, 0.24, 'steel', 0, -0.1, 0, null, 8));
    regPart(g, lift, '顶升平台', '顶起工装板至翻转中心',
      '顶升 0.1m · 负载 20kg（演示近似）', [0, -0.2, 0], 'robot');

    const ring = torus(0.25, 0.03, 'frame', 0, 0.72, 0);
    put(ring, box(0.05, 0.05, 0.05, 'accent', 0.25, 0, 0));
    put(ring, box(0.05, 0.05, 0.05, 'accent', -0.25, 0, 0));
    regPart(g, ring, '翻转环', '绕水平轴 180° 回转，露出模组底面',
      '环径 0.5m · 回转 180°/6s（演示近似）', [0, 0.35, 0], 'robot');

    const clamp = box(0.2, 0.04, 0.1, 'steel', 0, 0.72, 0);
    [-0.06, 0.06].forEach(function (z) {
      put(clamp, box(0.16, 0.12, 0.02, 'steelDark', 0, 0, z));
    });
    regPart(g, clamp, '夹抱夹爪', '夹持模组两端，随环同步翻转',
      '夹持范围 0.2×0.11m（待核实）', [0, 0, -0.25], 'robot');

    const drive = put(g, box(0.16, 0.22, 0.16, 'press', 0.36, 0.72, 0));
    put(drive, cyl(0.03, 0.16, 'steelDark', -0.12, 0, 0, [0, 0, Math.PI / 2], 8));
    regPart(g, drive, '回转驱动', '伺服减速机驱动翻转环分度',
      '0.4kW · 输出 40rpm（演示近似）', [0.35, 0.1, 0], 'robot');

    /* 细节：地脚螺栓 / 两侧搬把手 / 铭牌 / 平台防滑纹 */
    bolts(base, 0, 0.084, 0, 0.38, 0.33);
    handle(lift, -0.35, 0.03, 0, 0.18, false);
    handle(lift, 0.35, 0.03, 0, 0.18, false);
    tagPlate(base, f.id + ' ' + f.name, 0.18, 0.05, 0, 0.0, 0.401);
    ribs(lift, 4, -0.30, 0.20, 0.032, 0, 0.005, 0.50);

    return g;
  }

  /* ============================================================
   * F10 线尾缓存辊筒线与 AGV 对接接口（1.20×0.60×0.55）
   * ============================================================ */
  function buildF10(f) {
    const g = newGroup();

    const frame = put(g, box(1.2, 0.06, 0.5, 'frame', 0, 0.42, 0));
    [-0.5, 0.5].forEach(function (x) {
      [-0.18, 0.18].forEach(function (z) {
        put(frame, box(0.06, 0.39, 0.06, 'steelDark', x, -0.21, z));
      });
    });
    put(frame, box(0.04, 0.38, 0.04, 'steelDark', 0, -0.2, 0.2));
    regPart(g, frame, '辊筒机架', '缓存线机架，接口高度按 AGV 顶升高度配',
      '1.20×0.50m · 型钢 / 铝型材（演示近似）', [0, -0.25, 0], 'robot');

    const rollers = rollerRow(6, 0.13, 0.024, 0.44, -0.33, 0.47, 0);
    regPart(g, rollers, '辊筒组', '无动力 / 动力辊筒缓存，积放工件',
      '6 根辊筒 · Φ48（演示近似）', [0, 0.2, 0], 'robot');

    const dock = put(g, box(0.08, 0.16, 0.5, 'agv', 0.58, 0.4, 0));
    put(dock, box(0.04, 0.04, 0.46, 'accent', -0.05, 0.08, 0));
    put(dock, box(0.04, 0.04, 0.46, 'accent', -0.05, -0.08, 0));
    regPart(g, dock, 'AGV 对接导向', '导向定位，保证 AGV 顶升对中',
      '对接高度 0.4m · 双侧导向（演示近似）', [0.35, 0, 0], 'robot');

    const handshake = put(g, box(0.12, 0.06, 0.12, 'steelDark', 0.5, 0.52, 0.2));
    put(handshake, box(0.06, 0.02, 0.06, 'ok', 0, 0.04, 0));
    regPart(g, handshake, '信号握手接口', 'WiFi + 光电到位信号握手',
      '延迟 ≤50ms（演示近似）', [0.3, 0.2, 0.2], 'robot');

    const stop = put(g, box(0.06, 0.14, 0.06, 'accent', -0.5, 0.52, 0.2));
    put(stop, box(0.04, 0.04, 0.2, 'accent', 0, 0.06, 0));
    regPart(g, stop, '挡停器', '缓存线末端挡停，防止工件越位',
      '缓冲 0.15m · 气动（演示近似）', [-0.3, 0.2, 0.2], 'robot');

    /* 细节：框架螺栓 / 两端搬把手 / 铭牌 */
    bolts(frame, 0, 0.032, 0, 0.45, 0.20);
    handle(frame, -0.45, 0.03, 0, 0.20, false);
    handle(frame, 0.45, 0.03, 0, 0.20, false);
    det(frame, box(0.19, 0.055, 0.008, 'cabinetDark', 0, 0, 0.249));
    tagPlate(frame, f.id + ' ' + f.name, 0.18, 0.05, 0, 0, 0.256);

    return g;
  }

  const BUILDERS = {
    F1: buildF1,
    F2: buildF2,
    F3: buildF3,
    F4: buildF4,
    F5: buildF5,
    F6: buildF6,
    F7: buildF7,
    F8: buildF8,
    F9: buildF9,
    F10: buildF10
  };

  /* ============================================================
   * 契约导出
   * ============================================================ */
  TW.Fixtures = {
    get: function (id) {
      const def = C.fixtureById(id);
      const fn = BUILDERS[id];
      if (!def || !fn) return null;

      const g = fn(def);
      g.userData.fixtureId = def.id;
      g.userData.fixtureName = def.name;
      g.userData.fixtureFunc = def.func;
      g.userData.fixtureSpec = def.spec;
      g.userData.fixtureMaterial = def.material;
      g.userData.fixtureProcess = def.process;
      g.userData.kind = 'fixture';
      return g;
    },
    list: function () {
      return C.FIXTURES.slice();
    }
  };
})();
