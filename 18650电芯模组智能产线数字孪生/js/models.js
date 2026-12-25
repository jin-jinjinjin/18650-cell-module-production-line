/* ============================================================
 * models.js — 低面数设备 / 零件工厂（Task 2 / Agent A）
 * 契约：window.TW.Models
 *   buildStation(st) / buildModule() / buildPallet() / buildAGV()
 *   buildConveyor(len) / buildRobot(kind) / buildPress() / buildWelder()
 *   buildFlipper() / buildTransfer() / buildFence(len) / buildRack(type)
 *
 * 约定：
 *   1) 所有 build 函数返回“原点局部坐标”的 THREE.Group，
 *      产线落位由 layout.js 负责，模型自身不摆位；
 *   2) 每个设备 Group 写入 userData：
 *      stationId / stationName / stationType / side /
 *      parts[{name,func,spec,mesh,home,explode}] / refs；
 *   3) 每个 mesh 写入 userData.layer，取值限定 8 种图层；
 *   4) 材质沿用 TW.Materials.get()；站号铭牌为 Canvas 程序化贴图，无外部资源；
 *   5) 圆柱 ≤12 段 / 球 ≤10 段，整体为低面数演示模型。
 *   所有尺寸为“演示近似”，非官方 STEP 模型。
 * ============================================================ */
window.TW = window.TW || {};

