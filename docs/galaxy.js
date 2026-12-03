// Calm animated starfield (canvas). Nebula colours are CSS layers. Respects reduced motion.
(function () {
  var c = document.getElementById("stars"); if (!c) return;
  var ctx = c.getContext("2d");
  var reduce = window.matchMedia && matchMedia("(prefers-reduced-motion: reduce)").matches;
  var stars = [], w = 0, h = 0, dpr = 1, raf = 0, shoot = null, nextShoot = 0;
  function rnd(a, b) { return a + Math.random() * (b - a); }
  function resize() {
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    w = window.innerWidth; h = window.innerHeight;
    c.width = Math.round(w * dpr); c.height = Math.round(h * dpr);
    c.style.width = w + "px"; c.style.height = h + "px";
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    var n = Math.round(Math.min(380, (w * h) / 4500));
    stars = [];
    for (var i = 0; i < n; i++) {
      var big = Math.random() < 0.06;
      stars.push({ x: Math.random() * w, y: Math.random() * h, r: big ? rnd(1.2, 1.9) : rnd(0.3, 1.1),
        base: rnd(0.35, 0.95), tw: rnd(0.4, 1.4), ph: rnd(0, 6.28), vx: rnd(0.4, 1.6) * 0.012,
        hue: Math.random() < 0.18 ? 200 : Math.random() < 0.12 ? 290 : 45 });
    }
    draw(0);
  }
  function draw(t) {
    ctx.clearRect(0, 0, w, h);
    for (var i = 0; i < stars.length; i++) {
      var s = stars[i];
      var a = reduce ? s.base * 0.8 : s.base * (0.65 + 0.35 * Math.sin(t / 1000 * s.tw + s.ph));
      if (!reduce) { s.x += s.vx; if (s.x > w + 2) s.x = -2; }
      ctx.beginPath(); ctx.arc(s.x, s.y, s.r, 0, 6.2832);
      ctx.fillStyle = "hsla(" + s.hue + ",80%,92%," + a.toFixed(3) + ")";
      ctx.fill();
      if (s.r > 1.2) { ctx.beginPath(); ctx.arc(s.x, s.y, s.r * 3, 0, 6.2832); ctx.fillStyle = "hsla(" + s.hue + ",90%,85%," + (a * 0.08).toFixed(3) + ")"; ctx.fill(); }
    }
    if (!reduce) {
      if (!shoot && t > nextShoot) { shoot = { x: rnd(w * 0.2, w), y: rnd(0, h * 0.4), l: 0, vx: -5.5, vy: 2.4 }; }
      if (shoot) {
        shoot.x += shoot.vx; shoot.y += shoot.vy; shoot.l++;
        var g = ctx.createLinearGradient(shoot.x, shoot.y, shoot.x - shoot.vx * 14, shoot.y - shoot.vy * 14);
        g.addColorStop(0, "rgba(255,255,255,0.7)"); g.addColorStop(1, "rgba(255,255,255,0)");
        ctx.strokeStyle = g; ctx.lineWidth = 1.2; ctx.beginPath(); ctx.moveTo(shoot.x, shoot.y); ctx.lineTo(shoot.x - shoot.vx * 14, shoot.y - shoot.vy * 14); ctx.stroke();
        if (shoot.l > 70) { shoot = null; nextShoot = t + rnd(9000, 22000); }
      }
    }
  }
  function loop(t) { draw(t); raf = requestAnimationFrame(loop); }
  function start() { if (reduce || raf) return; raf = requestAnimationFrame(loop); }
  function stop() { if (raf) cancelAnimationFrame(raf); raf = 0; }
  window.addEventListener("resize", function () { clearTimeout(resize._t); resize._t = setTimeout(resize, 150); });
  document.addEventListener("visibilitychange", function () { document.hidden ? stop() : start(); });
  nextShoot = 6000; resize(); start();
})();
