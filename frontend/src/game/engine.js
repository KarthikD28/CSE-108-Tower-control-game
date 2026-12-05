// Game simulation: aircraft, clearances, movement, conflicts, scoring.

import { Airport } from "./airport.js";
import { D2R, dirOf, headingOf, angleDiff, turnToward, dist } from "./geom.js";
import { AIRLINES, CARGO_AIRLINES, TYPES, makeFlight, pick, fmtAlt, toKnots } from "./data.js";

const TAXI_SPEED = 13;      // m/s, about 25 knots
const PUSH_SPEED = 2.2;
const GROUND_ACCEL = 1.3;
const GROUND_DECEL = 2.0;
const TAN3 = Math.tan(3 * D2R);
const SPAWN_R = 26000;      // arrivals appear this far out
const HOLD_R = 15000;       // holding fixes
const HANDOFF_R = 17000;    // departures leave the game here
const FINAL_INTERCEPT = 10000;

const TOWER_NAMES = { KLAX: "Los Angeles", KJFK: "Kennedy", EGLL: "Heathrow" };

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

export const AWAITING_STATES = new Set(["ready", "pushed", "holdshort", "linedup", "vacated", "inbound", "holding"]);

export class Game {
  constructor(airportData, { mode = "normal" } = {}) {
    this.airport = new Airport(airportData);
    this.towerName = TOWER_NAMES[this.airport.icao] || this.airport.name;
    this.mode = mode;
    this.time = 0;
    this.aircraft = [];
    this.score = 0;
    this.strikes = 0;
    this.maxStrikes = 3;
    this.stats = { departures: 0, arrivals: 0, goArounds: 0 };
    this.over = false;
    this.overReason = "";
    this.listeners = new Set();
    this.nextId = 1;
    this.usedCallsigns = new Set();
    this.warned = new Map();
    this.spawnTimer = { dep: 50, arr: 70 };
    this.setupInitialTraffic();
  }

  // ------------------------------------------------------------ events
  on(fn) {
    this.listeners.add(fn);
    // replay messages sent before anyone was listening (initial traffic)
    for (const ev of this.backlog || []) fn(ev);
    this.backlog = [];
    return () => this.listeners.delete(fn);
  }
  emit(ev) {
    if (!this.listeners.size) { (this.backlog ||= []).push(ev); return; }
    for (const fn of this.listeners) fn(ev);
  }
  say(from, text, ac = null, kind = "pilot") {
    this.emit({ type: "radio", from, text, callsign: ac?.callsign ?? null, kind, t: this.time });
  }
  atc(ac, text) { this.say("ATC", `${ac.spoken}, ${text}`, ac, "atc"); }
  pilot(ac, text) { this.say(ac.callsign, text, ac, "pilot"); }
  system(text, kind = "warn") { this.say("SYSTEM", text, null, kind); }

  // ------------------------------------------------------------ spawning
  setupInitialTraffic() {
    const rush = this.mode === "rush";
    const deps = rush ? 5 : 2;
    for (let i = 0; i < deps; i++) this.spawnDeparture(i === 0 ? 2 : 10 + i * (rush ? 6 : 25));
    const arrs = rush ? 3 : 1;
    for (let i = 0; i < arrs; i++) this.spawnArrival(i === 0 ? 0.62 : 0.85 + i * 0.12);
    if (rush) { this.spawnTimer.dep = 30; this.spawnTimer.arr = 40; }
  }

  uniqueFlight(preferred, size, maxRadius) {
    for (let tries = 0; tries < 20; tries++) {
      let code = preferred && tries < 6 ? preferred : pick(this.airport.data.airlines);
      if (!AIRLINES[code]) code = "UAL";
      if (size && !AIRLINES[code].fleet.includes(size)) {
        const ok = this.airport.data.airlines.filter((c) => AIRLINES[c]?.fleet.includes(size));
        if (!ok.length) continue;
        code = pick(ok);
      }
      const f = makeFlight(code, size);
      if (maxRadius && f.type.radius > maxRadius + 1) {
        const fits = TYPES[f.size].filter((t) => t.radius <= maxRadius + 1);
        if (!fits.length) continue;
        f.type = pick(fits);
      }
      if (this.usedCallsigns.has(f.callsign)) continue;
      this.usedCallsigns.add(f.callsign);
      return f;
    }
    return null;
  }

  newAircraft(kind, flight) {
    const ac = {
      id: this.nextId++, kind, ...flight, radius: flight.type.radius,
      state: "", x: 0, y: 0, heading: 0, travelHdg: 0, alt: 0, speed: 0,
      path: null, cleared: new Set(), held: false, holdShort: null,
      wait: 0, lastPenalty: 0, runway: null, gate: null,
      clearedLand: false, takeoffCleared: false, orbit: 0,
      conflict: false, removed: false, born: this.time, flags: {},
    };
    this.aircraft.push(ac);
    return ac;
  }

  spawnDeparture(readyIn = 15 + Math.random() * 30) {
    const free = this.airport.gates.filter((g) => !g.occupiedBy && g.push != null);
    if (!free.length) return null;
    const gate = pick(free);
    let flight;
    if (gate.type === "cargo") flight = this.uniqueFlight(pick(CARGO_AIRLINES), "H", gate.radius);
    else {
      const size = gate.radius >= 30 ? (Math.random() < 0.7 ? "H" : "M") : gate.radius >= 17 ? "M" : "S";
      flight = this.uniqueFlight(null, size, gate.radius);
    }
    if (!flight) return null;
    const ac = this.newAircraft("dep", flight);
    gate.occupiedBy = ac.id;
    Object.assign(ac, { gate, x: gate.x, y: gate.y, heading: gate.heading, travelHdg: gate.heading, state: "parked", readyAt: this.time + readyIn });
    return ac;
  }

