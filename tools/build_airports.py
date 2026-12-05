"""
Builds the game's airport map files from real airport data.

Sources (downloaded once, kept in tools/rawdata/):
  - FlightGear TerraSync ground networks (taxiways, gates, runway thresholds)
    https://github.com/terrasync/main   (GPL-2.0, FlightGear contributors)
  - OurAirports runway widths   https://github.com/davidmegginson/ourairports-data (public domain)

Output: backend/airports/<ICAO>.json, in local meters (x = east, y = north),
with the origin at the middle of the airport.

Run:  python tools/build_airports.py
"""

import csv
import heapq
import json
import math
import os
import sys
import xml.etree.ElementTree as ET
from collections import defaultdict

HERE = os.path.dirname(os.path.abspath(__file__))
RAW = os.path.join(HERE, "rawdata")
OUT = os.path.join(HERE, "..", "backend", "airports")

AIRPORTS = {
    "KLAX": {
        "iata": "LAX", "name": "Los Angeles International", "city": "Los Angeles, USA",
        "difficulty": "Medium",
        "description": "Two pairs of parallel runways. Arrivals on the outer runways often have to cross the inner ones to reach the terminals.",
        "departureEnds": ["25R", "24L", "25L", "24R"],
        "arrivalEnds": ["25L", "24R", "25R", "24L"],
        "airlines": ["UAL", "AAL", "DAL", "SWA", "ASA", "JBU", "SKW", "QFA", "BAW", "ANA", "KAL", "DLH", "AFR", "UAE", "NKS", "AMX", "WJA", "JAL"],
    },
    "KJFK": {
        "iata": "JFK", "name": "John F. Kennedy International", "city": "New York, USA",
        "difficulty": "Hard",
        "description": "Crossing runways and a huge taxiway maze around the central terminal area.",
        "departureEnds": ["31L", "22R", "31R", "22L", "04L", "04R", "13R", "13L"],
        "arrivalEnds": ["31R", "22L", "31L", "22R", "04L", "04R", "13L", "13R"],
        "airlines": ["JBU", "DAL", "AAL", "UAL", "BAW", "AFR", "KLM", "DLH", "VIR", "UAE", "SIA", "ELY", "CPA", "QTR", "THY", "SWR", "IBE", "ANA", "ACA"],
    },
    "EGLL": {
        "iata": "LHR", "name": "London Heathrow", "city": "London, UK",
        "difficulty": "Easy",
        "description": "Two long parallel runways with terminals in between. One runway for arrivals, one for departures.",
        "departureEnds": ["27R", "27L", "09L", "09R"],
        "arrivalEnds": ["27L", "27R", "09L", "09R"],
        "airlines": ["BAW", "VIR", "AAL", "UAL", "DAL", "DLH", "AFR", "KLM", "EIN", "UAE", "QTR", "SIA", "ACA", "IBE", "SAS", "THY", "CPA", "QFA", "SWR", "AIC"],
    },
}


# ---------------------------------------------------------------- geometry

def parse_coord(s):
    """'N33 56.5332' -> 33.94222"""
    s = s.strip()
    hemi, rest = s[0], s[1:].strip()
    deg, minutes = rest.split()
    val = float(deg) + float(minutes) / 60.0
    return -val if hemi in "SW" else val


class Projection:
    def __init__(self, lat0, lon0):
        self.lat0, self.lon0 = lat0, lon0
        self.kx = 111320.0 * math.cos(math.radians(lat0))
        self.ky = 110540.0

    def xy(self, lat, lon):
        return ((lon - self.lon0) * self.kx, (lat - self.lat0) * self.ky)


def norm_ident(ident):
    ident = ident.strip().upper()
    digits = "".join(c for c in ident if c.isdigit())
    letters = "".join(c for c in ident if c.isalpha())
    return f"{int(digits):02d}{letters}"


# ---------------------------------------------------------------- loading

