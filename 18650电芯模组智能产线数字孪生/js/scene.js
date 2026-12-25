/* ============================================================
 * scene.js — 渲染 / 相机 / 灯光 / 环境反射 / 阴影 / 画质 / 主循环
 * 视觉要点（写实工业风）：
 *   · ACES / Neutral 色调映射 + sRGB 输出，浅灰厂房不脏不蓝
 *   · 浅灰白程序化环境 → PMREM 环境贴图，金属只有微弱中性高光
 *   · 暖白主光投影（PCFSoft）+ 白色半球光，无泛光 / 光锥 / 浮尘
 *   · 画质三档（高 / 均衡 / 性能）运行时切换
 * 契约（保持既有）：
 *   init / setView / focusStation / focusObject / getCameraState
 *   restoreCameraState / screenshot / start / stop / resize / getContext
 * 新增：
 *   setQuality(key) / getQuality() / optimizeShadows(root) / playIntro()
 * ============================================================ */
window.TW = window.TW || {};

TW.Scene = (function () {
  const V3 = THREE.Vector3;
  const C = TW.Config.COLORS;

  let renderer = null;
  let scene = null;
  let camera = null;
  let controls = null;
  let host = null;
  let clock = null;
  let running = false;
  let rafId = 0;
  let frameCb = null;
  let elapsed = 0;
  let camTween = null;

  let keyLight = null;
  let hemiLight = null;
  let fillLight = null;
  let rimLight = null;
  let envRT = null;
  let qualityKey = TW.Config.DEFAULT_QUALITY || 'balanced';

  /* FPS 统计 */
  let fpsFrames = 0;
  let fpsAcc = 0;

  function hostSize() {
    const w = (host && host.clientWidth) || window.innerWidth || 1280;
    const h = (host && host.clientHeight) || window.innerHeight || 720;
    return { w: Math.max(1, w), h: Math.max(1, h) };
  }

  function context() {
    return { renderer: renderer, scene: scene, camera: camera, controls: controls };
  }

  /* ---------------- 程序化天空 / 环境 ---------------- */

  function skyTexture() {
    const w = 1024, h = 512;
    const c = document.createElement('canvas');
    c.width = w; c.height = h;
    const g = c.getContext('2d');

    /* 浅灰白厂房环境：顶部近白 → 底部浅灰，无灯带、无蓝调 */
    const grad = g.createLinearGradient(0, 0, 0, h);
    grad.addColorStop(0.00, '#f5f7f8');
    grad.addColorStop(0.55, '#edf0f2');
    grad.addColorStop(1.00, '#dfe3e5');
    g.fillStyle = grad;
    g.fillRect(0, 0, w, h);

    const t = new THREE.CanvasTexture(c);
    t.mapping = THREE.EquirectangularReflectionMapping;
    t.needsUpdate = true;
    return t;
  }

  function buildEnvironment() {
    if (!renderer || !THREE.PMREMGenerator) return null;
    const pmrem = new THREE.PMREMGenerator(renderer);
    pmrem.compileEquirectangularShader();

    const tex = skyTexture();
    const rt = pmrem.fromEquirectangular(tex);
    tex.dispose();
    pmrem.dispose();
    return rt;
  }

  /* ---------------- 初始化 ---------------- */

  function init(container) {
    if (renderer && scene && camera) {
      resize();
      return context();
    }

    host = container || document.getElementById('viewport') || document.body;
    const size = hostSize();

    renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.6));
    renderer.setSize(size.w, size.h);
    if (THREE.sRGBEncoding !== undefined) renderer.outputEncoding = THREE.sRGBEncoding;
    /* 优先 Neutral（无 r128 时自动回退 ACES）；提亮到 1.15 适配浅灰厂房 */
    if (THREE.NeutralToneMapping !== undefined) {
      renderer.toneMapping = THREE.NeutralToneMapping;
    } else if (THREE.ACESFilmicToneMapping !== undefined) {
      renderer.toneMapping = THREE.ACESFilmicToneMapping;
    }
    renderer.toneMappingExposure = 1.15;
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    /* 手动重置统计：后处理多次 render 时仍能读到整帧真实 draw call / 三角面 */
    renderer.info.autoReset = false;
    host.appendChild(renderer.domElement);

    /* WebGL 上下文丢失保护：避免显卡驱动重置后白屏 */
    renderer.domElement.addEventListener('webglcontextlost', function (ev) {
      ev.preventDefault();
      stop();
      if (TW.Bus) TW.Bus.emit('ui:toast', '图形上下文丢失，正在等待恢复…');
    }, false);
    renderer.domElement.addEventListener('webglcontextrestored', function () {
      resize();
      if (running) return;
      if (TW.Bus) TW.Bus.emit('ui:toast', '图形上下文已恢复');
    }, false);

    scene = new THREE.Scene();
    scene.background = new THREE.Color(0xdfe5e8);
    scene.fog = new THREE.Fog(0xe6ebee, 55, 140);

    /* 环境反射：单次烘焙，画质档位可开关 */
    envRT = buildEnvironment();
    if (envRT) scene.environment = envRT.texture;

    const view = TW.Config.VIEWS.overview;
    camera = new THREE.PerspectiveCamera(45, size.w / size.h, 0.1, 160);
    camera.position.set(view.pos[0], view.pos[1], view.pos[2]);

    /* 灯光：白色穹顶 + 暖白主光（投影）+ 极弱中性补光 */
    hemiLight = new THREE.HemisphereLight(0xffffff, 0xb9bfc4, 0.55);
    hemiLight.name = '半球光';
    scene.add(hemiLight);

    keyLight = new THREE.DirectionalLight(0xfff6e8, 1.6);
    keyLight.name = '主光';
    keyLight.position.set(12.5, 17, 9.5);
    keyLight.target.position.set(9, 0, 4.7);
    keyLight.castShadow = true;
    keyLight.shadow.mapSize.set(2048, 2048);
    keyLight.shadow.bias = -0.0005;
    keyLight.shadow.normalBias = 0.02;
    const sc = keyLight.shadow.camera;
    sc.left = -12; sc.right = 12; sc.top = 11; sc.bottom = -11;
    sc.near = 1; sc.far = 46;
    sc.updateProjectionMatrix();
    scene.add(keyLight);
    scene.add(keyLight.target);

    fillLight = new THREE.DirectionalLight(0xdfe8f0, 0.05);
    fillLight.name = '冷补光';
    fillLight.position.set(-11, 8, -7);
    scene.add(fillLight);

    rimLight = new THREE.DirectionalLight(0xf2f5f7, 0.05);
    rimLight.name = '轮廓光';
    rimLight.position.set(-4, 5.5, 16);
    scene.add(rimLight);

    /* 焊接工位暖点光（不投影，成本低，强度压到仅留局部暖意） */
    [[10.9, 1.25, 2.0], [10.9, 1.25, 8.0]].forEach(function (p, i) {
      const pl = new THREE.PointLight(0xffc89a, 0.2, 3.0, 2);
      pl.name = '焊接暖光' + (i + 1);
      pl.position.set(p[0], p[1], p[2]);
      scene.add(pl);
    });

    /* 轨道控制：左键旋转 / 右键平移 / 滚轮缩放 / 方向键平移 */
    controls = new THREE.OrbitControls(camera, renderer.domElement);
    controls.target.set(view.target[0], view.target[1], view.target[2]);
    controls.enableDamping = true;
    controls.dampingFactor = 0.065;
    controls.screenSpacePanning = true;
    controls.minDistance = 0.15;
    controls.maxDistance = 45;
    controls.maxPolarAngle = Math.PI * 0.49;
    controls.enablePan = true;
    controls.enableRotate = true;
    controls.enableZoom = true;
    controls.panSpeed = 1.25;
    controls.rotateSpeed = 0.9;
    controls.zoomSpeed = 1.0;
    /* 显式声明键位，避免不同版本默认值差异 */
    controls.mouseButtons = {
      LEFT: THREE.MOUSE.ROTATE,
      MIDDLE: THREE.MOUSE.DOLLY,
      RIGHT: THREE.MOUSE.PAN
    };
    controls.touches = {
      ONE: THREE.TOUCH.ROTATE,
      TWO: THREE.TOUCH.DOLLY_PAN
    };
    controls.update();

    /* 右键菜单必须屏蔽，否则部分环境右键拖拽会被系统菜单打断 */
    renderer.domElement.addEventListener('contextmenu', function (ev) { ev.preventDefault(); });
    window.addEventListener('keydown', onKeyPan);

    /* Shift + 左键 = 手动平移
       不动态改 mouseButtons（会与 OrbitControls 读取键位产生竞态），
       改为拖拽期间临时禁用控件，由本模块直接平移视点 */
    var shiftHeld = false;
    var shiftDrag = null;
    window.addEventListener('keydown', function (ev) {
      if (ev.key === 'Shift') shiftHeld = true;
    }, true);
    window.addEventListener('keyup', function (ev) {
      if (ev.key === 'Shift') shiftHeld = false;
    }, true);

    window.addEventListener('pointerdown', function (ev) {
      if (panMode || !controls) return;
      if (ev.button !== 0 || !(ev.shiftKey || shiftHeld)) return;
      if (ev.target && ev.target.closest && ev.target.closest('.ui-panel')) return;
      shiftDrag = { x: ev.clientX, y: ev.clientY };
      controls.enabled = false;
      document.body.classList.add('panning');
    }, true);

    window.addEventListener('pointermove', function (ev) {
      if (!shiftDrag) return;
      var dx = ev.clientX - shiftDrag.x;
      var dy = ev.clientY - shiftDrag.y;
      shiftDrag.x = ev.clientX;
      shiftDrag.y = ev.clientY;
      panByScreen(-dx, dy);
      ev.preventDefault();
    }, true);

    var endShiftPan = function () {
      if (!shiftDrag) return;
      shiftDrag = null;
      document.body.classList.remove('panning');
      if (controls) {
        controls.enabled = true;
        controls.update();
      }
    };
    window.addEventListener('pointerup', endShiftPan, true);
    window.addEventListener('pointercancel', endShiftPan, true);
    window.addEventListener('blur', endShiftPan);

    controls.addEventListener('start', stopCameraTween);

    window.addEventListener('resize', scheduleResize);

    TW.Scene.renderer = renderer;
    TW.Scene.scene = scene;
    TW.Scene.camera = camera;
    TW.Scene.controls = controls;
    TW.Scene.host = host;
    TW.Scene.keyLight = keyLight;

    /* 后处理管线（泛光 + 伽马校正）；依赖缺失时自动回退直出 */
    if (window.TW.PostFX && TW.PostFX.init) {
      try { TW.PostFX.init(renderer, scene, camera); } catch (e) { console.warn('[Scene] PostFX', e); }
    }

    applyQuality(qualityKey, true);

    return context();
  }

  /* ---------------- 平移增强（右键 / Shift+左键 / 平移模式 / 方向键） ---------------- */

  let panMode = false;
  const _fwd = new THREE.Vector3();
  const _right = new THREE.Vector3();

  function panWorld(dx, dz) {
    if (!camera || !controls) return;
    camera.position.x += dx;
    camera.position.z += dz;
    controls.target.x += dx;
    controls.target.z += dz;
    controls.update();
  }

  /* px>0 视点右移；py>0 视点前移（世界单位由相机距离换算） */
  function panByScreen(px, py) {
    if (!camera || !controls) return;
    const dist = camera.position.distanceTo(controls.target);
    const scale = Math.max(0.00035, dist * 0.00085);

    _fwd.subVectors(controls.target, camera.position);
    _fwd.y = 0;
    if (_fwd.lengthSq() < 1e-8) _fwd.set(0, 0, -1);
    _fwd.normalize();
    _right.set(_fwd.z, 0, -_fwd.x);

    panWorld(
      (_right.x * px + _fwd.x * py) * scale,
      (_right.z * px + _fwd.z * py) * scale
    );
  }

  function onKeyPan(ev) {
    if (!camera || !controls) return;
    const tag = (ev.target && ev.target.tagName) || '';
    if (/^(INPUT|TEXTAREA|SELECT)$/.test(tag)) return;
    if (ev.ctrlKey || ev.metaKey || ev.altKey) return;

    const step = 30;
    let px = 0, py = 0;
    switch (ev.key) {
      case 'ArrowLeft': case 'a': case 'A': px = -step; break;
      case 'ArrowRight': case 'd': case 'D': px = step; break;
      case 'ArrowUp': case 'w': case 'W': py = step; break;
      case 'ArrowDown': case 's': case 'S': py = -step; break;
      default: return;
    }
    ev.preventDefault();
    panByScreen(px, py);
  }

  /* 平移模式：左键拖拽 = 平移，右键拖拽 = 旋转（无右键设备也可平移） */
  function setPanMode(on) {
    panMode = !!on;
    if (controls) {
      if (panMode) {
        controls.mouseButtons.LEFT = THREE.MOUSE.PAN;
        controls.mouseButtons.RIGHT = THREE.MOUSE.ROTATE;
      } else {
        controls.mouseButtons.LEFT = THREE.MOUSE.ROTATE;
        controls.mouseButtons.RIGHT = THREE.MOUSE.PAN;
      }
    }
    document.body.classList.toggle('pan-mode', panMode);
    const btn = document.getElementById('btn-pan');
    if (btn) {
      btn.classList.toggle('active', panMode);
      btn.textContent = panMode ? '平移中（左键拖）' : '平移模式';
    }
    return panMode;
  }

  function isPanMode() { return panMode; }

  /* ---------------- 画质档位 ---------------- */

  function qualitySpec(key) {
    const list = TW.Config.QUALITY || [];
    for (let i = 0; i < list.length; i++) if (list[i].key === key) return list[i];
    return list[1] || { key: 'balanced', pixelRatio: 1.6, shadow: 1024, env: true, sparks: true };
  }

  function applyQuality(key, silent) {
    qualityKey = key;
    const q = qualitySpec(key);
    if (!renderer) return q;

    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, q.pixelRatio));

    /* 阴影档位：config 的 shadow 字段若为 0 则按画质档推导，性能档关闭 */
    const shadowSize = (q.shadow && q.shadow > 0)
      ? q.shadow
      : (q.key === 'performance' ? 0 : (q.key === 'high' ? 2048 : 1024));
    const shadowOn = shadowSize > 0;
    renderer.shadowMap.enabled = shadowOn;
    if (shadowOn && THREE.PCFSoftShadowMap !== undefined) {
      renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    }
    if (keyLight) {
      keyLight.castShadow = shadowOn;
      if (shadowOn) {
        const cur = keyLight.shadow.mapSize.x;
        if (cur !== shadowSize) {
          keyLight.shadow.mapSize.set(shadowSize, shadowSize);
          if (keyLight.shadow.map) {
            keyLight.shadow.map.dispose();
            keyLight.shadow.map = null;
          }
        }
      }
    }

    scene.environment = (q.env && envRT) ? envRT.texture : null;
    if (window.TW.PostFX && TW.PostFX.setQuality) TW.PostFX.setQuality(q);
    if (window.TW.Atmosphere && TW.Atmosphere.setQuality) TW.Atmosphere.setQuality(q);
    /* 环境反射只做极弱金属高光，避免蓝条纹反光 */
    if (TW.Materials && TW.Materials.setIntensity) {
      TW.Materials.setIntensity(q.env ? 0.15 : 0);
    }
    if (TW.Materials && TW.Materials.setPixelRatio) TW.Materials.setPixelRatio(q.pixelRatio);
    if (TW.FX && TW.FX.setQuality) TW.FX.setQuality(q);

    resize();
    scene.traverse(function (o) {
      if (o.isMesh && o.material && o.material.needsUpdate !== undefined) {
        /* 阴影开关变化需要重编译材质 */
        o.material.needsUpdate = true;
      }
    });

    if (!silent) TW.Bus.emit('ui:toast', '画质：' + q.name);
    return q;
  }

  function getQuality() { return qualityKey; }

  /* ---------------- 阴影裁剪：只让"大件"投影 ---------------- */
  function optimizeShadows(root) {
    if (!root || !root.traverse) return { casters: 0 };
    const size = new THREE.Vector3();
    const scale = new THREE.Vector3();
    let casters = 0;

    root.traverse(function (o) {
      if (!o.isMesh) return;
      if (o.userData && o.userData.noShadow) return;
      if (o.isInstancedMesh) { o.castShadow = false; o.receiveShadow = false; return; }
      if (!o.geometry) return;
      /* 地面 / 底板 / 网格只接收阴影，不参与投影（大面积投影会污染阴影贴图） */
      if (/场地地面|环境底板|地面细网格/.test(o.name || '')) {
        o.castShadow = false;
        o.receiveShadow = /场地地面|环境底板/.test(o.name || '');
        return;
      }
      /* 标牌 / 屏幕 / 灯管 / 贴花不参与投影，省一次深度绘制 */
      if (/标牌|铭牌|屏|灯|箭头|阴影|文字|警戒|斜纹/.test(o.name || '')) return;
      if (o.material && o.material.transparent) return;
      if (!o.geometry.boundingBox) {
        try { o.geometry.computeBoundingBox(); } catch (e) { return; }
      }
      if (!o.geometry.boundingBox) return;
      o.geometry.boundingBox.getSize(size);
      o.getWorldScale(scale);
      const span = Math.max(
        size.x * Math.abs(scale.x),
        size.y * Math.abs(scale.y),
        size.z * Math.abs(scale.z)
      );
      /* 阈值 0.30m：只让床身、龙门、机柜、输送线等大件投影 */
      if (span > 0.30) { o.castShadow = true; casters++; }
      if (span > 0.55) o.receiveShadow = true;
    });
    return { casters: casters };
  }

  /* ---------------- 地面去蓝化校正 ----------------
     layout 的地面仍用深蓝基色（不可改），这里在场景装配完成后做一次
     运行时校正，让贴图的浅灰底真正呈现出来；按对象名匹配，缺失时静默跳过。 */
  function applyRealisticSurfaces() {
    if (!scene) return 0;
    let fixed = 0;
    scene.traverse(function (o) {
      if (!o || !o.name) return;
      const m = o.material;
      if (!m) return;
      if (o.name === '场地地面' && m.isMeshStandardMaterial) {
        m.color.setHex(0xffffff);
        m.roughness = 0.88;
        m.metalness = 0.02;
        m.needsUpdate = true;
        fixed++;
      } else if (o.name === '环境底板' && m.isMeshStandardMaterial) {
        m.color.setHex(0xd6dadd);
        m.roughness = 0.95;
        m.metalness = 0.02;
        m.needsUpdate = true;
        fixed++;
      } else if (o.name === '地面细网格' && m.color) {
        m.color.setHex(0xb0b4b6);
        if (m.opacity !== undefined) m.opacity = 0.22;
        m.needsUpdate = true;
        fixed++;
      }
    });
    return fixed;
  }

  /* ---------------- 相机补间 ---------------- */

  function stopCameraTween() {
    if (camTween) {
      camTween.stop();
      camTween = null;
    }
  }

  function moveCamera(pos, target, dur, arc) {
    if (!camera || !controls) return;
    stopCameraTween();

    if (!dur || dur <= 0 || !window.TWEEN) {
      camera.position.copy(pos);
      controls.target.copy(target);
      controls.update();
      return;
    }

    const from = {
      px: camera.position.x, py: camera.position.y, pz: camera.position.z,
      tx: controls.target.x, ty: controls.target.y, tz: controls.target.z,
      k: 0
    };
    const to = {
      px: pos.x, py: pos.y, pz: pos.z,
      tx: target.x, ty: target.y, tz: target.z,
      k: 1
    };
    const lift = (arc === false) ? 0 : Math.min(2.4, camera.position.distanceTo(pos) * 0.10);

    camTween = new TWEEN.Tween(from)
      .to(to, dur)
      .easing(TWEEN.Easing.Cubic.InOut)
      .onUpdate(function () {
        const bump = Math.sin(from.k * Math.PI) * lift;
        camera.position.set(from.px, from.py + bump, from.pz);
        controls.target.set(from.tx, from.ty, from.tz);
      })
      .onComplete(function () {
        controls.update();
        camTween = null;
      })
      .start();
  }

  function setView(viewKey, animate) {
    const v = TW.Config.VIEWS[viewKey];
    if (!v || !camera || !controls) return false;
    const dur = (animate === false) ? 0 : (v.dur || 950);
    moveCamera(
      new V3(v.pos[0], v.pos[1], v.pos[2]),
      new V3(v.target[0], v.target[1], v.target[2]),
      dur,
      animate !== false
    );
    return true;
  }

  /* 以对象包围盒中心为目标，沿当前视线方向拉近 */
  function focusObject(obj, distance) {
    if (!obj || !camera || !controls) return false;

    const box = new THREE.Box3().setFromObject(obj);
    if (box.isEmpty()) return false;

    const center = box.getCenter(new V3());
    const size = box.getSize(new V3());
    const maxDim = Math.max(size.x, size.y, size.z);
    const base = (typeof distance === 'number' && isFinite(distance)) ? distance : 2.2;
    const dist = Math.max(base, maxDim * 1.5);

    const dir = camera.position.clone().sub(controls.target);
    if (dir.lengthSq() < 1e-8) dir.set(0, 0, 1);
    dir.normalize();

    moveCamera(center.clone().add(dir.multiplyScalar(dist)), center, 900, true);
    return true;
  }

  function focusStation(stationId) {
    const reg = TW.Line && TW.Line.registry;
    if (!reg || !reg.stations) return false;

    let st = null;
    for (let i = 0; i < reg.stations.length; i++) {
      const s = reg.stations[i];
      if (s.id === stationId || s.name === stationId) { st = s; break; }
    }
    if (!st || !st.group) return false;

    /* 5.2m 可完整框住 2.6m 高设备与爆炸后全部零件标签，避免顶部标签飞出视口 */
    return focusObject(st.group, 5.2);
  }

  function getCameraState() {
    if (!camera || !controls) return null;
    return {
      pos: [camera.position.x, camera.position.y, camera.position.z],
      target: [controls.target.x, controls.target.y, controls.target.z]
    };
  }

  function restoreCameraState(state, animate) {
    if (!state || !state.pos || !state.target || !camera || !controls) return false;
    const dur = (animate === false) ? 0 : 400;
    moveCamera(
      new V3(state.pos[0], state.pos[1], state.pos[2]),
      new V3(state.target[0], state.target[1], state.target[2]),
      dur,
      false
    );
    return true;
  }

  /* ---------------- 开场推近 ---------------- */

  function playIntro() {
    if (!camera || !controls || !window.TWEEN) return;
    const v = TW.Config.VIEWS.overview;
    const high = new V3(v.pos[0] * 0.9, v.pos[1] + 6.5, v.pos[2] + 5.5);
    const far = new V3(v.target[0], v.target[1], v.target[2]);
    camera.position.copy(high);
    controls.target.copy(far);
    controls.update();
    moveCamera(new V3(v.pos[0], v.pos[1], v.pos[2]), far, 1900, false);
  }

  /* ---------------- 高清截图 ---------------- */

  function stamp() {
    const d = new Date();
    const p = function (n) { return n < 10 ? '0' + n : '' + n; };
    return '' + d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) +
      '_' + p(d.getHours()) + p(d.getMinutes()) + p(d.getSeconds());
  }

  function screenshot() {
    if (!renderer || !scene || !camera) return null;

    const size = new THREE.Vector2();
    renderer.getSize(size);
    const savedRatio = renderer.getPixelRatio();
    const savedAspect = camera.aspect;

    let data = null;
    const usePost = !!(window.TW.PostFX && TW.PostFX.isEnabled && TW.PostFX.isEnabled());
    try {
      renderer.setPixelRatio(1);
      renderer.setSize(size.x * 2, size.y * 2, false);
      camera.aspect = size.x / size.y;
      camera.updateProjectionMatrix();
      if (usePost) {
        TW.PostFX.setSize(size.x * 2, size.y * 2);
        TW.PostFX.render(0.016);
      } else {
        renderer.render(scene, camera);
      }
      data = renderer.domElement.toDataURL('image/png');
    } finally {
      renderer.setPixelRatio(savedRatio);
      renderer.setSize(size.x, size.y, false);
      camera.aspect = savedAspect;
      camera.updateProjectionMatrix();
      if (usePost) TW.PostFX.setSize(size.x, size.y);
    }

    if (!data) return null;

    const a = document.createElement('a');
    a.href = data;
    a.download = '产线截图_' + stamp() + '.png';
    a.style.display = 'none';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);

    return data;
  }

  /* ---------------- 主循环 ---------------- */

  function start(onFrame) {
    if (typeof onFrame === 'function') frameCb = onFrame;
    if (running) return;
    if (!renderer || !scene || !camera) return;

    applyRealisticSurfaces();
    running = true;
    clock = new THREE.Clock();
    elapsed = 0;
    fpsFrames = 0;
    fpsAcc = 0;

    function loop(time) {
      rafId = requestAnimationFrame(loop);

      const raw = clock.getDelta();
      const dt = raw > 0.1 ? 0.1 : raw;
      elapsed += dt;

      renderer.info.reset();

      if (window.TWEEN && TWEEN.update) TWEEN.update(time);
      if (window.TW.FX && TW.FX.update) {
        try { TW.FX.update(dt); } catch (e) { console.warn('[FX]', e); }
      }

      if (controls && controls.update) controls.update();

      var post = (window.TW.PostFX && TW.PostFX.isEnabled && TW.PostFX.isEnabled());
      if (post) {
        if (!TW.PostFX.render(dt)) renderer.render(scene, camera);
      } else {
        renderer.render(scene, camera);
      }

      if (frameCb) {
        try { frameCb(dt, elapsed); } catch (e) { console.error('[Scene onFrame]', e); }
      }

      TW.Bus.emit('frame', dt);

      fpsFrames++;
      fpsAcc += raw;
      if (fpsAcc >= 0.5) {
        const fps = fpsFrames / fpsAcc;
        fpsFrames = 0;
        fpsAcc = 0;
        TW.Bus.emit('fps', Math.round(fps));
      }
    }

    rafId = requestAnimationFrame(loop);
  }

  function stop() {
    running = false;
    if (rafId) cancelAnimationFrame(rafId);
    rafId = 0;
  }

  let resizeTimer = 0;
  function scheduleResize() {
    if (resizeTimer) clearTimeout(resizeTimer);
    /* 拖拽窗口时避免每帧重建后处理 RenderTarget */
    resizeTimer = setTimeout(function () {
      resizeTimer = 0;
      resize();
    }, 120);
  }

  function resize() {
    if (!renderer || !camera) return;
    const s = hostSize();
    camera.aspect = s.w / s.h;
    camera.updateProjectionMatrix();
    renderer.setSize(s.w, s.h);
    if (window.TW.PostFX && TW.PostFX.setSize) TW.PostFX.setSize(s.w, s.h);
  }

  return {
    init: init,
    setView: setView,
    focusStation: focusStation,
    focusObject: focusObject,
    getCameraState: getCameraState,
    restoreCameraState: restoreCameraState,
    playIntro: playIntro,
    screenshot: screenshot,
    start: start,
    stop: stop,
    resize: resize,
    getContext: context,
    setQuality: applyQuality,
    getQuality: getQuality,
    setPanMode: setPanMode,
    isPanMode: isPanMode,
    panByScreen: panByScreen,
    optimizeShadows: optimizeShadows,
    getEnvironment: function () { return envRT ? envRT.texture : null; }
  };
})();
