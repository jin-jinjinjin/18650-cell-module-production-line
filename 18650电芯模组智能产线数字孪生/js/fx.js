/* ============================================================
 * fx.js — 工业特效层（不依赖任何外部素材）
 * 内容：焊接火花粒子 / 分选扫描光幕 / 三色信号灯 / 接触阴影 /
 *       地面流向箭头 / 皮带滚动 / 选中脉冲环
 * 对外契约：
 *   TW.FX.init(scene, renderer)
 *   TW.FX.update(dt)
 *   TW.FX.setQuality(spec)            // {sparks:boolean}
 *   TW.FX.sparks(pos, count)          // 单次爆发
 *   TW.FX.startSparkStream(key,getPos,rate) / stopSparkStream(key)
 *   TW.FX.scanSweep(pos, size) -> handle{setActive(bool), dispose()}
 *   TW.FX.beacon(mesh, state)         // 'run' | 'ok' | 'warn' | 'off'
 *   TW.FX.contactShadow(x,z,w,d,op) -> mesh
 *   TW.FX.flowArrow(x,z,len,angle) -> mesh
 *   TW.FX.pulseRing(x,y,z,r,color) -> handle
 *   TW.FX.scrollTexture(tex, speed)
 *   TW.FX.setPaused(bool)             // 暂停时特效继续按真实时间播放
 * ============================================================ */
window.TW = window.TW || {};