(function () {
  'use strict';

  const C = TW.Config;
  const D = C.DIMS;
  const MD = D.module;

  /* ============================================================
   * 一、基础几何与部件注册
   * ============================================================ */

  /* 盒体：w(x) / h(y) / d(z)，rot 可选 [rx,ry,rz] */
  function box(w, h, d, matKey, x, y, z, rot) {
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), TW.Materials.get(matKey));
    mesh.position.set(x || 0, y || 0, z || 0);
    if (rot) mesh.rotation.set(rot[0] || 0, rot[1] || 0, rot[2] || 0);
    return mesh;
  }

  /* 圆柱：默认轴向 Y，rot 可转向 */
  function cyl(r, h, matKey, x, y, z, rot, seg) {
    const mesh = new THREE.Mesh(
      new THREE.CylinderGeometry(r, r, h, seg || 10, 1),
      TW.Materials.get(matKey)
    );
    mesh.position.set(x || 0, y || 0, z || 0);
    if (rot) mesh.rotation.set(rot[0] || 0, rot[1] || 0, rot[2] || 0);
    return mesh;
  }

  /* 低面数球（关节） */
  function sph(r, matKey, x, y, z) {
    const mesh = new THREE.Mesh(new THREE.SphereGeometry(r, 8, 6), TW.Materials.get(matKey));
    mesh.position.set(x || 0, y || 0, z || 0);
    return mesh;
  }

  /* 翻转环：默认立于 XY 平面（法向 Z），面向线列外侧 */
  function torus(R, tube, matKey, x, y, z, rot) {
    const mesh = new THREE.Mesh(
      new THREE.TorusGeometry(R, tube, 6, 14),
      TW.Materials.get(matKey)
    );
    mesh.position.set(x || 0, y || 0, z || 0);
    if (rot) mesh.rotation.set(rot[0] || 0, rot[1] || 0, rot[2] || 0);
    return mesh;
  }

  function put(parent, mesh) {
    parent.add(mesh);
    return mesh;
  }

  /* 递归写图层标记（8 种合法图层之一） */
  function markLayer(root, layer) {
    root.traverse(function (o) {
      if (o.isMesh || o.isInstancedMesh) o.userData.layer = layer;
    });
    return root;
  }

  function newGroup() {
    const g = new THREE.Group();
    g.userData.parts = [];
    g.userData.refs = {};
    return g;
  }

  /* 注册可拆解部件（mesh 必须是 Group 的直属子对象） */
  function regPart(g, mesh, name, func, spec, explode, layer) {
    if (!mesh.parent) g.add(mesh);      // 直属挂到设备 Group，保证 home 为相对 Group 的局部坐标
    mesh.userData.partName = name;
    mesh.userData.partFunc = func;
    mesh.userData.partSpec = spec;
    markLayer(mesh, layer || 'robot');

    const ex = new THREE.Vector3(explode[0] || 0, explode[1] || 0, explode[2] || 0);
    g.userData.parts.push({
      name: name,
      func: func,
      spec: spec,
      mesh: mesh,
      home: mesh.position.clone(),
      explode: ex,
      explodeOffset: ex        // 兼容交互模块旧字段名，同一向量
    });
    return mesh;
  }

  /* ---------------- 视觉细节通用件（本次新增，不改对外契约） ---------------- */

  /* 管状线缆 / 软管：径向 5 段、纵向控制面数 */
  function tube(points, radius, matKey, tubular) {
    const curve = new THREE.CatmullRomCurve3(points);
    const geo = new THREE.TubeGeometry(curve, tubular || 10, radius, 5, false);
    return new THREE.Mesh(geo, TW.Materials.get(matKey));
  }

  function setLayer(root, layer) {
    root.traverse(function (o) {
      if (o.isMesh || o.isInstancedMesh) o.userData.layer = layer;
    });
    return root;
  }

  function dput(parent, mesh, layer) {
    parent.add(mesh);
    mesh.userData.layer = layer;
    return mesh;
  }

  /* 薄一圈深色倒角框：贴在支架上下表面边缘 */
  function rimFrame(parent, w, d, y, layer) {
    const t = 0.004;
    [1, -1].forEach(function (s) {
      markLayer(put(parent, box(w, 0.003, t, 'dark', 0, y, s * (d / 2 - t / 2))), layer);
      markLayer(put(parent, box(t, 0.003, d, 'dark', s * (w / 2 - t / 2), y, 0)), layer);
    });
  }

  /* 站号铭牌：Canvas 程序化生成，13 张，不外链任何资源 */
  const plateTexCache = {};
  function plateTexture(text) {
    if (plateTexCache[text]) return plateTexCache[text];
    const W = 512, H = 144;
    const c = document.createElement('canvas');
    c.width = W; c.height = H;
    const g2 = c.getContext('2d');
    g2.fillStyle = '#152836';
    g2.fillRect(0, 0, W, H);
    g2.strokeStyle = '#5d7f9c';
    g2.lineWidth = 6;
    g2.strokeRect(5, 5, W - 10, H - 10);
    g2.fillStyle = '#e9f2fa';
    g2.textAlign = 'center';
    g2.textBaseline = 'middle';
    let fs = 66;
    g2.font = 'bold ' + fs + 'px "Microsoft YaHei","PingFang SC",sans-serif';
    while (fs > 26 && g2.measureText(text).width > W - 56) {
      fs -= 2;
      g2.font = 'bold ' + fs + 'px "Microsoft YaHei","PingFang SC",sans-serif';
    }
    g2.fillText(text, W / 2, H / 2 + 2);
    const t = new THREE.CanvasTexture(c);
    t.needsUpdate = true;
    plateTexCache[text] = t;
    return t;
  }

  /*
   * 工位通用附件：三色信号灯柱 / HMI / 检修门 / 地脚螺栓 / 站号铭牌
   * 挂在工位 Group 下（不新增 parts 条目，不改变拆解枚举）。
   */
  function addStationDetails(g, st, refs) {
    if (!refs) return;
    const parts = g.userData.parts;
    if (!parts || !parts.length) return;

    g.updateMatrixWorld(true);
    const bb = new THREE.Box3().setFromObject(g);
    const topY = Math.max(bb.max.y, 1.0);

    /* 设备正面（+Z）：取底座 / 防护罩的前沿，避免被溜槽等凸出件带偏 */
    let baseFront = -Infinity;
    let guardFront = -Infinity;
    let midX = 0;
    let midZ = 0;
    parts.forEach(function (p) {
      const ob = new THREE.Box3().setFromObject(p.mesh);
      if (/底座/.test(p.name)) {
        baseFront = Math.max(baseFront, ob.max.z);
        midX = (ob.min.x + ob.max.x) / 2;
        midZ = (ob.min.z + ob.max.z) / 2;
      }
      if (/防护|围栏|光栅|护罩/.test(p.name)) guardFront = Math.max(guardFront, ob.max.z);
    });
    const frontZ = Math.min(Math.max(baseFront, guardFront, 0.42), bb.max.z) + 0.01;
    const frontW = Math.max(bb.max.x - bb.min.x, 1.2);
    const leftX = Math.min(-frontW / 2 + 0.14, -0.35);
    const rightX = Math.min(frontW / 2 - 0.16, 0.80);

    const kit = new THREE.Group();
    kit.name = '工位视觉附件';
    g.add(kit);

    /* 1) 三色信号灯柱：底座 + φ0.05 三段发光管，绿段注册呼吸灯 */
    const lampTop = Math.min(topY + 0.30, 2.05);
    const lampY0 = lampTop - 0.19;
    const lampX = leftX;
    const lampZ = frontZ + 0.08;
    const poleH = Math.max(0.5, lampY0 - 0.02);
    dput(kit, cyl(0.032, 0.02, 'cabinetDark', lampX, 0.03, lampZ, null, 8), 'shell');
    dput(kit, cyl(0.016, poleH, 'steelDark', lampX, 0.02 + poleH / 2, lampZ, null, 6), 'shell');
    const bulbGeo = new THREE.CylinderGeometry(0.025, 0.025, 0.05, 8, 1);
    const lampMeshes = {};
    [['green', 'lampGreen'], ['amber', 'lampAmber'], ['red', 'lampRed']].forEach(function (pair, i) {
      const mat = TW.Materials.get(pair[1]).clone();   // 独立材质，避免全站同步闪烁
      const bulb = new THREE.Mesh(bulbGeo, mat);
      bulb.position.set(lampX, lampY0 + 0.025 + i * 0.05, lampZ);
      kit.add(bulb);
      bulb.userData.layer = 'shell';
      lampMeshes[pair[0]] = bulb;
    });
    dput(kit, cyl(0.030, 0.014, 'dark', lampX, lampY0 - 0.007, lampZ, null, 8), 'shell');
    dput(kit, cyl(0.028, 0.012, 'dark', lampX, lampY0 + 0.156, lampZ, null, 8), 'shell');
    if (TW.FX && TW.FX.beacon) TW.FX.beacon(lampMeshes.green, 'run');
    refs.lamps = lampMeshes;

    /* 2) HMI 操作屏：落地支杆 + 深色面板 + 发光屏面，屏面朝 +Z */
    const hmiX = rightX;
    const hmiZ = frontZ + 0.22;
    dput(kit, cyl(0.028, 1.05, 'steelDark', hmiX, 0.525, hmiZ, null, 8), 'shell');
    dput(kit, box(0.035, 0.035, 0.10, 'steelDark', hmiX, 1.055, hmiZ - 0.035), 'shell');
    const hmi = new THREE.Group();
    hmi.position.set(hmiX, 1.115, hmiZ - 0.07);
    hmi.rotation.x = -0.16;
    kit.add(hmi);
    dput(hmi, box(0.18, 0.13, 0.026, 'dark', 0, 0, 0), 'shell');
    dput(hmi, box(0.19, 0.012, 0.034, 'cabinetDark', 0, 0.071, 0), 'shell');
    dput(hmi, cyl(0.008, 0.008, 'ok', 0.066, -0.048, 0.016, [Math.PI / 2, 0, 0], 6), 'shell');
    const screen = new THREE.Mesh(new THREE.PlaneGeometry(0.16, 0.11), TW.Materials.get('screen'));
    screen.position.set(0, 0, 0.014);
    hmi.add(screen);
    screen.userData.layer = 'shell';
    refs.hmi = hmi;

    /* 3) 站号铭牌：0.5×0.14，贴在设备正面顶部，不参与拆解拾取 */
    const labelNo = (st.no && st.no !== '—')
      ? (String(st.no).length < 2 ? '0' + st.no : String(st.no))
      : 'T';
    const labelText = labelNo + '  ' + st.name;
    const plateY = Math.min(Math.max(topY - 0.34, 0.95), 1.58);
    const plateX = 0.06;
    /* 在同一高度找正面最靠前的实体面作为挂点（如焊站防护帘） */
    let supportZ = frontZ;
    let hasSupport = false;
    g.traverse(function (o) {
      if (!o.isMesh || o.isInstancedMesh) return;
      const ob = new THREE.Box3().setFromObject(o);
      if (ob.max.y < plateY || ob.min.y > plateY) return;
      if (ob.max.x < plateX - 0.22 || ob.min.x > plateX + 0.22) return;
      if (ob.max.z >= frontZ - 0.05) hasSupport = true;
      if (ob.max.z > supportZ && ob.max.z < bb.max.z + 0.05) supportZ = ob.max.z;
    });
    const plateZ = supportZ + 0.012;
    /* 正面无面板的开放工位（如电芯装入）加一根铭牌立柱，避免悬空 */
    if (!hasSupport) {
      const mastH = Math.max(0.6, plateY - 0.05);
      dput(kit, cyl(0.014, mastH, 'steelDark', plateX, mastH / 2, plateZ - 0.04, null, 6), 'shell');
      dput(kit, cyl(0.04, 0.016, 'cabinetDark', plateX, 0.008, plateZ - 0.04, null, 8), 'shell');
    }
    dput(kit, box(0.53, 0.17, 0.012, 'cabinetDark', plateX, plateY, plateZ - 0.006), 'shell');
    dput(kit, box(0.02, 0.02, 0.06, 'steelDark', plateX - 0.20, plateY, plateZ - 0.04), 'shell');
    dput(kit, box(0.02, 0.02, 0.06, 'steelDark', plateX + 0.20, plateY, plateZ - 0.04), 'shell');
    const plate = new THREE.Mesh(
      new THREE.PlaneGeometry(0.5, 0.14),
      new THREE.MeshBasicMaterial({ map: plateTexture(labelText) })
    );
    plate.position.set(plateX, plateY, plateZ + 0.002);
    plate.name = '站号铭牌';
    kit.add(plate);
    plate.userData.layer = 'shell';
    plate.userData.noPick = true;
    refs.nameplate = plate;

    /* 4) 检修门：机身 + 0.01m 深色门缝 + 把手 */
    const doorW = 0.50, doorH = 0.52, doorY = 0.30;
    dput(kit, box(doorW + 0.04, doorH + 0.04, 0.06, 'cabinet', midX, doorY, frontZ - 0.03), 'shell');
    dput(kit, box(doorW, 0.012, 0.012, 'dark', midX, doorY + doorH / 2 - 0.01, frontZ + 0.002), 'shell');
    dput(kit, box(0.012, doorH, 0.012, 'dark', midX - doorW / 2 + 0.008, doorY, frontZ + 0.002), 'shell');
    dput(kit, box(0.02, 0.10, 0.02, 'steelDark', midX + doorW / 2 - 0.06, doorY, frontZ + 0.008), 'shell');

    /* 5) 地脚螺栓：4 个 φ0.03 矮圆柱（6 段） */
    const hx = frontW / 2 + 0.03;
    const hz = Math.max(frontZ - 0.01 - midZ, 0.3) + 0.03;
    [[-1, -1], [1, -1], [-1, 1], [1, 1]].forEach(function (s) {
      dput(kit, cyl(0.015, 0.012, 'steelDark', midX + s[0] * hx, 0.006, midZ + s[1] * hz, null, 6), 'shell');
    });
  }

  /* InstancedMesh：10×5 电芯阵列 / 导柱阵列等 */
  function cellArray(cols, rows, pitchX, pitchZ, r, h, matKey, seg) {
    const geo = new THREE.CylinderGeometry(r, r, h, seg || 10, 1);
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
    im.instanceMatrix.needsUpdate = true;
    im.frustumCulled = false;   // 实例包围盒在 r128 下不可靠，关闭视锥剔除
    return im;
  }

  /* 辊筒阵列（轴向默认 Z；axis='x' 时转 90°） */
  function rollerArray(count, spacing, r, len, x0, y, z0, axis) {
    const geo = new THREE.CylinderGeometry(r, r, len, 8, 1);
    const im = new THREE.InstancedMesh(geo, TW.Materials.get('steelDark'), count);
    const dummy = new THREE.Object3D();
    for (let i = 0; i < count; i++) {
      if (axis === 'x') {
        dummy.position.set(x0, y, z0 + i * spacing);
        dummy.rotation.set(0, 0, Math.PI / 2);
      } else {
        dummy.position.set(x0 + i * spacing, y, z0);
        dummy.rotation.set(Math.PI / 2, 0, 0);
      }
      dummy.scale.set(1, 1, 1);
      dummy.updateMatrix();
      im.setMatrixAt(i, dummy.matrix);
    }
    im.instanceMatrix.needsUpdate = true;
    im.frustumCulled = false;
    return im;
  }

  /* ============================================================
   * 二、通用子装配：机器人 / 压机 / 龙门 / 翻转
   * ============================================================ */

  /*
   * buildRobot(kind) —— 'six' 六轴 / 'scara' 平面关节
   * 返回 Group：userData.rootMesh 为“主部件根 mesh”，其余几何均为其子对象，
   * 便于整机作为一个可拆解部件在工位中移动 / 爆炸。
   */
  function buildRobot(kind) {
    const g = new THREE.Group();
    const root = box(0.28, 0.08, 0.28, 'robotJoint', 0, -0.01, 0);
    let tool = null;

    /* 基座地脚螺栓（两种机型共用） */
    const anchor = box(0.30, 0.03, 0.30, 'robotJoint', 0, -0.045, 0);
    put(root, anchor);
    [[-0.12, -0.12], [0.12, -0.12], [-0.12, 0.12], [0.12, 0.12]].forEach(function (p) {
      put(root, cyl(0.015, 0.012, 'steel', p[0], -0.026, p[1], null, 6));
    });

    if (kind === 'scara') {
      put(root, cyl(0.07, 0.55, 'robot', 0, 0.35, 0));
      /* 防尘罩 + 橙色装饰环 */
      put(root, cyl(0.088, 0.10, 'cabinetDark', 0, 0.12, 0, null, 10));
      put(root, cyl(0.085, 0.014, 'accent', 0, 0.175, 0, null, 10));
      put(root, cyl(0.078, 0.09, 'cabinetDark', 0, 0.555, 0, null, 10));
      put(root, box(0.6, 0.09, 0.1, 'robot', 0.28, 0.63, 0));
      put(root, cyl(0.045, 0.18, 'robotJoint', 0.56, 0.63, 0));
      put(root, cyl(0.048, 0.016, 'accent', 0.56, 0.585, 0, null, 8));
      put(root, box(0.09, 0.08, 0.09, 'steelDark', 0.56, 0.52, 0));
      tool = put(root, box(0.12, 0.03, 0.12, 'steel', 0.56, 0.46, 0));
      /* 走线：立柱根部 → 横臂 → 末端 */
      put(root, tube([
        new THREE.Vector3(0.05, 0.10, 0.07),
        new THREE.Vector3(0.16, 0.34, 0.08),
        new THREE.Vector3(0.36, 0.56, 0.07),
        new THREE.Vector3(0.54, 0.56, 0.05)
      ], 0.01, 'rubber', 10));
      put(root, box(0.03, 0.05, 0.05, 'dark', 0.30, 0.60, 0.06));
    } else {
      /* 基座 → J1 → 大臂 → J2 → 小臂 → 腕部 → 法兰 + 工具 */
      put(root, cyl(0.11, 0.18, 'robot', 0, 0.14, 0));                        // 腰部
      put(root, cyl(0.113, 0.014, 'accent', 0, 0.205, 0, null, 10));          // J1 装饰环
      put(root, cyl(0.055, 0.18, 'robotJoint', 0, 0.26, 0, [0, 0, Math.PI / 2])); // 肩关节
      put(root, cyl(0.058, 0.012, 'accent', 0.092, 0.26, 0, [0, 0, Math.PI / 2], 10));
      put(root, cyl(0.058, 0.012, 'accent', -0.092, 0.26, 0, [0, 0, Math.PI / 2], 10));

      const arm1 = put(root, box(0.09, 0.6, 0.11, 'robot', 0, 0.5, 0.12, [0.42, 0, 0]));
      put(arm1, box(0.05, 0.40, 0.018, 'dark', 0, 0.02, 0.050));             // 减重槽
      put(arm1, box(0.095, 0.07, 0.115, 'robotJoint', 0, -0.265, 0));
      put(arm1, box(0.095, 0.05, 0.115, 'robotJoint', 0, 0.255, 0));

      put(root, cyl(0.05, 0.16, 'robotJoint', 0, 0.75, 0.23, [Math.PI / 2, 0, 0])); // 肘关节
      put(root, cyl(0.053, 0.012, 'accent', 0, 0.75, 0.312, [Math.PI / 2, 0, 0], 10));
      put(root, cyl(0.053, 0.012, 'accent', 0, 0.75, 0.148, [Math.PI / 2, 0, 0], 10));

      const arm2 = put(root, box(0.08, 0.45, 0.09, 'robot', 0, 0.92, 0.38, [0.55, 0, 0]));
      put(arm2, box(0.045, 0.30, 0.016, 'dark', 0, 0.02, 0.041));            // 小臂减重槽
      put(arm2, box(0.085, 0.05, 0.095, 'robotJoint', 0, -0.20, 0));

      put(root, sph(0.045, 'robotJoint', 0, 1.07, 0.51));                     // 腕关节
      put(root, torus(0.05, 0.008, 'accent', 0, 1.07, 0.51));
      tool = put(root, box(0.11, 0.05, 0.11, 'steel', 0, 1.12, 0.56));       // 法兰
      [[-0.04, -0.04], [0.04, -0.04], [-0.04, 0.04], [0.04, 0.04]].forEach(function (p) {
        put(tool, cyl(0.008, 0.012, 'steelDark', p[0], 0.028, p[1], null, 6));
      });
      put(tool, box(0.02, 0.1, 0.08, 'steelDark', -0.045, -0.06, 0));
      put(tool, box(0.02, 0.1, 0.08, 'steelDark', 0.045, -0.06, 0));

      /* 大臂 / 小臂各 1 条黑色走线（Radial 5 · Tubular 10） */
      put(root, tube([
        new THREE.Vector3(-0.055, 0.10, -0.06),
        new THREE.Vector3(-0.085, 0.32, 0.02),
        new THREE.Vector3(-0.075, 0.58, 0.16),
        new THREE.Vector3(-0.045, 0.72, 0.24)
      ], 0.011, 'rubber', 10));
      put(root, tube([
        new THREE.Vector3(0.05, 0.72, 0.25),
        new THREE.Vector3(0.065, 0.86, 0.33),
        new THREE.Vector3(0.055, 1.00, 0.46),
        new THREE.Vector3(0.03, 1.09, 0.53)
      ], 0.009, 'rubber', 10));
      put(root, box(0.03, 0.04, 0.04, 'dark', -0.07, 0.42, 0.06));
      put(root, box(0.03, 0.04, 0.04, 'dark', 0.055, 0.92, 0.40));
    }

    g.add(root);
    markLayer(g, 'robot');
    g.userData.rootMesh = root;
    g.userData.gripper = tool;
    g.userData.kind = 'robot-' + (kind || 'six');
    return g;
  }

  /* 把机器人主根 mesh 装入工位（root 已按局部原点建模） */
  function placeRobot(g, kind, x, y, z) {
    const rb = buildRobot(kind);
    const root = rb.userData.rootMesh;
    root.position.set(x, y, z);
    g.add(root);
    return root;
  }

  /* ============================================================
   * 三、13 类工位装配
   * 每个装配函数返回 refs 对象；所有尺寸为演示近似。
   * ============================================================ */

  /* 1. 电芯分选：皮带段 + 视觉门架 + 换向转盘 + 剔废推杆 + 双层料道 */
  function assembleSort(g) {
    const refs = {};

    /* 机架底座 */
    const base = put(g, box(1.7, 0.06, 1.0, 'frame', 0, 0.03, 0));
    regPart(g, base, '机架底座', '承载分选段全部机构并保持输送面高度',
      '1.70×1.00×0.06m · 型钢焊接（演示近似）', [0, -0.25, 0], 'robot');

    /* 分选皮带段 */
    const belt = box(1.55, 0.04, 0.56, 'conveyorDark', -0.02, 0.72, 0);
    put(belt, box(1.55, 0.02, 0.6, 'conveyor', 0, 0.02, 0));
    [-0.62, 0.58].forEach(function (x) {
      [-0.26, 0.26].forEach(function (z) {
        put(belt, box(0.06, 0.66, 0.06, 'steelDark', x, -0.35, z));
      });
    });
    regPart(g, belt, '分选皮带段', '电芯单列输送，配合视觉检测与换向',
      '长 1.55m · 带宽 0.56m · 输送面 0.75m（演示近似）', [0, -0.3, 0], 'conveyor');

    /* 视觉检测门架 */
    const vg = box(0.1, 0.16, 0.95, 'frame', -0.38, 1.78, 0);
    [-0.42, 0.42].forEach(function (z) {
      put(vg, box(0.09, 1.05, 0.09, 'frame', 0, -0.56, z));
    });
    const cam = put(vg, box(0.13, 0.16, 0.14, 'steelDark', 0, -0.22, 0));
    put(cam, cyl(0.035, 0.05, 'dark', 0, -0.1, 0, null, 8));
    regPart(g, vg, '视觉检测门架', '极性 / 长度 / 划痕在线检测，NG 判定触发剔废',
      '门架高 1.86m · 相机 2 台（演示近似）', [0, 0.45, 0], 'gantry');
    refs.cameraGantry = vg;

    /* 换向转盘 */
    const tt = box(0.24, 0.05, 0.24, 'steelDark', 0.34, 0.78, 0);
    put(tt, cyl(0.08, 0.03, 'steel', 0, 0.04, 0));
    put(tt, box(0.03, 0.05, 0.16, 'steel', 0.03, 0.07, 0));
    put(tt, box(0.03, 0.05, 0.16, 'steel', -0.03, 0.07, 0));
    regPart(g, tt, '换向转盘', '反向电芯 V 型定位后 180° 换向，视觉复检回线',
      '回转 Φ0.16m · 气动分度 180°（演示近似）', [0, 0.22, 0], 'robot');
    refs.turntable = tt;

    /* 剔废推杆 */
    const pusher = box(0.05, 0.09, 0.3, 'steel', 0.55, 0.92, 0.16);
    put(pusher, cyl(0.018, 0.2, 'steelDark', 0, -0.02, 0.22, [Math.PI / 2, 0, 0], 8));
    regPart(g, pusher, '剔废推杆', '缺陷电芯推出皮带，落入双层料道',
      '行程 0.15m · 气缸 Φ32（演示近似）', [0, 0.18, 0.3], 'robot');
    refs.pusher = pusher;

    /* 双层剔废料道 */
    const chute = box(0.36, 0.05, 0.42, 'rack', 0.34, 0.42, 0.55, [-0.12, 0, 0]);
    put(chute, box(0.36, 0.05, 0.42, 'rack', 0, -0.16, 0.02));
    put(chute, box(0.3, 0.18, 0.2, 'rack', 0, -0.32, 0.12));
    regPart(g, chute, '双层剔废料道', 'NG 电芯离线收集，上层滑槽 / 下层料箱',
      '双层 0.36×0.42m · 槽宽按 Φ18 配（演示近似）', [0, -0.1, 0.35], 'rack');

    /* 安全防护罩 */
    const guard = box(1.5, 0.8, 0.02, 'glass', 0, 1.3, -0.55);
    put(guard, box(1.5, 0.8, 0.02, 'glass', 0, 0, 1.1));
    put(guard, box(1.5, 0.04, 0.04, 'fence', 0, 0.42, 0.55));
    regPart(g, guard, '安全防护罩', '透明防护 + 顶部横梁，隔离运动部件',
      '1.50×1.10×0.80m · PC 板（演示近似）', [0, 0.35, -0.3], 'shell');

    return refs;
  }

  /* 2. 电芯装盘：桁架 / SCARA + 10 联吸爪 + 托盘料堆 */
  function assembleTray(g) {
    const refs = {};

    /* 龙门桁架 */
    const truss = box(1.45, 0.14, 0.14, 'frame', 0, 2.3, 0);
    [-0.62, 0.62].forEach(function (x) {
      [-0.36, 0.36].forEach(function (z) {
        put(truss, box(0.08, 2.26, 0.08, 'frame', x, -1.13, z));
      });
    });
    regPart(g, truss, '龙门桁架', '承载 SCARA 与吸爪，提供 10×5 阵列覆盖行程',
      '高 2.30m · 跨距 1.24m（演示近似）', [0, 0.5, 0], 'gantry');

    /* SCARA 机械臂（整机作为一个部件） */
    const scaraRoot = placeRobot(g, 'scara', -0.35, 0.05, -0.12);
    regPart(g, scaraRoot, 'SCARA 机械臂', '平面关节臂循环 5 次完成 50 枚电芯装盘',
      '臂展约 0.6m · 重复定位 ±0.02mm（演示近似）', [-0.4, 0.35, 0], 'robot');

    /* 10 联真空吸爪 */
    const grip = box(0.3, 0.03, 0.07, 'steel', 0.18, 0.92, -0.12);
    for (let i = 0; i < 10; i++) {
      put(grip, cyl(0.008, 0.05, 'steelDark', -0.09 + i * 0.02, -0.04, 0, null, 6));
    }
    put(grip, cyl(0.012, 0.2, 'steelDark', 0.16, 0.1, 0, null, 8));
    regPart(g, grip, '10 联真空吸爪', '每次吸 10 枚、共 5 次，按 10×5 正极朝上装盘',
      '兼容 Φ18 · 吸头间距 18.5–20mm 可调（待校核）', [0.2, 0.25, 0], 'robot');
    refs.gripper = grip;

    /* 托盘料堆 */
    const stack = box(0.34, 0.018, 0.3, 'pallet', 0.55, 0.68, 0.03);
    for (let i = 1; i < 7; i++) {
      put(stack, box(0.34, 0.018, 0.3, 'pallet', 0, -i * 0.05, 0));
    }
    regPart(g, stack, '托盘料堆（空盘）', '空盘自动补给，逐盘提升至装盘工位',
      '7 盘堆叠 · 0.42m 工装体系（演示近似）', [0.3, 0.25, 0], 'rack');
    refs.trayStack = stack;

    /* 装盘工作台 */
    /* 装盘工作台：位于皮带下方，工装板由皮带承载 */
    const tbl = box(0.45, 0.05, 0.34, 'steelDark', 0.18, 0.65, 0);
    put(tbl, box(0.26, 0.02, 0.16, 'steel', 0, 0.04, 0));
    put(tbl, box(0.02, 0.08, 0.02, 'steelDark', -0.19, 0.06, 0));
    put(tbl, box(0.02, 0.08, 0.02, 'steelDark', 0.19, 0.06, 0));
    regPart(g, tbl, '装盘工作台', '50 格托盘定位，真空吸附装盘',
      '0.45×0.34m · 一面两销定位（演示近似）', [0, -0.15, 0], 'robot');

    /* 真空 / 控制柜 */
    const cab = box(0.3, 0.72, 0.3, 'panel', -0.62, 0.38, -0.32);
    put(cab, box(0.22, 0.16, 0.02, 'info', 0, 0.2, 0.16));
    regPart(g, cab, '真空 / 控制柜', '真空发生器、阀岛与运动控制单元',
      '0.30×0.30×0.72m · 真空 -60kPa（演示近似）', [-0.35, 0.1, 0], 'shell');

    /* 安全防护罩 */
    const guard = box(1.5, 0.8, 0.02, 'glass', 0, 1.35, -0.5);
    put(guard, box(1.5, 0.8, 0.02, 'glass', 0, 0, 1.0));
    regPart(g, guard, '安全防护罩', '透明防护围蔽装盘运动区',
      '1.50×1.00×0.80m · PC 板（演示近似）', [0, 0.3, -0.3], 'shell');

    return refs;
  }

  /* 3. 下支架安装：料仓 + 取放机构 */
  function assembleLowerBracket(g) {
    const refs = {};

    const base = put(g, box(1.6, 0.06, 0.9, 'frame', 0, 0.03, 0));
    regPart(g, base, '机架底座', '安装取放机构与定位台，保持输送面高度',
      '1.60×0.90×0.06m · 型钢焊接（演示近似）', [0, -0.25, 0], 'robot');

    /* 堆叠料仓（下支架） */
    const mag = box(0.36, 0.04, 0.36, 'rack', -0.48, 0.02, 0.05);
    [-0.15, 0.15].forEach(function (x) {
      [-0.15, 0.15].forEach(function (z) {
        put(mag, box(0.03, 0.85, 0.03, 'rack', x, 0.44, z));
      });
    });
    for (let i = 0; i < 8; i++) {
      put(mag, box(0.3, 0.012, 0.3, 'steelDark', 0, 0.12 + i * 0.06, 0));
    }
    regPart(g, mag, '堆叠料仓（下支架）', '堆叠供料，自动分料至取料高度',
      '0.36×0.36×0.85m · 8 件（演示近似）', [-0.35, 0.3, 0], 'rack');

    /* 取料龙门 */
    const gantry = box(0.75, 0.1, 0.1, 'frame', 0.2, 1.78, 0);
    [-0.3, 0.3].forEach(function (x) {
      [-0.32, 0.32].forEach(function (z) {
        put(gantry, box(0.07, 1.7, 0.07, 'frame', x, -0.85, z));
      });
    });
    regPart(g, gantry, '取料龙门', '横移取件，覆盖料仓与定位台',
      '高 1.80m · 行程 0.6m（演示近似）', [0.2, 0.4, 0], 'gantry');

    /* 真空取放夹具 */
    const grip = box(0.18, 0.06, 0.12, 'steel', 0.2, 1.34, 0);
    put(grip, cyl(0.02, 0.22, 'steelDark', 0, 0.18, 0, null, 8));
    [-0.055, 0.055].forEach(function (x) {
      put(grip, box(0.02, 0.14, 0.1, 'steelDark', x, -0.08, 0));
    });
    regPart(g, grip, '真空取放夹具', '吸取下支架并放置到工装板定位销',
      '0.18×0.12m · 双吸头（演示近似）', [0, 0.3, 0], 'robot');
    refs.gripper = grip;

    /* 一面两销定位台：位于皮带下方，工装板由皮带承载 */
    const tbl = box(0.42, 0.06, 0.32, 'steelDark', 0.15, 0.65, 0);
    put(tbl, cyl(0.012, 0.08, 'steel', -0.08, 0.06, 0.06, null, 8));
    put(tbl, cyl(0.012, 0.08, 'steel', 0.08, 0.06, -0.06, null, 8));
    put(tbl, box(0.34, 0.012, 0.24, 'steel', 0, 0.045, 0));
    regPart(g, tbl, '一面两销定位台', '下支架定位基准，快换结构',
      '0.42×0.32m · 销径按 STEP 实测（待核实）', [0, -0.1, 0], 'robot');

    /* 安全防护罩 */
    const guard = box(1.55, 0.8, 0.02, 'glass', 0, 1.25, -0.45);
    put(guard, box(1.55, 0.8, 0.02, 'glass', 0, 0, 0.9));
    regPart(g, guard, '安全防护罩', '取放机构运动区透明防护',
      '1.55×0.90×0.80m · PC 板（演示近似）', [0, 0.3, -0.3], 'shell');

    return refs;
  }

  /* 4. 电芯装入下支架：伺服压机 + 50 导柱治具 + 顶升板 + 电芯托盘 */
  function assembleCellInsert(g) {
    const refs = {};

    const base = put(g, box(1.6, 0.06, 0.9, 'frame', 0, 0.03, 0));
    regPart(g, base, '机架底座', '压机与顶升机构安装基座',
      '1.60×0.90×0.06m · 型钢焊接（演示近似）', [0, -0.25, 0], 'robot');

    /* 伺服压机机身 */
    const press = box(0.64, 0.1, 0.7, 'press', 0, 1.95, 0);
    [-0.3, 0.3].forEach(function (x) {
      put(press, box(0.12, 1.9, 0.14, 'press', x, -0.95, 0));
    });
    put(press, box(0.7, 0.06, 0.78, 'press', 0, -1.91, 0));
    regPart(g, press, '伺服压机机身', 'C 型闭式机架，承受 50 枚电芯整盘压入力',
      '公称压力 3t · 开口 0.9m（演示近似）', [0, 0.5, 0], 'robot');

    /* 伺服压头 */
    const head = box(0.24, 0.18, 0.18, 'steel', 0, 1.32, 0);
    put(head, cyl(0.03, 0.4, 'steelDark', 0, 0.28, 0, null, 8));
    put(head, box(0.22, 0.03, 0.15, 'steelDark', 0, -0.1, 0));
    regPart(g, head, '伺服压头', '压力-位移闭环下压，整盘同步压入',
      '行程 0.2m · 压力 1.5–3kN（演示近似）', [0, 0.35, 0], 'robot');
    refs.pressHead = head;

    /* 50 导柱治具 */
    const guide = box(0.26, 0.02, 0.15, 'steelDark', 0, 1.07, 0);
    const rods = cellArray(MD.cols, MD.rows, 0.018, 0.018, 0.0035, 0.09, 'steelDark', 6);
    rods.position.set(0, -0.055, 0);
    put(guide, rods);
    regPart(g, guide, '50 导柱治具', '50 根导柱同步导向，保证电芯垂直入孔',
      '50 根 Φ7 导柱 · 10×5 阵列（演示近似）', [0, 0.28, 0], 'robot');

    /* 顶升板 */
    const lift = box(0.28, 0.05, 0.16, 'steelDark', 0, 0.6, 0);
    put(lift, cyl(0.025, 0.3, 'steel', 0, -0.16, 0, null, 8));
    put(lift, box(0.2, 0.02, 0.1, 'steel', 0, 0.04, 0));
    regPart(g, lift, '顶升板', '伺服顶升，经 50 导柱整盘顶入下支架',
      '行程 0.12m · 负载 2.5kg（演示近似）', [0, -0.3, 0], 'robot');

    /* 电芯托盘（含 50 节电芯阵列，作为一个部件整体动作）
       起始位于皮带下方，顶升时电芯从下方穿入下支架孔位 */
    const tray = box(0.24, 0.03, 0.14, 'pallet', 0, 0.58, 0);
    const cells = cellArray(MD.cols, MD.rows, MD.pitchX, MD.pitchZ, MD.cellR, MD.cellH, 'cell', 10);
    cells.position.set(0, 0.045, 0);
    put(tray, cells);
    regPart(g, tray, '电芯托盘（50 节）', '10×5 阵列承载 50 节电芯，顶升入孔',
      '50 节 · 格距 19.5mm · 电芯 Φ18×65（建模值）', [0, 0.4, 0], 'conveyor');
    refs.cellTray = tray;

    /* 压力监控柜 */
    const cab = box(0.3, 0.6, 0.3, 'panel', -0.72, 0.36, -0.35);
    put(cab, box(0.2, 0.12, 0.02, 'ok', 0, 0.15, 0.16));
    regPart(g, cab, '压力监控柜', '采集压力-位移曲线并判定压装结果',
      '0.30×0.30×0.60m · 采样 1kHz（演示近似）', [-0.35, 0.1, 0], 'shell');

    /* 安全光栅 */
    const curtain = box(0.02, 0.8, 0.7, 'glass', 0.8, 1.2, 0);
    put(curtain, box(0.03, 0.8, 0.03, 'accent', 0, 0, 0.36));
    put(curtain, box(0.03, 0.8, 0.03, 'accent', 0, 0, -0.36));
    regPart(g, curtain, '安全光栅 / 护罩', '压装区人员接近检测，异常即停',
      '光幕高 0.8m · 分辨率 14mm（演示近似）', [0.3, 0.3, 0], 'shell');

    return refs;
  }

  /* 5. 上支架安装：六轴机器人 + 伺服压机 + 上支架料仓 */
  function assembleUpperBracket(g) {
    const refs = {};

    const base = put(g, box(1.8, 0.06, 1.0, 'frame', 0, 0.03, 0));
    regPart(g, base, '机架底座', '机器人、压机与料仓的共用基座',
      '1.80×1.00×0.06m · 型钢焊接（演示近似）', [0, -0.25, 0], 'robot');

    const robotRoot = placeRobot(g, 'six', -0.5, 0.05, -0.1);
    regPart(g, robotRoot, '六轴机器人', '视觉引导取上支架并放置到模组顶部',
      '负载 10kg · 臂展 1.2m（演示近似）', [-0.4, 0.35, 0], 'robot');

    /* 机器人末端抓手 */
    const grip = box(0.14, 0.05, 0.14, 'steel', 0.02, 1.18, 0.02);
    [-0.05, 0.05].forEach(function (x) {
      put(grip, box(0.02, 0.12, 0.1, 'steelDark', x, -0.08, 0));
    });
    put(grip, cyl(0.02, 0.14, 'steelDark', 0, 0.1, 0, null, 8));
    regPart(g, grip, '机器人抓取抓手', '上支架抓取与视觉引导放置',
      '0.14×0.14m · 双指夹持（演示近似）', [0, 0.4, 0], 'robot');
    refs.gripper = grip;

    /* 伺服压机 */
    const press = box(0.54, 0.1, 0.62, 'press', 0.45, 1.92, 0);
    [-0.24, 0.24].forEach(function (x) {
      put(press, box(0.11, 1.86, 0.13, 'press', x, -0.93, 0));
    });
    regPart(g, press, '伺服压机', '卡扣一次锁合压装，压力-位移判定',
      '公称压力 2t · 行程 0.15m（演示近似）', [0.4, 0.45, 0], 'robot');

    /* 压装压头 */
    const head = box(0.22, 0.14, 0.16, 'steel', 0.45, 1.28, 0);
    put(head, cyl(0.028, 0.32, 'steelDark', 0, 0.24, 0, null, 8));
    put(head, box(0.2, 0.03, 0.14, 'steelDark', 0, -0.08, 0));
    regPart(g, head, '压装压头', '均压下压，上支架卡扣锁合',
      '行程 0.15m · 压力 1–2kN（演示近似）', [0, 0.32, 0], 'robot');
    refs.pressHead = head;

    /* 上支架料仓 */
    const mag = box(0.3, 0.04, 0.3, 'rack', -0.6, 0.02, 0.38);
    [-0.12, 0.12].forEach(function (x) {
      [-0.12, 0.12].forEach(function (z) {
        put(mag, box(0.025, 0.7, 0.025, 'rack', x, 0.36, z));
      });
    });
    for (let i = 0; i < 6; i++) {
      put(mag, box(0.26, 0.012, 0.26, 'steelDark', 0, 0.1 + i * 0.06, 0));
    }
    regPart(g, mag, '上支架料仓', '堆叠供料，机器人逐件取上支架',
      '0.30×0.30×0.70m · 6 件（演示近似）', [-0.3, 0.3, 0.2], 'rack');

    /* 压装工位台 */
    /* 上支架定位台：位于皮带下方，工装板由皮带承载 */
    const tbl = box(0.46, 0.06, 0.34, 'steelDark', 0.4, 0.65, 0);
    put(tbl, box(0.3, 0.02, 0.18, 'steel', 0, 0.045, 0));
    put(tbl, cyl(0.012, 0.08, 'steel', -0.1, 0.07, 0.07, null, 8));
    put(tbl, cyl(0.012, 0.08, 'steel', 0.1, 0.07, -0.07, null, 8));
    regPart(g, tbl, '压装工位台', '模组定位并承受压装反力',
      '0.46×0.34m · 一面两销（演示近似）', [0.3, -0.1, 0], 'robot');

    /* 安全防护罩 */
    const guard = box(1.75, 0.8, 0.02, 'glass', 0, 1.3, -0.5);
    put(guard, box(1.75, 0.8, 0.02, 'glass', 0, 0, 1.0));
    regPart(g, guard, '安全防护罩', '机器人与压机运动区透明防护',
      '1.75×1.00×0.80m · PC 板（演示近似）', [0, 0.35, -0.3], 'shell');

    return refs;
  }

  /* 6 / 9. 汇流排安装（正极 / 负极倒置） */
  function assembleBusbar(g, inverted) {
    const refs = {};

    const base = put(g, box(1.6, 0.06, 0.95, 'frame', 0, 0.03, 0));
    regPart(g, base, '机架底座', '机器人与料仓共用基座',
      '1.60×0.95×0.06m · 型钢焊接（演示近似）', [0, -0.25, 0], 'robot');

    const robotRoot = placeRobot(g, 'six', -0.5, 0.05, -0.12);
    regPart(g, robotRoot, '六轴机器人', inverted
      ? '倒置状态取放负极汇流排，抓手增加防掉保持'
      : '料仓取件→预定位→放置正极汇流排',
      '负载 6kg · 臂展 1.0m（演示近似）', [-0.4, 0.35, 0], 'robot');

    /* 汇流排抓手（负极倒置：磁吸 + 防掉保持） */
    const grip = box(0.16, 0.05, 0.12, 'steel', -0.08, 1.16, -0.02, inverted ? [0, 0, Math.PI] : null);
    put(grip, box(0.12, 0.012, 0.08, 'busbar', 0, inverted ? -0.04 : -0.04, 0));
    put(grip, cyl(0.02, 0.14, 'steelDark', 0, 0.1, 0, null, 8));
    if (inverted) {
      put(grip, box(0.02, 0.12, 0.02, 'accent', -0.06, -0.02, 0));
      put(grip, box(0.02, 0.12, 0.02, 'accent', 0.06, -0.02, 0));
    }
    regPart(g, grip, inverted ? '倒置汇流排抓手' : '汇流排抓手',
      inverted ? '仿形吸附 + 磁吸辅助，倒置取放不脱落' : '仿形吸附 + 磁吸辅助，取放与预定位',
      '件重 400g · 定位精度 ±0.1mm（演示近似）', [0, 0.35, 0], 'robot');
    refs.gripper = grip;

    /* 汇流排料仓 */
    const mag = box(0.34, 0.04, 0.34, 'rack', 0.58, 0.02, 0.16);
    [-0.13, 0.13].forEach(function (x) {
      [-0.13, 0.13].forEach(function (z) {
        put(mag, box(0.025, 0.55, 0.025, 'rack', x, 0.28, z));
      });
    });
    for (let i = 0; i < 8; i++) {
      put(mag, box(0.28, 0.012, 0.2, 'busbar', 0, 0.08 + i * 0.045, 0));
    }
    regPart(g, mag, inverted ? '负极汇流排料仓' : '正极汇流排料仓',
      '汇流排堆叠供料，防氧化隔纸（演示）',
      '0.34×0.34×0.55m · 8 件（演示近似）', [0.35, 0.3, 0.1], 'rack');

    /* 定位 / 倒置保持台：正极侧位于皮带下方，负极侧倒置在上方 */
    const tbl = inverted
      ? box(0.44, 0.06, 0.32, 'steelDark', 0.28, 1.0, 0)
      : box(0.45, 0.06, 0.32, 'steelDark', 0.28, 0.65, 0);
    put(tbl, box(0.3, 0.02, 0.18, 'steel', 0, -0.04, 0));
    if (inverted) {
      put(tbl, box(0.03, 0.22, 0.2, 'steelDark', -0.16, 0.14, 0));
      put(tbl, box(0.03, 0.22, 0.2, 'steelDark', 0.16, 0.14, 0));
    }
    regPart(g, tbl, inverted ? '倒置保持台' : '预定位治具台',
      inverted ? '倒置姿态保持，底面朝上供焊接 / 压装' : '汇流排预定位，到位传感器确认',
      inverted ? '夹持范围 0.2×0.11m（待核实）' : '0.45×0.32m · 一面两销（演示近似）',
      [0.3, inverted ? 0.3 : -0.1, 0], 'robot');

    /* 控制柜 */
    const cab = box(0.28, 0.6, 0.28, 'panel', -0.72, 0.36, -0.4);
    put(cab, box(0.18, 0.1, 0.02, 'info', 0, 0.14, 0.15));
    regPart(g, cab, '控制柜', '机器人 / 视觉 / 到位检测控制单元',
      '0.28×0.28×0.60m · PLC + 视觉（演示近似）', [-0.3, 0.1, -0.2], 'shell');

    /* 安全防护罩 */
    const guard = box(1.55, 0.75, 0.02, 'glass', 0, 1.25, -0.5);
    put(guard, box(1.55, 0.75, 0.02, 'glass', 0, 0, 1.0));
    regPart(g, guard, '安全防护罩', '取放与定位区透明防护',
      '1.55×1.00×0.75m · PC 板（演示近似）', [0, 0.35, -0.3], 'shell');

    return refs;
  }

  /* 7 / 10. 汇流排焊接：XY 龙门 50 点焊专机 + 焊头 + 电源柜 + 排烟 */
  function assembleWeld(g, neg) {
    const refs = {};

    /* 龙门框架 + 立柱加筋板 */
    const gantry = box(1.8, 0.14, 0.14, 'frame', 0, 2.55, 0);
    [-0.78, 0.78].forEach(function (x) {
      [-0.55, 0.55].forEach(function (z) {
        put(gantry, box(0.1, 2.5, 0.1, 'frame', x, -1.25, z));
        put(gantry, box(0.02, 0.18, 0.02, 'frame', x * 0.88, -0.09, z, [0, 0, x > 0 ? -Math.PI / 4 : Math.PI / 4]));
        put(gantry, box(0.14, 0.03, 0.14, 'steelDark', x, -2.48, z));
      });
    });
    regPart(g, gantry, '龙门框架', neg
      ? '负极底面 50 点焊的 XY 龙门支撑结构'
      : '正极 50 点焊的 XY 龙门支撑结构',
      '高 2.62m · 跨距 1.8m（演示近似）', [0, 0.55, 0], 'gantry');

    /* X 轴滑台 + 防尘罩 */
    const slide = box(0.3, 0.18, 0.22, 'steelDark', 0, 2.34, 0);
    put(slide, cyl(0.03, 0.36, 'steel', 0, 0.02, 0, [Math.PI / 2, 0, 0], 8));
    put(slide, box(0.16, 0.1, 0.12, 'welder', 0, -0.1, 0));
    [-0.075, 0, 0.075].forEach(function (z, i) {
      put(slide, box(0.17, 0.02, 0.06, 'cabinetDark', 0, 0.082, z, [i === 0 ? 0.4 : (i === 2 ? -0.4 : 0), 0, 0]));
    });
    regPart(g, slide, 'X 轴滑台', '沿龙门横梁移动，定位 50 个焊点列',
      '行程 1.5m · 重复定位 ±0.02mm（演示近似）', [0, 0.45, 0], 'gantry');
    refs.gantry = slide;

    /* 焊头：铜色焊杆 + 电极帽 + 2 条下垂线缆 */
    const head = box(0.14, 0.34, 0.14, 'welder', 0, 1.32, 0);
    put(head, box(0.08, 1.0, 0.08, 'steelDark', 0, 0.55, 0));
    put(head, cyl(0.014, 0.16, 'copper', 0, -0.22, 0, null, 8));
    put(head, cyl(0.02, 0.032, 'copper', 0, -0.303, 0, null, 8));
    put(head, box(0.1, 0.08, 0.1, 'steel', 0, -0.12, 0));
    put(head, cyl(0.018, 0.03, 'chrome', 0, 0.155, 0, null, 8));
    put(head, tube([
      new THREE.Vector3(0.05, 0.17, 0.03),
      new THREE.Vector3(0.14, 0.52, 0.07),
      new THREE.Vector3(0.13, 0.92, 0.03),
      new THREE.Vector3(0.06, 1.19, 0.0)
    ], 0.012, 'rubber', 10));
    put(head, tube([
      new THREE.Vector3(-0.05, 0.17, 0.03),
      new THREE.Vector3(-0.13, 0.50, 0.09),
      new THREE.Vector3(-0.12, 0.88, 0.05),
      new THREE.Vector3(-0.05, 1.17, 0.01)
    ], 0.010, 'rubber', 10));
    regPart(g, head, '焊头', neg
      ? '底面顺序点焊，焊点计数满 50 点放行'
      : '数控电阻点焊头，50 点顺序焊',
      '焊点 Φ4 · 电流 6–12kA · CT 35s（方案值）', [0, 0.4, 0], 'robot');
    refs.weldHead = head;

    /* 压紧治具 */
    const clamp = box(0.44, 0.05, 0.24, 'steelDark', 0, 0.98, 0);
    put(clamp, box(0.03, 0.2, 0.2, 'steel', -0.2, 0.12, 0));
    put(clamp, box(0.03, 0.2, 0.2, 'steel', 0.2, 0.12, 0));
    put(clamp, box(0.2, 0.02, 0.14, 'steel', 0, -0.03, 0));
    regPart(g, clamp, neg ? '倒置压紧治具' : '压紧治具',
      '焊接前压紧模组，抑制热变形与飞溅',
      '压紧力 0.5kN · 0.44×0.24m（演示近似）', [0, -0.3, 0], 'robot');

    /* 焊接电源柜 */
    const cab = box(0.34, 0.9, 0.34, 'panel', -0.98, 0.45, -0.5);
    put(cab, box(0.24, 0.16, 0.02, 'welder', 0, 0.22, 0.18));
    put(cab, box(0.24, 0.05, 0.02, 'warn', 0, 0.02, 0.18));
    regPart(g, cab, '焊接电源柜', '中频逆变电源、电流监控与焊点计数',
      '0.34×0.34×0.90m · 6–12kA（演示近似）', [-0.4, 0.2, -0.2], 'shell');

    /* 排烟罩 */
    const hood = box(0.5, 0.18, 0.38, 'steelDark', 0, 2.05, -0.55);
    put(hood, cyl(0.05, 0.5, 'steelDark', 0.2, 0.3, -0.1, [0, 0, 0.3], 8));
    put(hood, box(0.44, 0.03, 0.3, 'dark', 0, -0.1, 0));
    regPart(g, hood, '排烟罩', '捕集焊接烟尘，经管道排出',
      '风量 1200m³/h · 罩口 0.5×0.38m（演示近似）', [0, 0.45, -0.35], 'shell');

    /* 安全防护罩 */
    const guard = box(1.6, 0.9, 0.02, 'glass', 0, 1.5, 0.55);
    put(guard, box(1.6, 0.9, 0.02, 'glass', 0, 0, -1.1));
    regPart(g, guard, '安全防护罩', '阻隔弧光与飞溅，联锁开门停机',
      '1.60×1.10×0.90m · 防弧光 PC 板（演示近似）', [0, 0.35, 0.35], 'shell');

    /* 排烟软管：φ0.05，从排烟罩接到电源柜顶部 */
    const hose = tube([
      new THREE.Vector3(0.20, 0.02, -0.12),
      new THREE.Vector3(0.12, 0.10, -0.42),
      new THREE.Vector3(-0.42, -0.62, -0.34),
      new THREE.Vector3(-0.96, -1.10, 0.02)
    ], 0.025, 'rubber', 10);
    hose.position.set(0, 0, 0);
    hood.add(hose);
    hose.userData.layer = 'shell';

    /* 可升降深色防护帘：挂在龙门横梁后侧，避免遮挡正面焊头视线 */
    for (let i = 0; i < 4; i++) {
      const panel = dput(gantry, box(1.0, 0.15, 0.012, 'dark', 0, -0.55 - i * 0.19, -0.62), 'shell');
      put(panel, box(1.0, 0.014, 0.014, 'steelDark', 0, 0.07, 0));
      put(panel, box(0.035, 0.026, 0.018, 'safety', 0.47, 0, 0.01));
      setLayer(panel, 'shell');
    }
    dput(gantry, box(0.04, 0.04, 0.04, 'steelDark', -0.52, -0.42, -0.62), 'shell');
    dput(gantry, box(0.04, 0.04, 0.04, 'steelDark', 0.52, -0.42, -0.62), 'shell');

    return refs;
  }

  /* 8 / 11. 绝缘板压装（正 / 负） */
  function assembleInsul(g, neg) {
    const refs = {};

    const base = put(g, box(1.5, 0.06, 0.9, 'frame', 0, 0.03, 0));
    regPart(g, base, '机架底座', '压装机与料仓安装基座',
      '1.50×0.90×0.06m · 型钢焊接（演示近似）', [0, -0.25, 0], 'robot');

    /* 压装机机架 */
    const press = box(0.56, 0.1, 0.62, 'press', 0.15, 1.85, 0);
    [-0.24, 0.24].forEach(function (x) {
      put(press, box(0.11, 1.8, 0.13, 'press', x, -0.9, 0));
    });
    regPart(g, press, '压装机机架', neg ? '负极绝缘板均压压装' : '正极绝缘板均压压装',
      '公称压力 1.5t · 开口 0.8m（演示近似）', [0, 0.5, 0], 'robot');

    /* 均压压头 */
    const head = box(0.26, 0.12, 0.16, 'steel', 0.15, 1.24, 0);
    put(head, box(0.26, 0.02, 0.16, 'steelDark', 0, -0.07, 0));
    put(head, cyl(0.022, 0.22, 'steelDark', 0, 0.16, 0, null, 8));
    regPart(g, head, '均压压头', '弹簧浮动均压，避免绝缘板局部压裂',
      '压装力 0.4–0.8kN · 均压板 0.26×0.16m（演示近似）', [0, 0.3, 0], 'robot');
    refs.pressHead = head;

    /* 绝缘板料仓 */
    const mag = box(0.3, 0.04, 0.3, 'rack', -0.55, 0.02, 0.3);
    [-0.12, 0.12].forEach(function (x) {
      [-0.12, 0.12].forEach(function (z) {
        put(mag, box(0.025, 0.6, 0.025, 'rack', x, 0.31, z));
      });
    });
    for (let i = 0; i < 6; i++) {
      put(mag, box(0.26, 0.012, 0.26, 'insulator', 0, 0.08 + i * 0.06, 0));
    }
    regPart(g, mag, neg ? '负极绝缘板料仓' : '正极绝缘板料仓',
      '绝缘板堆叠供料，逐件取放',
      '0.30×0.30×0.60m · 6 件（演示近似）', [-0.3, 0.3, 0.2], 'rack');

    /* 压装工作台 */
    const tbl = box(0.46, 0.06, 0.34, 'steelDark', 0.15, neg ? 1.0 : 0.72, 0);
    put(tbl, box(0.3, 0.02, 0.18, 'steel', 0, -0.04, 0));
    if (neg) {
      put(tbl, box(0.03, 0.2, 0.18, 'steelDark', -0.16, 0.13, 0));
      put(tbl, box(0.03, 0.2, 0.18, 'steelDark', 0.16, 0.13, 0));
    }
    regPart(g, tbl, neg ? '倒置压装工作台' : '压装工作台',
      neg ? '倒置姿态支撑，底面朝上压装' : '模组定位并承受压装反力',
      '0.46×0.34m · 一面两销（演示近似）', [0.3, neg ? 0.3 : -0.1, 0], 'robot');

    /* 控制 / 压力监控柜 */
    const cab = box(0.3, 0.6, 0.3, 'panel', -0.7, 0.36, -0.4);
    put(cab, box(0.2, 0.12, 0.02, 'ok', 0, 0.15, 0.16));
    regPart(g, cab, '压力监控柜', '压力-位移监控与压装结果判定',
      '0.30×0.30×0.60m · 采样 1kHz（演示近似）', [-0.35, 0.1, -0.2], 'shell');

    /* 安全防护罩 */
    const guard = box(1.45, 0.8, 0.02, 'glass', 0, 1.25, -0.45);
    put(guard, box(1.45, 0.8, 0.02, 'glass', 0, 0, 0.9));
    regPart(g, guard, '安全防护罩', '压装运动区透明防护',
      '1.45×0.90×0.80m · PC 板（演示近似）', [0, 0.3, -0.3], 'shell');

    /* ============ 真实感细节：伺服压机（共用 S8 / S11） ============ */

    /* A. 伺服压缸总成：伺服电机 + 行星减速机 + 压缸 + 活塞杆，驱动均压压头 */
    const act = new THREE.Group();
    put(act, cyl(0.072, 0.42, 'steelDark', 0.15, 2.18, 0));            // 压缸缸体
    put(act, cyl(0.092, 0.04, 'steel', 0.15, 1.97, 0));               // 下法兰（落座于门架横梁）
    put(act, cyl(0.028, 0.62, 'chrome', 0.15, 1.62, 0));              // 活塞杆（穿横梁连接压头）
    put(act, cyl(0.078, 0.13, 'steel', 0.15, 2.47, 0));               // 行星减速机
    put(act, box(0.20, 0.24, 0.20, 'dark', 0.15, 2.66, 0));           // 伺服电机本体
    put(act, cyl(0.06, 0.07, 'steelDark', 0.15, 2.835, 0));           // 电机风扇罩
    put(act, box(0.09, 0.07, 0.07, 'steelDark', 0.26, 2.68, 0));      // 电机接线盒
    put(act, cyl(0.06, 0.03, 'accent', 0.15, 2.895, 0));              // 顶部指示灯 / 端盖
    regPart(g, act, '伺服压缸', '伺服电机驱动丝杠，输出定压力-位移压装',
      '1.5kW 伺服 · 行程 0.10m · 力 0.4–0.8kN（演示近似）', [0.3, 0.6, 0], 'robot');

    /* B. 直线导柱：压头沿两根镀铬导柱上下滑动，保证均压平行度 */
    const guides = new THREE.Group();
    [0.12, -0.12].forEach(function (z) {
      put(guides, cyl(0.02, 1.84, 'chrome', 0.15, 0.98, z));          // 导柱（底座→横梁）
      put(guides, box(0.05, 0.05, 0.05, 'steelDark', 0.15, 1.92, z)); // 上固定座
      put(guides, box(0.05, 0.05, 0.05, 'steelDark', 0.15, 0.08, z)); // 下固定座
    });
    regPart(g, guides, '直线导柱', '压头滑动导向，保证压面与工作台平行',
      '导柱 φ0.04m · 行程 0.10m（演示近似）', [0.2, 0.4, 0.2], 'robot');
    put(head, markLayer(box(0.12, 0.10, 0.05, 'steelDark', 0, 0, 0.13), 'robot'));  // 前轴承滑块
    put(head, markLayer(box(0.12, 0.10, 0.05, 'steelDark', 0, 0, -0.13), 'robot')); // 后轴承滑块

    /* C. 电缆拖链：随压头上下弯曲，保护伺服动力 / 编码器线缆 */
    const chain = new THREE.Group();
    put(chain, box(0.08, 0.05, 0.10, 'steelDark', 0.40, 0.34, 0.30)); // 下端固定座
    for (let i = 0; i < 11; i++) {
      put(chain, box(0.06, 0.04, 0.09, (i % 2 === 0) ? 'rubber' : 'dark',
        0.40, 0.40 + i * 0.09, 0.30));
    }
    put(chain, box(0.06, 0.04, 0.09, 'rubber', 0.34, 1.38, 0.30));    // 顶部弯曲段
    put(chain, box(0.06, 0.04, 0.09, 'dark', 0.27, 1.40, 0.26));
    put(chain, box(0.06, 0.04, 0.09, 'rubber', 0.20, 1.41, 0.20));
    put(chain, box(0.04, 1.0, 0.02, 'accent', 0.40, 0.9, 0.345));     // 拖链侧标识条
    regPart(g, chain, '电缆拖链', '随压头往复弯曲，保护动力与编码器线缆',
      '弯曲半径 R0.05m · 节距 0.04m（演示近似）', [0.2, 0.2, 0.2], 'robot');

    /* D. 压力表与数显屏：门架正面的力-位移监控可视化 */
    const gauge = new THREE.Group();
    put(gauge, box(0.17, 0.17, 0.02, 'panel', 0.15, 1.52, 0.316));    // 表盘面
    put(gauge, cyl(0.062, 0.012, 'steelDark', 0.15, 1.52, 0.328, [Math.PI / 2, 0, 0], 12)); // 表圈
    put(gauge, cyl(0.054, 0.006, 'paintWhite', 0.15, 1.52, 0.335, [Math.PI / 2, 0, 0], 12)); // 表盘
    put(gauge, box(0.004, 0.045, 0.004, 'lampRed', 0.15, 1.53, 0.338)); // 指针
    put(gauge, box(0.12, 0.05, 0.02, 'screen', 0.15, 1.32, 0.316));   // 数显屏
    put(gauge, box(0.04, 0.04, 0.02, 'ok', 0.07, 1.22, 0.316));       // 运行绿灯
    put(gauge, box(0.04, 0.04, 0.02, 'warn', 0.23, 1.22, 0.316));     // 就绪黄灯
    regPart(g, gauge, '压力仪表', '实时显示压装力与位移，超差报警',
      '量程 0–1.5t · 采样 1kHz（演示近似）', [0.1, 0.3, 0.2], 'shell');

    /* E. 绝缘板取放直线模组（2 轴门架）：从料仓取板 → 放到模组上 → 回程 */
    const gantry = new THREE.Group();
    put(gantry, box(0.08, 1.72, 0.08, 'steelDark', -0.55, 0.92, -0.20)); // 左立柱
    put(gantry, box(0.08, 1.72, 0.08, 'steelDark', 0.15, 0.92, -0.20));  // 右立柱
    put(gantry, box(0.90, 0.08, 0.12, 'steelDark', -0.20, 1.78, -0.20)); // X 轴横梁（料仓↔压装位）
    put(gantry, box(0.88, 0.015, 0.02, 'steel', -0.20, 1.74, -0.13));    // X 导轨
    put(gantry, box(0.02, 0.015, 0.50, 'steel', -0.20, 1.74, 0.05));     // Z 导轨（装饰）
    regPart(g, gantry, '取放门架', '支撑 2 轴取放模组，横跨料仓与压装位',
      'X/Z 二轴 · 跨度 0.90m（演示近似）', [-0.2, 0.5, -0.2], 'robot');

    const pick = new THREE.Group();
    pick.position.set(-0.55, 1.72, 0.30);   // 初始停在料仓上方（动画驱动 X/Z/Y）
    put(pick, box(0.18, 0.10, 0.16, 'steelDark', 0, 0, 0));          // 滑枕本体
    put(pick, box(0.06, 0.06, 0.06, 'dark', 0, 0.08, 0));            // Z 轴伺服电机
    put(pick, box(0.05, 0.46, 0.05, 'steel', 0, -0.25, 0));          // 升降导杆
    put(pick, box(0.11, 0.03, 0.09, 'steelDark', 0, -0.50, 0));      // 吸盘安装板
    put(pick, cyl(0.035, 0.03, 'rubber', 0, -0.53, 0));             // 真空吸盘
    regPart(g, pick, '取放直线模组', '从料仓逐件吸取绝缘板，放入模组定位区后压装',
      'X/Z 二轴 · 行程 0.70×0.30m · 真空吸取（演示近似）', [-0.3, 0.3, 0.2], 'robot');
    refs.pickHead = pick;

    return refs;
  }

  /* T. 折返翻转位（方案 A）：跨列转运由 buildTransferTruss 桁架承担，
   * 本工位仅保留夹抱翻转环 / 夹爪 / 驱动，翻转环中心对齐模组中心 y≈0.88。
   * layout 定位 TF (15.0, 5.0)。 */
  function assembleFlip(g) {
    const refs = {};

    /* 夹抱翻转环：中心对齐模组中心（y≈0.88），避免翻转时环体穿模 */
    const ring = torus(0.3, 0.035, 'frame', 0, 0.88, 0);
    put(ring, box(0.06, 0.06, 0.06, 'accent', 0.3, 0, 0));
    put(ring, box(0.06, 0.06, 0.06, 'accent', -0.3, 0, 0));
    put(ring, box(0.06, 0.06, 0.06, 'accent', 0, 0.3, 0));
    put(ring, box(0.06, 0.06, 0.06, 'accent', 0, -0.3, 0));
    regPart(g, ring, '夹抱翻转环', '绕水平轴回转 180°，露出下支架底面',
      '环径 0.6m · 回转 180°/2s（演示近似）', [0, 0.5, 0], 'robot');
    refs.flipRing = ring;

    /* 夹抱夹爪：与翻转环同高，夹持模组两端随环回转；
       两指块单独暴露 ref，供 playAction 做夹紧/松开动画 */
    const clamp = box(0.24, 0.05, 0.11, 'steel', 0, 0.88, 0);
    const fingerL = box(0.2, 0.14, 0.03, 'steelDark', 0, 0, -0.075);
    const fingerR = box(0.2, 0.14, 0.03, 'steelDark', 0, 0,  0.075);
    put(clamp, fingerL);
    put(clamp, fingerR);
    put(clamp, box(0.03, 0.03, 0.18, 'steel', 0.1, 0, 0));
    regPart(g, clamp, '夹抱夹爪', '夹持模组两端，随翻转环回转',
      '夹持范围 0.2×0.11m · 气动夹紧（待核实）', [0, 0, -0.3], 'robot');
    refs.flipClamp = clamp;
    refs.flipFingerL = fingerL;
    refs.flipFingerR = fingerR;

    /* 回转驱动 */
    const drive = box(0.2, 0.3, 0.2, 'press', 0.42, 1.12, 0);
    put(drive, cyl(0.035, 0.2, 'steelDark', -0.15, 0, 0, [0, 0, Math.PI / 2], 8));
    put(drive, box(0.12, 0.12, 0.12, 'steel', 0, 0.2, 0));
    regPart(g, drive, '回转驱动', '伺服减速机驱动翻转环 180° 分度',
      '0.75kW · 输出 40rpm（演示近似）', [0.4, 0.2, 0], 'robot');

    /* 安全围栏 */
    const guard = box(1.3, 1.2, 0.02, 'glass', 0, 1.25, -0.65);
    put(guard, box(1.3, 1.2, 0.02, 'glass', 0, 0, 1.3));
    put(guard, box(0.04, 1.2, 0.04, 'accent', 0.62, 0, 0));
    regPart(g, guard, '安全围栏', '隔离翻转运动区，防止人员进入',
      '1.30×1.30×1.20m · PC 板（演示近似）', [0, 0.3, -0.3], 'shell');

    return refs;
  }

  /* 12. 电芯模组下线：20kg 六轴机器人 + 下线夹具 + 辊筒缓存 + AGV 对接 */
  function assembleUnload(g) {
    const refs = {};

    const base = put(g, box(1.7, 0.06, 0.9, 'frame', 0, 0.03, 0));
    regPart(g, base, '机架底座', '机器人 / 缓存线 / 对接机构基座',
      '1.70×0.90×0.06m · 型钢焊接（演示近似）', [0, -0.25, 0], 'robot');

    const robotRoot = placeRobot(g, 'six', -0.45, 0.05, -0.05);
    regPart(g, robotRoot, '20kg 六轴机器人', '从工装板取出模组并移入辊筒缓存线',
      '负载 20kg · 臂展 1.4m（演示近似）', [-0.4, 0.35, 0], 'robot');

    /* 下线夹具 */
    const grip = box(0.2, 0.06, 0.14, 'steel', -0.08, 1.14, 0.06);
    [-0.07, 0.07].forEach(function (x) {
      put(grip, box(0.02, 0.16, 0.1, 'steelDark', x, -0.1, 0));
    });
    put(grip, cyl(0.025, 0.14, 'steelDark', 0, 0.1, 0, null, 8));
    regPart(g, grip, '下线夹具', '夹持模组两端，移入缓存线与 AGV 交接',
      '0.20×0.14m · 双指夹持 4.5kg（演示近似）', [0, 0.4, 0], 'robot');
    refs.gripper = grip;

    /* 辊筒缓存线 */
    const bed = box(0.9, 0.06, 0.5, 'conveyor', 0.55, 0.72, 0);
    put(bed, rollerArray(5, 0.16, 0.025, 0.44, -0.32, 0.03, 0, 'x'));
    put(bed, box(0.06, 0.42, 0.06, 'steelDark', -0.4, -0.33, 0.22));
    put(bed, box(0.06, 0.42, 0.06, 'steelDark', 0.4, -0.33, -0.22));
    regPart(g, bed, '辊筒缓存线', '下线模组缓存，与 AGV 顶升对接',
      '长 0.9m · 辊筒 5 根（演示近似）', [0.3, -0.2, 0], 'conveyor');

    /* AGV 对接导向 */
    const dock = box(0.1, 0.24, 0.5, 'agv', 0.96, 0.42, 0);
    put(dock, box(0.04, 0.06, 0.5, 'accent', -0.06, 0.1, 0));
    put(dock, box(0.04, 0.06, 0.5, 'accent', -0.06, -0.1, 0));
    put(dock, box(0.12, 0.06, 0.12, 'steelDark', 0, 0.16, 0.2));
    regPart(g, dock, 'AGV 对接导向', '导向对接 + 信号握手，确认 AGV 到位',
      '对接高度 0.42m · 光电 + WiFi 握手（演示近似）', [0.4, 0, 0], 'agv');

    /* 控制柜 */
    const cab = box(0.28, 0.6, 0.28, 'panel', -0.72, 0.36, -0.4);
    put(cab, box(0.18, 0.1, 0.02, 'ok', 0, 0.14, 0.15));
    regPart(g, cab, '控制柜', '下线机器人 / 缓存线 / AGV 调度控制',
      '0.28×0.28×0.60m · PLC（演示近似）', [-0.3, 0.1, -0.2], 'shell');

    /* 工装板复位台 */
    const tbl = box(0.4, 0.06, 0.3, 'steelDark', -0.15, 0.72, 0.18);
    put(tbl, box(0.28, 0.02, 0.2, 'steel', 0, 0.04, 0));
    put(tbl, box(0.02, 0.15, 0.02, 'steel', -0.16, 0.08, 0.1));
    put(tbl, box(0.02, 0.15, 0.02, 'steel', 0.16, 0.08, -0.1));
    regPart(g, tbl, '工装板复位台', '空工装板复位并回流',
      '0.40×0.30m · 一面两销（演示近似）', [-0.2, -0.1, 0.2], 'robot');

    /* 安全防护罩 */
    const guard = box(1.65, 0.8, 0.02, 'glass', 0, 1.2, -0.45);
    put(guard, box(1.65, 0.8, 0.02, 'glass', 0, 0, 0.9));
    regPart(g, guard, '安全防护罩', '下线机器人运动区透明防护',
      '1.65×0.90×0.80m · PC 板（演示近似）', [0, 0.3, -0.3], 'shell');

    return refs;
  }

  /* 兜底：未知 type 的通用设备（保证契约稳定） */
  function assembleGeneric(g) {
    const refs = {};
    const base = put(g, box(1.5, 0.06, 0.9, 'frame', 0, 0.03, 0));
    regPart(g, base, '机架底座', '设备安装基座', '1.50×0.90×0.06m（演示近似）', [0, -0.25, 0], 'robot');

    const body = box(0.8, 0.8, 0.6, 'panel', 0, 0.75, 0);
    regPart(g, body, '设备主体', '执行机构本体', '0.80×0.60×0.80m（演示近似）', [0, 0.35, 0], 'robot');

    const head = box(0.3, 0.1, 0.2, 'steel', 0, 1.22, 0);
    regPart(g, head, '执行头', '工序执行末端', '行程 0.15m（演示近似）', [0, 0.3, 0], 'robot');
    refs.pressHead = head;

    const cab = box(0.3, 0.6, 0.3, 'panel', -0.6, 0.36, -0.35);
    regPart(g, cab, '控制柜', '设备控制单元', '0.30×0.30×0.60m（演示近似）', [-0.3, 0.1, 0], 'shell');

    const guard = box(1.4, 0.7, 0.02, 'glass', 0, 1.2, -0.45);
    regPart(g, guard, '安全防护罩', '运动区透明防护', '1.40×0.90×0.70m（演示近似）', [0, 0.3, -0.3], 'shell');

    return refs;
  }

  /* ============================================================
   * 四、产品与物流载体
   * ============================================================ */

  /* 50 节电芯模组：10×5 + 上下支架 + 正负汇流排 + 正负绝缘板，原点在底面中心
     渐进式构建：所有部件初始隐藏，由 simulation 按 doneCount 逐步显示；
     stack 组以模组中心为轴绕 X 轴 180° 翻转（折返翻转工位）。 */
  function buildModule() {
    const g = newGroup();
    const w = MD.w;
    const d = MD.d;
    const MOD_CENTER = 0.0475;   // 模组高度中心（用于翻转轴）

    /* 翻转组：承载所有部件，旋转轴在模组中心 */
    const stack = new THREE.Group();
    stack.name = '模组翻转组';
    stack.position.y = MOD_CENTER;
    g.add(stack);

    const refs = {};

    /* 负极绝缘板（最底层） */
    const negInsulator = box(w, 0.003, d, 'insulator', 0, 0.0015 - MOD_CENTER, 0);
    stack.add(negInsulator);
    markLayer(negInsulator, 'conveyor');
    g.userData.parts.push({
      name: '负极绝缘板', func: '底部绝缘隔离，防止汇流排与工装板短路',
      spec: '0.20×0.11×0.003m · 100g（建模值）', mesh: negInsulator,
      home: negInsulator.position.clone(),
      explode: new THREE.Vector3(0, -0.04, 0), explodeOffset: new THREE.Vector3(0, -0.04, 0)
    });
    negInsulator.visible = false;
    refs.negInsulator = negInsulator;

    /* 负极汇流排 */
    const negBusbar = box(w - 0.015, 0.004, d - 0.01, 'busbar', 0, 0.005 - MOD_CENTER, 0);
    stack.add(negBusbar);
    markLayer(negBusbar, 'conveyor');
    g.userData.parts.push({
      name: '负极汇流排', func: '汇集 50 个负极极柱电流',
      spec: '400g · 50 焊点（方案值）', mesh: negBusbar,
      home: negBusbar.position.clone(),
      explode: new THREE.Vector3(0, -0.06, 0), explodeOffset: new THREE.Vector3(0, -0.06, 0)
    });
    negBusbar.visible = false;
    refs.negBusbar = negBusbar;

    /* 负极焊点标记（50 点，焊接后发光） */
    const negWelds = new THREE.Group();
    negWelds.name = '负极焊点';
    for (let ri = 0; ri < MD.rows; ri++) {
      for (let ci = 0; ci < MD.cols; ci++) {
        const dot = new THREE.Mesh(
          new THREE.SphereGeometry(0.0028, 6, 5),
          new THREE.MeshBasicMaterial({ color: 0xffb347, transparent: true, opacity: 0 })
        );
        dot.position.set(
          (ci - (MD.cols - 1) / 2) * MD.pitchX,
          0.0075 - MOD_CENTER,
          (ri - (MD.rows - 1) / 2) * MD.pitchZ
        );
        negWelds.add(dot);
      }
    }
    stack.add(negWelds);
    markLayer(negWelds, 'conveyor');
    negWelds.visible = false;
    refs.negWelds = negWelds;

    /* 下支架（边缘倒角视觉：薄一圈深色框） */
    const lowBracket = box(w, 0.006, d, 'steelDark', 0, 0.01 - MOD_CENTER, 0);
    rimFrame(lowBracket, w, d, 0.0035, 'conveyor');
    stack.add(lowBracket);
    markLayer(lowBracket, 'conveyor');
    g.userData.parts.push({
      name: '下支架', func: '50 孔定位电芯下部，与上支架卡扣锁合',
      spec: '0.20×0.11×0.006m · 500g（方案值）', mesh: lowBracket,
      home: lowBracket.position.clone(),
      explode: new THREE.Vector3(0, -0.09, 0), explodeOffset: new THREE.Vector3(0, -0.09, 0)
    });
    lowBracket.visible = false;
    refs.lowerBracket = lowBracket;

    /* 电芯阵列（InstancedMesh，1 个实例网格 / 50 实例） */
    const cells = cellArray(MD.cols, MD.rows, MD.pitchX, MD.pitchZ, MD.cellR, MD.cellH, 'cell', 10);
    cells.position.set(0, 0.012 + MD.cellH / 2 - MOD_CENTER, 0);
    stack.add(cells);
    markLayer(cells, 'conveyor');
    g.userData.parts.push({
      name: '电芯阵列（50 节）', func: '10×5 阵列，正极朝上装入下支架',
      spec: '50 节 · 10×5 · 格距 19.5mm · Φ18×65（建模值）', mesh: cells,
      home: cells.position.clone(),
      explode: new THREE.Vector3(0, 0.1, 0), explodeOffset: new THREE.Vector3(0, 0.1, 0)
    });
    cells.visible = false;
    refs.cells = cells;

    /* 上支架（边缘倒角视觉） */
    const upBracket = box(w, 0.008, d, 'steelDark', 0, 0.081 - MOD_CENTER, 0);
    rimFrame(upBracket, w, d, 0.0045, 'conveyor');
    stack.add(upBracket);
    markLayer(upBracket, 'conveyor');
    g.userData.parts.push({
      name: '上支架', func: '50 孔定位电芯上部，卡扣与下支架锁合',
      spec: '0.20×0.11×0.008m · 500g（方案值）', mesh: upBracket,
      home: upBracket.position.clone(),
      explode: new THREE.Vector3(0, 0.16, 0), explodeOffset: new THREE.Vector3(0, 0.16, 0)
    });
    upBracket.visible = false;
    refs.upperBracket = upBracket;

    /* 正极汇流排 */
    const posBusbar = box(w - 0.015, 0.004, d - 0.01, 'busbar', 0, 0.087 - MOD_CENTER, 0);
    stack.add(posBusbar);
    markLayer(posBusbar, 'conveyor');
    g.userData.parts.push({
      name: '正极汇流排', func: '汇集 50 个正极极柱电流',
      spec: '400g · 50 焊点（方案值）', mesh: posBusbar,
      home: posBusbar.position.clone(),
      explode: new THREE.Vector3(0, 0.22, 0), explodeOffset: new THREE.Vector3(0, 0.22, 0)
    });
    posBusbar.visible = false;
    refs.posBusbar = posBusbar;

    /* 正极焊点标记（50 点，焊接后发光） */
    const posWelds = new THREE.Group();
    posWelds.name = '正极焊点';
    for (let ri = 0; ri < MD.rows; ri++) {
      for (let ci = 0; ci < MD.cols; ci++) {
        const dot = new THREE.Mesh(
          new THREE.SphereGeometry(0.0028, 6, 5),
          new THREE.MeshBasicMaterial({ color: 0xffb347, transparent: true, opacity: 0 })
        );
        dot.position.set(
          (ci - (MD.cols - 1) / 2) * MD.pitchX,
          0.0895 - MOD_CENTER,
          (ri - (MD.rows - 1) / 2) * MD.pitchZ
        );
        posWelds.add(dot);
      }
    }
    stack.add(posWelds);
    markLayer(posWelds, 'conveyor');
    posWelds.visible = false;
    refs.posWelds = posWelds;

    /* 正极绝缘板（最顶层，附汇流排细条与极柱端子作视觉识别） */
    const topPlate = box(w, 0.006, d, 'insulator', 0, 0.092 - MOD_CENTER, 0);
    for (let i = 0; i < MD.cols; i++) {
      const x = (i - (MD.cols - 1) / 2) * MD.pitchX;
      markLayer(put(topPlate, box(0.004, 0.003, d - 0.024, 'busbar', x, 0.0045, 0)), 'conveyor');
    }
    [-1, 1].forEach(function (s) {
      markLayer(put(topPlate, cyl(0.008, 0.012, 'copper',
        s * (w / 2 - 0.014), 0.005, 0, null, 8)), 'conveyor');
    });
    stack.add(topPlate);
    markLayer(topPlate, 'conveyor');
    g.userData.parts.push({
      name: '正极绝缘板', func: '顶部绝缘隔离，防短路 / 防划伤',
      spec: '0.20×0.11×0.006m · 100g（方案值）', mesh: topPlate,
      home: topPlate.position.clone(),
      explode: new THREE.Vector3(0, 0.3, 0), explodeOffset: new THREE.Vector3(0, 0.3, 0)
    });
    topPlate.visible = false;
    refs.posInsulator = topPlate;

    refs.stack = stack;
    g.userData.refs = refs;
    g.userData.kind = 'module';
    g.userData.cols = MD.cols;
    g.userData.rows = MD.rows;
    g.userData.cells = MD.cols * MD.rows;   // 50
    return g;
  }

  /* 工装板 0.42×0.42×0.08，原点在底面 */
  function buildPallet() {
    const g = new THREE.Group();
    const size = D.pallet;
    put(g, box(size, 0.06, size, 'pallet', 0, 0.03, 0));
    put(g, box(size, 0.02, size, 'steelDark', 0, 0.07, 0));

    [[-0.15, -0.15], [0.15, -0.15], [-0.15, 0.15], [0.15, 0.15]].forEach(function (p) {
      put(g, cyl(0.008, 0.03, 'steel', p[0], 0.095, p[1], null, 8));
    });

    /* 二维码铭牌位（仅色块，无贴图） */
    put(g, box(0.06, 0.004, 0.06, 'info', 0.16, 0.081, 0.16));

    markLayer(g, 'conveyor');
    g.userData.kind = 'pallet';
    return g;
  }

  /* AGV：底升式，原点在底面中心 */
  function buildAGV() {
    const g = new THREE.Group();

    /* 车身：主箱体 + 略小上盖（倒角视觉），底部裙边 */
    put(g, box(0.90, 0.26, 0.62, 'agv', 0, 0.235, 0));
    put(g, box(0.86, 0.045, 0.58, 'cabinetDark', 0, 0.383, 0));
    put(g, box(0.88, 0.05, 0.60, 'cabinetDark', 0, 0.115, 0));

    /* 四轮：黑橡胶 + 轮毂 */
    [[-0.30, -0.27], [0.30, -0.27], [-0.30, 0.27], [0.30, 0.27]].forEach(function (p) {
      put(g, cyl(0.072, 0.06, 'rubber', p[0], 0.075, p[1], [Math.PI / 2, 0, 0], 10));
      put(g, cyl(0.028, 0.064, 'steelDark', p[0], 0.075, p[1], [Math.PI / 2, 0, 0], 8));
    });

    /* 前后防撞条 + 黄色安全饰条 */
    [-1, 1].forEach(function (s) {
      put(g, box(0.04, 0.075, 0.54, 'dark', s * 0.462, 0.20, 0));
      put(g, box(0.012, 0.022, 0.50, 'safety', s * 0.485, 0.20, 0));
    });

    /* 侧面色带 */
    [-1, 1].forEach(function (s) {
      put(g, box(0.84, 0.045, 0.014, 'cabinetDark', 0, 0.27, s * 0.314));
      put(g, box(0.20, 0.018, 0.016, 'steelDark', 0.22, 0.27, s * 0.316));
    });

    /* 前后 LED 灯带（发光面） */
    put(g, box(0.012, 0.022, 0.28, 'screen', 0.462, 0.305, 0));
    put(g, box(0.012, 0.022, 0.28, 'screen', -0.462, 0.305, 0));

    /* 顶部顶升盘 */
    put(g, box(0.52, 0.025, 0.42, 'steel', 0, 0.412, 0));
    put(g, cyl(0.09, 0.035, 'steelDark', 0, 0.435, 0, null, 10));
    put(g, cyl(0.058, 0.012, 'accent', 0, 0.458, 0, null, 8));

    /* 侧向激光避障窗 */
    put(g, box(0.16, 0.06, 0.02, 'dark', 0, 0.31, 0.313));
    put(g, box(0.10, 0.03, 0.012, 'glass', 0, 0.31, 0.322));

    /* 顶部状态灯（绿，独立材质并注册呼吸） */
    put(g, cyl(0.036, 0.02, 'dark', -0.30, 0.415, 0.18, null, 8));
    const lampMat = TW.Materials.get('lampGreen').clone();
    const lamp = new THREE.Mesh(new THREE.CylinderGeometry(0.028, 0.028, 0.075, 8, 1), lampMat);
    lamp.position.set(-0.30, 0.462, 0.18);
    g.add(lamp);
    lamp.userData.layer = 'agv';
    if (TW.FX && TW.FX.beacon) TW.FX.beacon(lamp, 'run');

    g.name = 'AGV';
    g.userData.kind = 'agv';
    g.userData.layer = 'agv';
    g.userData.refs = { statusLamp: lamp };
    markLayer(g, 'agv');
    return g;
  }

  /* ============================================================
   * 五、输送 / 围栏 / 料仓
   * ============================================================ */

  /* 倍速链输送段：沿 X、中心在原点、宽 0.6、输送面 0.75 */
  function buildConveyor(len, opts) {
    opts = opts || {};
    len = (typeof len === 'number' && len > 0) ? len : 2;
    const W = D.conveyorWidth;
    const TOP = D.conveyorTop;
    const g = new THREE.Group();

    /* 侧梁 */
    put(g, box(len, 0.1, 0.06, 'frame', 0, TOP - 0.04, -W / 2));
    put(g, box(len, 0.1, 0.06, 'frame', 0, TOP - 0.04, W / 2));

    /* 输送面：皮带（程序化滚动纹理） */
    const beltMat = TW.Materials.get('belt');
    put(g, box(len, 0.02, W - 0.12, 'belt', 0, TOP - 0.01, 0));

    /* 辊筒（InstancedMesh，仍保留） */
    const count = Math.max(3, Math.floor(len / 0.18));
    const spacing = len / count;
    put(g, rollerArray(count, spacing, 0.024, W - 0.06, -len / 2 + spacing / 2, TOP - 0.045, 0, 'z'));

    /* 两侧铝型材护栏 */
    [-1, 1].forEach(function (s) {
      put(g, box(len, 0.06, 0.04, 'steel', 0, TOP + 0.035, s * (W / 2 - 0.02)));
      put(g, box(0.05, 0.035, 0.05, 'steelDark', -len / 2 + 0.06, TOP + 0.005, s * (W / 2 - 0.02)));
      put(g, box(0.05, 0.035, 0.05, 'steelDark', len / 2 - 0.06, TOP + 0.005, s * (W / 2 - 0.02)));
    });

    /* 支腿：每 1.2m 一组（方管 + 地脚板），不超过 14 组 */
    const legN = Math.min(14, Math.max(2, Math.floor(len / 1.2) + 1));
    const legStep = len / (legN - 1);
    const legH = TOP - 0.1;
    for (let i = 0; i < legN; i++) {
      const x = -len / 2 + i * legStep;
      [-1, 1].forEach(function (s) {
        put(g, box(0.06, legH, 0.06, 'steelDark', x, legH / 2, s * (W / 2 - 0.03)));
        put(g, box(0.10, 0.014, 0.10, 'steelDark', x, 0.007, s * (W / 2 - 0.03)));
      });
    }
    /* 下部纵梁（结构感） */
    [-1, 1].forEach(function (s) {
      put(g, box(Math.max(0.2, len - 0.08), 0.03, 0.03, 'steelDark', 0, 0.17, s * (W / 2 - 0.03)));
    });

    /* 端部封板 / 张紧座：与转接单元对接的一端不封，避免挡住过料 */
    if (opts.endA !== false) {
      put(g, box(0.04, 0.18, W + 0.06, 'frame', -len / 2 + 0.02, TOP - 0.06, 0));
    }
    if (opts.endB !== false) {
      put(g, box(0.04, 0.18, W + 0.06, 'frame', len / 2 - 0.02, TOP - 0.06, 0));
    }

    /* 端部急停按钮（红蘑菇头 + 黄底座） */
    const stopX = len / 2 - 0.22;
    put(g, box(0.04, 0.05, 0.07, 'steelDark', stopX, TOP + 0.005, W / 2 + 0.02));
    put(g, box(0.08, 0.045, 0.07, 'safety', stopX, TOP + 0.045, W / 2 + 0.045));
    put(g, cyl(0.028, 0.026, 'warn', stopX, TOP + 0.079, W / 2 + 0.045, null, 10));
    put(g, cyl(0.034, 0.012, 'safetyDark', stopX, TOP + 0.066, W / 2 + 0.045, null, 10));

    /* 皮带滚动由 simulation.js 统一注册（含暂停联动），此处不重复注册，避免速度叠加 */
    g.userData.kind = 'conveyor';
    g.userData.length = len;
    g.userData.ends = { a: opts.endA !== false, b: opts.endB !== false };
    g.userData.refs = { beltMat: beltMat };
    markLayer(g, 'conveyor');
    return g;
  }

  /* 直角转接单元：连接两条互相垂直的输送线
     opts.flipZ=true 时护栏镜像到 +Z 外侧（用于南列拐角） */
  function buildTransferCorner(opts) {
    opts = opts || {};
    const flip = !!opts.flipZ;
    const S = 1.0;                    // 台面 1.0 × 1.0
    const TOP = D.conveyorTop;
    const g = new THREE.Group();
    g.name = flip ? '直角转接单元（南）' : '直角转接单元（北）';

    /* 台面与耐磨板：台面略低于辊面 12mm，让交叉辊筒露出来形成"辊道"观感 */
    put(g, box(S, 0.05, S, 'conveyorDark', 0, TOP - 0.037, 0));
    put(g, box(S - 0.08, 0.012, S - 0.08, 'belt', 0, TOP - 0.018, 0));

    /* 交叉辊筒：X 向 6 根、Z 向 4 根，辊面统一齐平 0.75 */
    put(g, rollerArray(6, 0.155, 0.020, S - 0.10, 0, TOP - 0.020, -0.3875, 'x'));
    put(g, rollerArray(4, 0.20, 0.020, S - 0.10, -0.30, TOP - 0.044, 0, 'z'));

    /* 中央回转盘：深色盘座 + 浅色盘面 + 四向辐条 + 橙色定位标记 */
    put(g, cyl(0.195, 0.022, 'steelDark', 0, TOP - 0.011, 0, null, 20));
    put(g, cyl(0.170, 0.010, 'pallet', 0, TOP + 0.002, 0, null, 20));
    for (let k = 0; k < 4; k++) {
      const a = k * Math.PI / 2;
      put(g, box(0.30, 0.005, 0.012, 'steelDark', 0, TOP + 0.008, 0, [0, a, 0]));
    }
    put(g, box(0.12, 0.006, 0.022, 'accent', 0.085, TOP + 0.009, 0));

    /* 外侧 L 形护栏（外角在 +X，Z 侧由 flip 决定） */
    const zs = flip ? 1 : -1;
    put(g, box(S, 0.06, 0.04, 'steel', 0, TOP + 0.04, zs * (S / 2 - 0.02)));
    put(g, box(0.04, 0.06, S, 'steel', S / 2 - 0.02, TOP + 0.04, 0));

    /* 内侧短挡边（防止工装板从内角滑出） */
    put(g, box(0.04, 0.05, S * 0.42, 'steelDark', -S / 2 + 0.02, TOP + 0.035, 0));
    put(g, box(S * 0.42, 0.05, 0.04, 'steelDark', 0, TOP + 0.035, -zs * (S / 2 - 0.02)));

    /* 外角黄黑警示 + 立柱（不装信号灯，避免泛光抢视线） */
    put(g, box(0.16, 0.012, 0.16, 'safety', S / 2 - 0.12, TOP + 0.012, zs * (S / 2 - 0.12)));
    [-1, 1].forEach(function (sx) {
      put(g, box(0.05, 0.42, 0.05, 'steelDark', sx * (S / 2 - 0.04), TOP + 0.21, zs * (S / 2 - 0.04)));
    });

    /* 进出口导流护栏：把 0.6m 宽的皮带宽口平滑过渡到 1.0m 台面 */
    const railSeg = function (x1, z1, x2, z2) {
      const dx = x2 - x1, dz = z2 - z1;
      const len = Math.hypot(dx, dz);
      put(g, box(len, 0.042, 0.026, 'steel',
        (x1 + x2) / 2, TOP + 0.032, (z1 + z2) / 2,
        [0, -Math.atan2(dz, dx), 0]));
    };
    /* 入口（-X）：由皮带 0.28 外扩到台面 0.44 */
    railSeg(-S / 2 - 0.06, -0.28, -0.30, -0.44);
    railSeg(-S / 2 - 0.06, 0.28, -0.30, 0.44);
    /* 出口（±Z）：由台面 0.44 收拢到皮带 0.28 */
    railSeg(-0.30, zs * 0.50, -0.28, zs * 0.62);
    railSeg(0.30, zs * 0.50, 0.28, zs * 0.62);

    /* 进出口过渡板：遮住皮带与台面接缝，避免出现一道黑缝 */
    put(g, box(0.16, 0.010, S - 0.14, 'belt', -S / 2 + 0.06, TOP - 0.011, 0));
    put(g, box(S - 0.14, 0.010, 0.16, 'belt', 0, TOP - 0.011, zs * (S / 2 - 0.06)));

    /* 支腿与地脚 */
    const legH = TOP - 0.09;
    [[-1, -1], [1, -1], [-1, 1], [1, 1]].forEach(function (c) {
      put(g, box(0.06, legH, 0.06, 'steelDark', c[0] * (S / 2 - 0.06), legH / 2, c[1] * (S / 2 - 0.06)));
      put(g, box(0.10, 0.014, 0.10, 'steelDark', c[0] * (S / 2 - 0.06), 0.007, c[1] * (S / 2 - 0.06)));
    });
    put(g, box(S - 0.1, 0.03, 0.04, 'steelDark', 0, 0.18, 0));
    put(g, box(0.04, 0.03, S - 0.1, 'steelDark', 0, 0.18, 0));

    g.userData.kind = 'corner';
    g.userData.size = S;
    markLayer(g, 'conveyor');
    return g;
  }

  /* 围栏 / 光栅：沿 X、高 1.8 */
  function buildFence(len) {
    len = (typeof len === 'number' && len > 0) ? len : 2;
    const H = D.fenceHeight;
    const g = new THREE.Group();

    const n = Math.max(2, Math.floor(len / 1.4) + 1);
    const step = len / (n - 1);
    for (let i = 0; i < n; i++) {
      put(g, box(0.05, H, 0.05, 'steelDark', -len / 2 + i * step, H / 2, 0));
    }

    put(g, box(len - 0.06, H - 0.14, 0.012, 'fence', 0, H / 2 - 0.02, 0));
    put(g, box(len, 0.04, 0.04, 'fence', 0, H - 0.05, 0));
    put(g, box(len, 0.04, 0.04, 'fence', 0, 0.1, 0));

    /* 光栅条（橙色安全色） */
    for (let k = 0; k < n - 1; k++) {
      const x = -len / 2 + step * (k + 0.5);
      if (Math.abs(x) < 0.2) continue;
      put(g, box(0.03, 0.85, 0.02, 'accent', x, 0.95, 0.02));
    }

    g.userData.kind = 'fence';
    g.userData.length = len;
    markLayer(g, 'fence');
    return g;
  }

  /* 线边料仓：'bracket' | 'busbar' | 'insulator' | 'cell' */
  function buildRack(type) {
    type = type || 'bracket';
    const g = new THREE.Group();

    /* 共用底座 */
    put(g, box(0.44, 0.05, 0.44, 'rack', 0, 0.025, 0));

    if (type === 'busbar') {
      /* 立式片料仓 */
      put(g, box(0.4, 0.05, 0.36, 'rack', 0, 0.6, 0));
      [-0.17, 0.17].forEach(function (x) {
        [-0.15, 0.15].forEach(function (z) {
          put(g, box(0.03, 0.72, 0.03, 'rack', x, 0.4, z));
        });
      });
      for (let i = 0; i < 8; i++) {
        put(g, box(0.34, 0.012, 0.22, 'busbar', 0, 0.1 + i * 0.055, 0, [0.12, 0, 0]));
      }
      put(g, box(0.28, 0.1, 0.02, 'info', 0, 0.56, -0.19));
    } else if (type === 'insulator') {
      /* 多层搁板仓 */
      put(g, box(0.03, 0.75, 0.4, 'rack', -0.2, 0.42, 0));
      put(g, box(0.03, 0.75, 0.4, 'rack', 0.2, 0.42, 0));
      for (let i = 0; i < 3; i++) {
        put(g, box(0.4, 0.02, 0.4, 'steelDark', 0, 0.18 + i * 0.22, 0));
      }
      for (let j = 0; j < 6; j++) {
        put(g, box(0.3, 0.012, 0.24, 'insulator', 0, 0.2 + j * 0.058, 0));
      }
    } else if (type === 'cell') {
      /* 电芯托盘上下料仓：3 层，每层 10 枚 */
      put(g, box(0.44, 0.05, 0.44, 'rack', 0, 0.7, 0));
      [-0.17, 0.17].forEach(function (x) {
        [-0.17, 0.17].forEach(function (z) {
          put(g, box(0.03, 0.75, 0.03, 'rack', x, 0.4, z));
        });
      });
      for (let i = 0; i < 3; i++) {
        put(g, box(0.36, 0.02, 0.36, 'pallet', 0, 0.14 + i * 0.24, 0));
        const cells = cellArray(5, 2, 0.024, 0.024, MD.cellR, MD.cellH, 'cell', 8);
        cells.position.set(0, 0.14 + i * 0.24 + 0.04, 0);
        put(g, cells);
      }
    } else {
      /* bracket：四柱堆叠料仓 */
      [-0.17, 0.17].forEach(function (x) {
        [-0.17, 0.17].forEach(function (z) {
          put(g, box(0.03, 0.8, 0.03, 'rack', x, 0.42, z));
        });
      });
      for (let i = 0; i < 6; i++) {
        put(g, box(0.34, 0.012, 0.34, 'steelDark', 0, 0.12 + i * 0.1, 0));
      }
      put(g, box(0.16, 0.08, 0.02, 'info', 0, 0.55, -0.19));
    }

    g.userData.kind = 'rack';
    g.userData.rackType = type;
    markLayer(g, 'rack');
    return g;
  }

  /* ============================================================
   * 六、独立设备工厂（供夹具库 / 单独展示复用）
   * ============================================================ */

  /* 伺服压机：5 个部件 */
  function buildPress() {
    const g = newGroup();
    const refs = {};

    const base = put(g, box(0.7, 0.08, 0.7, 'press', 0, 0.04, 0));
    regPart(g, base, '机身底座', '压机安装基座与工作台', '0.70×0.70×0.08m（演示近似）', [0, -0.2, 0], 'robot');

    const frame = box(0.56, 0.1, 0.62, 'press', 0, 1.88, 0);
    [-0.24, 0.24].forEach(function (x) {
      put(frame, box(0.12, 1.8, 0.14, 'press', x, -0.9, 0));
    });
    regPart(g, frame, '压机机架', 'C 型闭式机架，承受压装反力', '高 1.93m · 公称压力 2t（演示近似）', [0, 0.4, 0], 'robot');

    const head = box(0.24, 0.16, 0.18, 'steel', 0, 1.26, 0);
    put(head, cyl(0.03, 0.36, 'steelDark', 0, 0.26, 0, null, 8));
    put(head, box(0.22, 0.03, 0.15, 'steelDark', 0, -0.09, 0));
    regPart(g, head, '伺服压头', '压力-位移闭环下压', '行程 0.2m · 1–3kN（演示近似）', [0, 0.35, 0], 'robot');
    refs.pressHead = head;

    const cab = box(0.3, 0.6, 0.3, 'panel', -0.55, 0.36, -0.4);
    regPart(g, cab, '控制柜', '压力监控与安全控制', '0.30×0.30×0.60m（演示近似）', [-0.3, 0.1, 0], 'shell');

    const guard = box(0.7, 0.7, 0.02, 'glass', 0, 1.2, -0.4);
    regPart(g, guard, '安全防护罩', '压装区透明防护', '0.70×0.70×0.02m（演示近似）', [0, 0.3, -0.3], 'shell');

    g.userData.refs = refs;
    g.userData.kind = 'press';
    return g;
  }

  /* 50 点焊接龙门专机：7 个部件 */
  function buildWelder() {
    const g = newGroup();
    const refs = assembleWeld(g, false);
    g.userData.refs = refs;
    g.userData.kind = 'welder';
    return g;
  }

  /* 夹抱式 180° 翻转机：5 个部件（独立展示用，不含移载） */
  function buildFlipper() {
    const g = newGroup();
    const refs = {};

    const base = put(g, box(0.9, 0.08, 0.9, 'frame', 0, 0.04, 0));
    [-0.38, 0.38].forEach(function (x) {
      [-0.38, 0.38].forEach(function (z) {
        put(base, box(0.07, 0.5, 0.07, 'steelDark', x, 0.3, z));
      });
    });
    regPart(g, base, '机架底座', '翻转机安装基座，保持输送面高度',
      '0.90×0.90×0.08m（演示近似）', [0, -0.25, 0], 'robot');

    const ring = torus(0.3, 0.035, 'frame', 0, 1.12, 0);
    put(ring, box(0.06, 0.06, 0.06, 'accent', 0.3, 0, 0));
    put(ring, box(0.06, 0.06, 0.06, 'accent', -0.3, 0, 0));
    regPart(g, ring, '翻转环', '绕水平轴回转 180°，露出模组底面',
      '环径 0.6m · 回转 180°/6s（演示近似）', [0, 0.5, 0], 'robot');
    refs.flipRing = ring;

    const clamp = box(0.24, 0.05, 0.11, 'steel', 0, 1.12, 0);
    [-0.075, 0.075].forEach(function (z) {
      put(clamp, box(0.2, 0.14, 0.03, 'steelDark', 0, 0, z));
    });
    regPart(g, clamp, '夹抱夹爪', '夹持模组，随翻转环回转',
      '夹持范围 0.2×0.11m（待核实）', [0, 0, -0.3], 'robot');
    refs.flipClamp = clamp;

    const drive = box(0.2, 0.3, 0.2, 'press', 0.42, 1.12, 0);
    put(drive, cyl(0.035, 0.2, 'steelDark', -0.15, 0, 0, [0, 0, Math.PI / 2], 8));
    regPart(g, drive, '回转驱动', '伺服减速机驱动翻转环分度',
      '0.75kW · 输出 40rpm（演示近似）', [0.4, 0.2, 0], 'robot');

    const guard = box(1.2, 0.7, 0.02, 'glass', 0, 1.0, -0.55);
    regPart(g, guard, '安全围栏', '翻转运动区隔离', '1.20×0.70×0.02m（演示近似）', [0, 0.3, -0.3], 'shell');

    g.userData.refs = refs;
    g.userData.kind = 'flipper';
    return g;
  }

  /* 顶升移载：5 个部件 */
  function buildTransfer() {
    const g = newGroup();
    const refs = {};

    const frame = put(g, box(1.0, 0.08, 0.9, 'frame', 0, 0.04, 0));
    regPart(g, frame, '移载机架', '顶升移载安装机架', '1.00×0.90×0.08m（演示近似）', [0, -0.25, 0], 'robot');

    const lift = box(0.94, 0.06, 0.84, 'steelDark', 0, 0.5, 0);
    put(lift, cyl(0.04, 0.3, 'steel', 0, -0.06, 0, null, 8));
    regPart(g, lift, '顶升平台', '顶起工装板并横移换列', '顶升 0.12m · 负载 20kg（演示近似）', [0, 0.3, 0], 'robot');
    refs.lift = lift;

    const bed = box(0.88, 0.08, 0.5, 'conveyor', 0, 0.8, 0);
    put(bed, rollerArray(6, 0.13, 0.03, 0.78, -0.3, 0.03, 0, 'z'));
    regPart(g, bed, '横移辊道', '工装板横移输送', '辊筒 6 根 · 长 0.88m（演示近似）', [0, 0.2, 0], 'conveyor');

    const cylA = box(0.08, 0.2, 0.08, 'steel', 0.42, 0.35, 0);
    put(cylA, cyl(0.03, 0.3, 'steelDark', 0, -0.12, 0, null, 8));
    regPart(g, cylA, '顶升气缸', '驱动顶升平台升降', 'Φ50 · 行程 0.12m（演示近似）', [0.4, 0.2, 0], 'robot');

    const stop = box(0.06, 0.24, 0.06, 'accent', -0.42, 0.9, 0.32);
    regPart(g, stop, '挡停器', '工装板到位挡停与定位', '行程 0.1m（演示近似）', [-0.4, 0.3, 0.3], 'robot');

    g.userData.refs = refs;
    g.userData.kind = 'transfer';
    return g;
  }

  /* 龙门桁架抓手（方案 A）：横跨南北两列，横梁下挂移动小车，
   * 途中夹抱 180° 翻转。局部坐标约定：group 由 layout 放到 (15.0, 0, 5.0)，
   * 故局部 z=-3 → 世界 z=2.0（北列），局部 z=+3 → 世界 z=8.0（南列）。
   * 演示近似模型，本次不接动画；翻转环由 TF 工位（assembleFlip）渲染，
   * 桁架仅保留驻车抬起的抓手头，避免与翻转环重叠；refs 预留 trolley/gripHead。 */
  function buildTransferTruss() {
    const g = newGroup();
    const refs = {};

    /* ---- 桁架本体（layer: gantry） ---- */
    /* 两根立柱：截面 0.12×0.12，顶到 y=2.8（桁架底），分踞 z=±3 */
    const colN = box(0.12, 2.8, 0.12, 'frame', 0, 1.4, -3.0);
    const colS = box(0.12, 2.8, 0.12, 'frame', 0, 1.4, 3.0);
    put(g, colN); put(g, colS);
    markLayer(colN, 'gantry'); markLayer(colS, 'gantry');

    /* 主梁：沿 Z 通长 6.2m（略伸出列宽 6.0），架于 y=2.8，截面 0.18(x)×0.12(y)，顶 y=2.92 */
    const mainBeam = box(0.18, 0.12, 6.2, 'frame', 0, 2.86, 0);
    put(g, mainBeam);
    markLayer(mainBeam, 'gantry');

    /* 副梁（下弦）：与主梁之间留出腹层，形成桁架感 */
    const subBeam = box(0.14, 0.10, 6.2, 'steelDark', 0, 2.50, 0);
    put(g, subBeam);
    markLayer(subBeam, 'gantry');

    /* 桁架腹杆：竖杆 + 斜杆（低面数） */
    const webTop = 2.80;   // 主梁底
    const webBot = 2.55;   // 副梁顶
    [-2.5, -1.5, -0.5, 0.5, 1.5, 2.5].forEach(function (z) {
      const post = box(0.05, webTop - webBot, 0.05, 'steel', 0, (webTop + webBot) / 2, z);
      put(g, post);
      markLayer(post, 'gantry');
    });
    for (let i = 0; i < 5; i++) {
      const z0 = -2.5 + i * 1.0;
      const z1 = z0 + 1.0;
      const dy = (i % 2 === 0) ? (webBot - webTop) : (webTop - webBot); // 交替上下
      const dz = z1 - z0;
      const len = Math.sqrt(dy * dy + dz * dz);
      const ang = Math.atan2(-dy, dz);   // 盒体默认长沿 +Z，绕 X 轴倾斜对齐
      const dia = box(0.04, 0.04, len, 'steelDark', 0, (webTop + webBot) / 2, (z0 + z1) / 2, [ang, 0, 0]);
      put(g, dia);
      markLayer(dia, 'gantry');
    }

    /* ---- 移动小车（layer: robot）：停在横梁中间 z=0，演示近似不做动画 ---- */
    const trolley = box(0.5, 0.18, 0.4, 'steelDark', 0, 2.71, 0); // 顶面贴主梁底 y=2.80
    [[-0.2, -0.15], [0.2, -0.15], [-0.2, 0.15], [0.2, 0.15]].forEach(function (p) {
      put(trolley, cyl(0.035, 0.05, 'steel', p[0], 0.09, p[1], [0, 0, Math.PI / 2], 8)); // 走行轮，轴沿 X
    });
    put(g, trolley);
    markLayer(trolley, 'robot');
    refs.trolley = trolley;

    /* 抓手吊具：顶板 + 两侧可动夹指（抱住模组 x 两侧，模组半宽 0.10m），
     * 运行时由 updateTruss 驱动下降/夹紧/走行；驻车时抬起 y=2.52、夹指张开，
     * 避免与 TF 工位翻转环（y≈0.88）重叠。 */
    const gripHead = box(0.30, 0.06, 0.18, 'steel', 0, 2.52, 0);
    const gripFingerL = box(0.03, 0.22, 0.16, 'steelDark', -0.115, -0.11, 0); // 左夹指（x 侧）
    const gripFingerR = box(0.03, 0.22, 0.16, 'steelDark',  0.115, -0.11, 0); // 右夹指（x 侧）
    put(gripHead, gripFingerL);
    put(gripHead, gripFingerR);
    put(g, gripHead);
    markLayer(gripHead, 'robot');
    markLayer(gripFingerL, 'robot');
    markLayer(gripFingerR, 'robot');
    refs.gripHead = gripHead;
    refs.gripFingerL = gripFingerL;
    refs.gripFingerR = gripFingerR;

    /* 伸缩吊柱：连接小车底（y≈2.62）与抓手顶板，长度随抓手升降动态变化，
     * 让"桁架吊着工件"物理可见。建为单位高(1.0)，运行时 scale.y = 实际长度；
     * 初始缩到驻车长度，避免首帧穿地。 */
    const mast = box(0.05, 1.0, 0.05, 'steelDark', 0, 2.585, 0);
    mast.scale.y = 0.07;
    put(g, mast);
    markLayer(mast, 'robot');
    refs.mast = mast;

    /* ---- 流向标牌（layer: markers）：橙色箭头指向 +Z（北列 → 南列） ---- */
    const arrow = new THREE.Group();
    put(arrow, box(0.02, 0.05, 0.28, 'accent', 0, 0, -0.06)); // 箭杆
    put(arrow, box(0.02, 0.09, 0.10, 'accent', 0, 0, 0.16));  // 箭头
    arrow.position.set(0.13, 2.95, 0);                          // 主梁南侧顶面
    put(g, arrow);
    markLayer(arrow, 'markers');

    g.userData.refs = refs;
    g.userData.kind = 'truss';
    return g;
  }

  /* ============================================================
   * 七、契约导出
   * ============================================================ */

  TW.Models = {
    buildStation: function (st) {
      st = st || C.STATIONS[0];
      const g = newGroup();
      let refs = null;

      switch (st.type) {
        case 'sort': refs = assembleSort(g); break;
        case 'tray': refs = assembleTray(g); break;
        case 'lowerBracket': refs = assembleLowerBracket(g); break;
        case 'cellInsert': refs = assembleCellInsert(g); break;
        case 'upperBracket': refs = assembleUpperBracket(g); break;
        case 'busbarPos': refs = assembleBusbar(g, false); break;
        case 'busbarNeg': refs = assembleBusbar(g, true); break;
        case 'weldPos': refs = assembleWeld(g, false); break;
        case 'weldNeg': refs = assembleWeld(g, true); break;
        case 'insulPos': refs = assembleInsul(g, false); break;
        case 'insulNeg': refs = assembleInsul(g, true); break;
        case 'flip': refs = assembleFlip(g); break;
        case 'unload': refs = assembleUnload(g); break;
        default: refs = assembleGeneric(g); break;
      }

      g.userData.refs = refs || {};
      /* 视觉附件：信号灯 / HMI / 检修门 / 地脚螺栓 / 站号铭牌 */
      addStationDetails(g, st, g.userData.refs);
      g.name = st.name;
      g.userData.stationId = st.id;
      g.userData.stationName = st.name;
      g.userData.stationType = st.type;
      g.userData.side = st.side;
      g.userData.kind = 'station';
      return g;
    },

    buildModule: buildModule,
    buildPallet: buildPallet,
    buildAGV: buildAGV,
    buildConveyor: buildConveyor,
    buildTransferCorner: buildTransferCorner,
    buildRobot: buildRobot,
    buildPress: buildPress,
    buildWelder: buildWelder,
    buildFlipper: buildFlipper,
    buildTransfer: buildTransfer,
    buildTransferTruss: buildTransferTruss,
    buildFence: buildFence,
    buildRack: buildRack
  };
})();
