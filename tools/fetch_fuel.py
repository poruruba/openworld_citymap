"""Bake the filling stations inside a map into public/maps/<id>/fuel.json (see src/world/Fuel.ts).

Source: OpenStreetMap via the Overpass API  (c) OpenStreetMap contributors, ODbL.
Only fuel.json is written, so edited maps stay as they are.

Output: [[x, z, name, brand, [x, z, ...] outline of the lot if mapped as an area], ...] in local metres
(x = east, z = south), the same frame as map.json.
Run:  python tools/fetch_fuel.py [map id ...]   (no id: every map in public/maps/index.json)
"""
import json, math, os, sys

from fetch_tolls import HALF, M_LAT, MAPS, centre, fetch


def query(ids):
    parts = []
    for i in ids:
        lat, lon = centre(i)
        dlat, dlon = HALF / M_LAT, HALF / (111320.0 * math.cos(math.radians(lat)))
        parts.append(f'nwr["amenity"="fuel"]({lat - dlat},{lon - dlon},{lat + dlat},{lon + dlon});')
    return f'[out:json][timeout:90];({"".join(parts)});out tags geom;'


def main():
    ids = sys.argv[1:]
    if not ids:
        with open(os.path.join(MAPS, 'index.json'), encoding='utf-8') as f:
            ids = [m['id'] for m in json.load(f)]
    found = fetch(query(ids))
    for i in ids:
        lat0, lon0 = centre(i)
        m_lon = 111320.0 * math.cos(math.radians(lat0))
        local = lambda p: (round((p['lon'] - lon0) * m_lon, 1), round(-(p['lat'] - lat0) * M_LAT, 1))
        out = []
        for e in found:
            if e['type'] == 'node':
                points, outline = [local(e)], []
            else:
                # a way has its points; a relation those of its members
                geometry = e.get('geometry') or [p for m in e.get('members', []) if m.get('role') == 'outer' for p in m.get('geometry', [])]
                if not geometry:
                    continue
                points = [local(p) for p in geometry]
                if len(points) > 1 and points[0] == points[-1]:
                    points.pop()
                outline = [v for p in points for v in p]
            x = round(sum(p[0] for p in points) / len(points), 1)
            z = round(sum(p[1] for p in points) / len(points), 1)
            if abs(x) > HALF - 10 or abs(z) > HALF - 10:
                continue
            tags = e.get('tags', {})
            out.append([x, z, tags.get('name', ''), tags.get('brand', ''), outline])
        out.sort(key=lambda t: (t[0], t[1]))
        path = os.path.join(MAPS, i, 'fuel.json')
        # no file for a map without one, unless an old one has to be emptied
        if out or os.path.exists(path):
            with open(path, 'w', encoding='utf-8') as f:
                json.dump(out, f, ensure_ascii=False, separators=(',', ':'))
            print(i, len(out), 'filling stations', flush=True)


if __name__ == '__main__':
    main()