def load_widths():
    widths = {}
    with open(os.path.join(RAW, "runways.csv"), newline="", encoding="utf-8") as f:
        for row in csv.DictReader(f):
            if row["airport_ident"] not in AIRPORTS:
                continue
            try:
                w = float(row["width_ft"]) * 0.3048
            except ValueError:
                continue
            for k in ("le_ident", "he_ident"):
                if row[k]:
                    widths[(row["airport_ident"], norm_ident(row[k]))] = w
    return widths


def load_thresholds(icao):
    root = ET.parse(os.path.join(RAW, f"{icao}.threshold.xml")).getroot()
    runways = []
    for rw in root.findall("runway"):
        ends = []
        for th in rw.findall("threshold"):
            ends.append({
                "ident": norm_ident(th.findtext("rwy")),
                "lat": float(th.findtext("lat")),
                "lon": float(th.findtext("lon")),
                "heading": float(th.findtext("hdg-deg")),
                "displaced": float(th.findtext("displ-m") or 0),
            })
        if len(ends) == 2:
            runways.append(ends)
    return runways


def load_tower(icao):
    path = os.path.join(RAW, f"{icao}.twr.xml")
    if not os.path.exists(path):
        return None
    t = ET.parse(path).getroot().find("tower/twr")
    return float(t.findtext("lat")), float(t.findtext("lon"))


def load_groundnet(icao):
    root = ET.parse(os.path.join(RAW, f"{icao}.groundnet.xml")).getroot()
    nodes, parkings, arcs = {}, {}, []
    for p in root.iter("Parking"):
        idx = int(p.get("index"))
        parkings[idx] = {
            "id": idx,
            "lat": parse_coord(p.get("lat")),
            "lon": parse_coord(p.get("lon")),
            "heading": float(p.get("heading") or 0),
            "radius": float(p.get("radius") or 20),
            "type": p.get("type") or "gate",
            "name": (p.get("name") or "").strip(),
            "number": (p.get("number") or "").strip(),
            "pushBackRoute": int(p.get("pushBackRoute")) if p.get("pushBackRoute") not in (None, "") else None,
        }
        nodes[idx] = {"id": idx, "lat": parkings[idx]["lat"], "lon": parkings[idx]["lon"], "hold": "parking"}
    for n in root.iter("node"):
        idx = int(n.get("index"))
        nodes[idx] = {
            "id": idx,
            "lat": parse_coord(n.get("lat")),
            "lon": parse_coord(n.get("lon")),
            "hold": n.get("holdPointType") or "none",
        }
    for a in root.iter("arc"):
        arcs.append((int(a.get("begin")), int(a.get("end")), a.get("isPushBackRoute") == "1", (a.get("name") or "").strip()))
    return nodes, parkings, arcs


# ---------------------------------------------------------------- build

class Runway:
    def __init__(self, ends, width, proj):
        a, b = ends
        self.idents = (a["ident"], b["ident"])
        self.ax, self.ay = proj.xy(a["lat"], a["lon"])
        self.bx, self.by = proj.xy(b["lat"], b["lon"])
        dx, dy = self.bx - self.ax, self.by - self.ay
        self.length = math.hypot(dx, dy)
        self.ux, self.uy = dx / self.length, dy / self.length
        self.width = width
        self.hold = max(width / 2 + 35, 75.0)  # hold-short distance from centerline
        self.ends = [a, b]

    def local(self, x, y):
        """(along from end A, lateral; left of A->B is positive)"""
        rx, ry = x - self.ax, y - self.ay
        return rx * self.ux + ry * self.uy, -rx * self.uy + ry * self.ux

    def outside_metric(self, x, y):
        al, la = self.local(x, y)
        return max(abs(la) - self.width / 2, -al, al - self.length)

    def in_zone(self, x, y, margin=0.0):
        al, la = self.local(x, y)
        return -80 - margin <= al <= self.length + 80 + margin and abs(la) < self.hold + margin

    def clearly_outside(self, x, y):
        al, la = self.local(x, y)
        return abs(la) >= self.hold + 15 or al <= -100 or al >= self.length + 100

    def on_center(self, x, y):
        al, la = self.local(x, y)
        return abs(la) < self.width / 2 + 6 and -25 <= al <= self.length + 25


