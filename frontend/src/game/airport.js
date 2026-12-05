// Airport map: runways, taxiway network, gates, and taxi route finding.

import { dist, headingOf, angleDiff, Polyline, roundCorners } from "./geom.js";

class MinHeap {
  constructor() { this.a = []; }
  push(item) {
    const a = this.a; a.push(item);
    let i = a.length - 1;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (a[p][0] <= a[i][0]) break;
      [a[p], a[i]] = [a[i], a[p]]; i = p;
    }
  }
  pop() {
    const a = this.a, top = a[0], last = a.pop();
    if (a.length) {
      a[0] = last;
      let i = 0;
      for (;;) {
        const l = 2 * i + 1, r = l + 1;
        let m = i;
        if (l < a.length && a[l][0] < a[m][0]) m = l;
        if (r < a.length && a[r][0] < a[m][0]) m = r;
        if (m === i) break;
        [a[m], a[i]] = [a[i], a[m]]; i = m;
      }
    }
    return top;
  }
  get size() { return this.a.length; }
}

export class Airport {
  constructor(data) {
    this.data = data;
    this.icao = data.icao;
    this.iata = data.iata;
    this.name = data.name;
    this.bounds = data.bounds;
    this.tower = data.tower;

    this.nodes = new Map();
    for (const [id, x, y, kind] of data.nodes) this.nodes.set(id, { id, x, y, kind });

    this.runways = data.runways.map((r) => {
      const [e0, e1] = r.ends;
      const dx = e1.x - e0.x, dy = e1.y - e0.y;
      const len = Math.hypot(dx, dy);
      const rw = { ...r, ax: e0.x, ay: e0.y, bx: e1.x, by: e1.y, ux: dx / len, uy: dy / len, length: len };
      rw.ends = r.ends.map((e, i) => ({
        ...e,
        index: i,
        runway: rw,
        dir: i === 0 ? [rw.ux, rw.uy] : [-rw.ux, -rw.uy],
        rwyHeading: i === 0 ? headingOf(rw.ux, rw.uy) : headingOf(-rw.ux, -rw.uy),
      }));
      return rw;
    });
    this.ends = new Map();
    for (const rw of this.runways) for (const e of rw.ends) this.ends.set(e.ident, e);
    this.departureEnds = data.departureEnds.filter((i) => this.ends.has(i) && this.ends.get(i).entry);
    this.arrivalEnds = data.arrivalEnds.filter((i) => this.ends.has(i) && this.ends.get(i).exits.length);

    this.adj = new Map();
    this.edgeByKey = new Map();
    this.edges = [];
    for (const [a, b, name, push] of data.edges) {
      const A = this.nodes.get(a), B = this.nodes.get(b);
      if (!A || !B) continue;
      const e = { a, b, name, push: !!push, len: dist(A.x, A.y, B.x, B.y) };
      e.alongRunway = this.runways.some((rw) => this.onSurface(rw, A.x, A.y, 18) && this.onSurface(rw, B.x, B.y, 18));
      e.crossesRunway = this.runways.some((rw) => this.inZone(rw, A.x, A.y) !== this.inZone(rw, B.x, B.y) || (this.inZone(rw, A.x, A.y) && this.inZone(rw, B.x, B.y)));
      this.edges.push(e);
      this.edgeByKey.set(a < b ? `${a}-${b}` : `${b}-${a}`, e);
      if (!this.adj.has(a)) this.adj.set(a, []);
      if (!this.adj.has(b)) this.adj.set(b, []);
      this.adj.get(a).push({ to: b, e });
      this.adj.get(b).push({ to: a, e });
    }

    this.gates = data.gates.map((g) => ({ ...g, occupiedBy: null }));
    this.gateById = new Map(this.gates.map((g) => [g.id, g]));
    this.labels = this._taxiwayLabels();
  }

  // ---- runway geometry
  local(rw, x, y) {
    const rx = x - rw.ax, ry = y - rw.ay;
    return { along: rx * rw.ux + ry * rw.uy, lat: -rx * rw.uy + ry * rw.ux };
  }
  /** Inside the runway's protected area (between the hold-short lines). */
  inZone(rw, x, y) {
    const { along, lat } = this.local(rw, x, y);
    return along >= -80 && along <= rw.length + 80 && Math.abs(lat) < rw.hold;
  }
  /** Physically on (or right next to) the runway pavement. */
  onSurface(rw, x, y, extra = 22) {
    const { along, lat } = this.local(rw, x, y);
    return along >= -40 && along <= rw.length + 40 && Math.abs(lat) < rw.width / 2 + extra;
  }
  endLocal(end, x, y) {
    const [ux, uy] = end.dir;
    const rx = x - end.x, ry = y - end.y;
    return { along: rx * ux + ry * uy, lat: -rx * uy + ry * ux };
  }

