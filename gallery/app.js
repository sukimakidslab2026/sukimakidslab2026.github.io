/*
 * ギャラリー（ワークショップの様子）のスライドショー。
 *
 * ・写真は横一列に並んでいて、1枚ずつ見えます。横にスワイプすると、ブラウザの標準のスクロール（CSSの scroll-snap）で、1枚ずつ切り替わります。
 *   パソコンでは、マウスで横にドラッグ・「‹」「›」のボタン・キーボードの ← → でも切り替えられます。
 * ・INTERVAL（5秒）ごとに、自動で次の写真へ進みます。最後の写真の次は、最初の写真に、ふわっと戻ります。
 *   写真の下の線が、次の写真に進むまでの時間を表します（見ている写真の線がいっぱいになると、次へ）。
 * ・「一時停止」ボタンで、自動で進むのを止めます（もう一度押すと「再生」）。
 *   また、写真に指で触れている間・写真にマウスを乗せている間・キーボードで操作している間・写真が画面の外にある間・ページが見えていない間は、一時的に止まります。
 * ・OSで「視差効果を減らす」を選んでいる端末では、最初から止めておきます（「再生」を押すと動きます）。
 * ・JavaScriptが動かないときは、ボタンなどは出ず、写真を横にスワイプして見られます。
 */