  spawnArrival(distFactor = 1) {
    const flight = this.uniqueFlight(null, null, null);
    if (!flight) return null;
    const ac = this.newAircraft("arr", flight);
    const bearing = Math.random() * 360;
    const [bx, by] = dirOf(bearing);
    const r = SPAWN_R * distFactor;
    const used = new Set(this.aircraft.filter((a) => a.kind === "arr" && a.levelAlt).map((a) => a.levelAlt));
    const levels = [2400, 2700, 3000, 3300, 3600, 3900, 4200, 4500, 4800];
    const level = levels.find((l) => !used.has(l)) ?? 5100;
    Object.assign(ac, {
      x: bx * r, y: by * r, heading: (bearing + 180) % 360, alt: level, levelAlt: level, speed: 125,
      holdFix: { x: bx * HOLD_R, y: by * HOLD_R }, state: "inbound",
    });
    this.pilot(ac, `${this.towerName} Tower, ${ac.spoken}, ${fmtAlt(level)} feet, inbound for landing.`);
    return ac;
  }

  updateSpawns(dt) {
    const diff = { Easy: 1.25, Medium: 1.0, Hard: 0.9 }[this.airport.data.difficulty] || 1;
    const ramp = Math.max(0.6, 1 - this.time / 1500);
    const active = this.aircraft.filter((a) => !a.removed).length;
    const cap = Math.min(16, 6 + Math.floor(this.time / 180) + (this.mode === "rush" ? 4 : 0));
    this.spawnTimer.dep -= dt;
    this.spawnTimer.arr -= dt;
    if (this.spawnTimer.dep <= 0) {
      if (active < cap) this.spawnDeparture();
      this.spawnTimer.dep = 85 * ramp * diff * (0.75 + Math.random() * 0.5);
    }
    if (this.spawnTimer.arr <= 0) {
      if (active < cap) this.spawnArrival();
      this.spawnTimer.arr = 120 * ramp * diff * (0.75 + Math.random() * 0.5);
    }
  }

  // ------------------------------------------------------------ main loop
  update(dt) {
    if (this.over) return;
    this.time += dt;
    this.updateSpawns(dt);
    for (const ac of this.aircraft) if (!ac.removed) this.updateAircraft(ac, dt);
    this.checkConflicts();
    this.aircraft = this.aircraft.filter((a) => !a.removed);
  }

  updateAircraft(ac, dt) {
    switch (ac.state) {
      case "parked":
        if (this.time >= ac.readyAt) {
          ac.state = "ready";
          this.pilot(ac, `${this.towerName} Ground, ${ac.spoken}, gate ${ac.gate.label}, ready for pushback.`);
        }
        break;
      case "pushback":
        if (this.moveGround(ac, dt, { vmax: PUSH_SPEED, reverse: true })) {
          ac.state = "pushed";
          ac.speed = 0;
          if (ac.gate) { ac.gate.occupiedBy = null; ac.gate = null; }
          this.pilot(ac, `${ac.spoken}, ready to taxi.`);
        }
        break;
      case "taxi": {
        this.moveGround(ac, dt, { vmax: TAXI_SPEED });
        const hs = ac.holdShort;
        if (hs && hs.depart && ac.speed < 0.2 && ac.path.stopS - ac.path.s < 1) {
          ac.state = "holdshort";
          this.pilot(ac, `${this.towerName} Tower, ${ac.spoken}, holding short runway ${ac.runway.ident}, ready for departure.`);
        } else if (hs && !hs.depart && ac.speed < 0.2 && !ac.flags[`hs${hs.rw.id}${ac.path.id}`] && ac.path.stopS - ac.path.s < 1) {
          ac.flags[`hs${hs.rw.id}${ac.path.id}`] = true;
          this.pilot(ac, `${ac.spoken}, holding short runway ${hs.rw.id.replace("/", "-")}.`);
        }
        break;
      }
      case "lineup":
        if (this.moveGround(ac, dt, { vmax: 8 })) {
          ac.heading = ac.runway.rwyHeading;
          ac.speed = 0;
          if (ac.takeoffCleared) this.startTakeoff(ac);
          else ac.state = "linedup";
        }
        break;
      case "takeoff": {
        const [dx, dy] = ac.runway.dir;
        ac.heading = ac.runway.rwyHeading;
        ac.speed = Math.min(ac.speed + 2.1 * dt, 85);
        if (ac.speed > 72) ac.alt += (ac.alt < 8 ? 3 : 10) * dt;
        ac.x += dx * ac.speed * dt;
        ac.y += dy * ac.speed * dt;
        if (ac.alt > 15) ac.state = "departing";
        break;
      }
      case "departing": {
        const [dx, dy] = dirOf(ac.heading);
        ac.alt = Math.min(ac.alt + 12 * dt, 3000);
        ac.speed = Math.min(ac.speed + 1.4 * dt, 140);
        ac.x += dx * ac.speed * dt;
        ac.y += dy * ac.speed * dt;
        if (ac.alt > 700 && !ac.flags.handoff) {
          ac.flags.handoff = true;
          this.atc(ac, "contact departure. Good day.");
          this.pilot(ac, `Over to departure, ${ac.spoken}. Good day!`);
        }
        if (Math.hypot(ac.x, ac.y) > HANDOFF_R) {
          ac.removed = true;
          this.stats.departures++;
          this.addScore(100, ac, "departed");
        }
        break;
      }
      case "inbound":
      case "holding":
        this.updateInbound(ac, dt);
        break;
      case "approach":
      case "final":
      case "goaround":
        this.updateApproach(ac, dt);
        break;
      case "exiting":
        ac.exitVmax = Math.max(15, (ac.exitVmax ?? 60) - 2.8 * dt);
        this.moveGround(ac, dt, { vmax: ac.exitVmax, decel: 2.8, exiting: true });
        if (!this.airport.inZone(ac.runway.runway, ac.x, ac.y) &&
            (ac.path.s >= ac.path.line.length - 0.5 || (ac.holdShort && ac.speed < 0.3))) {
          ac.state = "vacated";
          ac.speed = 0;
          this.pilot(ac, `${ac.spoken}, clear of runway ${ac.runway.ident}.`);
        }
        break;
      case "vacated":
        if (ac.path && ac.path.s < ac.path.line.length - 0.5) this.moveGround(ac, dt, { vmax: TAXI_SPEED });
        break;
      case "taxiin":
        if (this.moveGround(ac, dt, { vmax: TAXI_SPEED })) {
          ac.state = "atgate";
          ac.speed = 0;
          ac.gateTimer = 5;
        }
        break;
      case "atgate":
        ac.heading = turnToward(ac.heading, ac.gate.heading, 60 * dt);
        ac.gateTimer -= dt;
        if (ac.gateTimer <= 0) {
          ac.removed = true;
          ac.gate.occupiedBy = null;
          this.stats.arrivals++;
          this.addScore(100, ac, "arrived");
        }
        break;
      default:
        break;
    }

    // Waiting for the controller
    if (this.isAwaiting(ac)) {
      ac.wait += dt;
      if (ac.wait > 120 && this.time - ac.lastPenalty > 20) {
        ac.lastPenalty = this.time;
        this.addScore(-10, ac, "delay");
      }
    } else {
      ac.wait = 0;
    }
  }

