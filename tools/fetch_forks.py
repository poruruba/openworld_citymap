"""Bake where the expressway carriageways inside a map lead to into public/maps/<id>/forks.json, for the signs
before they part (see src/world/Forks.ts).

Source: OpenStreetMap via the Overpass API  (c) OpenStreetMap contributors, ODbL.
Only forks.json is written, so edited maps stay as they are.

Output: {"ways": [[destination, road name, [x, z, ...]], ...], "junctions": [[x, z, name], ...]} in local metres
(x = east, z = south), the same frame as map.json. The points of a way run the way it is driven.
Run:  python tools/fetch_forks.py [map id ...]   (no id: every map in public/maps/index.json)
"""
import json, math, os, sys, time

from fetch_tolls import HALF, M_LAT, MAPS, centre, fetch

MARGIN = 100.0  # a little outside the map too, for the roads that leave it


def destination(tags):
    d = tags.get('destination') or tags.get('destination:forward') or ''
    if not d:
        d = ';'.join(p for lane in tags.get('destination:lanes', '').split('|') for p in lane.split(';'))
    return ';'.join(dict.fromkeys(p.strip() for p in d.split(';') if p.strip()))


def bake(i):
    lat0, lon0 = centre(i)
    m_lon = 111320.0 * math.cos(math.radians(lat0))
    r = HALF + MARGIN
    box = f'{lat0 - r / M_LAT},{lon0 - r / m_lon},{lat0 + r / M_LAT},{lon0 + r / m_lon}'
    found = fetch(f'[out:json][timeout:90];(way["highway"~"^(motorway|motorway_link)$"]({box});'
                  f'node["highway"="motorway_junction"]({box}););out body geom;')
    local = lambda p: (round((p['lon'] - lon0) * m_lon, 1), round(-(p['lat'] - lat0) * M_LAT, 1))
    ways, junctions = [], []
    for e in found:
        tags = e.get('tags', {})
        if e['type'] == 'way':
            points = [local(p) for p in e['geometry']]
            if tags.get('oneway') == '-1':
                points.reverse()
            ways.append([destination(tags), tags.get('name', ''), [v for p in points for v in p]])
        elif tags.get('name'):
            junctions.append([*local(e), tags['name']])
    path = os.path.join(MAPS, i, 'forks.json')
    # no file for a map without an expressway, unless an old one has to be emptied
    if ways or os.path.exists(path):
        with open(path, 'w', encoding='utf-8') as f:
            json.dump({'ways': ways, 'junctions': junctions}, f, ensure_ascii=False, separators=(',', ':'))
        print(i, len(ways), 'ways,', sum(1 for w in ways if w[0]), 'with a destination,', len(junctions), 'junctions')


def main():
    ids = sys.argv[1:]
    if not ids:
        with open(os.path.join(MAPS, 'index.json'), encoding='utf-8') as f:
            ids = [m['id'] for m in json.load(f)]
    for i in ids:
        bake(i)
        if len(ids) > 1:
            time.sleep(2)  # go easy on the public server


if __name__ == '__main__':
    main()
