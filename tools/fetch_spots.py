"""Bake the named places inside a map into public/maps/<id>/spots.json: what a time trial starts and ends at.

Source: OpenStreetMap via the Overpass API  (c) OpenStreetMap contributors, ODbL.
Stations, parks, schools, public buildings, shops and sights that have a name. Only spots.json is written, so edited
maps stay as they are.

Output: [[x, z, name], ...] in local metres (x = east, z = south), the same frame as map.json.
Run:  python tools/fetch_spots.py [map id ...]   (no id: every map in public/maps/index.json)
"""
import json, math, os, sys, time

from fetch_tolls import HALF, M_LAT, MAPS, centre, fetch

WANTED = [
    '["railway"="station"]',
    '["leisure"~"^(park|stadium|sports_centre|golf_course|marina)$"]',
    '["tourism"~"^(attraction|museum|gallery|hotel|viewpoint|aquarium|zoo|theme_park)$"]',
    '["historic"]',
    '["amenity"~"^(school|kindergarten|university|college|hospital|clinic|library|townhall|police|fire_station|post_office|'
    'community_centre|place_of_worship|theatre|cinema|fuel|bank|restaurant|cafe|fast_food|marketplace)$"]',
    '["shop"~"^(supermarket|convenience|department_store|mall|doityourself)$"]',
]


def box(map_id):
    lat, lon = centre(map_id)
    dlat, dlon = HALF / M_LAT, HALF / (111320.0 * math.cos(math.radians(lat)))
    return f'{lat - dlat},{lon - dlon},{lat + dlat},{lon + dlon}'


def main():
    ids = sys.argv[1:]
    if not ids:
        with open(os.path.join(MAPS, 'index.json'), encoding='utf-8') as f:
            ids = [m['id'] for m in json.load(f)]
    for start in range(0, len(ids), 6):  # a few maps to a request
        batch = ids[start:start + 6]
        parts = ''.join(f'nwr["name"]{w}({box(i)});' for i in batch for w in WANTED)
        elements = fetch(f'[out:json][timeout:120];({parts});out center tags;')
        for i in batch:
            lat0, lon0 = centre(i)
            m_lon = 111320.0 * math.cos(math.radians(lat0))
            out, seen = [], set()
            for e in elements:
                at = e.get('center', e)
                x, z = (at['lon'] - lon0) * m_lon, -(at['lat'] - lat0) * M_LAT
                name = e.get('tags', {}).get('name', '').strip()
                if not name or abs(x) > HALF or abs(z) > HALF or (name, round(x / 50), round(z / 50)) in seen:
                    continue
                seen.add((name, round(x / 50), round(z / 50)))
                out.append([round(x, 1), round(z, 1), name])
            out.sort()
            with open(os.path.join(MAPS, i, 'spots.json'), 'w', encoding='utf-8') as f:
                json.dump(out, f, ensure_ascii=False, separators=(',', ':'))
            print(i, len(out), 'spots', flush=True)
        time.sleep(2)  # go easy on a shared server


if __name__ == '__main__':
    main()
