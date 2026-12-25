/* ============================================================
 * materials.js — 材质与程序化贴图工厂
 * 目标：工业质感（磨砂漆面 / 拉丝金属 / 橡胶 / 发光屏 / 警示条）
 * 约束：不加载任何外部贴图，全部用 Canvas 程序化生成
 * 对外契约（保持向后兼容）：
 *   TW.Materials.get(name) -> THREE.Material
 *   TW.Materials.highlight() / selected() / all()
 * 新增：
 *   TW.Materials.texture(name) -> THREE.Texture
 *   TW.Materials.beltTexture() -> THREE.Texture（可滚动）
 *   TW.Materials.setEnvironment(envTex)
 *   TW.Materials.setPixelRatio(r)    // 贴图各向异性
 *   TW.Materials.setIntensity(k)     // 统一环境反射强度
 *   TW.Materials.screen(color)       // 运行时新建发光屏材质（调用方负责释放）
 * ============================================================ */
window.TW = window.TW || {};

TW.Materials = (function () {
  const C = TW.Config.COLORS;
  const cache = {};
  const texCache = {};
  let envTex = null;
  let anisotropy = 4;
  let envIntensity = 1.0;

  /* ---------------- 程序化贴图 ---------------- */

  function canvas(size) {
    const c = document.createElement('canvas');
    c.width = c.height = size;
    return c;
  }

  function finish(c, repeatX, repeatY) {
    const t = new THREE.CanvasTexture(c);
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.repeat.set(repeatX || 1, repeatY || 1);
    t.anisotropy = anisotropy;
    /* 颜色贴图按 sRGB 解读，浅灰地坪才不会被当成线性值而发白 */
    if (THREE.sRGBEncoding !== undefined) t.encoding = THREE.sRGBEncoding;
    t.needsUpdate = true;
    return t;
  }

  /* 浅灰混凝土地坪：浅灰底 + 双向细颗粒 + 淡化分缝线 */
  function floorTexture() {
    const s = 512;
    const c = canvas(s);
    const g = c.getContext('2d');
    g.fillStyle = '#c8ccce';
    g.fillRect(0, 0, s, s);

    /* 大尺度斑块：模拟浇筑深浅不均 */
    for (let i = 0; i < 22; i++) {
      const x = Math.random() * s;
      const y = Math.random() * s;
      const r = 40 + Math.random() * 110;
      const rad = g.createRadialGradient(x, y, 0, x, y, r);
      rad.addColorStop(0, 'rgba(150,155,158,0.05)');
      rad.addColorStop(1, 'rgba(150,155,158,0)');
      g.fillStyle = rad;
      g.fillRect(x - r, y - r, r * 2, r * 2);
    }
    /* 细颗粒：明暗双向噪声，避免单色平涂 */
    for (let i = 0; i < 3200; i++) {
      const x = Math.random() * s;
      const y = Math.random() * s;
      const a = 0.02 + Math.random() * 0.05;
      g.fillStyle = (Math.random() > 0.5)
        ? 'rgba(96,101,105,' + a.toFixed(3) + ')'
        : 'rgba(250,252,253,' + a.toFixed(3) + ')';
      g.fillRect(x, y, 1 + Math.random() * 2, 1 + Math.random() * 2);
    }
    /* 分缝线：平铺 6×3 后形成约 3m 见方的地坪分格 */
    g.strokeStyle = 'rgba(176,180,182,0.85)';
    g.lineWidth = 2;
    g.beginPath();
    g.moveTo(0, 0); g.lineTo(s, 0);
    g.moveTo(0, 0); g.lineTo(0, s);
    g.stroke();
    return finish(c, 6, 3);
  }

  /* 皮带面：等距横向筋条（滚动时可读出运动） */
  function beltTexture() {
    const w = 128, h = 64;
    const c = document.createElement('canvas');
    c.width = w; c.height = h;
    const g = c.getContext('2d');
    g.fillStyle = '#2b2e31';
    g.fillRect(0, 0, w, h);
    g.fillStyle = 'rgba(228,233,236,0.13)';
    g.fillRect(0, 10, w, 3);
    g.fillRect(0, 38, w, 3);
    g.fillStyle = 'rgba(0,0,0,0.26)';
    g.fillRect(0, 15, w, 2);
    g.fillRect(0, 43, w, 2);
    return finish(c, 10, 1);
  }

  /* 围栏网片：白色网格线作为 alphaMap，避免大块半透明玻璃感 */
  function fenceGridTexture() {
    const s = 64;
    const c = canvas(s);
    const g = c.getContext('2d');
    g.fillStyle = '#000000';
    g.fillRect(0, 0, s, s);
    g.strokeStyle = '#ffffff';
    g.lineWidth = 3;
    for (let i = 0; i <= s; i += 16) {
      g.beginPath(); g.moveTo(i, 0); g.lineTo(i, s); g.stroke();
      g.beginPath(); g.moveTo(0, i); g.lineTo(s, i); g.stroke();
    }
    return finish(c, 14, 2);
  }

  /* 黄黑警示斜条 */
  function hazardTexture() {
    const s = 128;
    const c = canvas(s);
    const g = c.getContext('2d');
    g.fillStyle = '#26292c';
    g.fillRect(0, 0, s, s);
    g.save();
    g.translate(s / 2, s / 2);
    g.rotate(-Math.PI / 4);
    g.fillStyle = 'rgba(232,167,43,0.85)';
    for (let i = -s; i < s; i += 32) g.fillRect(i, -s, 16, s * 2);
    g.restore();
    return finish(c, 1, 1);
  }

  /* 金属拉丝：细横向纹理 */
  function brushedTexture() {
    const s = 256;
    const c = canvas(s);
    const g = c.getContext('2d');
    g.fillStyle = '#c9cdd0';
    g.fillRect(0, 0, s, s);
    for (let i = 0; i < s; i += 1) {
      const a = 0.03 + Math.random() * 0.07;
      g.strokeStyle = 'rgba(90,95,100,' + a.toFixed(3) + ')';
      g.beginPath();
      g.moveTo(0, i + Math.random());
      g.lineTo(s, i + Math.random());
      g.stroke();
    }
    return finish(c, 3, 3);
  }

  const texBuilders = {
    floor: floorTexture,
    belt: beltTexture,
    hazard: hazardTexture,
    brushed: brushedTexture,
    fenceGrid: fenceGridTexture
  };

  function texture(name) {
    if (!texBuilders[name]) return null;
    if (!texCache[name]) texCache[name] = texBuilders[name]();
    return texCache[name];
  }

  /* ---------------- 材质定义 ---------------- */

  function make(key, color, opts) {
    const params = Object.assign({
      color: color,
      roughness: 0.7,
      metalness: 0.15,
      envMapIntensity: envIntensity
    }, opts || {});
    if (params.envMapIntensity === undefined) params.envMapIntensity = envIntensity;
    const m = new THREE.MeshStandardMaterial(params);
    m.name = key;
    cache[key] = m;
    return m;
  }

  const defs = {
    /* 结构件（浅灰白厂房色系，去掉蓝调） */
    steel:       [0xc9ced1,     { roughness: 0.5, metalness: 0.45, envMapIntensity: 0.6 }],
    steelDark:   [0x9aa1a6,     { roughness: 0.6, metalness: 0.4 }],
    chrome:      [0xc6cacd,     { roughness: 0.22, metalness: 0.9, envMapIntensity: 1.0 }],
    brushed:     [0xffffff,     { map: null, roughness: 0.4, metalness: 0.7, envMapIntensity: 0.75 }],
    dark:        [0x3a4046,     { roughness: 0.82, metalness: 0.1 }],
    frame:       [0xdfe3e5,     { roughness: 0.55, metalness: 0.35 }],
    truss:       [0xc3cad1,     { roughness: 0.6, metalness: 0.35 }],
    panel:       [0xeef1f2,     { roughness: 0.62, metalness: 0.2 }],
    paintWhite:  [0xf0f2f3,     { roughness: 0.55, metalness: 0.1 }],
    paintBlue:   [0xd7dbde,     { roughness: 0.5, metalness: 0.15 }],
    paintOrange: [0xe07a2a,     { roughness: 0.52, metalness: 0.12 }],
    cabinet:     [0xd8dde2,     { roughness: 0.62, metalness: 0.2 }],
    cabinetDark: [0xb8c0c6,     { roughness: 0.7, metalness: 0.2 }],
    rubber:      [0x2a2d30,     { roughness: 0.95, metalness: 0.02 }],

    /* 输送 / 载具 */
    conveyor:    [0x9aa0a6,     { roughness: 0.68, metalness: 0.3 }],
    conveyorDark:[0x6b7278,     { roughness: 0.78, metalness: 0.22 }],
    belt:        [0xffffff,     { map: null, roughness: 0.9, metalness: 0.04 }],
    pallet:      [0x8f969c,     { roughness: 0.78, metalness: 0.1 }],

    /* 设备 */
    robot:       [0xf0ebe0,     { roughness: 0.36, metalness: 0.32, envMapIntensity: 0.8 }],
    robotJoint:  [0x30363b,     { roughness: 0.42, metalness: 0.5 }],
    press:       [0x2f4a3a,     { roughness: 0.55, metalness: 0.32 }],
    welder:      [0x4a5055,     { roughness: 0.58, metalness: 0.32 }],
    welderHead:  [0xb0b6bc,     { roughness: 0.3, metalness: 0.78, envMapIntensity: 0.85 }],
    copper:      [C.copper,     { roughness: 0.36, metalness: 0.8, envMapIntensity: 0.8 }],
    rack:        [0xaeb4ba,     { roughness: 0.66, metalness: 0.25 }],
    fence:       [0xd5d9db,     { roughness: 0.8, metalness: 0.3, transparent: true, opacity: 0.92, side: THREE.DoubleSide, depthWrite: false, alphaMap: null }],
    glass:       [0xe8eef1,     { roughness: 0.4, metalness: 0.04, transparent: true, opacity: 0.07, side: THREE.DoubleSide, envMapIntensity: 0.4, depthWrite: false }],
    guard:       [0xbfc5c8,     { roughness: 0.55, metalness: 0.15, transparent: true, opacity: 0.09, side: THREE.DoubleSide, depthWrite: false }],

    /* 物料 */
    cell:        [C.cell,       { roughness: 0.38, metalness: 0.55, envMapIntensity: 0.8 }],
    cellCap:     [0xcdd2d6,     { roughness: 0.26, metalness: 0.82, envMapIntensity: 0.9 }],
    busbar:      [0xcdd2d6,     { roughness: 0.24, metalness: 0.86, envMapIntensity: 0.9 }],
    insulator:   [0xd8c8a0,     { roughness: 0.82, metalness: 0.03 }],
    agv:         [C.agv,        { roughness: 0.5, metalness: 0.2 }],

    /* 安全 / 标识 */
    safety:      [C.safety,     { roughness: 0.58, metalness: 0.1 }],
    safetyDark:  [C.safetyDark, { roughness: 0.72, metalness: 0.08 }],
    hazard:      [0xffffff,     { map: null, roughness: 0.75, metalness: 0.08 }],

    /* 发光件（自发光大幅下调，避免泛光/科技感） */
    screen:      [C.screen,     { roughness: 0.3, metalness: 0.08, emissive: C.screen, emissiveIntensity: 0.5 }],
    lampRed:     [C.lampRed,    { roughness: 0.38, metalness: 0.08, emissive: C.lampRed, emissiveIntensity: 0.8 }],
    lampAmber:   [C.lampAmber,  { roughness: 0.38, metalness: 0.08, emissive: C.lampAmber, emissiveIntensity: 0.8 }],
    lampGreen:   [C.lampGreen,  { roughness: 0.38, metalness: 0.08, emissive: C.lampGreen, emissiveIntensity: 0.8 }],
    accent:      [C.accent,     { roughness: 0.4, metalness: 0.2, emissive: C.accent, emissiveIntensity: 0.22 }],
    warn:        [C.warn,       { roughness: 0.45, metalness: 0.12, emissive: C.warn, emissiveIntensity: 0.1 }],
    ok:          [C.ok,         { roughness: 0.45, metalness: 0.12, emissive: C.ok, emissiveIntensity: 0.1 }],
    info:        [C.info,       { roughness: 0.45, metalness: 0.12, emissive: C.info, emissiveIntensity: 0.12 }]
  };

  Object.keys(defs).forEach(function (k) {
    make(k, defs[k][0], defs[k][1]);
  });

  /* 贴图类材质：先建后挂贴图，避免定义期依赖 canvas */
  cache.brushed.map = texture('brushed');
  cache.brushed.color.setHex(0xffffff);
  cache.belt.map = texture('belt');
  cache.belt.color.setHex(0xffffff);
  cache.hazard.map = texture('hazard');
  cache.hazard.color.setHex(0xffffff);
  cache.fence.alphaMap = texture('fenceGrid');
  [cache.brushed, cache.belt, cache.hazard, cache.fence].forEach(function (m) { m.needsUpdate = true; });

  /* 高亮 / 选中 */
  const hot = make('hot', C.accent, {
    roughness: 0.3, metalness: 0.25,
    emissive: C.accent, emissiveIntensity: 0.3
  });
  const select = make('select', 0xffffff, {
    roughness: 0.25, metalness: 0.2,
    emissive: C.info, emissiveIntensity: 0.3
  });

  /* ---------------- 对外接口 ---------------- */

  function setEnvironment(tex) {
    envTex = tex || null;
    Object.keys(cache).forEach(function (k) {
      const m = cache[k];
      if (!m || !m.isMeshStandardMaterial) return;
      m.envMap = envTex;
      m.needsUpdate = true;
    });
  }

  function setPixelRatio(r) {
    anisotropy = Math.max(1, Math.min(8, Math.round((r || 1) * 4)));
    Object.keys(texCache).forEach(function (k) {
      texCache[k].anisotropy = anisotropy;
      texCache[k].needsUpdate = true;
    });
  }

  function setIntensity(k) {
    envIntensity = (typeof k === 'number' && isFinite(k)) ? k : 1;
    Object.keys(cache).forEach(function (name) {
      const m = cache[name];
      if (!m || !m.isMeshStandardMaterial) return;
      m.envMapIntensity = envIntensity * (/chrome|busbar|welderHead|copper|brushed|cellCap/.test(name) ? 1.15 : 1);
    });
  }

  /* 运行时新建发光屏（调用方负责 dispose） */
  function screen(color, intensity) {
    return new THREE.MeshStandardMaterial({
      color: color || C.screen,
      emissive: color || C.screen,
      emissiveIntensity: (typeof intensity === 'number') ? intensity : 0.5,
      roughness: 0.3,
      metalness: 0.05
    });
  }

  return {
    get(name) { return cache[name] || cache.steel; },
    highlight() { return hot; },
    selected() { return select; },
    all() { return cache; },
    texture: texture,
    beltTexture() { return texture('belt'); },
    floorTexture() { return texture('floor'); },
    hazardTexture() { return texture('hazard'); },
    setEnvironment: setEnvironment,
    setPixelRatio: setPixelRatio,
    setIntensity: setIntensity,
    screen: screen
  };
})();