TW.FX = (function () {
  let scene = null;
  let renderer = null;
  let enabled = true;
  let paused = false;

  /* ---------------- 程序化贴图 ---------------- */

  function radialTexture(inner, outer, size) {
    const s = size || 128;
    const c = document.createElement('canvas');
    c.width = c.height = s;
    const g = c.getContext('2d');
    const rad = g.createRadialGradient(s / 2, s / 2, 0, s / 2, s / 2, s / 2);
    rad.addColorStop(0, inner);
    rad.addColorStop(0.45, outer);
    rad.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = rad;
    g.fillRect(0, 0, s, s);
    const t = new THREE.CanvasTexture(c);
    t.needsUpdate = true;
    return t;
  }

  function shadowTexture() {
    const s = 128;
    const c = document.createElement('canvas');
    c.width = c.height = s;
    const g = c.getContext('2d');
    const rad = g.createRadialGradient(s / 2, s / 2, 0, s / 2, s / 2, s / 2);
    rad.addColorStop(0, 'rgba(0,0,0,0.62)');
    rad.addColorStop(0.55, 'rgba(0,0,0,0.28)');
    rad.addColorStop(1, 'rgba(0,0,0,0)');
    g.fillStyle = rad;
    g.fillRect(0, 0, s, s);
    const t = new THREE.CanvasTexture(c);
    t.needsUpdate = true;
    return t;
  }

  function arrowTexture() {
    const s = 96;
    const c = document.createElement('canvas');
    c.width = s; c.height = s;
    const g = c.getContext('2d');
    g.clearRect(0, 0, s, s);
    g.strokeStyle = 'rgba(255,255,255,0.95)';
    g.lineWidth = 12;
    g.lineCap = 'round';
    g.lineJoin = 'round';
    g.beginPath();
    g.moveTo(24, 18);
    g.lineTo(60, 48);
    g.lineTo(24, 78);
    g.stroke();
    const t = new THREE.CanvasTexture(c);
    t.needsUpdate = true;
    return t;
  }

  const TEX = {};

  /* ---------------- 火花粒子池 ---------------- */

  const MAX_PARTICLES = 260;
  let sparkGeo = null;
  let sparkMat = null;
  let sparkPoints = null;
  const particles = [];
  const streams = {};
  let sparkAcc = 0;

  function initSparks(parent) {
    sparkGeo = new THREE.BufferGeometry();
    const pos = new Float32Array(MAX_PARTICLES * 3);
    for (let i = 0; i < MAX_PARTICLES; i++) {
      pos[i * 3] = 0; pos[i * 3 + 1] = -999; pos[i * 3 + 2] = 0;
      particles.push({ active: false, x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, life: 0, max: 1 });
    }
    sparkGeo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    sparkGeo.setDrawRange(0, 0);

    TEX.spark = radialTexture('rgba(255,235,190,1)', 'rgba(255,150,60,0.65)', 64);
    sparkMat = new THREE.PointsMaterial({
      size: 0.05,
      map: TEX.spark,
      transparent: true,
      opacity: 0.95,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      sizeAttenuation: true,
      color: 0xffc486
    });
    sparkPoints = new THREE.Points(sparkGeo, sparkMat);
    sparkPoints.name = '焊接火花粒子';
    sparkPoints.frustumCulled = false;
    sparkPoints.renderOrder = 5;
    parent.add(sparkPoints);
  }

  function emitOne(x, y, z, power) {
    for (let i = 0; i < particles.length; i++) {
      const p = particles[i];
      if (p.active) continue;
      const a = Math.random() * Math.PI * 2;
      const r = Math.random() * (power || 1.1);
      p.active = true;
      p.x = x + (Math.random() - 0.5) * 0.02;
      p.y = y;
      p.z = z + (Math.random() - 0.5) * 0.02;
      p.vx = Math.cos(a) * r;
      p.vz = Math.sin(a) * r;
      p.vy = 0.9 + Math.random() * 1.6;
      p.max = 0.35 + Math.random() * 0.45;
      p.life = p.max;
      return;
    }
  }

  function sparks(pos, count) {
    if (!enabled || !sparkPoints) return;
    const n = count || 10;
    for (let i = 0; i < n; i++) emitOne(pos.x, pos.y, pos.z, 1.2);
  }

  function startSparkStream(key, getPos, rate) {
    streams[key] = { getPos: getPos, rate: rate || 20, acc: 0 };
  }

  function stopSparkStream(key) {
    delete streams[key];
  }

  function updateSparks(dt) {
    if (!sparkPoints) return;

    /* 持续火花发射器 */
    if (enabled) {
      Object.keys(streams).forEach(function (k) {
        const s = streams[k];
        s.acc += dt * s.rate;
        while (s.acc >= 1) {
          s.acc -= 1;
          const p = s.getPos && s.getPos();
          if (p) emitOne(p.x, p.y, p.z, 0.9);
        }
      });
    }

    const arr = sparkGeo.attributes.position.array;
    let n = 0;
    for (let i = 0; i < particles.length; i++) {
      const p = particles[i];
      if (!p.active) continue;
      p.life -= dt;
      if (p.life <= 0) { p.active = false; continue; }
      p.vy -= 9.2 * dt;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.z += p.vz * dt;
      if (p.y < 0.02) { p.active = false; continue; }
      arr[n * 3] = p.x;
      arr[n * 3 + 1] = p.y;
      arr[n * 3 + 2] = p.z;
      n++;
    }
    sparkGeo.attributes.position.needsUpdate = true;
    sparkGeo.setDrawRange(0, n);
    sparkMat.opacity = enabled ? 0.95 : 0;
  }

  /* ---------------- 扫描光幕 ---------------- */

  function scanSweep(pos, size) {
    if (!scene) return null;
    const w = (size && size.w) || 0.9;
    const h = (size && size.h) || 1.1;
    const span = (size && size.span) || 0.55;

    const g = new THREE.Group();
    g.name = '分选扫描光幕';
    g.position.set(pos.x, pos.y || 0, pos.z);

    const planeMat = new THREE.MeshBasicMaterial({
      color: 0x5fd0ff,
      transparent: true,
      opacity: 0.16,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
      depthWrite: false
    });
    const plane = new THREE.Mesh(new THREE.PlaneGeometry(w, h), planeMat);
    plane.position.y = h / 2;
    plane.rotation.y = Math.PI / 2;
    g.add(plane);

    const coreMat = new THREE.MeshBasicMaterial({
      color: 0xbdeeff,
      transparent: true,
      opacity: 0.85,
      blending: THREE.AdditiveBlending,
      depthWrite: false
    });
    const core = new THREE.Mesh(new THREE.BoxGeometry(0.012, h, 0.012), coreMat);
    core.position.set(0, h / 2, 0);
    g.add(core);

    scene.add(g);

    const handle = {
      group: g,
      t: 0,
      active: true,
      setActive(v) { handle.active = !!v; g.visible = !!v; },
      dispose() {
        if (g.parent) g.parent.remove(g);
        plane.geometry.dispose();
        core.geometry.dispose();
        planeMat.dispose();
        coreMat.dispose();
      },
      update(dt) {
        if (!handle.active) return;
        handle.t += dt;
        const k = Math.sin(handle.t * 2.2);
        g.position.x = pos.x + k * span;
        planeMat.opacity = 0.10 + Math.abs(Math.cos(handle.t * 2.2)) * 0.14;
        coreMat.opacity = 0.45 + Math.abs(Math.cos(handle.t * 2.2)) * 0.45;
      }
    };
    sweeps.push(handle);
    return handle;
  }

  const sweeps = [];

  /* ---------------- 信号灯 ---------------- */

  const beacons = [];

  function beacon(mesh, state) {
    if (!mesh) return null;
    let rec = null;
    for (let i = 0; i < beacons.length; i++) {
      if (beacons[i].mesh === mesh) { rec = beacons[i]; break; }
    }
    if (!rec) {
      rec = { mesh: mesh, state: state || 'run', t: Math.random() * 6 };
      beacons.push(rec);
    } else {
      rec.state = state || rec.state;
    }
    return rec;
  }

  function updateBeacons(dt) {
    if (!enabled) return;
    for (let i = 0; i < beacons.length; i++) {
      const b = beacons[i];
      if (!b.mesh || !b.mesh.material) continue;
      const mat = b.mesh.material;
      if (!mat.emissive) continue;
      b.t += dt;
      if (b.state === 'off') {
        mat.emissiveIntensity = 0.05;
        continue;
      }
      if (b.state === 'warn') {
        mat.emissiveIntensity = 0.45 + Math.abs(Math.sin(b.t * 7)) * 1.5;
      } else if (b.state === 'ok') {
        mat.emissiveIntensity = 0.7 + Math.sin(b.t * 1.6) * 0.15;
      } else {
        /* run：呼吸 + 每 2.4s 一次短闪 */
        const pulse = Math.abs(Math.sin(b.t * 1.9));
        const flash = (b.t % 2.4) < 0.12 ? 1.6 : 0;
        mat.emissiveIntensity = 0.35 + pulse * 0.5 + flash;
      }
    }
  }

  /* ---------------- 接触阴影 / 烘焙投影 ---------------- */

  /* 软边椭圆贴图（用于接触阴影与投影） */
  function softEllipseTexture() {
    const s = 128;
    const c = document.createElement('canvas');
    c.width = c.height = s;
    const g = c.getContext('2d');
    g.clearRect(0, 0, s, s);
    const rad = g.createRadialGradient(s / 2, s / 2, 0, s / 2, s / 2, s / 2);
    rad.addColorStop(0, 'rgba(0,0,0,0.72)');
    rad.addColorStop(0.55, 'rgba(0,0,0,0.38)');
    rad.addColorStop(1, 'rgba(0,0,0,0)');
    g.fillStyle = rad;
    g.fillRect(0, 0, s, s);
    const t = new THREE.CanvasTexture(c);
    t.needsUpdate = true;
    return t;
  }

  function addShadowPlane(x, z, w, d, opacity, rot) {
    if (!scene) return null;
    if (!TEX.softEllipse) TEX.softEllipse = softEllipseTexture();
    const geo = new THREE.PlaneGeometry(w, d);
    const mat = new THREE.MeshBasicMaterial({
      map: TEX.softEllipse,
      transparent: true,
      opacity: opacity,
      depthWrite: false,
      color: 0x000000
    });
    const m = new THREE.Mesh(geo, mat);
    m.name = '接触阴影';
    m.rotation.x = -Math.PI / 2;
    if (rot) m.rotation.z = rot;
    m.position.set(x, 0.006, z);
    m.renderOrder = 1;
    m.userData.layer = 'markers';
    m.userData.noPick = true;
    m.userData.noShadow = true;
    scene.add(m);
    return m;
  }

  function contactShadow(x, z, w, d, opacity) {
    return addShadowPlane(x, z, w, d, (typeof opacity === 'number') ? opacity : 0.5);
  }

  /* 烘焙投影：紧贴地面的接触阴影 + 沿光向偏移的柔和投影
     —— 比实时阴影便宜，且不会在低配机上产生锯齿 */
  function bakedShadow(x, z, w, d, opacity) {
    const base = (typeof opacity === 'number') ? opacity : 0.5;
    const tight = addShadowPlane(x, z, w, d, base);
    const cast = addShadowPlane(
      x - w * 0.16, z - d * 0.22,
      w * 1.22, d * 1.38,
      base * 0.62,
      -0.16
    );
    return { tight: tight, cast: cast };
  }

  /* 顶灯在地面上的光斑（additive，营造照明层次） */
  function lightPool(x, z, r, color, opacity) {
    if (!scene) return null;
    const s = 128;
    const c = document.createElement('canvas');
    c.width = c.height = s;
    const g = c.getContext('2d');
    const rad = g.createRadialGradient(s / 2, s / 2, 0, s / 2, s / 2, s / 2);
    rad.addColorStop(0, 'rgba(255,255,255,0.55)');
    rad.addColorStop(0.45, 'rgba(255,255,255,0.20)');
    rad.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = rad;
    g.fillRect(0, 0, s, s);
    const tex = new THREE.CanvasTexture(c);
    tex.needsUpdate = true;

    const geo = new THREE.PlaneGeometry(r * 2, r * 2);
    const mat = new THREE.MeshBasicMaterial({
      map: tex,
      color: color || 0xa9d4f5,
      transparent: true,
      opacity: (typeof opacity === 'number') ? opacity : 0.16,
      depthWrite: false,
      blending: THREE.AdditiveBlending
    });
    const m = new THREE.Mesh(geo, mat);
    m.name = '灯光地面光斑';
    m.rotation.x = -Math.PI / 2;
    m.position.set(x, 0.004, z);
    m.renderOrder = 2;
    m.userData.layer = 'markers';
    m.userData.noPick = true;
    m.userData.noShadow = true;
    scene.add(m);
    return m;
  }

  /* ---------------- 地面流向箭头 ---------------- */

  function flowArrow(x, z, len, angle) {
    if (!scene) return null;
    if (!TEX.arrow) TEX.arrow = arrowTexture();
    const w = 0.22;
    const geo = new THREE.PlaneGeometry(w, len || 0.3);
    const mat = new THREE.MeshBasicMaterial({
      map: TEX.arrow,
      color: 0xe8a72b,
      transparent: true,
      opacity: 0.5,
      depthWrite: false,
      blending: THREE.AdditiveBlending
    });
    const m = new THREE.Mesh(geo, mat);
    m.name = '流向箭头';
    m.rotation.x = -Math.PI / 2;
    m.rotation.z = -(angle || 0);
    m.position.set(x, 0.012, z);
    m.renderOrder = 2;
    m.userData.layer = 'markers';
    m.userData.noPick = true;
    scene.add(m);
    return m;
  }

  /* ---------------- 脉冲环 ---------------- */

  function pulseRing(x, y, z, r, color) {
    if (!scene) return null;
    const geo = new THREE.RingGeometry(r * 0.86, r, 48);
    const mat = new THREE.MeshBasicMaterial({
      color: color || 0xff7a1a,
      transparent: true,
      opacity: 0.85,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
      depthWrite: false
    });
    const m = new THREE.Mesh(geo, mat);
    m.rotation.x = -Math.PI / 2;
    m.position.set(x, (y || 0.02), z);
    m.renderOrder = 4;
    m.userData.noPick = true;
    scene.add(m);

    const handle = {
      mesh: m, t: 0, life: 1.6,
      dispose() {
        if (m.parent) m.parent.remove(m);
        geo.dispose();
        mat.dispose();
      },
      update(dt) {
        handle.t += dt;
        const k = handle.t / handle.life;
        m.scale.setScalar(1 + k * 0.9);
        mat.opacity = Math.max(0, 0.85 * (1 - k));
        if (k >= 1) { handle.dispose(); handle.dead = true; }
      }
    };
    rings.push(handle);
    return handle;
  }

  const rings = [];

  /* ---------------- 滚动贴图 ---------------- */

  const scrolls = [];

  function scrollTexture(tex, speed) {
    if (!tex) return;
    scrolls.push({ tex: tex, speed: speed || 0.6 });
  }

  function updateScrolls(dt) {
    if (!enabled || paused) return;
    for (let i = 0; i < scrolls.length; i++) {
      const s = scrolls[i];
      if (!s.tex) continue;
      s.tex.offset.x = (s.tex.offset.x + s.speed * dt) % 1;
    }
  }

  /* ---------------- 生命周期 ---------------- */

  function init(parentScene, r) {
    scene = parentScene;
    renderer = r || null;
    enabled = true;
    if (!sparkPoints) initSparks(scene);
  }

  function setQuality(spec) {
    const sparksOn = !spec || spec.sparks !== false;
    if (!sparksOn) {
      for (let i = 0; i < particles.length; i++) particles[i].active = false;
      Object.keys(streams).forEach(function (k) { delete streams[k]; });
    }
    enabled = sparksOn;
    if (sparkPoints) sparkPoints.visible = sparksOn;
  }

  function setPaused(v) { paused = !!v; }

  function update(dt) {
    if (!scene) return;
    const d = Math.min(dt || 0, 0.06);
    updateSparks(d);
    updateBeacons(d);
    updateScrolls(d);
    for (let i = sweeps.length - 1; i >= 0; i--) {
      sweeps[i].update(d);
      if (sweeps[i].disposed) sweeps.splice(i, 1);
    }
    for (let j = rings.length - 1; j >= 0; j--) {
      rings[j].update(d);
      if (rings[j].dead) rings.splice(j, 1);
    }
  }

  return {
    init: init,
    update: update,
    setQuality: setQuality,
    setPaused: setPaused,
    sparks: sparks,
    startSparkStream: startSparkStream,
    stopSparkStream: stopSparkStream,
    scanSweep: scanSweep,
    beacon: beacon,
    contactShadow: contactShadow,
    bakedShadow: bakedShadow,
    lightPool: lightPool,
    flowArrow: flowArrow,
    pulseRing: pulseRing,
    scrollTexture: scrollTexture,
    radialTexture: radialTexture,
    isEnabled: function () { return enabled; }
  };
})();
