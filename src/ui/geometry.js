// Maps marked areas from one image onto another of a different size.
(function (root) {
  function bounds(shapes) {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    const add = (a, b, c, d) => { x0 = Math.min(x0, a); y0 = Math.min(y0, b); x1 = Math.max(x1, c); y1 = Math.max(y1, d); };
    for (const s of shapes) {
      if (s.t === 'rect') add(s.x, s.y, s.x + s.w, s.y + s.h);
      else if (s.t === 'brush') for (const [x, y] of s.pts) add(x - s.r, y - s.r, x + s.r, y + s.r);
    }
    return { x0, y0, x1, y1 };
  }
  function mapShapes(shapes, a, b, mode) {
    if (!shapes.length) return [];
    let fx, fy, k = 1, kx = 1, ky = 1;
    if (mode === 'corner') {
      // Keep pixel size and the distance to the nearest edge (or to the centre).
      const m = bounds(shapes);
      const off = (lo, hi, from, to) => { const c = (lo + hi) / 2 / from; return c < 1 / 3 ? 0 : c > 2 / 3 ? to - from : (to - from) / 2; };
      const dx = off(m.x0, m.x1, a.w, b.w), dy = off(m.y0, m.y1, a.h, b.h);
      fx = x => x + dx; fy = y => y + dy;
    } else {
      kx = b.w / a.w; ky = b.h / a.h; k = Math.max(kx, ky);
      fx = x => x * kx; fy = y => y * ky;
    }
    return shapes.map(s => s.t === 'rect'
      ? { t: 'rect', x: fx(s.x), y: fy(s.y), w: s.w * kx, h: s.h * ky }
      : { t: s.t, r: s.r * k, pts: s.pts.map(([x, y]) => [fx(x), fy(y)]) });
  }
  root.mapShapes = mapShapes;
  if (typeof module !== 'undefined') module.exports = { mapShapes, bounds };
})(globalThis);