  isAwaiting(ac) {
    if (AWAITING_STATES.has(ac.state)) return true;
    if (ac.alt < 5 && ac.speed < 0.3 && ac.path && (ac.holdShort || ac.held) &&
        ["taxi", "taxiin", "pushback"].includes(ac.state)) return true;
    return false;
  }

  addScore(points, ac, reason) {
    this.score += points;
    this.emit({ type: "score", points, reason, callsign: ac?.callsign, t: this.time });
  }

  // ------------------------------------------------------------ ground movement
  makePath(points, { ids = null, reverse = false, departEnd = null, round = true } = {}) {
    const line = this.airport.polyline(points, round);
    const path = { id: Math.random().toString(36).slice(2, 8), line, s: 0, stopS: line.length, reverse, entries: [], nodeS: [] };
    // Where does this path enter each runway's protected area?
    for (const rw of this.airport.runways) {
      let inside = this.airport.inZone(rw, line.pts[0].x, line.pts[0].y);
      for (let s = 2; s <= line.length; s += 2) {
        const p = line.at(s);
        const z = this.airport.inZone(rw, p.x, p.y);
        if (z && !inside) path.entries.push({ s, rw, depart: false });
        inside = z;
      }
    }
    path.entries.sort((a, b) => a.s - b.s);
    if (departEnd) {
      const last = [...path.entries].reverse().find((e) => e.rw === departEnd.runway);
      if (last) last.depart = true;
    }
    if (ids) {
      // approximate distance of each graph node along the path (for re-routing)
      let s = 0;
      const offset = points.length - ids.length;
      for (let i = 0; i < ids.length; i++) {
        const p = points[i + offset];
        if (i > 0) { const q = points[i + offset - 1]; s += dist(p.x, p.y, q.x, q.y); }
        else if (offset > 0) s = dist(points[0].x, points[0].y, p.x, p.y);
        path.nodeS.push({ id: ids[i], s });
      }
    }
    return path;
  }

  /** Moves a ground aircraft along its path. Returns true when the path is complete. */
  moveGround(ac, dt, { vmax = TAXI_SPEED, reverse = false, decel = GROUND_DECEL, exiting = false } = {}) {
    const P = ac.path;
    if (!P) return true;
    let stopS = P.line.length;
    ac.holdShort = null;
    for (const en of P.entries) {
      if (en.s < P.s - 1 || ac.cleared.has(en)) continue;
      const hs = Math.max(P.s, en.s - 3);
      if (hs < stopS) { stopS = hs; ac.holdShort = en; }
      break;
    }

    // Pilots stop behind traffic directly ahead (but not for crossing traffic!)
    const here = P.line.at(P.s);
    const [tx, ty] = dirOf(here.hdg);
    ac.blockedBy = null;
    for (const o of this.aircraft) {
      if (o === ac || o.removed || o.alt > 5) continue;
      const dx = o.x - ac.x, dy = o.y - ac.y;
      const d = Math.hypot(dx, dy);
      if (d > 220) continue;
      const fwd = dx * tx + dy * ty;
      if (fwd <= 0) continue;
      const side = Math.abs(-dx * ty + dy * tx);
      if (side > (ac.radius + o.radius) * 0.6 + 4) continue;
      const crossing = o.speed > 1 && o.state !== "pushback" && ac.state !== "pushback" && Math.abs(angleDiff(o.travelHdg, here.hdg)) > 60;
      if (crossing) continue;
      if (o.blockedBy === ac && ac.id < o.id) continue; // break mutual deadlocks
      const gap = P.s + fwd - ((ac.radius + o.radius) * 0.8 + 12);
      if (gap < stopS) { stopS = Math.max(P.s, gap); ac.blockedBy = o; ac.holdShort = null; }
    }
    P.stopS = stopS;

    // Speed: slow for turns, stop smoothly at hold points
    const lookahead = Math.min(exiting ? 1200 : 140, (ac.speed * ac.speed) / (2 * decel) + 30);
    const turn = P.line.maxTurnAhead(P.s, lookahead);
    let turnLimit = vmax;
    if (turn > 55) turnLimit = exiting ? 8 : 5.5;
    else if (turn > 25) turnLimit = exiting ? 13 : 8;
    let vt = Math.min(vmax, turnLimit, Math.sqrt(2 * decel * Math.max(0, stopS - P.s)));
    if (ac.held) vt = 0;
    if (ac.speed < vt) ac.speed = Math.min(vt, ac.speed + GROUND_ACCEL * dt);
    else ac.speed = Math.max(vt, ac.speed - decel * 1.6 * dt);
    P.s = Math.max(P.s, Math.min(stopS, P.s + ac.speed * dt));
    if (stopS - P.s < 0.2 && ac.speed < 1.5) ac.speed = 0;

    const pt = P.line.at(P.s);
    ac.x = pt.x; ac.y = pt.y;
    ac.travelHdg = reverse ? (pt.hdg + 180) % 360 : pt.hdg;
    const targetHdg = reverse ? (pt.hdg + 180) % 360 : pt.hdg;
    if (P.s > 0.5 || ac.speed > 0.2) ac.heading = turnToward(ac.heading, targetHdg, 100 * dt);
    return P.s >= P.line.length - 0.3;
  }

