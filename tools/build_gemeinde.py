#!/usr/bin/env python3
"""Baut die große Spielwelt für Farbball Pinnow: die ganze Gemeinde Pinnow innerhalb ihrer Grenze.

Die Welt liegt in 250-m-Kacheln unter data/gemeinde/. Der Browser lädt nur die Kacheln rund um den
Spieler und zeichnet sie in der Ferne gröber. Die 100 m um die Dorfstraße 2 kommen weiter aus
data/dorfstrasse-2.json (fein, mit Gras, Zaun, Laternen usw.); hier wird diese Mitte ausgelassen.

Je Kachel (JSON):
  - Gelände: Höhen auf einem 2-m-Raster (126 x 126 Punkte, cm, base64 int16) aus dem DGM1
  - Bodenart je Rasterpunkt (base64 uint8) aus Luftbild, nDOM, DGM und OSM-Gewässern; das Luftbild
    selbst wird nicht gezeigt
  - Häuser aus LoD2 mit echten Dachformen, Dachfarbe aus dem Luftbild
  - Bäume und Büsche aus dem nDOM (Kronenspitzen)
  - Straßen und Wege aus OpenStreetMap als Linien mit Breite und Belag
meta.json: Ursprung, Kachelliste, die Gemeindegrenze (OSM-Relation 449934), Ortsnamen, Karte (map.png).

Quellen: © GeoBasis-DE/M-V 2026 (DGM1, nDOM, LoD2, DOP), Grenze und Straßen © OpenStreetMap-Mitwirkende (ODbL).
Aufruf:  python3 tools/build_gemeinde.py [--cache DIR]
"""
import argparse
import base64
import io
import json
import math
import os
import urllib.request
import xml.etree.ElementTree as ET
import zipfile

import numpy as np
import tifffile
from lxml import etree
from PIL import Image, ImageDraw
from pyproj import Transformer
from scipy import ndimage
from shapely import contains_xy, prepare
from shapely import transform as shp_transform
from shapely.geometry import LineString, MultiPolygon, Point, Polygon, box, shape
from shapely.ops import polygonize, unary_union

from build_data import NS, ring_points, triangulate

E0, N0 = 271563.0, 5944819.0          # Dorfstraße 2 = Ursprung (wie data/dorfstrasse-2.json)
BASE = 27.0                           # m ü. NHN, entspricht y = 0
CORE_R = 100.0                        # Mitte aus dorfstrasse-2.json
RELATION = 449934                     # OSM: Gemeinde Pinnow (Landkreis Ludwigslust-Parchim)
MARGIN = 150.0                        # Gelände über die Grenze hinaus (nur zum Sehen)
TILE = 250                            # m
STEP = 2                              # m Rasterabstand
NP = TILE // STEP + 1                 # Punkte je Kachelseite
SRC = 2000                            # Quellkacheln der Geodaten: 2 km

URLS = {
    "dgm": "https://www.geodaten-mv.de/dienste/dgm_download?index=4&dataset=ca268792-s2q1-4a39-b34c-9ec5bf9a4469&file=dgm1_33_{e}_{n}_2_gtiff.tif",
    "ndom": "https://www.geodaten-mv.de/dienste/ndom_download?index=0&dataset=66b85dc1-404c-4fab-b652-d2501962912c&file=ndom_33_{e}_{n}_2_gtiff.tif",
    "lod2": "https://www.geodaten-mv.de/dienste/gebaeude_download?index=0&dataset=8397b554-5cb9-4274-8be8-c20490d9a6e8&file=lod2_33_{e}_{n}_2_gml.zip",
    "dop": "https://www.geodaten-mv.de/dienste/adv_dop?SERVICE=WMS&VERSION=1.3.0&REQUEST=GetMap&LAYERS=mv_dop&STYLES="
           "&CRS=EPSG:25833&BBOX={x0},{y0},{x1},{y1}&WIDTH={px}&HEIGHT={px}&FORMAT=image/png",
    "grenze": "https://nominatim.openstreetmap.org/lookup?osm_ids=R{rel}&format=json&polygon_geojson=1",
    "osm": "https://api.openstreetmap.org/api/0.6/map?bbox={w},{s},{e},{n}",
}

