"""Bake the road tunnels inside a map into public/maps/<id>/tunnels.json.

Source: OpenStreetMap via the Overpass API  (c) OpenStreetMap contributors, ODbL.
fetch_map.py leaves tunnels out of map.json; the game adds these to the road network as it loads (src/world/tunnels.ts).
Only tunnels.json is written, so edited maps stay as they are. Roads for cars only.

Output: [[class, width x 10, oneway, name, [x, z, ...] in decimetres], ...], the classes and the frame of map.json.
Run:  python tools/fetch_tunnels.py [map id ...]   (no id: every map in public/maps/index.json)
"""
import json, math, os, sys

from fetch_tolls import HALF, M_LAT, MAPS, centre, fetch

# class and default width, as in fetch_map.py
CLASSES = {
    'motorway': (7, 10), 'motorway_link': (7, 7), 'trunk': (0, 9), 'primary': (0, 9), 'secondary': (1, 8),
    'tertiary': (2, 6.5), 'trunk_link': (2, 5), 'primary_link': (2, 5), 'secondary_link': (2, 5),
    'tertiary_link': (2, 5), 'unclassified': (3, 5), 'residential': (3, 4.5), 'living_street': (3, 4.5), 'service': (4, 3),
}


def box(map_id):
    lat, lon = centre(map_id)
    dlat, dlon = HALF / M_LAT, HALF / (111320.0 * math.cos(math.radians(lat)))
    return f'{lat - dlat},{lon - dlon},{lat + dlat},{lon + dlon}'


def clip(pts):
    """The parts of a line inside the map, cut at its edge."""
    parts, part = [], []
    for (x0, z0), (x1, z1) in zip(pts, pts[1:]):
        t0, t1 = 0.0, 1.0
        for p, q in ((x0 - x1, x0 + HALF), (x1 - x0, HALF - x0), (z0 - z1, z0 + HALF), (z1 - z0, HALF - z0)):
            if p == 0:
                if q < 0:
                    t1 = -1.0
            elif p < 0:
                t0 = max(t0, q / p)
            else:
                t1 = min(t1, q / p)
        if t0 >= t1:
            continue
        at = lambda t: (x0 + (x1 - x0) * t, z0 + (z1 - z0) * t)
        if not part:
            part = [at(t0)]
        part.append(at(t1))
        if t1 < 1:
            parts.append(part)
            part = []
    if part:
        parts.append(part)
    return parts


def width_of(hw, t):
    cls, width = CLASSES[hw]
    try:
        lanes = int(str(t.get('lanes', '0')).split(';')[0])
    except ValueError:
        lanes = 0
    if cls == 7:
        if lanes:
            width = max(width if lanes >= 2 else 4, lanes * 3.1 + 1.2)
    elif lanes:
        width = lanes * 3.0 + 0.6
    elif hw in ('trunk', 'primary', 'secondary', 'tertiary') and t.get('oneway') in ('yes', '-1', '1'):
        width = {0: 7, 1: 6.5, 2: 6}[cls]
    return cls, width


def bake(map_id, elements):
    lat0, lon0 = centre(map_id)
    m_lon = 111320.0 * math.cos(math.radians(lat0))
    nodes = {e['id']: ((e['lon'] - lon0) * m_lon, -(e['lat'] - lat0) * M_LAT) for e in elements if e['type'] == 'node'}
    ways = {e['id']: e for e in elements if e['type'] == 'way'}  # the same way may come with two maps
    ways = [w for w in ways.values() if w.get('tags', {}).get('highway') in CLASSES
            and not (w['tags']['highway'] == 'service' and w['tags'].get('access') in ('private', 'no'))]
    use = {}
    for w in ways:
        for k, n in enumerate(w['nodes']):
            use[n] = use.get(n, 0) + (2 if k in (0, len(w['nodes']) - 1) else 1)
    out = []
    for w in ways:
        t = w['tags']
        cls, width = width_of(t['highway'], t)
        ids = [n for n in w['nodes'] if n in nodes]
        if t.get('oneway') == '-1':
            ids.reverse()
        oneway = 1 if t.get('oneway') in ('yes', '-1', '1') or (cls == 7 and t.get('oneway') != 'no') else 0
        start = 0
        for k in range(1, len(ids)):  # cut at the junctions
            if use[ids[k]] > 1 or k == len(ids) - 1:
                for part in clip([nodes[n] for n in ids[start:k + 1]]):
                    if sum(math.dist(a, b) for a, b in zip(part, part[1:])) >= 1:
                        out.append([cls, round(width * 10), oneway, t.get('name', ''), [round(v * 10) for p in part for v in p]])
                start = k
    out.sort(key=lambda e: e[4])
    return out


def main():
    ids = sys.argv[1:]
    if not ids:
        with open(os.path.join(MAPS, 'index.json'), encoding='utf-8') as f:
            ids = [m['id'] for m in json.load(f)]
    ways = ''.join(f'way["highway"]["tunnel"="yes"]({box(i)});' for i in ids)
    elements = fetch(f'[out:json][timeout:90];({ways});out body;>;out skel qt;')
    for i in ids:
        lat0, lon0 = centre(i)
        m_lon = 111320.0 * math.cos(math.radians(lat0))
        out = bake(i, elements)
        path = os.path.join(MAPS, i, 'tunnels.json')
        # no file for a map without one, unless an old one has to be emptied
        if out or os.path.exists(path):
            with open(path, 'w', encoding='utf-8') as f:
                json.dump(out, f, ensure_ascii=False, separators=(',', ':'))
            length = sum(sum(math.dist(e[4][k:k + 2], e[4][k + 2:k + 4]) for k in range(0, len(e[4]) - 2, 2)) for e in out) / 10
            print(i, len(out), 'tunnel pieces', round(length), 'm')


if __name__ == '__main__':
    main()