  /** Route from wherever the aircraft is now. */
  routeFromHere(ac, toNode) {
    let start = null;
    if (ac.path?.nodeS?.length) {
      const next = ac.path.nodeS.find((n) => n.s > ac.path.s + 3);
      start = next ? next.id : ac.path.nodeS[ac.path.nodeS.length - 1].id;
    }
    if (start == null) start = this.airport.nearestNode(ac.x, ac.y, (n) => n.kind !== 2).id;
    const ids = this.airport.route(start, toNode, { initialHeading: ac.speed > 0.5 ? ac.travelHdg : ac.heading });
    if (!ids) return null;
    const S = this.airport.nodes.get(start);
    const prefix = dist(ac.x, ac.y, S.x, S.y) > 1 ? [{ x: ac.x, y: ac.y }] : [];
    return { ids, points: [...prefix, ...this.airport.pts(ids)] };
  }

  // ------------------------------------------------------------ air movement
  fly(ac, dt, hdg, alt, spd, turnRate = 3) {
    if (ac.tcas > 0) {
      ac.tcas -= dt;
      alt = ac.alt + 400;
      if (ac.tcas <= 0) { ac.tcas = 0; if (ac.levelAlt) ac.levelAlt = Math.max(ac.levelAlt, Math.round(ac.alt / 300) * 300); }
    }
    ac.heading = turnToward(ac.heading, hdg, turnRate * dt);
    ac.speed += clamp(spd - ac.speed, -1.6 * dt, 1.6 * dt);
    ac.alt += clamp(alt - ac.alt, -11 * dt, 12 * dt);
    const [dx, dy] = dirOf(ac.heading);
    ac.x += dx * ac.speed * dt;
    ac.y += dy * ac.speed * dt;
    ac.travelHdg = ac.heading;
  }

  updateInbound(ac, dt) {
    if (ac.state === "inbound") {
      const h = headingOf(ac.holdFix.x - ac.x, ac.holdFix.y - ac.y);
      this.fly(ac, dt, h, ac.levelAlt, 125);
      if (dist(ac.x, ac.y, ac.holdFix.x, ac.holdFix.y) < 1500) {
        ac.state = "holding";
        this.pilot(ac, `${ac.spoken}, entering hold at ${fmtAlt(ac.alt)}.`);
      }
    } else {
      this.fly(ac, dt, ac.heading + 30, ac.levelAlt, 110); // continuous right turn
    }
  }

  updateApproach(ac, dt) {
    const end = ac.runway;
    const { along, lat } = this.airport.endLocal(end, ac.x, ac.y); // along < 0 before the threshold
    const hdgDiff = Math.abs(angleDiff(ac.heading, end.rwyHeading));
    const [ux, uy] = end.dir;

    if (ac.state === "goaround") {
      ac.gaTimer -= dt;
      this.fly(ac, dt, end.rwyHeading, 750, 100);
      if (ac.gaTimer <= 0) {
        ac.state = "approach";
        const used = new Set(this.aircraft.filter((o) => o !== ac && o.kind === "arr" && ["approach", "goaround"].includes(o.state)).map((o) => o.levelAlt));
        ac.levelAlt = [900, 1200, 1500, 1800, 2100, 2400].find((l) => !used.has(l)) ?? 2400;
        ac.joinPoint = null;
        ac.intercepting = false;
        this.pilot(ac, `${ac.spoken}, coming back around for runway ${end.ident}.`);
      }
      return;
    }

    if (ac.orbit > 0) {
      ac.orbit -= dt;
      this.fly(ac, dt, ac.heading + 30, ac.alt, 100);
      return;
    }

    let spd = this.spacingSpeed(ac, along);

    if (ac.state === "approach") {
      // Only start the intercept if there's enough room to turn onto final
      const room = along + 1.5 * Math.abs(lat) + 2200 * (hdgDiff / 90);
      if (!ac.intercepting && room < -3000 && hdgDiff < 110) ac.intercepting = true;
      let hdg;
      if (ac.intercepting) {
        const aimAlong = Math.min(along + Math.max(2500, 1.5 * Math.abs(lat)), -200);
        hdg = headingOf(end.x + ux * aimAlong - ac.x, end.y + uy * aimAlong - ac.y);
        ac.joinPoint = null;
        ac.turningIn = false;
        if (Math.abs(lat) < 250 && hdgDiff < 20) { ac.state = "final"; ac.intercepting = false; }
        else if (along > -1500) { ac.intercepting = false; this.goAround(ac, "missed the final approach"); return; }
      } else {
        if (!ac.joinPoint) {
          const side = lat >= 0 ? 1 : -1;
          const a = -FINAL_INTERCEPT;
          ac.joinPoint = { x: end.x + ux * a - uy * 3500 * side, y: end.y + uy * a + ux * 3500 * side, side };
        }
        hdg = headingOf(ac.joinPoint.x - ac.x, ac.joinPoint.y - ac.y);
        const dj = dist(ac.x, ac.y, ac.joinPoint.x, ac.joinPoint.y);
        if (dj < 2500) ac.turningIn = true;
        if (ac.turningIn && dj > 7000) { ac.turningIn = false; ac.joinPoint = null; }
        if (ac.turningIn) hdg = (end.rwyHeading + 40 * ac.joinPoint.side + 360) % 360;
      }
      const toThr = Math.hypot(end.x - ac.x, end.y - ac.y);
      const tgtAlt = ac.intercepting ? Math.min(ac.levelAlt ?? 900, Math.max(450, -along * TAN3 + 150)) : (ac.levelAlt ?? 900);
      this.fly(ac, dt, hdg, tgtAlt, Math.min(spd, toThr > 15000 ? 125 : 105));
      return;
    }

    // ---- final approach
    const tdAlong = end.displaced + 300;
    const aim = along + 2500;
    const hdg = headingOf(end.x + ux * aim - ac.x, end.y + uy * aim - ac.y);
    const glide = Math.max(0, (tdAlong - along) * TAN3);
    const targetAlt = ac.alt > glide ? glide : ac.alt; // capture glideslope from below
    spd = Math.min(spd, along > -6000 ? 72 : 88);
    this.fly(ac, dt, hdg, targetAlt, spd, 2);
    if (ac.alt > glide) ac.alt = Math.max(glide, ac.alt - 20 * dt);

    const toThr = -along;
    if (ac.needsGoAround) {
      const why = ac.needsGoAround;
      ac.needsGoAround = null;
      this.goAround(ac, why);
      return;
    }
    if (toThr < 2200 && toThr > 0 && !ac.clearedLand) {
      this.goAround(ac, "no landing clearance");
      return;
    }
    if (toThr < 1100 && toThr > -200) {
      const occ = this.runwayOccupant(end.runway, ac);
      if (occ) {
        this.goAround(ac, `${occ.callsign} on the runway`);
        if (["lineup", "linedup", "taxi", "taxiin", "vacated"].includes(occ.state)) {
          this.strike(`Runway incursion: ${occ.callsign} on runway ${end.ident} with ${ac.callsign} on short final.`);
        }
        return;
      }
    }
    if (along >= tdAlong - 30 && ac.alt < 2) this.touchdown(ac);
    else if (along > tdAlong + 400) this.goAround(ac, "unstable approach");
  }

