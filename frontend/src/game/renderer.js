// Draws the airport and aircraft on a <canvas>, ATC-radar style.

import { D2R, dirOf } from "./geom.js";

const COLORS = {
  bg: "#060b16",
  ring: "rgba(56, 89, 140, 0.22)",
  extCenter: "rgba(96, 140, 210, 0.28)",
  apron: "#121c2d",
  taxi: "#1a273b",
  taxiLine: "rgba(214, 170, 60, 0.55)",
  building: "#22324d",
  buildingEdge: "#2f4366",
  runway: "#3b4759",
  runwayEdge: "#56647a",
  runwayMark: "rgba(235, 240, 248, 0.85)",
  dep: "#38bdf8",
  arr: "#fbbf24",
  idle: "#5b6b84",
  text: "#dbe4f0",
  dim: "#7f8ea6",
  danger: "#f87171",
};

// Airplane silhouette, nose pointing +y, wingspan = 2 units
const PLANE = [
  [0, 1.05], [0.09, 0.92], [0.11, 0.3], [1.0, -0.12], [1.0, -0.26], [0.11, -0.08], [0.09, -0.68],
  [0.4, -0.88], [0.4, -0.99], [0, -0.92], [-0.4, -0.99], [-0.4, -0.88], [-0.09, -0.68], [-0.11, -0.08],
  [-1.0, -0.26], [-1.0, -0.12], [-0.11, 0.3], [-0.09, 0.92],
];
const PLANE_PATH = (() => {
  const p = new Path2D();
  PLANE.forEach(([x, y], i) => (i ? p.lineTo(x, y) : p.moveTo(x, y)));
  p.closePath();
  return p;
})();

/** Builds the static airport drawings once (in world coordinates). */
function buildStatic(airport) {
  if (airport._static) return airport._static;
  const taxi = new Path2D();
  const apron = new Path2D();
  for (const e of airport.edges) {
    const A = airport.nodes.get(e.a), B = airport.nodes.get(e.b);
    const p = e.push ? apron : taxi;
    p.moveTo(A.x, A.y);
    p.lineTo(B.x, B.y);
  }
  const buildings = new Path2D();
  for (const g of airport.gates) {
    if (g.type !== "gate") continue;
    const [dx, dy] = dirOf(g.heading);
    const px = -dy, py = dx; // perpendicular
    const depth = 38;
    const front = g.radius * 1.05 + 6;
    const cx = g.x + dx * (front + depth / 2), cy = g.y + dy * (front + depth / 2);
    const hw = g.radius + 4, hd = depth / 2;
    buildings.moveTo(cx + px * hw + dx * hd, cy + py * hw + dy * hd);
    buildings.lineTo(cx - px * hw + dx * hd, cy - py * hw + dy * hd);
    buildings.lineTo(cx - px * hw - dx * hd, cy - py * hw - dy * hd);
    buildings.lineTo(cx + px * hw - dx * hd, cy + py * hw - dy * hd);
    buildings.closePath();
  }
  const runways = airport.runways.map((rw) => {
    const hw = rw.width / 2;
    const nx = -rw.uy * hw, ny = rw.ux * hw;
    const poly = new Path2D();
    poly.moveTo(rw.ax + nx, rw.ay + ny);
    poly.lineTo(rw.bx + nx, rw.by + ny);
    poly.lineTo(rw.bx - nx, rw.by - ny);
    poly.lineTo(rw.ax - nx, rw.ay - ny);
    poly.closePath();
    const center = new Path2D();
    center.moveTo(rw.ax + rw.ux * 120, rw.ay + rw.uy * 120);
    center.lineTo(rw.bx - rw.ux * 120, rw.by - rw.uy * 120);
    // threshold "piano keys"
    const keys = new Path2D();
    for (const end of rw.ends) {
      const [ux, uy] = end.dir;
      const off = 8 + (end.displaced || 0);
      for (let k = -3; k <= 3; k++) {
        if (k === 0) continue;
        const lat = (k / 3.6) * hw;
        const sx = end.x + ux * off - uy * lat, sy = end.y + uy * off + ux * lat;
        keys.moveTo(sx, sy);
        keys.lineTo(sx + ux * 45, sy + uy * 45);
      }
    }
    return { rw, poly, center, keys };
  });
  airport._static = { taxi, apron, buildings, runways };
  return airport._static;
}