# Bodenarten (Index = Wert im Raster; Farben stehen in js/gemeinde.js)
GRASS, MEADOW, FIELD, SAND, PAVED, FOREST, WATER, REED, GREENFIELD = range(9)

# Straßen: Art -> (Breite m, Belag) ; Belag 0 Asphalt, 1 Pflaster, 2 Sand/Feldweg, 3 Erdweg/Pfad
ROADS = {
    "motorway": (11, 0), "motorway_link": (6, 0), "trunk": (8, 0), "primary": (7, 0), "primary_link": (5, 0),
    "secondary": (6.5, 0), "tertiary": (5.5, 0), "unclassified": (4.5, 0), "residential": (4.5, 0),
    "living_street": (4, 1), "service": (3.2, 0), "track": (3, 2), "path": (1.4, 3), "footway": (1.6, 1),
    "cycleway": (2, 0), "steps": (1.6, 1), "bridleway": (2, 3),
}
PAVED_SURF = {"asphalt": 0, "paved": 0, "concrete": 0, "concrete:lanes": 0, "concrete:plates": 0,
              "paving_stones": 1, "cobblestone": 1, "unhewn_cobblestone": 1, "sett": 1, "grass_paver": 1,
              "compacted": 2, "gravel": 2, "fine_gravel": 2, "sand": 2, "unpaved": 2,
              "ground": 3, "dirt": 3, "grass": 3, "earth": 3, "wood": 1, "metal": 0}


def fetch(url, path):
    if not os.path.exists(path):
        print("lade", url[:110])
        req = urllib.request.Request(url, headers={"User-Agent": "pinnowwalk/0.3 (Spielwelt)"})
        with urllib.request.urlopen(req, timeout=600) as r, open(path + ".part", "wb") as f:
            f.write(r.read())
        os.replace(path + ".part", path)
    return path


def loc(e, n):
    return e - E0, N0 - n