  spacingSpeed(ac, along) {
    const myDist = -along;
    let spd = along < -9000 ? 105 : 88;
    let leader = null, lg = Infinity;
    for (const o of this.aircraft) {
      if (o === ac || o.runway !== ac.runway || !["approach", "final"].includes(o.state) || o.kind !== "arr" || o.orbit > 0) continue;
      const od = -this.airport.endLocal(o.runway, o.x, o.y).along;
      const gap = myDist - od;
      if (gap > 0 && gap < lg) { lg = gap; leader = o; }
    }
    if (leader && lg < 6000) {
      spd = Math.max(62, leader.speed - (lg < 4500 ? 10 : 2));
      if (lg < 2500 && ac.state === "approach" && !ac.orbit) {
        ac.orbit = 120;
        ac.intercepting = false;
        ac.turningIn = false;
        ac.joinPoint = null;
        this.pilot(ac, `${ac.spoken}, making a 360 for spacing behind ${leader.callsign}.`);
      } else if (lg < 1500 && ac.state === "final" && leader.state === "final") {
        ac.needsGoAround = `too close behind ${leader.callsign}`;
      }
    }
    return spd;
  }

  touchdown(ac) {
    const end = ac.runway;
    ac.alt = 0;
    const { along } = this.airport.endLocal(end, ac.x, ac.y);
    const need = along + (ac.speed * ac.speed - 16 * 16) / (2 * 2.8) + 30;
    const exit = end.exits.find((e) => e.fromThreshold >= need) || end.exits[end.exits.length - 1];
    const [ux, uy] = end.dir;
    const pts = [{ x: end.x + ux * along, y: end.y + uy * along }];
    const preAlong = exit.fromThreshold - 70;
    if (preAlong > along + 20) pts.push({ x: end.x + ux * preAlong, y: end.y + uy * preAlong });
    const chain = this.airport.pts(exit.path);
    const path = this.makePath([...pts, ...chain], { ids: exit.path });
    ac.path = path;
    ac.cleared = new Set();
    ac.state = "exiting";
    ac.exitVmax = ac.speed;
  }

  goAround(ac, reason) {
    ac.state = "goaround";
    ac.clearedLand = false;
    ac.gaTimer = 50;
    ac.orbit = 0;
    this.stats.goArounds++;
    this.pilot(ac, `${ac.spoken}, going around${reason ? ` (${reason})` : ""}.`);
    this.addScore(-50, ac, "go-around");
  }

  runwayOccupant(rw, except) {
    for (const o of this.aircraft) {
      if (o === except || o.removed || o.alt > 30) continue;
      if (this.airport.onSurface(rw, o.x, o.y, 12)) return o;
    }
    return null;
  }

  startTakeoff(ac) {
    ac.state = "takeoff";
    ac.path = null;
    ac.holdShort = null;
    ac.heading = ac.runway.rwyHeading;
    ac.travelHdg = ac.heading;
  }

