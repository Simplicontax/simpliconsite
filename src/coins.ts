// Viewport coordinates keep the bounce surface independent of the calculator's clipping.
export function popCoins(amount: HTMLElement) {
  const motion = matchMedia('(prefers-reduced-motion: reduce)');
  if (motion.matches) return;
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  canvas.className = 'refund-coins';
  canvas.setAttribute('aria-hidden', 'true');
  document.body.append(canvas);
  const range = document.createRange();
  range.selectNodeContents(amount);
  const box = range.getBoundingClientRect();
  const coins = Array.from({length: 18}, (_, i) => ({
    x: box.left + box.width * (.2 + .6 * Math.random()),
    y: Math.max(65, Math.min(innerHeight - 45, box.top + box.height * .5)),
    vx: (i / 17 - .5) * Math.min(880, innerWidth * 1.6),
    vy: -310 - Math.random() * 370,
    radius: 11 + Math.random() * 8, spin: 7 + Math.random() * 9,
    delay: Math.random() * .15, angle: i, bounce: .37 + Math.random() * .14
  }));
  let frame = 0;
  const stop = () => {
    cancelAnimationFrame(frame);
    canvas.remove();
    motion.removeEventListener('change', stop);
  };
  motion.addEventListener('change', stop);
  const start = performance.now();
  let last = 0;
  function paint(time: number) {
    if (!ctx) return;
    const t = Math.max(0, (time - start) / 1000);
    if (t >= 3) return stop();
    const scale = Math.min(devicePixelRatio, 2);
    if (canvas.width !== Math.round(innerWidth * scale) || canvas.height !== Math.round(innerHeight * scale)) {
      canvas.width = Math.round(innerWidth * scale);
      canvas.height = Math.round(innerHeight * scale);
    }
    ctx.setTransform(scale,0,0,scale,0,0);
    ctx.clearRect(0,0,innerWidth,innerHeight);
    ctx.globalAlpha = Math.min(1, (3 - t) / .45);
    for (const c of coins) {
      if (t < c.delay) continue;
      const r = c.radius;
      const floor = innerHeight - r - 3;
      for (let remaining = t - Math.max(last,c.delay); remaining > 0; remaining -= 1/120) {
        const dt = Math.min(remaining,1/120);
        c.vy += Math.max(1900, innerHeight * 2.4) * dt;
        c.x += c.vx * dt;
        c.y += c.vy * dt;
        c.angle += c.spin * dt;
        if (c.x < r || c.x > innerWidth-r) {
          c.x = Math.min(innerWidth-r, Math.max(r,c.x));
          c.vx *= -.69;
        }
        if (c.y >= floor) {
          c.y = floor;
          c.vy = c.vy > 60 ? -c.vy * c.bounce : 0;
          c.vx *= .73;
          c.spin *= .63;
        }
      }
      ctx.save();
      ctx.translate(c.x,c.y);
      ctx.rotate(Math.sin(c.angle * .35) * .65);
      ctx.scale(.19 + .81 * Math.abs(Math.cos(c.angle)),1);
      const gold = ctx.createLinearGradient(-r,-r,r,r);
      ['#fff8b5','#f6b41b','#fff19a','#d88b06'].forEach((color,i)=>gold.addColorStop(i/3,color));
      ctx.fillStyle = gold;
      ctx.strokeStyle = '#ad6406';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.arc(0,0,r,0,Math.PI*2);
      ctx.fill();
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(0,0,r*.79,0,Math.PI*2);
      ctx.stroke();
      ctx.fillStyle = '#925007';
      ctx.font = 'bold ' + r*1.28 + 'px Georgia';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('$',0,1);
      ctx.restore();
    }
    last = t;
    frame = requestAnimationFrame(paint);
  }
  frame = requestAnimationFrame(paint);
  return stop;
}