export function worldToScreen(cam, x, y) {
  return [cam.w / 2 + (x - cam.cx) * cam.scale, cam.h / 2 - (y - cam.cy) * cam.scale];
}
export function screenToWorld(cam, sx, sy) {
  return [cam.cx + (sx - cam.w / 2) / cam.scale, cam.cy - (sy - cam.h / 2) / cam.scale];
}

export function render(ctx, game, cam, ui) {
  const { airport } = game;
  const S = buildStatic(airport);
  const dpr = cam.dpr;
  const s = cam.scale;
  const t = performance.now() / 1000;

  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.fillStyle = COLORS.bg;
  ctx.fillRect(0, 0, cam.w, cam.h);

  // World transform: meters -> pixels, y up
  const setWorld = () => ctx.setTransform(dpr * s, 0, 0, -dpr * s, dpr * (cam.w / 2 - cam.cx * s), dpr * (cam.h / 2 + cam.cy * s));
  setWorld();
  const px = 1 / s; // one screen pixel in meters

  // Airspace: range rings + extended centerlines
  ctx.lineWidth = px;
  ctx.strokeStyle = COLORS.ring;
  for (let r = 5000; r <= 30000; r += 5000) {
    ctx.beginPath();
    ctx.arc(0, 0, r, 0, Math.PI * 2);
    ctx.stroke();
  }
  ctx.strokeStyle = COLORS.extCenter;
  ctx.setLineDash([6 * px, 6 * px]);
  for (const id of airport.arrivalEnds) {
    const e = airport.ends.get(id);
    const [ux, uy] = e.dir;
    ctx.beginPath();
    ctx.moveTo(e.x, e.y);
    ctx.lineTo(e.x - ux * 16000, e.y - uy * 16000);
    ctx.stroke();
  }
  ctx.setLineDash([]);

  // Pavement
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.strokeStyle = COLORS.apron;
  ctx.lineWidth = Math.max(34, 2 * px);
  ctx.stroke(S.apron);
  ctx.strokeStyle = COLORS.taxi;
  ctx.lineWidth = Math.max(23, 2 * px);
  ctx.stroke(S.taxi);

  // Terminals (drawn in front of each gate)
  ctx.fillStyle = COLORS.building;
  ctx.fill(S.buildings, "nonzero");
  ctx.strokeStyle = COLORS.buildingEdge;
  ctx.lineWidth = px;
  ctx.stroke(S.buildings);

  // Runways
  for (const R of S.runways) {
    const active = ui.runwayHighlight === R.rw.id;
    ctx.fillStyle = active ? "#4a5a72" : COLORS.runway;
    ctx.fill(R.poly);
    ctx.strokeStyle = COLORS.runwayEdge;
    ctx.lineWidth = px;
    ctx.stroke(R.poly);
    if (s > 0.05) {
      ctx.strokeStyle = COLORS.runwayMark;
      ctx.lineWidth = Math.max(1.2, 0.8 * px);
      ctx.setLineDash([30, 22]);
      ctx.stroke(R.center);
      ctx.setLineDash([]);
      ctx.lineWidth = Math.max(2.5, 0.8 * px);
      ctx.stroke(R.keys);
    }
  }

  // Taxiway centerlines
  if (s > 0.12) {
    ctx.strokeStyle = COLORS.taxiLine;
    ctx.lineWidth = Math.max(0.8, 0.7 * px);
    ctx.stroke(S.taxi);
  }

  // Selected aircraft route
  const sel = ui.selectedId != null ? game.aircraft.find((a) => a.id === ui.selectedId) : null;
  if (sel) {
    ctx.strokeStyle = "rgba(255,255,255,0.7)";
    ctx.lineWidth = 2 * px;
    ctx.setLineDash([8 * px, 6 * px]);
    ctx.beginPath();
    if (sel.path && sel.alt < 5 && sel.state !== "takeoff") {
      const L = sel.path.line;
      const p0 = L.at(sel.path.s);
      ctx.moveTo(p0.x, p0.y);
      for (let i = 0; i < L.pts.length; i++) if (L.cum[i] > sel.path.s) ctx.lineTo(L.pts[i].x, L.pts[i].y);
    } else if (sel.runway && ["approach", "final"].includes(sel.state)) {
      ctx.moveTo(sel.x, sel.y);
      if (sel.joinPoint && sel.state === "approach" && !sel.intercepting) ctx.lineTo(sel.joinPoint.x, sel.joinPoint.y);
      ctx.lineTo(sel.runway.x, sel.runway.y);
    } else if (sel.holdFix && ["inbound"].includes(sel.state)) {
      ctx.moveTo(sel.x, sel.y);
      ctx.lineTo(sel.holdFix.x, sel.holdFix.y);
    }
    ctx.stroke();
    ctx.setLineDash([]);
  }

  // Hold-short bars
  for (const ac of game.aircraft) {
    const hs = ac.holdShort;
    if (!hs || !ac.path || ac.speed > 0.5 || ac.path.stopS - ac.path.s > 2) continue;
    const p = ac.path.line.at(hs.s);
    const [dx, dy] = dirOf(p.hdg);
    const w = Math.max(30, 10 * px);
    ctx.strokeStyle = "#ef4444";
    ctx.lineWidth = Math.max(4, 3 * px);
    ctx.beginPath();
    ctx.moveTo(p.x - dy * w, p.y + dx * w);
    ctx.lineTo(p.x + dy * w, p.y - dx * w);
    ctx.stroke();
  }

  // ---- screen-space text and aircraft
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";

  // Runway end labels
  ctx.font = `700 ${s > 0.3 ? 13 : 11}px "JetBrains Mono", ui-monospace, monospace`;
  for (const R of s > 0.045 ? S.runways : []) {
    for (const e of R.rw.ends) {
      const [ux, uy] = e.dir;
      const [sx, sy] = worldToScreen(cam, e.x - ux * (60 + 14 / s), e.y - uy * (60 + 14 / s));
      ctx.fillStyle = "rgba(6,11,22,0.75)";
      const w = ctx.measureText(e.ident).width + 10;
      ctx.fillRect(sx - w / 2, sy - 9, w, 18);
      ctx.fillStyle = "#f1f5f9";
      ctx.fillText(e.ident, sx, sy);
    }
  }

  // Taxiway and gate labels when zoomed in
  if (s > 0.28) {
    ctx.font = `600 10px "JetBrains Mono", ui-monospace, monospace`;
    ctx.fillStyle = "rgba(230, 190, 80, 0.85)";
    for (const l of airport.labels) {
      const [sx, sy] = worldToScreen(cam, l.x, l.y);
      if (sx < -20 || sy < -20 || sx > cam.w + 20 || sy > cam.h + 20) continue;
      ctx.fillText(l.name, sx, sy);
    }
  }
  if (s > 0.7) {
    ctx.font = `500 9px "JetBrains Mono", ui-monospace, monospace`;
    ctx.fillStyle = COLORS.dim;
    for (const g of airport.gates) {
      const [dx, dy] = dirOf(g.heading);
      const [sx, sy] = worldToScreen(cam, g.x + dx * (g.radius + 2), g.y + dy * (g.radius + 2));
      if (sx < -20 || sy < -20 || sx > cam.w + 20 || sy > cam.h + 20) continue;
      ctx.fillText(g.label, sx, sy);
    }
  }

  // Aircraft
  const sorted = [...game.aircraft].sort((a, b) => a.alt - b.alt);
  for (const ac of sorted) {
    const [sx, sy] = worldToScreen(cam, ac.x, ac.y);
    if (sx < -100 || sy < -100 || sx > cam.w + 100 || sy > cam.h + 100) continue;
    const minPx = ac.alt > 5 ? 9 : ac.size === "H" ? 8 : ac.size === "M" ? 7 : 6;
    const size = Math.max(ac.radius * s, minPx);
    const isSel = ac.id === ui.selectedId;
    const color = ac.state === "parked" ? COLORS.idle : ac.kind === "dep" ? COLORS.dep : COLORS.arr;

    // conflict ring
    if (ac.conflict || ac.crashed) {
      const pulse = 0.5 + 0.5 * Math.sin(t * 8);
      ctx.strokeStyle = `rgba(248,113,113,${0.4 + 0.5 * pulse})`;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(sx, sy, size + 6 + pulse * 3, 0, Math.PI * 2);
      ctx.stroke();
    }
    if (isSel) {
      ctx.strokeStyle = "#ffffff";
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.arc(sx, sy, size + 5, 0, Math.PI * 2);
      ctx.stroke();
    }

    // airborne shadow
    if (ac.alt > 5 && s > 0.08) {
      ctx.save();
      ctx.translate(sx + 3, sy + 4);
      ctx.rotate(ac.heading * D2R);
      ctx.scale(size, -size);
      ctx.fillStyle = "rgba(0,0,0,0.35)";
      ctx.fill(PLANE_PATH);
      ctx.restore();
    }

    ctx.save();
    ctx.translate(sx, sy);
    ctx.rotate(ac.heading * D2R);
    ctx.scale(size, -size);
    ctx.fillStyle = ac.crashed ? COLORS.danger : color;
    ctx.fill(PLANE_PATH);
    ctx.lineWidth = 1 / size;
    ctx.strokeStyle = "rgba(0,0,0,0.6)";
    ctx.stroke(PLANE_PATH);
    ctx.restore();

    // Data block
    if (ac.state === "parked" && s < 0.5) continue;
    if (ac.alt < 5 && s < 0.045 && !isSel) continue; // airspace view: only label airborne traffic
    const tag = game.shortTag(ac);
    const lx = sx + size * 0.7 + 10, ly = sy - size * 0.7 - 14;
    ctx.font = `700 11px "JetBrains Mono", ui-monospace, monospace`;
    const w1 = ctx.measureText(ac.callsign).width;
    ctx.font = `500 10px "JetBrains Mono", ui-monospace, monospace`;
    const w2 = tag ? ctx.measureText(tag).width : 0;
    const bw = Math.max(w1, w2) + 10, bh = tag ? 28 : 16;
    const needs = game.needsAction(ac);
    ctx.strokeStyle = "rgba(148,163,184,0.5)";
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(sx + size * 0.5, sy - size * 0.5);
    ctx.lineTo(lx, ly + bh / 2 - 6);
    ctx.stroke();
    ctx.fillStyle = isSel ? "rgba(30,41,59,0.95)" : "rgba(6,11,22,0.78)";
    ctx.fillRect(lx, ly - 7, bw, bh);
    if (needs && ac.state !== "parked") {
      const blink = ac.wait > 120 ? (Math.sin(t * 6) > 0 ? COLORS.danger : "#7f1d1d") : ac.wait > 60 ? "#f59e0b" : color;
      ctx.fillStyle = blink;
      ctx.fillRect(lx, ly - 7, 3, bh);
    }
    ctx.textAlign = "left";
    ctx.font = `700 11px "JetBrains Mono", ui-monospace, monospace`;
    ctx.fillStyle = ac.state === "parked" ? COLORS.dim : color;
    ctx.fillText(ac.callsign, lx + 6, ly + 1);
    if (tag) {
      ctx.font = `500 10px "JetBrains Mono", ui-monospace, monospace`;
      ctx.fillStyle = COLORS.text;
      ctx.fillText(tag, lx + 6, ly + 14);
    }
    ctx.textAlign = "center";
  }

  // Scale bar
  const meters = [100, 250, 500, 1000, 2000, 5000, 10000].find((m) => m * s > 70) || 10000;
  const bwpx = meters * s;
  ctx.strokeStyle = COLORS.dim;
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(16, cam.h - 18);
  ctx.lineTo(16 + bwpx, cam.h - 18);
  ctx.moveTo(16, cam.h - 22); ctx.lineTo(16, cam.h - 14);
  ctx.moveTo(16 + bwpx, cam.h - 22); ctx.lineTo(16 + bwpx, cam.h - 14);
  ctx.stroke();
  ctx.fillStyle = COLORS.dim;
  ctx.font = `500 10px "JetBrains Mono", ui-monospace, monospace`;
  ctx.textAlign = "left";
  ctx.fillText(meters >= 1000 ? `${meters / 1000} km` : `${meters} m`, 20 + bwpx, cam.h - 18);
}

/** Finds the aircraft under a screen point. */
export function pickAircraft(game, cam, sx, sy) {
  let best = null, bd = 26;
  for (const ac of game.aircraft) {
    const [ax, ay] = worldToScreen(cam, ac.x, ac.y);
    const d = Math.hypot(ax - sx, ay - sy);
    if (d < bd) { bd = d; best = ac; }
  }
  return best;
}
