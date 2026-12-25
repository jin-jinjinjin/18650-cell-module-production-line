/* ============================================================
 * postfx.js — 后处理管线（可选）
 * 组成：RenderPass → UnrealBloomPass → GammaCorrection
 * 写实模式：默认关闭，Scene 直接走 renderer.render()（sRGB 由 outputEncoding 负责）
 * 降级：依赖缺失或画质档关闭时 isEnabled() 返回 false，
 *       Scene 自动回退到 renderer.render()。
 * 契约：
 *   TW.PostFX.init(renderer, scene, camera) -> boolean
 *   TW.PostFX.setQuality(spec)   // spec.bloom
 *   TW.PostFX.setSize(w, h)
 *   TW.PostFX.render(dt)
 *   TW.PostFX.isReady() / isEnabled() / setEnabled(on)
 * ============================================================ */
window.TW = window.TW || {};

TW.PostFX = (function () {
  let composer = null;
  let bloom = null;
  let gammaPass = null;
  let renderer = null;
  let scene = null;
  let camera = null;
  let ready = false;
  let enabled = false;
  let width = 1;
  let height = 1;

  function classesAvailable() {
    return !!(THREE.EffectComposer && THREE.RenderPass && THREE.UnrealBloomPass &&
      THREE.ShaderPass && THREE.GammaCorrectionShader);
  }

  function init(r, s, c) {
    renderer = r;
    scene = s;
    camera = c;

    if (!r || !s || !c) return false;
    if (!classesAvailable()) {
      console.warn('[PostFX] 后处理依赖缺失，回退直出渲染');
      ready = false;
      return false;
    }

    try {
      const size = new THREE.Vector2();
      renderer.getSize(size);
      width = Math.max(1, size.x);
      height = Math.max(1, size.y);

      composer = new THREE.EffectComposer(renderer);
      composer.setSize(width, height);
      composer.addPass(new THREE.RenderPass(scene, camera));

      bloom = new THREE.UnrealBloomPass(
        new THREE.Vector2(width, height),
        0.12,   // strength：写实模式下近乎无晕
        0.30,   // radius
        1.00    // threshold：只有极亮自发光才会起晕
      );
      bloom.enabled = enabled;
      composer.addPass(bloom);

      gammaPass = new THREE.ShaderPass(THREE.GammaCorrectionShader);
      composer.addPass(gammaPass);

      ready = true;
      return true;
    } catch (e) {
      console.warn('[PostFX] 初始化失败，回退直出渲染', e);
      composer = null;
      bloom = null;
      ready = false;
      return false;
    }
  }

  function setQuality(spec) {
    /* 写实模式默认关闭泛光；仅显式 spec.postfx === true 时才启用 */
    const want = !!(spec && spec.postfx === true);
    enabled = want;
    if (bloom) {
      bloom.enabled = want;
      bloom.strength = 0.12;
      bloom.radius = 0.30;
      bloom.threshold = 1.00;
    }
  }

  function setSize(w, h) {
    width = Math.max(1, w);
    height = Math.max(1, h);
    if (composer) composer.setSize(width, height);
    if (bloom && bloom.setSize) bloom.setSize(width, height);
  }

  function setCamera(c) { camera = c; }

  function render(dt) {
    if (!ready || !composer || !enabled) return false;
    try {
      composer.render(dt || 0.016);
      return true;
    } catch (e) {
      console.warn('[PostFX] 渲染失败，回退直出', e);
      ready = false;
      return false;
    }
  }

  function setBloom(strength, radius, threshold) {
    if (!bloom) return;
    bloom.strength = strength;
    bloom.radius = radius;
    bloom.threshold = threshold;
  }

  function setGamma(on) {
    if (gammaPass) gammaPass.enabled = !!on;
  }

  return {
    init: init,
    setQuality: setQuality,
    setSize: setSize,
    setCamera: setCamera,
    render: render,
    setBloom: setBloom,
    setGamma: setGamma,
    isReady: function () { return ready; },
    isEnabled: function () { return ready && enabled; },
    setEnabled: function (on) { enabled = !!on; if (bloom) bloom.enabled = enabled; }
  };
})();