  // ---- routing
  edge(a, b) { return this.edgeByKey.get(a < b ? `${a}-${b}` : `${b}-${a}`); }

  /**
   * Shortest taxi route between two nodes (Dijkstra).
   * Avoids taxiing along runways and through gate areas when possible.
   */
  route(from, to, { initialHeading = null, pushOk = new Set() } = {}) {
    if (from === to) return [from];
    const distTo = new Map([[from, 0]]);
    const prev = new Map();
    const heap = new MinHeap();
    heap.push([0, from]);
    while (heap.size) {
      const [d, n] = heap.pop();
      if (n === to) break;
      if (d > (distTo.get(n) ?? Infinity)) continue;
      const N = this.nodes.get(n);
      for (const { to: m, e } of this.adj.get(n) || []) {
        const M = this.nodes.get(m);
        if (M.kind === 2 && m !== to) continue; // never route through other gates
        let cost = e.len;
        if (e.alongRunway) cost *= 8;
        if (e.push && !pushOk.has(n) && !pushOk.has(m)) cost *= 2.5;
        if (n === from && initialHeading !== null) {
          const h = headingOf(M.x - N.x, M.y - N.y);
          if (Math.abs(angleDiff(initialHeading, h)) > 100) cost += 400; // avoid U-turns
        }
        const nd = d + cost;
        if (nd < (distTo.get(m) ?? Infinity)) {
          distTo.set(m, nd);
          prev.set(m, n);
          heap.push([nd, m]);
        }
      }
    }
    if (!prev.has(to)) return null;
    const path = [to];
    while (path[0] !== from) path.unshift(prev.get(path[0]));
    return path;
  }

  /** Pushback route: gate -> its pushback point, preferring pushback lanes. */
  pushbackRoute(gate) {
    if (gate.push != null && this.nodes.has(gate.push)) {
      const r = this.route(gate.id, gate.push, { pushOk: new Set([gate.id]) });
      if (r && r.length > 1) {
        let len = 0;
        for (let i = 1; i < r.length; i++) len += this.edge(r[i - 1], r[i]).len;
        if (len < 250) return r;
      }
    }
    // Fallback: one edge back from the gate
    const nb = (this.adj.get(gate.id) || [])[0];
    return nb ? [gate.id, nb.to] : [gate.id];
  }

  pts(ids) { return ids.map((id) => { const n = this.nodes.get(id); return { x: n.x, y: n.y }; }); }

  polyline(points, round = true) { return new Polyline(round ? roundCorners(points) : points); }

  /** Taxiway names along a route, e.g. ["B", "C7", "E"]. */
  taxiwayNames(ids) {
    const names = [];
    for (let i = 1; i < ids.length; i++) {
      const e = this.edge(ids[i - 1], ids[i]);
      const n = e?.name;
      if (!n || /-$/.test(n) || n.length > 4) continue;
      if (names[names.length - 1] !== n) names.push(n);
    }
    // collapse repeats like B, B1, B
    const out = [];
    for (const n of names) if (!out.includes(n)) out.push(n);
    return out.slice(0, 5);
  }

  nearestNode(x, y, filter = () => true) {
    let best = null, bd = Infinity;
    for (const n of this.nodes.values()) {
      if (!filter(n)) continue;
      const d = dist(x, y, n.x, n.y);
      if (d < bd) { bd = d; best = n; }
    }
    return best;
  }

  _taxiwayLabels() {
    const byName = new Map();
    for (const e of this.edges) {
      if (!e.name || e.push || e.name.length > 4 || /-$/.test(e.name)) continue;
      if (!byName.has(e.name)) byName.set(e.name, []);
      byName.get(e.name).push(e);
    }
    const labels = [];
    for (const [name, es] of byName) {
      const placed = [];
      es.sort((a, b) => b.len - a.len);
      for (const e of es) {
        if (e.len < 40 || e.alongRunway) continue;
        const A = this.nodes.get(e.a), B = this.nodes.get(e.b);
        const x = (A.x + B.x) / 2, y = (A.y + B.y) / 2;
        if (placed.some((p) => dist(p.x, p.y, x, y) < 450)) continue;
        if (this.runways.some((rw) => this.inZone(rw, x, y))) continue;
        placed.push({ x, y });
        labels.push({ name, x, y });
        if (placed.length >= 4) break;
      }
    }
    return labels;
  }
}
