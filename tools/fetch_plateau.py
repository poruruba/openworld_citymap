"""Replace the buildings of a saved map with those of PLATEAU (3D city models of MLIT): footprints and measured heights.

Source: PLATEAU (Project PLATEAU, Ministry of Land, Infrastructure, Transport and Tourism), LOD1-level data only.
Only cities that have published their models are covered. Downloads are cached in tools/.cache/plateau/.
Where PLATEAU has no building at all (outside the cities that published), those of the map stay.
The map as it was is kept in map_backups/<id>/before_plateau/, and map.json notes the date under "plateau".
A map changed this way has to credit PLATEAU wherever it is shown or passed on.

Run:  python tools/fetch_plateau.py <map id>   (a map that has been downloaded already)
"""
import datetime, json, math, os, shutil, sys
import xml.etree.ElementTree as ET
import requests

from cells import ID, OUT  # the map named by the first argument
from fetch_map import area2, clean_ring, pip

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CACHE = os.path.join(ROOT, 'tools', '.cache', 'plateau')
CATALOG = 'https://api.plateauview.mlit.go.jp/datacatalog/citygml/m:'
BLDG = '{http://www.opengis.net/citygml/building/2.0}'
GML = '{http://www.opengis.net/gml}'


def mesh_code(lat, lon):
    """The third-level (about 1 km) Japanese standard mesh a point is in."""
    y, x = lat * 1.5, lon - 100
    p, u = int(y), int(x)
    y, x = (y - p) * 8, (x - u) * 8
    q, v = int(y), int(x)
    r, w = int((y - q) * 10), int((x - v) * 10)
    return f'{p}{u}{q}{v}{r}{w}'


def meshes(south, west, north, east):
    lats = [south + (north - south) * i / 8 for i in range(9)]
    lons = [west + (east - west) * i / 8 for i in range(9)]
    return sorted({mesh_code(a, o) for a in lats for o in lons})


def download(url):
    path = os.path.join(CACHE, url.rsplit('/', 1)[1])
    if not os.path.exists(path):
        with requests.get(url, stream=True, timeout=120) as r:
            r.raise_for_status()
            with open(path + '.part', 'wb') as f:
                for chunk in r.iter_content(1 << 20):
                    f.write(chunk)
        os.replace(path + '.part', path)
    return path


def outline_of(el):
    """The footprint element that belongs to this building or part itself, if there is one."""
    outline = el.find(BLDG + 'lod0RoofEdge')
    return el.find(BLDG + 'lod0FootPrint') if outline is None else outline


def height_of(el):
    height = float(el.findtext(BLDG + 'measuredHeight') or -1)
    if height <= 0:  # not measured: take it from the block model
        solid = el.find(BLDG + 'lod1Solid')
        zs = [float(v) for s in (solid.iter(GML + 'posList') if solid is not None else []) for v in s.text.split()[2::3]]
        height = max(zs) - min(zs) if zs else -1
    return height


def buildings_in(path):
    """(height in metres, [(lat, lon), ...]) for every footprint in one CityGML file."""
    context = ET.iterparse(path, events=('start', 'end'))
    _, root = next(context)
    for event, el in context:
        if event != 'end' or el.tag != BLDG + 'Building':
            continue
        # large complexes (towers on a podium) are recorded as parts, each with its own outline and height
        parts = [q for q in el.iter(BLDG + 'BuildingPart') if outline_of(q) is not None]
        for unit in parts or [el]:
            outline, height = outline_of(unit), height_of(unit)
            if height <= 0:
                height = height_of(el)
            if height > 0 and outline is not None:
                for ring in outline.iter(GML + 'exterior'):
                    v = [float(t) for s in ring.iter(GML + 'posList') for t in s.text.split()]
                    yield height, list(zip(v[0::3], v[1::3]))
        root.clear()  # these files are far too big to keep


