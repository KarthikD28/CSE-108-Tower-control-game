// Geometry helpers. World units are meters, x = east, y = north.
// Headings are degrees clockwise from north.

export const D2R = Math.PI / 180;
export const R2D = 180 / Math.PI;

export const dirOf = (hdg) => [Math.sin(hdg * D2R), Math.cos(hdg * D2R)];
export const headingOf = (dx, dy) => ((Math.atan2(dx, dy) * R2D) + 360) % 360;
export const angleDiff = (a, b) => ((b - a + 540) % 360) - 180; // signed, -180..180
export const dist = (ax, ay, bx, by) => Math.hypot(bx - ax, by - ay);

/** Turn `cur` toward `target` by at most `maxStep` degrees. */
export function turnToward(cur, target, maxStep) {
  const d = angleDiff(cur, target);
  if (Math.abs(d) <= maxStep) return (target + 360) % 360;
  return (cur + Math.sign(d) * maxStep + 360) % 360;
}

/** Rounds sharp corners of a polyline so aircraft turn smoothly. */
export function roundCorners(points, maxR = 28) {
  if (points.length < 3) return points.slice();
  const out = [points[0]];
  for (let i = 1; i < points.length - 1; i++) {
    const p = points[i - 1], v = points[i], n = points[i + 1];
    const l1 = dist(p.x, p.y, v.x, v.y), l2 = dist(v.x, v.y, n.x, n.y);
    if (l1 < 0.5 || l2 < 0.5) continue;
    const d1x = (v.x - p.x) / l1, d1y = (v.y - p.y) / l1;
    const d2x = (n.x - v.x) / l2, d2y = (n.y - v.y) / l2;
    const turn = Math.acos(Math.max(-1, Math.min(1, d1x * d2x + d1y * d2y))) * R2D;
    if (turn < 8) { out.push(v); continue; }
    const r = Math.min(maxR, l1 * 0.45, l2 * 0.45);
    const ax = v.x - d1x * r, ay = v.y - d1y * r;
    const bx = v.x + d2x * r, by = v.y + d2y * r;
    const steps = turn > 60 ? 7 : 4;
    for (let k = 0; k <= steps; k++) {
      const t = k / steps, u = 1 - t;
      out.push({ x: u * u * ax + 2 * u * t * v.x + t * t * bx, y: u * u * ay + 2 * u * t * v.y + t * t * by });
    }
  }
  out.push(points[points.length - 1]);
  // drop duplicates
  return out.filter((q, i) => i === 0 || dist(q.x, q.y, out[i - 1].x, out[i - 1].y) > 0.05);
}

/** A polyline the aircraft follows by distance `s`. */
export class Polyline {
  constructor(points) {
    this.pts = points;
    this.cum = [0];
    for (let i = 1; i < points.length; i++) {
      this.cum.push(this.cum[i - 1] + dist(points[i - 1].x, points[i - 1].y, points[i].x, points[i].y));
    }
    this.length = this.cum[this.cum.length - 1];
  }

  _seg(s) {
    let lo = 0, hi = this.cum.length - 1;
    while (lo < hi - 1) {
      const mid = (lo + hi) >> 1;
      if (this.cum[mid] <= s) lo = mid; else hi = mid;
    }
    return lo;
  }

  at(s) {
    s = Math.max(0, Math.min(this.length, s));
    if (this.pts.length === 1) return { x: this.pts[0].x, y: this.pts[0].y, hdg: 0 };
    const i = Math.min(this._seg(s), this.pts.length - 2);
    const a = this.pts[i], b = this.pts[i + 1];
    const segLen = this.cum[i + 1] - this.cum[i] || 1;
    const t = (s - this.cum[i]) / segLen;
    return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t, hdg: headingOf(b.x - a.x, b.y - a.y) };
  }

  /** Largest heading change between s and s + ahead. */
  maxTurnAhead(s, ahead) {
    const h0 = this.at(s).hdg;
    let maxT = 0;
    for (let d = 8; d <= ahead; d += 8) {
      if (s + d > this.length) break;
      maxT = Math.max(maxT, Math.abs(angleDiff(h0, this.at(s + d).hdg)));
    }
    return maxT;
  }
}