def build(icao, cfg, widths):
    thresholds = load_thresholds(icao)
    nodes, parkings, arcs = load_groundnet(icao)

    lats = [e["lat"] for r in thresholds for e in r]
    lons = [e["lon"] for r in thresholds for e in r]
    proj = Projection(sum(lats) / len(lats), sum(lons) / len(lons))

    runways = []
    for ends in thresholds:
        w = widths.get((icao, ends[0]["ident"])) or widths.get((icao, ends[1]["ident"])) or 45.0
        runways.append(Runway(ends, w, proj))

    for n in nodes.values():
        n["x"], n["y"] = proj.xy(n["lat"], n["lon"])

    # Undirected edges
    edges = {}
    for a, b, push, name in arcs:
        if a not in nodes or b not in nodes or a == b:
            continue
        key = (min(a, b), max(a, b))
        e = edges.setdefault(key, {"push": True, "name": ""})
        e["push"] = e["push"] and push
        if name and name != "0" and not e["name"]:
            e["name"] = name

    adj = defaultdict(set)
    for a, b in edges:
        adj[a].add(b)
        adj[b].add(a)

    # Keep the largest connected component
    seen, best = set(), set()
    for start in list(adj):
        if start in seen:
            continue
        comp, stack = set(), [start]
        while stack:
            n = stack.pop()
            if n in comp:
                continue
            comp.add(n)
            stack.extend(adj[n] - comp)
        seen |= comp
        if len(comp) > len(best):
            best = comp
    nodes = {k: v for k, v in nodes.items() if k in best}
    edges = {k: v for k, v in edges.items() if k[0] in best and k[1] in best}
    adj = defaultdict(set)
    for a, b in edges:
        adj[a].add(b)
        adj[b].add(a)

    next_id = [max(nodes) + 1]

    def add_node(x, y):
        nid = next_id[0]
        next_id[0] += 1
        nodes[nid] = {"id": nid, "x": x, "y": y, "hold": "none", "synthetic": True}
        return nid

    def add_edge(a, b, name=""):
        edges[(min(a, b), max(a, b))] = {"push": False, "name": name}
        adj[a].add(b)
        adj[b].add(a)

    # ---- runway exit/entry chains
    def chains_from(rw, start):
        """Paths from a centerline node that move steadily away from the runway
        until clearly outside the hold line."""
        results = []
        best_len = {}
        heap = [(0.0, start, [start])]
        while heap:
            dist, n, path = heapq.heappop(heap)
            if len(path) > 12 or dist > 550:
                continue
            nx_, ny_ = nodes[n]["x"], nodes[n]["y"]
            if n != start and rw.clearly_outside(nx_, ny_):
                # do not stop inside another runway's zone
                if not any(o is not rw and o.in_zone(nx_, ny_, 10) for o in runways):
                    results.append((dist, path))
                    continue
            m = rw.outside_metric(nx_, ny_)
            for nb in adj[n]:
                if nb in path or nodes[nb]["hold"] == "parking":
                    continue
                bx, by = nodes[nb]["x"], nodes[nb]["y"]
                if rw.outside_metric(bx, by) < m - 2:
                    continue  # must keep moving away
                d = dist + math.hypot(bx - nx_, by - ny_)
                if best_len.get(nb, 1e18) <= d:
                    continue
                best_len[nb] = d
                heapq.heappush(heap, (d, nb, path + [nb]))
        return results

    rw_out = []
    for rw in runways:
        center = [n for n in nodes.values() if rw.on_center(n["x"], n["y"]) and nodes[n["id"]]["hold"] != "parking"]
        all_chains = []
        for c in center:
            al, _ = rw.local(c["x"], c["y"])
            by_side = {}
            for dist, path in chains_from(rw, c["id"]):
                o = nodes[path[-1]]
                _, la = rw.local(o["x"], o["y"])
                side = 1 if la > 0 else -1
                if side not in by_side or dist < by_side[side][0]:
                    by_side[side] = (dist, path)
            for side, (dist, path) in by_side.items():
                # direction of the first leg leaving the centerline
                p1 = nodes[path[1]]
                vx, vy = p1["x"] - c["x"], p1["y"] - c["y"]
                vl = math.hypot(vx, vy) or 1
                all_chains.append({
                    "center": c["id"], "along": al, "side": side, "path": path,
                    "dirAlong": (vx * rw.ux + vy * rw.uy) / vl,
                })

        ends_out = []
        for end_i, end in enumerate(rw.ends):
            sgn = 1 if end_i == 0 else -1  # +1: direction A->B
            def from_thr(al):
                return al if end_i == 0 else rw.length - al
            thr_x = rw.ax if end_i == 0 else rw.bx
            thr_y = rw.ay if end_i == 0 else rw.by

            # Departure entry: closest usable chain to this threshold
            cands = [ch for ch in all_chains if -30 <= from_thr(ch["along"]) <= 0.35 * rw.length
                     and ch["dirAlong"] * sgn < 0.75]
            cands.sort(key=lambda ch: from_thr(ch["along"]) + 0.15 * len(ch["path"]) * 10)
            entry = None
            if cands:
                ch = cands[0]
                entry = {"center": ch["center"], "path": list(reversed(ch["path"])),
                         "fromThreshold": round(from_thr(ch["along"]), 1), "synthetic": False}
            else:
                # Synthetic entry: closest outside node near this threshold
                best = None
                for n in nodes.values():
                    if n["hold"] == "parking":
                        continue
                    al, la = rw.local(n["x"], n["y"])
                    ft = from_thr(al)
                    if -150 <= ft <= 0.3 * rw.length and rw.hold <= abs(la) <= rw.hold + 250 \
                            and not any(o is not rw and o.in_zone(n["x"], n["y"], 10) for o in runways):
                        score = max(ft, 0) + abs(la)
                        if best is None or score < best[0]:
                            best = (score, n, ft)
                if best:
                    _, n, ft = best
                    ft = max(ft, 40)
                    al = ft if end_i == 0 else rw.length - ft
                    cid = add_node(rw.ax + rw.ux * al, rw.ay + rw.uy * al)
                    add_edge(n["id"], cid)
                    entry = {"center": cid, "path": [n["id"], cid], "fromThreshold": round(ft, 1), "synthetic": True}

            # Exits for aircraft landing on this end (rolling toward the other end)
            exits = []
            for ch in all_chains:
                ft = from_thr(ch["along"])
                if 800 <= ft <= rw.length - 60 and ch["dirAlong"] * sgn > -0.25:
                    exits.append({"center": ch["center"], "path": ch["path"], "fromThreshold": round(ft, 1), "side": ch["side"]})
            exits.sort(key=lambda e: e["fromThreshold"])
            if not exits:
                far = [ch for ch in all_chains if from_thr(ch["along"]) > 0.6 * rw.length]
                far.sort(key=lambda ch: -from_thr(ch["along"]))
                for ch in far[:2]:
                    exits.append({"center": ch["center"], "path": ch["path"], "fromThreshold": round(from_thr(ch["along"]), 1), "side": ch["side"]})

            ends_out.append({
                "ident": end["ident"],
                "x": round(thr_x, 1), "y": round(thr_y, 1),
                "heading": round(end["heading"], 2),
                "displaced": end["displaced"],
                "entry": entry,
                "exits": exits,
            })
        rw_out.append({
            "id": f"{rw.idents[0]}/{rw.idents[1]}",
            "width": round(rw.width, 1),
            "length": round(rw.length, 1),
            "hold": round(rw.hold, 1),
            "ends": ends_out,
        })

    # ---- gates
    gates = []
    for p in parkings.values():
        if p["id"] not in nodes or p["type"] not in ("gate", "cargo"):
            continue
        label = p["number"] or p["name"].rstrip("-")
        prefix = p["name"].rstrip("-") if p["number"] else ""
        gates.append({
            "id": p["id"],
            "x": round(nodes[p["id"]]["x"], 1), "y": round(nodes[p["id"]]["y"], 1),
            "heading": round(p["heading"], 1),
            "radius": p["radius"],
            "type": p["type"],
            "label": label,
            "area": prefix,
            "push": p["pushBackRoute"] if p["pushBackRoute"] in nodes else None,
        })

    tower = load_tower(icao)
    xs = [n["x"] for n in nodes.values()] + [r.ax for r in runways] + [r.bx for r in runways]
    ys = [n["y"] for n in nodes.values()] + [r.ay for r in runways] + [r.by for r in runways]

    out = {
        "icao": icao,
        **{k: cfg[k] for k in ("iata", "name", "city", "difficulty", "description", "departureEnds", "arrivalEnds", "airlines")},
        "origin": {"lat": proj.lat0, "lon": proj.lon0},
        "bounds": [round(min(xs)), round(min(ys)), round(max(xs)), round(max(ys))],
        "tower": [round(v, 1) for v in proj.xy(*tower)] if tower else None,
        "runways": rw_out,
        "nodes": [[n["id"], round(n["x"], 1), round(n["y"], 1), {"parking": 2, "PushBack": 1}.get(n["hold"], 0)] for n in nodes.values()],
        "edges": [[a, b, e["name"], 1 if e["push"] else 0] for (a, b), e in edges.items()],
        "gates": gates,
        "credits": "Airport layout: FlightGear TerraSync ground network (GPL-2.0, FlightGear contributors). Runway data: OurAirports.",
    }
    return out


