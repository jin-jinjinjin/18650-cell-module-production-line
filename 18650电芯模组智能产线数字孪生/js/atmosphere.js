/* ============================================================
 * atmosphere.js — 设备活态（写实模式）
 * 内容：机器人手臂在工位加工时轻微摆动（大臂/小臂/关节）
 * 说明：体积光锥与浮尘粒子已停用（不再创建任何 Mesh / Points），
 *       仅保留对外接口，调用方无需改动。
 * 契约（保持不变）：
 *   TW.Atmosphere.init(scene, registry)
 *   TW.Atmosphere.update(dt, simState)
 *   TW.Atmosphere.setQuality(spec)
 *   TW.Atmosphere.setEnabled(on)
 *   TW.Atmosphere.coneCount() / robotCount()
 * ============================================================ */
window.TW = window.TW || {};

TW.Atmosphere = (function () {
  let scene = null;
  let enabled = true;

  const robots = [];      // { parts, phase, stationId }
  let t = 0;
  let stateCache = null;

  function buildRobots(registry) {
    if (!registry || !registry.stations) return;
    registry.stations.forEach(function (st) {
      const arm = [];
      /* 直接复用拆解注册表里的"机器人/机械臂"部件（可能是 Group），绕基座小幅偏摆 */
      const parts = (st.group.userData && st.group.userData.parts) || [];
      parts.forEach(function (p) {
        if (!p || !p.mesh) return;
        if (/机器人|机械臂/.test(p.name || '')) {
          arm.push({ obj: p.mesh, baseY: p.mesh.rotation.y, phase: Math.random() * 6.28 });
        }
      });
      if (arm.length) {
        robots.push({
          stationId: st.id,
          parts: arm,
          phase: Math.random() * Math.PI * 2,
          busy: false
        });
      }
    });
  }

  function init(s, registry) {
    scene = s;
    if (!scene) return;
    try {
      buildRobots(registry);
    } catch (e) {
      console.warn('[Atmosphere]', e);
    }
  }

  function busyMap(simState) {
    const map = {};
    if (!simState || !simState.modules) return map;
    simState.modules.forEach(function (m) {
      if (m.stationId && m.state === 'processing') map[m.stationId] = true;
    });
    return map;
  }

  function update(dt, simState) {
    if (!scene) return;
    const d = Math.min(dt || 0, 0.06);
    t += d;
    if (!enabled) return;

    if (simState) stateCache = simState;
    const busy = busyMap(stateCache);

    /* 机器人：加工时小幅偏摆，空闲时轻微待机 */
    for (let r = 0; r < robots.length; r++) {
      const rb = robots[r];
      const isBusy = !!busy[rb.stationId];
      const amp = isBusy ? 0.085 : 0.018;
      for (let k = 0; k < rb.parts.length; k++) {
        const p = rb.parts[k];
        const s = Math.sin(t * (isBusy ? 1.35 : 0.5) + rb.phase + k * 0.8);
        p.obj.rotation.y = p.baseY + s * amp;
      }
    }
  }

  function setQuality(spec) {
    /* 光锥 / 浮尘已移除，画质参数保留接口以兼容既有调用 */
    if (!spec) return;
  }

  function setEnabled(on) {
    enabled = !!on;
  }

  return {
    init: init,
    update: update,
    setQuality: setQuality,
    setEnabled: setEnabled,
    coneCount: function () { return 0; },
    robotCount: function () { return robots.length; }
  };
})();
