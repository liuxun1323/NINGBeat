/* 背景粒子星云（Mineradio 式流动光尘） */
(function () {
  function BGFX(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.dpr = Math.min(2, window.devicePixelRatio || 1);
    this.w = 0; this.h = 0;
    this.parts = [];
    this.t = 0;
    this.beat = 0;
    this.energy = 0.35;
    this.dim = 1;
    this.running = false;
    this.mouse = { x: 0.5, y: 0.5, tx: 0.5, ty: 0.5 };
    this._resize = this.resize.bind(this);
    this._loop = this.loop.bind(this);
    window.addEventListener('resize', this._resize);
    window.addEventListener('mousemove', (e) => {
      this.mouse.tx = e.clientX / window.innerWidth;
      this.mouse.ty = e.clientY / window.innerHeight;
    });
    this.resize();
    this.build();
    this.start();
  }

  BGFX.prototype.resize = function () {
    const w = window.innerWidth, h = window.innerHeight;
    this.w = w; this.h = h;
    this.canvas.width = w * this.dpr;
    this.canvas.height = h * this.dpr;
    this.ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
  };

  BGFX.prototype.build = function () {
    const N = Math.round(1250 * (this.density || 1));
    this.parts = [];
    for (let i = 0; i < N; i++) {
      const arm = i % 3;
      const r = Math.pow(Math.random(), 0.62);
      const a = r * 3.4 + arm * 2.09 + (Math.random() - 0.5) * 0.75;
      this.parts.push({
        r,
        a,
        speed: 0.012 + Math.random() * 0.03,
        size: 0.5 + Math.random() * 1.7,
        alpha: 0.12 + Math.random() * 0.62,
        tw: Math.random() * Math.PI * 2,
        hue: Math.random(),
        drift: (Math.random() - 0.5) * 0.5,
      });
    }
    // 大颗光斑
    this.glow = [];
    for (let i = 0; i < 16; i++) {
      this.glow.push({ r: 0.25 + Math.random() * 0.9, a: Math.random() * 6.28, s: 0.004 + Math.random() * 0.01, sz: 30 + Math.random() * 70, al: 0.05 + Math.random() * 0.09 });
    }
  };

  BGFX.prototype.setBeat = function (v) { this.beat = Math.max(this.beat, v); };
  BGFX.prototype.setEnergy = function (v) { this.energy = Math.max(0, Math.min(1, v)); };
  BGFX.prototype.setDim = function (v) { this.dim = v; };
  // 主题色（hex）→ 粒子与光斑主色；副色自动由主色在色环上偏移 40°
  BGFX.prototype.setAccent = function (hex) {
    const h = (hex || '#00F5D4').replace('#', '');
    const n = parseInt(h.length === 3 ? h.split('').map((x) => x + x).join('') : h, 16);
    if (!n) return;
    const r = (n >> 16) & 255, g = (n >> 8) & 255, b = n & 255;
    this.acc = `${r},${g},${b}`;
    // 副色：HSL 偏移
    const max = Math.max(r, g, b) / 255, min = Math.min(r, g, b) / 255;
    let hue = 0, sat = 0, l = (max + min) / 2;
    if (max !== min) {
      const d = max - min;
      sat = l > 0.5 ? d / (2 - max - min) : d / (max + min);
      if (max === r / 255) hue = ((g - b) / 255) / d + (g < b ? 6 : 0);
      else if (max === g / 255) hue = ((b - r) / 255) / d + 2;
      else hue = ((r - g) / 255) / d + 4;
      hue *= 60;
    }
    const h2 = (hue + 150) % 360;
    const s2 = Math.min(1, sat + 0.15), l2 = Math.max(0.45, Math.min(0.7, l + 0.1));
    const f = (n2, s, l3) => { const k = (n2 + h2 / 30) % 12; const a2 = s * Math.min(l3, 1 - l3); return Math.round(255 * (l3 - a2 * Math.max(-1, Math.min(k - 3, 9 - k, 1)))); };
    this.acc2 = `${f(0, s2, l2)},${f(8, s2, l2)},${f(4, s2, l2)}`;
  };
  // 粒子密度(0.3~2.5) / 速度(0.3~2.5)
  BGFX.prototype.setDensity = function (density, speed) {
    this.density = Math.max(0.3, Math.min(2.5, density || 1));
    this.speed = Math.max(0.3, Math.min(2.5, speed || 1));
    this.build();
  };
  BGFX.prototype.start = function () { if (this.running) return; this.running = true; requestAnimationFrame(this._loop); };
  BGFX.prototype.stop = function () { this.running = false; };

  BGFX.prototype.loop = function (ts) {
    if (!this.running) return;
    const dt = Math.min(0.05, (ts - (this.last || ts)) / 1000);
    this.last = ts;
    this.t += dt;
    this.beat *= Math.pow(0.02, dt);
    this.mouse.x += (this.mouse.tx - this.mouse.x) * 0.05;
    this.mouse.y += (this.mouse.ty - this.mouse.y) * 0.05;
    this.draw();
    requestAnimationFrame(this._loop);
  };

  BGFX.prototype.draw = function () {
    const c = this.ctx, W = this.w, H = this.h;
    c.clearRect(0, 0, W, H);
    const cx = W * (0.5 + (this.mouse.x - 0.5) * 0.04);
    const cy = H * (0.52 + (this.mouse.y - 0.5) * 0.04);
    const scale = Math.max(W, H) * 0.62 * (1 + this.beat * 0.035 + this.energy * 0.04);

    c.globalCompositeOperation = 'lighter';

    // 光斑
    for (const g of this.glow) {
      g.a += g.s;
      const x = cx + Math.cos(g.a) * g.r * scale * 1.1;
      const y = cy + Math.sin(g.a * 1.3) * g.r * scale * 0.62;
      const grd = c.createRadialGradient(x, y, 0, x, y, g.sz);
      grd.addColorStop(0, `rgba(${this.acc || '0,245,212'},${g.al * this.dim})`);
      grd.addColorStop(0.45, `rgba(${this.acc2 || '60,123,255'},${g.al * 0.5 * this.dim})`);
      grd.addColorStop(1, 'rgba(0,0,0,0)');
      c.fillStyle = grd;
      c.beginPath(); c.arc(x, y, g.sz, 0, 6.2832); c.fill();
    }

    // 粒子
    for (let i = 0; i < this.parts.length; i++) {
      const p = this.parts[i];
      p.a += p.speed * (0.5 + this.energy) * 0.016 * (this.speed || 1);
      const rr = p.r * scale * (1 + this.beat * 0.02);
      const ang = p.a + p.drift * 0.2;
      const x = cx + Math.cos(ang) * rr * 1.5;
      const y = cy + Math.sin(ang * 0.92 + p.r * 1.4) * rr * 0.48;
      if (x < -40 || x > W + 40 || y < -40 || y > H + 40) continue;
      const tw = 0.55 + 0.45 * Math.sin(this.t * 1.6 + p.tw);
      const a = p.alpha * tw * this.dim;
      const sz = p.size * (1 + this.beat * 0.5);
      if (p.hue > 0.72) c.fillStyle = `rgba(255,255,255,${a})`;
      else if (p.hue > 0.42) c.fillStyle = `rgba(${this.acc2 || '110,240,255'},${a * 0.95})`;
      else c.fillStyle = `rgba(${this.acc || '0,245,212'},${a * 0.8})`;
      c.beginPath();
      c.arc(x, y, sz, 0, 6.2832);
      c.fill();
    }
    c.globalCompositeOperation = 'source-over';
  };

  window.BGFX = BGFX;
})();