def download_raw():
    """Fetch the source data if tools/rawdata is missing."""
    import urllib.request
    os.makedirs(RAW, exist_ok=True)
    base = "https://raw.githubusercontent.com/terrasync/main/master/Airports"
    files = {"runways.csv": "https://raw.githubusercontent.com/davidmegginson/ourairports-data/main/runways.csv"}
    for icao in AIRPORTS:
        for kind in ("groundnet", "threshold", "twr"):
            files[f"{icao}.{kind}.xml"] = f"{base}/{icao[0]}/{icao[1]}/{icao[2]}/{icao}.{kind}.xml"
    for name, url in files.items():
        dest = os.path.join(RAW, name)
        if not os.path.exists(dest):
            print("downloading", name)
            urllib.request.urlretrieve(url, dest)


def main():
    download_raw()
    os.makedirs(OUT, exist_ok=True)
    widths = load_widths()
    for icao, cfg in AIRPORTS.items():
        data = build(icao, cfg, widths)
        with open(os.path.join(OUT, f"{icao}.json"), "w") as f:
            json.dump(data, f, separators=(",", ":"))
        print(f"{icao}: {len(data['nodes'])} nodes, {len(data['edges'])} edges, {len(data['gates'])} gates")
        for r in data["runways"]:
            for e in r["ends"]:
                ent = e["entry"]
                print(f"   {e['ident']:>4}  entry={'yes' if ent else 'NO '}"
                      f"{' (synthetic)' if ent and ent['synthetic'] else ''}"
                      f"{' @' + str(ent['fromThreshold']) + 'm' if ent else ''}  exits={len(e['exits'])}"
                      f" {[x['fromThreshold'] for x in e['exits']][:6]}")


if __name__ == "__main__":
    sys.exit(main())