  // ------------------------------------------------------------ conflicts
  checkConflicts() {
    const list = this.aircraft.filter((a) => !a.removed && !["parked", "ready", "atgate"].includes(a.state));
    for (const a of this.aircraft) a.conflict = false;
    for (let i = 0; i < list.length; i++) {
      for (let j = i + 1; j < list.length; j++) {
        const a = list[i], b = list[j];
        const d = dist(a.x, a.y, b.x, b.y);
        const key = a.id < b.id ? `${a.id}-${b.id}` : `${b.id}-${a.id}`;
        if (a.alt < 5 && b.alt < 5) {
          if (d < (a.radius + b.radius) * 0.55) {
            a.crashed = b.crashed = true;
            this.endGame(`${a.callsign} and ${b.callsign} collided on the ground.`);
            return;
          }
          if (d < 500 && (a.speed > 0.5 || b.speed > 0.5) && this.predictGroundConflict(a, b)) {
            a.conflict = b.conflict = true;
            if (!this.warned.has(key) || this.time - this.warned.get(key) > 30) {
              this.warned.set(key, this.time);
              this.system(`Traffic conflict: ${a.callsign} and ${b.callsign}. Hold one of them!`, "danger");
            }
          }
        } else if (a.alt >= 5 && b.alt >= 5) {
          const dv = Math.abs(a.alt - b.alt);
          if (d < 110 && dv < 40) {
            a.crashed = b.crashed = true;
            this.endGame(`Mid-air collision between ${a.callsign} and ${b.callsign}.`);
            return;
          }
          const parallelFinals = a.state === "final" && b.state === "final";
          if (!parallelFinals && a.alt > 150 && b.alt > 150 && d < 1500 && dv < 150) {
            a.conflict = b.conflict = true;
            // TCAS: one aircraft climbs away automatically (costs points)
            if (d < 900 && dv < 120 && !a.tcas && !b.tcas) {
              const mover = a.state === "final" || a.state === "takeoff" ? b : b.state === "final" ? a : (a.alt >= b.alt ? a : b);
              const other = mover === a ? b : a;
              if (mover.state === "final") {
                this.goAround(mover, `traffic ${other.callsign}`);
              } else {
                mover.tcas = 14;
                this.system(`TCAS: ${mover.callsign} climbing to avoid ${other.callsign}.`, "danger");
                this.addScore(-25, mover, "TCAS");
              }
            }
          }
        }
      }
    }
  }

  predictAt(ac, t) {
    if (ac.path && ["taxi", "taxiin", "pushback", "lineup", "exiting", "vacated"].includes(ac.state)) {
      const s = Math.min(ac.path.stopS, ac.path.s + ac.speed * t);
      const p = ac.path.line.at(s);
      return [p.x, p.y];
    }
    if (ac.held) return [ac.x, ac.y];
    const [dx, dy] = dirOf(ac.travelHdg);
    return [ac.x + dx * ac.speed * t, ac.y + dy * ac.speed * t];
  }

  predictGroundConflict(a, b) {
    const lim = (a.radius + b.radius) * 0.7;
    for (let t = 1; t <= 18; t += 1) {
      const [ax, ay] = this.predictAt(a, t);
      const [bx, by] = this.predictAt(b, t);
      if (dist(ax, ay, bx, by) < lim) return true;
    }
    return false;
  }

  strike(text) {
    this.strikes++;
    this.system(`⚠ ${text} (strike ${this.strikes}/${this.maxStrikes})`, "danger");
    this.emit({ type: "strike", text, strikes: this.strikes });
    if (this.strikes >= this.maxStrikes) this.endGame("Too many incidents. You've been relieved of duty.");
  }

  endGame(reason) {
    if (this.over) return;
    this.over = true;
    this.overReason = reason;
    this.system(reason, "danger");
    this.emit({ type: "gameover", reason });
  }

  // ------------------------------------------------------------ commands
  commandsFor(ac) {
    const c = [];
    const dep = this.airport.departureEnds;
    const arr = this.airport.arrivalEnds;
    const ground = ac.alt < 5;
    const hs = ac.holdShort;
    switch (ac.state) {
      case "ready":
        c.push({ id: "pushback", label: "Approve pushback" });
        break;
      case "pushed":
        c.push({ id: "taxi", label: "Taxi to runway", options: dep });
        break;
      case "taxi":
        if (hs && !hs.depart) c.push({ id: "cross", label: `Cross runway ${hs.rw.id.replace("/", "-")}`, arg: hs.rw.id });
        c.push({ id: "taxi", label: "Change runway", options: dep, secondary: true });
        break;
      case "holdshort":
        c.push({ id: "lineup", label: `Line up and wait ${ac.runway.ident}` });
        c.push({ id: "takeoff", label: `Cleared for takeoff ${ac.runway.ident}`, primary: true });
        c.push({ id: "taxi", label: "Change runway", options: dep, secondary: true });
        break;
      case "linedup":
        c.push({ id: "takeoff", label: `Cleared for takeoff ${ac.runway.ident}`, primary: true });
        break;
      case "inbound":
      case "holding":
        c.push({ id: "approach", label: "Assign runway", options: arr });
        break;
      case "approach":
      case "final":
        if (!ac.clearedLand) c.push({ id: "land", label: `Cleared to land ${ac.runway.ident}`, primary: true });
        c.push({ id: "goaround", label: "Go around", danger: true });
        if (ac.state === "approach") {
          c.push({ id: "approach", label: "Change runway", options: arr, secondary: true });
          c.push({ id: "enterhold", label: "Enter holding", secondary: true });
        }
        break;
      case "goaround":
        c.push({ id: "approach", label: "Change runway", options: arr, secondary: true });
        break;
      case "vacated":
      case "exiting":
        if (ac.state === "vacated" || !this.airport.inZone(ac.runway.runway, ac.x, ac.y)) {
          if (hs) c.push({ id: "cross", label: `Cross runway ${hs.rw.id.replace("/", "-")}`, arg: hs.rw.id });
          c.push({ id: "taxigate", label: "Taxi to gate", primary: true });
        }
        break;
      case "taxiin":
        if (hs) c.push({ id: "cross", label: `Cross runway ${hs.rw.id.replace("/", "-")}`, arg: hs.rw.id });
        break;
      default:
        break;
    }
    if (ground && ["taxi", "taxiin", "pushback", "vacated", "exiting"].includes(ac.state) && ac.path) {
      if (ac.held) c.unshift({ id: "continue", label: "Continue", primary: true });
      else if (ac.state !== "exiting") c.push({ id: "hold", label: "Hold position", danger: true });
    }
    return c;
  }

