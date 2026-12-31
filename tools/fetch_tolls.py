"""Bake the toll gates on the expressways inside a map into public/maps/<id>/tolls.json.

Source: OpenStreetMap via the Overpass API  (c) OpenStreetMap contributors, ODbL.
Toll booths (barrier=toll_booth, one for each lane) and ETC gantries (highway=toll_gantry) standing on a motorway or
trunk road; those of car parks and the like are left out. Only tolls.json is written, so edited maps stay as they are.

Output: [[x, z, name, gantry], ...] in local metres (x = east, z = south), the same frame as map.json.
Run:  python tools/fetch_tolls.py [map id ...]   (no id: every map in public/maps/index.json)
"""
import json, math, os, sys, time, urllib.parse, urllib.request

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
MAPS = os.path.join(ROOT, 'public', 'maps')
M_LAT = 110920.0
HALF = 1000.0  # half the side of a map, as in cells.py


def centre(map_id):
    lat, lon = map_id[1:].split('_')
    return int(lat) / 1e5, int(lon) / 1e5


def query(ids):
    parts = []
    for i in ids:
        lat, lon = centre(i)
        dlat, dlon = HALF / M_LAT, HALF / (111320.0 * math.cos(math.radians(lat)))
        box = f'{lat - dlat},{lon - dlon},{lat + dlat},{lon + dlon}'
        parts.append(f'node["barrier"="toll_booth"]({box});node["highway"="toll_gantry"]({box});')
    return f'[out:json][timeout:90];({"".join(parts)})->.t;way(bn.t)["highway"~"^(motorway|trunk)"]->.w;(node.t(w.w););out body;'


def fetch(q):
    body = urllib.parse.urlencode({'data': q}).encode()
    for attempt in range(5):
        for host in ['https://overpass-api.de/api/interpreter', 'https://overpass.private.coffee/api/interpreter']:
            try:
                req = urllib.request.Request(host, data=body, headers={'User-Agent': 'open-world-map-baker/1.0'})
                raw = urllib.request.urlopen(req, timeout=150).read()
                if raw[:1] == b'{':
                    return json.loads(raw)['elements']
            except Exception as ex:  # noqa
                print('overpass', host, ex)
        time.sleep(5 + attempt * 10)
    raise RuntimeError('Overpass unavailable')


def main():
    ids = sys.argv[1:]
    if not ids:
        with open(os.path.join(MAPS, 'index.json'), encoding='utf-8') as f:
            ids = [m['id'] for m in json.load(f)]
    nodes = fetch(query(ids))
    for i in ids:
        lat0, lon0 = centre(i)
        m_lon = 111320.0 * math.cos(math.radians(lat0))
        out = []
        for n in nodes:
            x, z = (n['lon'] - lon0) * m_lon, -(n['lat'] - lat0) * M_LAT
            if abs(x) > HALF - 5 or abs(z) > HALF - 5:
                continue
            tags = n.get('tags', {})
            out.append([round(x, 1), round(z, 1), tags.get('name', ''), 1 if tags.get('highway') == 'toll_gantry' else 0])
        out.sort(key=lambda t: (t[0], t[1]))
        path = os.path.join(MAPS, i, 'tolls.json')
        # no file for a map without one, unless an old one has to be emptied
        if out or os.path.exists(path):
            with open(path, 'w', encoding='utf-8') as f:
                json.dump(out, f, ensure_ascii=False, separators=(',', ':'))
            print(i, len(out), 'toll gates')


if __name__ == '__main__':
    main()