def on_road(buildings, edges):
    """Indices of the buildings that sit on a carriageway (the same rule as fetch_map.py)."""
    cell, index, dropped = 24.0, {}, set()
    for bi, (_, p) in enumerate(buildings):
        xs, zs = [q[0] for q in p], [q[1] for q in p]
        bb = (min(xs), min(zs), max(xs), max(zs))
        for cx in range(int(bb[0] // cell), int(bb[2] // cell) + 1):
            for cz in range(int(bb[1] // cell), int(bb[3] // cell) + 1):
                index.setdefault((cx, cz), []).append((bi, bb))
    for e in edges:
        if not e[4]:  # not for cars
            continue
        half = e[3] / 10 / 2 * (0.8 if e[5] else 0.45)
        p = [(e[7][i] / 10, e[7][i + 1] / 10) for i in range(0, len(e[7]), 2)]
        for (ax, az), (bx, bz) in zip(p, p[1:]):
            dx, dz = bx - ax, bz - az
            seg = math.hypot(dx, dz)
            if seg < 0.01:
                continue
            nx, nz = -dz / seg, dx / seg
            for s in range(int(seg / 2.5) + 1):
                f = min(1.0, s * 2.5 / seg)
                for off in (-half, 0, half):
                    x, z = ax + dx * f + nx * off, az + dz * f + nz * off
                    for bi, bb in index.get((int(x // cell), int(z // cell)), []):
                        if bi not in dropped and bb[0] <= x <= bb[2] and bb[1] <= z <= bb[3] and pip(x, z, buildings[bi][1]):
                            dropped.add(bi)
    return dropped


NEAR = 60.0  # metres: a building with no PLATEAU building this close is where PLATEAU has no data


def not_covered(old, found):
    """Those of `old` ([height, flat outline]) that no PLATEAU footprint stands for."""
    centre = lambda p: (sum(q[0] for q in p) / len(p), sum(q[1] for q in p) / len(p))
    centres, shapes = {}, {}
    for _, p in found:
        x, z = centre(p)
        centres.setdefault((int(x // NEAR), int(z // NEAR)), []).append((x, z))
        xs, zs = [q[0] for q in p], [q[1] for q in p]
        for i in range(int(min(xs) // NEAR), int(max(xs) // NEAR) + 1):
            for j in range(int(min(zs) // NEAR), int(max(zs) // NEAR) + 1):
                shapes.setdefault((i, j), []).append(p)
    kept = []
    for h, flat in old:
        p = [(flat[i] / 10, flat[i + 1] / 10) for i in range(0, len(flat), 2)]
        x, z = centre(p)
        i, j = int(x // NEAR), int(z // NEAR)
        around = [c for a in (-1, 0, 1) for b in (-1, 0, 1) for c in centres.get((i + a, j + b), [])]
        if any(math.hypot(x - cx, z - cz) <= NEAR or pip(cx, cz, p) for cx, cz in around):
            continue
        if not any(pip(x, z, g) for g in shapes.get((i, j), [])):
            kept.append([h, flat])
    return kept


def main():
    file = os.path.join(OUT, 'map.json')
    if not os.path.exists(file):
        sys.exit('この地図はまだダウンロードされていません')
    with open(file, encoding='utf-8') as f:
        data = json.load(f)
    if data.get('plateau'):
        sys.exit('この地図には PLATEAU を適用済みです')
    lat0, lon0 = data['origin']
    hx, hz, m_lat, m_lon = data['hx'], data['hz'], data['mLat'], data['mLon']
    os.makedirs(CACHE, exist_ok=True)

    urls = {}
    for code in meshes(lat0 - hz / m_lat, lon0 - hx / m_lon, lat0 + hz / m_lat, lon0 + hx / m_lon):
        r = requests.get(CATALOG + code, timeout=60)
        r.raise_for_status()
        for city in r.json().get('cities', []):
            for item in city.get('files', {}).get('bldg', []):
                urls[item['url']] = city['cityName']
    if not urls:
        sys.exit('この範囲の PLATEAU の建物データはありません')

    found = []
    for n, url in enumerate(sorted(urls), 1):
        print(f'{n}/{len(urls)} {urls[url]} {url.rsplit("/", 1)[1]}', flush=True)
        for height, ring in buildings_in(download(url)):
            p = clean_ring([((lon - lon0) * m_lon, -(lat - lat0) * m_lat) for lat, lon in ring])
            if not p or area2(p) / 2 < 12:
                continue
            cx, cz = sum(q[0] for q in p) / len(p), sum(q[1] for q in p) / len(p)
            if abs(cx) <= hx and abs(cz) <= hz:
                found.append((round(min(height, 320), 1), p))

    dropped = on_road(found, data['edges'])
    kept = [b for i, b in enumerate(found) if i not in dropped]
    if not kept:
        sys.exit('建物が 1 つも得られなかったので、地図は変えていません')

    # the map as it is now is what to go back to; an earlier copy (of a map since downloaded again) is set aside
    backup = os.path.join(ROOT, 'map_backups', ID, 'before_plateau')
    os.makedirs(backup, exist_ok=True)
    saved = os.path.join(backup, 'map.json')
    if os.path.exists(saved):
        os.replace(saved, os.path.join(backup, 'map.previous.json'))
    shutil.copy(file, saved)
    old = data['buildings']

    # Where a PLATEAU building had to go because a road runs through it (station complexes, bridging blocks),
    # keep what the map had there before, which was drawn clear of the roads.
    gone = [found[i][1] for i in dropped]
    stay = [p for _, p in kept]
    restored = []
    for h, flat in old:
        p = [(flat[i] / 10, flat[i + 1] / 10) for i in range(0, len(flat), 2)]
        cx, cz = sum(q[0] for q in p) / len(p), sum(q[1] for q in p) / len(p)
        if any(pip(cx, cz, g) for g in gone) and not any(pip(cx, cz, k) for k in stay):
            restored.append([h, flat])

    before = len(data['buildings'])
    outside = not_covered(old, found)
    taken = {tuple(flat) for _, flat in restored}
    outside = [b for b in outside if tuple(b[1]) not in taken]
    data['buildings'] = [[round(h * 10), [round(v * 10) for q in p for v in q]] for h, p in kept] + restored + outside
    data['plateau'] = datetime.date.today().isoformat()
    data['named'] = []
    with open(file, 'w', encoding='utf-8') as f:
        json.dump(data, f, ensure_ascii=False, separators=(',', ':'))
    print(f'buildings {before} -> {len(data["buildings"])} (on roads {len(dropped)}, kept from before {len(restored)}, outside PLATEAU {len(outside)}), '
          f'tallest {max(h for h, _ in kept)} m, map.json {os.path.getsize(file) // 1024} KB')


if __name__ == '__main__':
    main()