  command(acId, id, arg) {
    const ac = this.aircraft.find((a) => a.id === acId);
    if (!ac || this.over) return;
    const A = this.airport;
    ac.wait = 0;
    switch (id) {
      case "pushback": {
        const ids = A.pushbackRoute(ac.gate);
        ac.path = this.makePath(A.pts(ids), { ids, reverse: true });
        ac.state = "pushback";
        this.atc(ac, "pushback approved.");
        this.pilot(ac, `Pushback approved, ${ac.spoken}.`);
        break;
      }
      case "taxi": {
        const end = A.ends.get(arg);
        if (!end?.entry) return;
        const entry = end.entry.path;
        const r = this.routeFromHere(ac, entry[0]);
        if (!r) { this.pilot(ac, `${ac.spoken}, unable, no taxi route.`); return; }
        const [ux, uy] = end.dir;
        const C = A.nodes.get(entry[entry.length - 1]);
        const pts = [...r.points, ...A.pts(entry.slice(1)), { x: C.x + ux * 45, y: C.y + uy * 45 }];
        ac.path = this.makePath(pts, { ids: [...r.ids, ...entry.slice(1)], departEnd: end });
        ac.cleared = new Set();
        ac.runway = end;
        ac.state = "taxi";
        ac.held = false;
        const via = A.taxiwayNames([...r.ids, ...entry.slice(1)]);
        if (via.length) {
          this.atc(ac, `runway ${end.ident}, taxi via ${via.join(", ")}, hold short runway ${end.ident}.`);
          this.pilot(ac, `Taxi ${end.ident} via ${via.join(", ")}, hold short, ${ac.spoken}.`);
        } else {
          this.atc(ac, `taxi to holding point runway ${end.ident}.`);
          this.pilot(ac, `Holding point ${end.ident}, ${ac.spoken}.`);
        }
        break;
      }
      case "cross": {
        const rw = A.runways.find((r) => r.id === arg);
        if (!rw || !ac.path) return;
        const en = ac.path.entries.find((e) => e.rw === rw && !e.depart && e.s >= ac.path.s - 1 && !ac.cleared.has(e));
        if (en) ac.cleared.add(en);
        ac.held = false;
        const name = rw.id.replace("/", "-");
        const busy = this.aircraft.find((o) => o !== ac && ((o.runway?.runway === rw && ["final", "takeoff"].includes(o.state) && (o.state === "takeoff" || -A.endLocal(o.runway, o.x, o.y).along < 2500))));
        this.atc(ac, `cross runway ${name}.`);
        this.pilot(ac, `Crossing ${name}, ${ac.spoken}.`);
        if (busy) this.system(`Careful: ${busy.callsign} is using runway ${name}!`, "danger");
        break;
      }
      case "lineup": {
        this.clearDepartEntry(ac);
        ac.state = "lineup";
        this.atc(ac, `runway ${ac.runway.ident}, line up and wait.`);
        this.pilot(ac, `Line up and wait ${ac.runway.ident}, ${ac.spoken}.`);
        this.warnRunwayBusy(ac, ac.runway.runway);
        break;
      }
      case "takeoff": {
        this.clearDepartEntry(ac);
        ac.takeoffCleared = true;
        this.atc(ac, `runway ${ac.runway.ident}, cleared for takeoff.`);
        this.pilot(ac, `Cleared for takeoff ${ac.runway.ident}, ${ac.spoken}.`);
        this.warnRunwayBusy(ac, ac.runway.runway);
        if (ac.state === "linedup") this.startTakeoff(ac);
        else ac.state = "lineup";
        break;
      }
      case "approach": {
        const end = A.ends.get(arg);
        if (!end) return;
        const usedAlts = new Set(this.aircraft.filter((o) => o !== ac && o.kind === "arr" && ["approach", "goaround"].includes(o.state)).map((o) => o.levelAlt));
        ac.runway = end;
        ac.state = "approach";
        ac.joinPoint = null;
        ac.intercepting = false;
        ac.levelAlt = [900, 1200, 1500, 1800, 2100].find((l) => !usedAlts.has(l)) ?? 2100;
        ac.turningIn = false;
        ac.clearedLand = false;
        ac.orbit = 0;
        const altTxt = fmtAlt(ac.levelAlt).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
        this.atc(ac, `expect runway ${end.ident}, descend and maintain ${altTxt}.`);
        this.pilot(ac, `Runway ${end.ident}, down to ${altTxt}, ${ac.spoken}.`);
        break;
      }
      case "land": {
        ac.clearedLand = true;
        this.atc(ac, `runway ${ac.runway.ident}, cleared to land.`);
        this.pilot(ac, `Cleared to land ${ac.runway.ident}, ${ac.spoken}.`);
        break;
      }
      case "goaround": {
        this.atc(ac, "go around.");
        this.goAround(ac, null);
        break;
      }
      case "enterhold": {
        const b = headingOf(ac.x, ac.y);
        const [bx, by] = dirOf(b);
        ac.holdFix = { x: bx * HOLD_R, y: by * HOLD_R };
        ac.state = "inbound";
        ac.runway = null;
        ac.clearedLand = false;
        this.atc(ac, "enter the hold, maintain present altitude.");
        this.pilot(ac, `Entering the hold, ${ac.spoken}.`);
        ac.levelAlt = Math.max(ac.alt, 1500);
        break;
      }
      case "taxigate": {
        const cargo = CARGO_AIRLINES.includes(ac.airlineCode);
        let gates = A.gates.filter((g) => !g.occupiedBy && g.radius >= ac.radius - 1 && (cargo ? g.type === "cargo" : g.type === "gate"));
        if (!gates.length) gates = A.gates.filter((g) => !g.occupiedBy && g.radius >= ac.radius - 1);
        if (!gates.length) { this.pilot(ac, `${ac.spoken}, no gate available, holding.`); return; }
        gates.sort((g, h) => dist(ac.x, ac.y, g.x, g.y) - dist(ac.x, ac.y, h.x, h.y));
        const gate = pick(gates.slice(0, 6));
        const r = this.routeFromHere(ac, gate.id);
        if (!r) { this.pilot(ac, `${ac.spoken}, unable, no route to the gate.`); return; }
        gate.occupiedBy = ac.id;
        ac.gate = gate;
        ac.path = this.makePath(r.points, { ids: r.ids });
        ac.cleared = new Set();
        ac.state = "taxiin";
        ac.held = false;
        const via = A.taxiwayNames(r.ids);
        this.atc(ac, `taxi to gate ${gate.label}${via.length ? ` via ${via.join(", ")}` : ""}.`);
        this.pilot(ac, `Gate ${gate.label}, ${ac.spoken}.`);
        break;
      }
      case "hold":
        ac.held = true;
        this.atc(ac, "hold position.");
        this.pilot(ac, `Holding position, ${ac.spoken}.`);
        break;
      case "continue":
        ac.held = false;
        this.atc(ac, ac.state === "pushback" ? "continue pushback." : "continue taxi.");
        this.pilot(ac, `Continuing, ${ac.spoken}.`);
        break;
      default:
        break;
    }
  }