(function () {
  "use strict";
  var INTERVAL = 5000;   // 1枚を見せる時間（ミリ秒）
  var root = document.getElementById("gallery");
  var track = document.getElementById("galleryTrack");
  if (!root || !track) return;
  var slides = Array.prototype.slice.call(track.querySelectorAll(".gallery-slide"));
  var total = slides.length;
  if (total < 2) return;   // 写真が1枚だけなら、切り替える必要がない
  var progress = document.getElementById("galleryProgress");
  var controls = document.getElementById("galleryControls");
  var playButton = document.getElementById("galleryPlay");
  var playLabel = document.getElementById("galleryPlayLabel");
  var countEl = document.getElementById("galleryCount");
  var nowEl = document.getElementById("galleryNow");

  var reduce = !!(window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches);
  var playing = !reduce;   // 自動で進めるか（「一時停止」「再生」のボタンで切り替える）
  var holds = {};          // 一時的に止めている理由（touch：触れている／hover：マウス／focus：キーボード／offscreen：画面の外／hidden：ページが見えていない）
  var index = -1;
  var anim = null;         // 見ている写真の線がのびる動き（これが終わったら、次の写真へ）
  var fallback = { timer: 0, start: 0, left: INTERVAL };   // 線の動き（Web Animations）を使えない、古いブラウザ用のタイマー
  var fading = false;      // 最後の写真から最初の写真へ、ふわっと戻している最中
  var drag = null;         // マウスでドラッグしている最中の情報

  // 読み上げ用の名前（「9枚中3枚目」）
  slides.forEach(function (slide, i) {
    slide.setAttribute("role", "group");
    slide.setAttribute("aria-roledescription", "写真");
    slide.setAttribute("aria-label", total + "枚中" + (i + 1) + "枚目");
  });
  progress.innerHTML = slides.map(function () { return "<span><i></i></span>"; }).join("");
  var bars = Array.prototype.slice.call(progress.children);
  document.getElementById("galleryTotal").textContent = String(total);
  progress.hidden = false;
  controls.hidden = false;

  function width() { return track.clientWidth || 1; }
  function held() { for (var key in holds) if (holds[key]) return true; return false; }
  function running() { return playing && !held(); }
  var canAnimate = typeof bars[0].firstChild.animate === "function";

  // ---- 次の写真へ進むまでの時間（線の動き） ----
  function stopTimer() {
    if (anim) { anim.onfinish = null; anim.cancel(); anim = null; }
    clearTimeout(fallback.timer);
    fallback.timer = 0;
  }
  function startTimer() {
    stopTimer();
    if (canAnimate) {
      var bar = bars[index];
      bar.classList.remove("is-done");   // 同じ写真の線を、はじめからのばし直すとき
      var a = bar.firstChild.animate([{ transform: "scaleX(0)" }, { transform: "scaleX(1)" }], { duration: INTERVAL, easing: "linear", fill: "forwards" });
      anim = a;
      // 線がいっぱいになったら：いっぱいの見た目は CSS（is-done）に引き継いで、終わった動きは消す。
      // （消さないと、動きの最後の「いっぱい」の状態が残り続け、最初の写真に戻ったあとも、線がいっぱいのまま残る）
      a.onfinish = function () {
        if (anim === a) anim = null;
        bar.classList.add("is-done");
        a.cancel();
        next();
      };
      if (!running()) a.pause();
    } else {
      fallback.left = INTERVAL;
      if (running()) resumeFallback();
    }
  }
  function resumeFallback() {
    if (fallback.timer) return;
    fallback.start = Date.now();
    fallback.timer = setTimeout(function () { fallback.timer = 0; next(); }, fallback.left);
  }
  function pauseFallback() {
    if (!fallback.timer) return;
    clearTimeout(fallback.timer);
    fallback.timer = 0;
    fallback.left = Math.max(0, fallback.left - (Date.now() - fallback.start));
  }
  // 止める理由・ボタンの状態が変わったら、線の動きを止める／動かす
  function update() {
    var on = running();
    root.classList.toggle("is-stopped", !playing);
    root.classList.toggle("is-held", playing && !on);
    countEl.setAttribute("aria-live", on ? "off" : "polite");   // 自動で進んでいる間は、写真が変わるたびに読み上げない
    if (anim) { if (on && anim.playState === "paused") anim.play(); else if (!on && anim.playState === "running") anim.pause(); }
    else if (!canAnimate) { if (on) resumeFallback(); else pauseFallback(); }
  }
  function hold(reason, on) {
    if (!!holds[reason] === on) return;
    holds[reason] = on;
    update();
  }

  // ---- 見ている写真が変わったとき ----
  function setIndex(i) {
    index = i;
    nowEl.textContent = String(i + 1);
    bars.forEach(function (bar, k) { bar.classList.toggle("is-done", k < i); });
    // 次と、その次の写真を、先に読み込んでおく（切り替わったときに、写真が遅れて出ないように）
    [i + 1, i + 2, i - 1].forEach(function (k) {
      if (k < 0 || k >= total) k = (k + total) % total;
      var img = slides[k].querySelector("img");
      if (img && img.getAttribute("loading") === "lazy") img.setAttribute("loading", "eager");
    });
    startTimer();
  }
  function currentFromScroll() { return Math.max(0, Math.min(total - 1, Math.round(track.scrollLeft / width()))); }

  // ---- 切り替え ----
  function scrollToIndex(i) {
    track.scrollTo({ left: i * width(), behavior: reduce ? "auto" : "smooth" });
  }
  // 最後から最初へ（または最初から最後へ）は、いくつもの写真の上を流れないよう、いったん消して、ふわっと出す
  function fadeTo(i) {
    if (reduce) { track.scrollTo({ left: i * width(), behavior: "auto" }); setIndex(i); return; }
    if (fading) return;
    fading = true;
    stopTimer();
    track.classList.add("is-fading");
    setTimeout(function () {
      track.scrollTo({ left: i * width(), behavior: "auto" });
      fading = false;
      setIndex(i);
      track.classList.remove("is-fading");
    }, 280);
  }
  function next() { if (index >= total - 1) fadeTo(0); else scrollToIndex(index + 1); }
  function prev() { if (index <= 0) fadeTo(total - 1); else scrollToIndex(index - 1); }

  // スクロール（スワイプ・ボタン・自動）で、見ている写真が変わったら、番号と線を切り替える。止まったときにも、もういちど確かめる
  var queued = false, settleTimer = 0;
  track.addEventListener("scroll", function () {
    if (!queued) {
      queued = true;
      requestAnimationFrame(function () {
        queued = false;
        if (fading || drag) return;
        var i = currentFromScroll();
        if (i !== index) setIndex(i);
      });
    }
    clearTimeout(settleTimer);
    settleTimer = setTimeout(settle, 160);
  }, { passive: true });
  function settle() {
    if (fading || drag) return;
    track.classList.remove("is-dragging");
    var i = currentFromScroll();
    if (i !== index) setIndex(i);
    else if (!anim && !fallback.timer && canAnimate) startTimer();   // 切り替えが途中で止まった（指で止めたなど）ときも、線の動きを続ける
  }

  // ---- ボタン・キーボード ----
  document.getElementById("galleryPrev").addEventListener("click", prev);
  document.getElementById("galleryNext").addEventListener("click", next);
  function renderPlay() {
    playLabel.textContent = playing ? "一時停止" : "再生";
    playButton.setAttribute("aria-label", playing ? "スライドショーを一時停止" : "スライドショーを再生");
  }
  playButton.addEventListener("click", function () {
    playing = !playing;
    renderPlay();
    update();
  });
  track.addEventListener("keydown", function (e) {
    var key = e.key;
    if (key === "ArrowRight" || key === "Right") { e.preventDefault(); next(); }
    else if (key === "ArrowLeft" || key === "Left") { e.preventDefault(); prev(); }
    else if (key === "Home") { e.preventDefault(); scrollToIndex(0); }
    else if (key === "End") { e.preventDefault(); scrollToIndex(total - 1); }
  });

  // ---- 一時的に止めるとき ----
  // 指で触れている間（スワイプの途中で、勝手に進まないように）
  track.addEventListener("touchstart", function () { hold("touch", true); }, { passive: true });
  track.addEventListener("touchend", function () { hold("touch", false); }, { passive: true });
  track.addEventListener("touchcancel", function () { hold("touch", false); }, { passive: true });
  // マウスを写真に乗せている間
  track.addEventListener("pointerenter", function (e) { if (e.pointerType === "mouse") hold("hover", true); });
  track.addEventListener("pointerleave", function (e) { if (e.pointerType === "mouse") hold("hover", false); });
  // キーボードで操作している間（「一時停止／再生」のボタンにいるときは除く。押した結果が、すぐに分かるように）
  function keyboardInside() {
    var el = document.activeElement;
    if (!el || !root.contains(el) || el === playButton) return false;
    try { return el.matches(":focus-visible"); } catch (err) { return true; }
  }
  root.addEventListener("focusin", function () { hold("focus", keyboardInside()); });
  root.addEventListener("focusout", function (e) { if (!e.relatedTarget || !root.contains(e.relatedTarget)) hold("focus", false); });
  // ページが見えていない間（ほかのタブ・アプリに切り替えたとき）
  document.addEventListener("visibilitychange", function () { hold("hidden", document.hidden); });
  // 写真が画面の外にある間（下の文章を読んでいるときなど）
  if ("IntersectionObserver" in window) {
    new IntersectionObserver(function (entries) {
      hold("offscreen", entries[entries.length - 1].intersectionRatio < 0.4);
    }, { threshold: [0, 0.2, 0.4, 0.6, 0.8, 1] }).observe(track);
  }

  // ---- マウスで横にドラッグ（パソコン。スマートフォンの指のスワイプは、ブラウザの標準のスクロール） ----
  track.addEventListener("pointerdown", function (e) {
    if (e.pointerType !== "mouse" || e.button !== 0) return;
    drag = { id: e.pointerId, x: e.clientX, left: track.scrollLeft, moved: false };
  });
  track.addEventListener("pointermove", function (e) {
    if (!drag || e.pointerId !== drag.id) return;
    var dx = e.clientX - drag.x;
    if (!drag.moved) {
      if (Math.abs(dx) < 5) return;
      drag.moved = true;
      track.classList.add("is-dragging");   // ドラッグの間は、1枚ずつ止まる動き（scroll-snap）を外す
      try { track.setPointerCapture(e.pointerId); } catch (err) { /* なくても動く */ }
      hold("touch", true);
    }
    track.scrollLeft = drag.left - dx;
  });
  function endDrag(e) {
    if (!drag || e.pointerId !== drag.id) return;
    var d = drag;
    drag = null;
    if (!d.moved) return;
    var dx = e.clientX - d.x;
    var from = Math.round(d.left / width());
    var to = Math.abs(dx) > Math.min(80, width() * 0.15) ? from + (dx < 0 ? 1 : -1) : from;   // 少しでも引っぱれば、となりの写真へ
    to = Math.max(0, Math.min(total - 1, to));
    hold("touch", false);
    scrollToIndex(to);   // 止まったら（settle）、1枚ずつ止まる動きを戻す
    if (to === currentFromScroll()) settle();
  }
  track.addEventListener("pointerup", endDrag);
  track.addEventListener("pointercancel", endDrag);

  // 画面の幅が変わったら（スマートフォンの縦横の切り替えなど）、見ている写真の位置に、そろえ直す
  var lastWidth = width();
  function onResize() {
    var w = width();
    if (w === lastWidth) return;
    lastWidth = w;
    track.scrollTo({ left: Math.max(index, 0) * w, behavior: "auto" });
  }
  if ("ResizeObserver" in window) new ResizeObserver(onResize).observe(track);
  else window.addEventListener("resize", onResize);

  renderPlay();
  setIndex(currentFromScroll());
  update();
})();