def b64(a):
    return base64.b64encode(np.ascontiguousarray(a).tobytes()).decode()


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--cache", default=os.path.join(os.path.dirname(__file__), "cache", "gemeinde"))
    ap.add_argument("--out", default=os.path.join(os.path.dirname(__file__), "..", "data", "gemeinde"))
    a = ap.parse_args()
    os.makedirs(a.cache, exist_ok=True)
    os.makedirs(a.out, exist_ok=True)
    to_utm = Transformer.from_crs(4326, 25833, always_xy=True)
    to_ll = Transformer.from_crs(25833, 4326, always_xy=True)

    # ---------- Grenze ----------
    gj = json.load(open(fetch(URLS["grenze"].format(rel=RELATION), os.path.join(a.cache, "grenze.json"))))[0]["geojson"]
    border = shp_transform(shape(gj), lambda xy: np.column_stack(to_utm.transform(xy[:, 0], xy[:, 1])))
    if isinstance(border, MultiPolygon):
        border = max(border.geoms, key=lambda g: g.area)
    outer = border.buffer(MARGIN)
    prepare(outer)
    print("Gemeinde %.2f km², Grenze %.1f km" % (border.area / 1e6, border.length / 1000))
    x0, y0, x1, y1 = outer.bounds
    ge0, gn1 = math.floor(x0 / TILE) * TILE, math.ceil(y1 / TILE) * TILE     # Nordwest-Ecke des Rasters
    nx, ny = math.ceil((x1 - ge0) / TILE), math.ceil((gn1 - y0) / TILE)
    W, H = nx * TILE, ny * TILE
    print("Raster", nx, "x", ny, "Kacheln")

    # ---------- Mosaike (1 m) ----------
    dgm = np.full((H, W), np.nan, np.float32)
    ndom = np.zeros((H, W), np.float32)
    lod_zips = []
    for se in range((ge0 // SRC) * SRC, ge0 + W, SRC):
        for sn in range(((gn1 - H) // SRC) * SRC, gn1, SRC):
            key = f"{se // 1000}_{sn // 1000}"
            # Ausschnitt Quelle -> Mosaik
            c0, c1 = max(se, ge0), min(se + SRC, ge0 + W)
            r0, r1 = max(sn, gn1 - H), min(sn + SRC, gn1)       # Nordwerte
            if c0 >= c1 or r0 >= r1:
                continue
            src = (slice(sn + SRC - r1, sn + SRC - r0), slice(c0 - se, c1 - se))
            dst = (slice(gn1 - r1, gn1 - r0), slice(c0 - ge0, c1 - ge0))
            d = tifffile.imread(fetch(URLS["dgm"].format(e=se // 1000, n=sn // 1000), os.path.join(a.cache, f"dgm_{key}.tif"))).astype(np.float32)
            d[(d < -50) | (d > 500)] = np.nan
            dgm[dst] = d[src]
            n = tifffile.imread(fetch(URLS["ndom"].format(e=se // 1000, n=sn // 1000), os.path.join(a.cache, f"ndom_{key}.tif"))).astype(np.float32)
            n[~np.isfinite(n) | (n > 60) | (n < 0)] = 0
            ndom[dst] = n[src]
            lod_zips.append(fetch(URLS["lod2"].format(e=se // 1000, n=sn // 1000), os.path.join(a.cache, f"lod2_{key}.zip")))
    bad = ~np.isfinite(dgm)
    if bad.any():
        idx = ndimage.distance_transform_edt(bad, return_distances=False, return_indices=True)
        dgm = dgm[tuple(idx)]

    def px(e, n):
        return np.clip(np.asarray(n * 0 + gn1 - n, float), 0, H - 1), np.clip(np.asarray(e - ge0, float), 0, W - 1)

    def height(e, n):
        """bilinear zwischen den Pixelmitten"""
        r, c = gn1 - np.asarray(n, float) - 0.5, np.asarray(e, float) - ge0 - 0.5
        r = np.clip(r, 0, H - 1.001); c = np.clip(c, 0, W - 1.001)
        r0, c0 = np.floor(r).astype(int), np.floor(c).astype(int)
        dr, dc = r - r0, c - c0
        return (dgm[r0, c0] * (1 - dc) * (1 - dr) + dgm[r0, c0 + 1] * dc * (1 - dr) +
                dgm[r0 + 1, c0] * (1 - dc) * dr + dgm[r0 + 1, c0 + 1] * dc * dr)

    # ---------- Luftbild (nur für Bodenart und Dachfarbe) ----------
    dop = np.zeros((H // 2, W // 2, 3), np.uint8)
    for ke in range(ge0 // 1000 * 1000, ge0 + W, 1000):
        for kn in range((gn1 - H) // 1000 * 1000, gn1, 1000):
            p = fetch(URLS["dop"].format(x0=ke, y0=kn, x1=ke + 1000, y1=kn + 1000, px=500), os.path.join(a.cache, f"dop_{ke}_{kn}.png"))
            img = np.asarray(Image.open(p).convert("RGB"))
            c0, c1 = max(ke, ge0), min(ke + 1000, ge0 + W)
            r0, r1 = max(kn, gn1 - H), min(kn + 1000, gn1)
            if c0 >= c1 or r0 >= r1:
                continue
            dop[(gn1 - r1) // 2:(gn1 - r0) // 2, (c0 - ge0) // 2:(c1 - ge0) // 2] = \
                img[(kn + 1000 - r1) // 2:(kn + 1000 - r0) // 2, (c0 - ke) // 2:(c1 - ke) // 2]
    # Luftbild für die Dachfarben: 0,5-m-Auflösung je Haus nachladen wäre genauer; 2 m reichen für den Grundton

    # ---------- OpenStreetMap ----------
    lo0, la0 = to_ll.transform(x0, y0)
    lo1, la1 = to_ll.transform(x1, y1)
    osm = ET.parse(fetch(URLS["osm"].format(w=round(lo0 - 0.002, 4), s=round(la0 - 0.002, 4), e=round(lo1 + 0.002, 4), n=round(la1 + 0.002, 4)),
                         os.path.join(a.cache, "osm.xml"))).getroot()
    nodes = {nd.get("id"): to_utm.transform(float(nd.get("lon")), float(nd.get("lat"))) for nd in osm.iter("node")}
    ways = {}
    roads, water_polys, places = [], [], []
    for w in osm.iter("way"):
        pts = [nodes[nd.get("ref")] for nd in w.iter("nd") if nd.get("ref") in nodes]
        t = {x.get("k"): x.get("v") for x in w.iter("tag")}
        ways[w.get("id")] = pts
        hw = t.get("highway")
        if hw in ROADS and len(pts) >= 2 and t.get("tunnel") != "yes":
            width, surf = ROADS[hw]
            surf = PAVED_SURF.get(t.get("surface"), surf)
            if hw == "track" and t.get("tracktype") == "grade1":
                surf = 0
            roads.append((LineString(pts), width, surf, t.get("bridge") == "yes" or t.get("layer", "0") not in ("0", "-1")))
        if (t.get("natural") == "water" or t.get("landuse") in ("reservoir", "basin")) and len(pts) >= 4 and pts[0] == pts[-1]:
            water_polys.append(Polygon(pts))
    for r in osm.iter("relation"):
        t = {x.get("k"): x.get("v") for x in r.iter("tag")}
        if t.get("natural") == "water" and t.get("type") == "multipolygon":
            lines = [LineString(ways[m.get("ref")]) for m in r.iter("member")
                     if m.get("type") == "way" and m.get("role") == "outer" and len(ways.get(m.get("ref"), [])) >= 2]
            water_polys += list(polygonize(unary_union(lines)))
    for nd in osm.iter("node"):
        t = {x.get("k"): x.get("v") for x in nd.iter("tag")}
        if t.get("place") in ("village", "hamlet", "isolated_dwelling") and "name" in t:
            e, n = nodes[nd.get("id")]
            if outer.contains(Point(e, n)):
                x, z = loc(e, n)
                places.append({"name": t["name"], "x": round(x, 1), "z": round(z, 1), "kind": t["place"]})
    water = unary_union([p.buffer(0) for p in water_polys]) if water_polys else Polygon()
    print("Straßen", len(roads), "Gewässer", len(water_polys), "Orte", [p["name"] for p in places])

    # ---------- Häuser ----------
    core = Point(E0, N0).buffer(CORE_R, 64)
    houses = []                                # (Kachel, dict)
    foot_img = Image.new("L", (W, H), 0)
    fd = ImageDraw.Draw(foot_img)
    seen = set()
    for zp in lod_zips:
        with zipfile.ZipFile(zp) as zf:
            for nm in zf.namelist():
                if not nm.lower().endswith(".gml"):
                    continue
                root = etree.parse(io.BytesIO(zf.read(nm)))
                for b in root.iter("{%s}Building" % NS["bldg"]):
                    bid = b.get("{http://www.opengis.net/gml}id")
                    grounds = [ring_points(g.find("gml:exterior/gml:LinearRing", NS)) for g in b.findall(".//bldg:GroundSurface//gml:Polygon", NS)]
                    if not grounds or bid in seen:
                        continue
                    seen.add(bid)
                    gp = np.vstack(grounds)
                    c = Point(gp[:, 0].mean(), gp[:, 1].mean())
                    if not outer.contains(c):
                        continue
                    for g in grounds:
                        fd.polygon([(e - ge0, gn1 - n) for e, n, _ in g], fill=255)
                    if core.contains(c):
                        continue                         # steht schon in dorfstrasse-2.json
                    parts = {}
                    for kind, key in (("RoofSurface", "roof"), ("WallSurface", "wall")):
                        tri = []
                        for p in b.findall(".//bldg:%s//gml:Polygon" % kind, NS):
                            try:
                                t = triangulate(p)
                            except Exception:
                                t = None
                            if t is not None:
                                for e, n, z in t.reshape(-1, 3):
                                    x, zz = loc(e, n)
                                    tri += [round(float(x), 2), round(float(z - BASE), 2), round(float(zz), 2)]
                        parts[key] = tri
                    if not parts["roof"] or not parts["wall"]:
                        continue
                    big = max(grounds, key=lambda g: Polygon(g[:, :2]).area)
                    foot = [[round(float(v), 2) for v in loc(e, n)] for e, n, _ in big]
                    ti, tj = int((c.x - ge0) // TILE), int((gn1 - c.y) // TILE)
                    houses.append(((ti, tj), {"id": bid, "roof": parts["roof"], "wall": parts["wall"], "foot": foot,
                                              "roofTone": roof_tone(dop, Polygon(big[:, :2]), ge0, gn1),
                                              "wallTone": wall_tone(bid, Polygon(big[:, :2]).area)}))
    foot = np.array(foot_img) > 0
    print("Häuser", len(houses))

    # ---------- Bodenart (2-m-Raster an den Rasterpunkten) ----------
    hg = dgm[::2, ::2]                                         # 2-m-Werte, Pixel (0,0) = Nordwest-Ecke
    flat = ndimage.maximum_filter(dgm, 3)[::2, ::2] - ndimage.minimum_filter(dgm, 3)[::2, ::2]
    veg = ndimage.maximum_filter(ndom * ~ndimage.binary_dilation(foot, iterations=2), 3)[::2, ::2]
    cls = classify(dop.astype(np.float32), veg, flat)
    # OSM-Gewässer genauer als das Luftbild
    if not water.is_empty:
        wimg = Image.new("L", (W // 2, H // 2), 0)
        wd = ImageDraw.Draw(wimg)
        for pg in (water.geoms if hasattr(water, "geoms") else [water]):
            wd.polygon([((e - ge0) / 2, (gn1 - n) / 2) for e, n in pg.exterior.coords], fill=255)
            for hole in pg.interiors:
                wd.polygon([((e - ge0) / 2, (gn1 - n) / 2) for e, n in hole.coords], fill=0)
        wm = np.array(wimg) > 0
        cls[wm] = WATER
        shore = ndimage.binary_dilation(cls == WATER, iterations=2) & (cls != WATER) & (cls <= MEADOW)
        cls[shore] = REED

    # Straßen und Wege in die Bodenart eintragen (dort wächst kein Gras)
    rimg = Image.new("L", (W // 2, H // 2), 0)
    rd = ImageDraw.Draw(rimg)
    for line, width, surf, _ in sorted(roads, key=lambda r: -r[2]):
        rd.line([((e - ge0) / 2, (gn1 - n) / 2) for e, n in line.coords], fill=1 + surf, width=max(1, round(width / 2)))
    rm = np.array(rimg)
    cls[(rm == 1) | (rm == 2)] = PAVED
    cls[(rm == 3) | (rm == 4)] = SAND

    # ---------- Bäume und Büsche aus dem nDOM ----------
    nd = ndom.copy()
    nd[ndimage.binary_dilation(foot, iterations=2)] = 0
    sm = ndimage.gaussian_filter(nd, 1.2)
    peak = (sm == ndimage.maximum_filter(sm, 7)) & (sm >= 3.5)
    tr_r, tr_c = np.nonzero(peak)
    bush = (sm == ndimage.maximum_filter(sm, 5)) & (sm >= 1.0) & (sm < 3.5) & (ndimage.maximum_filter(nd, 9) < 4)
    bu_r, bu_c = np.nonzero(bush)
    print("Bäume", len(tr_r), "Büsche", len(bu_r))

    # ---------- Kacheln ----------
    os.makedirs(a.out, exist_ok=True)
    for f in os.listdir(a.out):
        if f.startswith("t_"):
            os.remove(os.path.join(a.out, f))
    by_tile = {}
    for k, h in houses:
        by_tile.setdefault(k, []).append(h)
    tiles = []
    rng = np.random.default_rng(7)
    for tj in range(ny):
        for ti in range(nx):
            te, tn = ge0 + ti * TILE, gn1 - tj * TILE
            tb = box(te, tn - TILE, te + TILE, tn)
            if not tb.intersects(outer):
                continue
            ee = te + np.arange(NP) * STEP
            nn = tn - np.arange(NP) * STEP
            E, N = np.meshgrid(ee, nn)
            hgt = height(E, N)
            hq = np.round((hgt - BASE) * 100).astype("<i2")
            r0, c0 = (gn1 - tn) // 2, (te - ge0) // 2
            cc = np.full((NP, NP), MEADOW, np.uint8)
            sub = cls[r0:r0 + NP, c0:c0 + NP]
            cc[:sub.shape[0], :sub.shape[1]] = sub
            cc[~contains_xy(outer, E, N)] = 255                 # außerhalb des Randstreifens: nichts zeichnen
            # Straßen der Kachel
            rl = []
            for line, width, surf, bridge in roads:
                if not line.intersects(tb):
                    continue
                part = line.intersection(tb.buffer(1.0)).difference(core.buffer(-1.5))
                for seg in getattr(part, "geoms", [part]):
                    if seg.geom_type != "LineString" or seg.length < 0.5:
                        continue
                    seg = seg.intersection(outer)
                    for s2 in getattr(seg, "geoms", [seg]):
                        if s2.geom_type != "LineString" or s2.length < 0.5:
                            continue
                        pts = [list(map(lambda v: round(float(v), 2), loc(e, n))) for e, n in s2.coords]
                        rl.append([width, surf, 1 if bridge else 0, pts])
            # Bäume: [x, z, Boden, Kronenunterkante, Höhe, Radius]
            trees = []
            sel = (tr_r >= gn1 - tn) & (tr_r < gn1 - tn + TILE) & (tr_c >= te - ge0) & (tr_c < te - ge0 + TILE)
            for r, c in zip(tr_r[sel], tr_c[sel]):
                e, n = ge0 + c + 0.5, gn1 - r - 0.5
                if core.contains(Point(e, n)) or not outer.contains(Point(e, n)):
                    continue
                top = float(nd[r, c])
                g = float(height(e, n)) - BASE
                rad = float(np.clip(0.2 * top + 0.8 + rng.uniform(-0.4, 0.4), 1.4, 5.5))
                x, z = loc(e, n)
                trees.append([round(x, 1), round(z, 1), round(g, 2), round(top * rng.uniform(0.25, 0.4), 1), round(top, 1), round(rad, 1)])
            bushes = []
            sel = (bu_r >= gn1 - tn) & (bu_r < gn1 - tn + TILE) & (bu_c >= te - ge0) & (bu_c < te - ge0 + TILE)
            for r, c in zip(bu_r[sel], bu_c[sel]):
                e, n = ge0 + c + 0.5, gn1 - r - 0.5
                if core.contains(Point(e, n)) or not outer.contains(Point(e, n)):
                    continue
                x, z = loc(e, n)
                bushes.append([round(x, 1), round(z, 1), round(float(height(e, n)) - BASE, 2), round(float(nd[r, c]), 1)])
            name = f"{ti}_{tj}"
            data = {"i": ti, "j": tj, "x": round(te - E0, 2), "z": round(N0 - tn, 2), "h": b64(hq), "c": b64(cc),
                    "houses": by_tile.get((ti, tj), []), "trees": trees, "bushes": bushes, "roads": rl}
            with open(os.path.join(a.out, f"t_{name}.json"), "w") as f:
                json.dump(data, f, separators=(",", ":"))
            inside = tb.intersects(border)
            tiles.append([ti, tj, 1 if inside else 0])
    print("Kacheln", len(tiles))

    # ---------- Karte (4 m je Pixel) ----------
    pal = np.array(PALETTE_MAP, np.uint8)
    mp = Image.fromarray(pal[cls[::2, ::2]])
    md = ImageDraw.Draw(mp)
    k = 1 / 4
    for line, width, surf, _ in roads:
        if line.intersects(outer):
            md.line([((e - ge0) * k, (gn1 - n) * k) for e, n in line.coords], fill=(250, 246, 236) if surf <= 1 else (214, 196, 150),
                    width=max(1, round(width * k * 1.6)))
    fimg = Image.fromarray(np.where(foot[::4, ::4], 255, 0).astype(np.uint8))
    mp.paste((96, 92, 90), (0, 0), fimg)
    # außerhalb der Grenze blass
    mask = Image.new("L", mp.size, 110)
    ImageDraw.Draw(mask).polygon([((e - ge0) * k, (gn1 - n) * k) for e, n in border.exterior.coords], fill=0)
    mp.paste((236, 238, 240), (0, 0), mask)
    ImageDraw.Draw(mp).line([((e - ge0) * k, (gn1 - n) * k) for e, n in border.exterior.coords], fill=(208, 69, 58), width=3)
    mp.save(os.path.join(a.out, "map.png"), optimize=True)

    simple = border.simplify(1.5)
    meta = {
        "crs": "EPSG:25833", "origin": [E0, N0], "base": BASE, "tile": TILE, "step": STEP, "n": NP,
        "nw": [round(ge0 - E0, 2), round(N0 - gn1, 2)], "nx": nx, "ny": ny, "core": CORE_R, "margin": MARGIN,
        "tiles": tiles, "border": [[round(x, 2), round(z, 2)] for x, z in (loc(e, n) for e, n in simple.exterior.coords[:-1])],
        "places": places, "map": {"file": "map.png", "mpp": 4},
        "area": round(border.area / 1e6, 2), "name": "Gemeinde Pinnow",
        "attribution": "© GeoBasis-DE/M-V 2026 (DGM1, nDOM, LoD2, DOP)",
        "attributionOsm": "Grenze und Straßen © OpenStreetMap-Mitwirkende (ODbL)",
    }
    with open(os.path.join(a.out, "meta.json"), "w") as f:
        json.dump(meta, f, separators=(",", ":"), ensure_ascii=False)
    print("fertig")


PALETTE_MAP = [(126, 170, 84), (150, 178, 96), (176, 150, 110), (214, 198, 150), (170, 168, 160),
               (62, 104, 60), (92, 140, 196), (110, 150, 96), (140, 184, 92)]


def roof_tone(dop, pg, ge0, gn1):
    pg = pg.buffer(-0.8) if not pg.buffer(-0.8).is_empty else pg
    bx0, by0, bx1, by1 = pg.bounds
    vals = []
    for e in np.arange(bx0, bx1, 1.0):
        for n in np.arange(by0, by1, 1.0):
            if pg.contains(Point(e, n)):
                r, c = int((gn1 - n) / 2), int((e - ge0) / 2)
                if 0 <= r < dop.shape[0] and 0 <= c < dop.shape[1]:
                    vals.append(dop[r, c])
    if not vals:
        return "grey"
    r, g, b = np.median(np.array(vals, float), 0)
    return "tile" if r >= g + 15 and r >= b + 15 else ("dark" if r + g + b < 300 else "grey")


def wall_tone(bid, area):
    """Wie auf den Fotos: viele rote Klinkerhäuser, dazu helle Putzhäuser; kleine Schuppen oft aus Holz."""
    seed = 0
    for ch in bid:
        seed = (seed * 33 + ord(ch)) & 0xFFFFFFFF
    u = (seed % 1000) / 1000
    if area < 30:
        return "timber" if u < 0.45 else None
    return "brick" if u < 0.4 else ("plaster" if u < 0.6 else None)


def classify(dop, veg, flat):
    """Bodenart je 2-m-Zelle aus Luftbildfarbe, Bewuchshöhe und Ebenheit (Wasser ist im DGM ganz eben)."""
    r, g, b = dop[..., 0], dop[..., 1], dop[..., 2]
    bright = (r + g + b) / 3
    sat = dop.max(2) - dop.min(2)
    cls = np.full(veg.shape, GRASS, np.uint8)
    cls[(g >= r) & (bright > 110)] = GREENFIELD
    cls[(r > g + 3) & (bright <= 150)] = FIELD
    cls[(r > g) & (bright > 150)] = SAND
    cls[(sat < 14) & (bright > 125)] = PAVED
    cls[(r >= g - 2) & (r <= g + 6) & (bright > 95) & (bright <= 150) & (sat >= 14)] = MEADOW
    cls[veg >= 2.5] = FOREST
    # Wasser kommt nur aus OSM: dunkle, ebene Äcker sähen sonst wie Teiche aus
    votes = np.stack([ndimage.uniform_filter((cls == k).astype(np.float32), 3) for k in range(9)])
    return votes.argmax(0).astype(np.uint8)


if __name__ == "__main__":
    main()