  clearDepartEntry(ac) {
    const en = ac.path?.entries.find((e) => e.depart);
    if (en) ac.cleared.add(en);
  }

  warnRunwayBusy(ac, rw) {
    const A = this.airport;
    const busy = this.aircraft.find((o) => o !== ac && o.runway?.runway === rw &&
      ((o.state === "final" && -A.endLocal(o.runway, o.x, o.y).along < 3000) || o.state === "takeoff"));
    if (busy) this.system(`Careful: ${busy.callsign} is using runway ${rw.id.replace("/", "-")}!`, "danger");
  }

  // ------------------------------------------------------------ display helpers
  status(ac) {
    const rw = ac.runway?.ident;
    const hs = ac.holdShort;
    if (ac.held && ac.alt < 5) return "Holding position";
    switch (ac.state) {
      case "parked": return `At gate ${ac.gate.label}`;
      case "ready": return `Ready for pushback · gate ${ac.gate.label}`;
      case "pushback": return "Pushing back";
      case "pushed": return "Ready to taxi";
      case "taxi":
        if (hs && ac.speed < 0.5 && !hs.depart) return `Holding short ${hs.rw.id.replace("/", "-")}`;
        return `Taxiing to ${rw}`;
      case "holdshort": return `Ready for departure · ${rw}`;
      case "lineup": return ac.takeoffCleared ? `Cleared for takeoff · ${rw}` : `Lining up · ${rw}`;
      case "linedup": return `Lined up · ${rw}`;
      case "takeoff": return `Takeoff roll · ${rw}`;
      case "departing": return "Departing";
      case "inbound": return "Inbound · needs runway";
      case "holding": return "Holding · needs runway";
      case "approach": return `Approach ${rw}${ac.clearedLand ? " · cleared to land" : ""}`;
      case "final": return `Final ${rw}${ac.clearedLand ? " · cleared to land" : " · NOT cleared"}`;
      case "goaround": return "Going around";
      case "exiting": return `Landed · exiting ${rw}`;
      case "vacated": return hs ? `Holding short ${hs.rw.id.replace("/", "-")}` : "Clear of runway · needs taxi";
      case "taxiin":
        if (hs && ac.speed < 0.5) return `Holding short ${hs.rw.id.replace("/", "-")}`;
        return `Taxiing to gate ${ac.gate?.label}`;
      case "atgate": return `At gate ${ac.gate?.label}`;
      default: return ac.state;
    }
  }

  shortTag(ac) {
    if (ac.alt >= 5) return `${String(Math.round(ac.alt * 3.28084 / 100)).padStart(3, "0")} ${toKnots(ac.speed)}`;
    if (ac.held) return "HOLD";
    switch (ac.state) {
      case "parked": return "";
      case "ready": return "READY";
      case "pushback": return "PUSH";
      case "pushed": return "TAXI?";
      case "taxi": return ac.holdShort && ac.speed < 0.5 && !ac.holdShort.depart ? "HOLD SHORT" : `TAXI ${ac.runway.ident}`;
      case "holdshort": return `HS ${ac.runway.ident}`;
      case "lineup": case "linedup": return `LUAW ${ac.runway.ident}`;
      case "takeoff": return `T/O ${toKnots(ac.speed)}`;
      case "exiting": return `${toKnots(ac.speed)}kt`;
      case "vacated": return "TAXI?";
      case "taxiin": return ac.holdShort && ac.speed < 0.5 ? "HOLD SHORT" : `GATE ${ac.gate?.label}`;
      case "atgate": return "IN";
      default: return "";
    }
  }

  needsAction(ac) {
    return this.isAwaiting(ac) || (["approach", "final"].includes(ac.state) && !ac.clearedLand);
  }

  snapshot() {
    return {
      time: this.time,
      score: this.score,
      strikes: this.strikes,
      maxStrikes: this.maxStrikes,
      stats: { ...this.stats },
      over: this.over,
      overReason: this.overReason,
      aircraft: this.aircraft.filter((a) => a.state !== "parked").map((a) => ({
        id: a.id,
        callsign: a.callsign,
        spoken: a.spoken,
        airline: a.airline,
        type: a.type.code,
        typeName: a.type.name,
        kind: a.kind,
        state: a.state,
        status: this.status(a),
        wait: a.wait,
        needsAction: this.needsAction(a),
        conflict: a.conflict,
        alt: a.alt,
        speed: a.speed,
        runway: a.runway?.ident ?? null,
        gate: a.gate?.label ?? null,
      })),
    };
  }
}
