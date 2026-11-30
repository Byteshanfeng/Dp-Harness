"""Closed straight and curved walls with openings, hipped roofs, and curved ring roofs."""
import math
import bpy


def ring_part(item, segments, profile_segments=8):
    """Build a closed mesh from already validated meter-based ring parameters."""
    rx, ry, height = (v * .5 for v in item['size'])
    height *= 2
    ix, iy = rx - item['thickness'], ry - item['thickness']
    start = math.radians(item['startAngle'])
    sweep = math.radians(item['sweepAngle'])
    end = start + sweep
    full = abs(sweep - math.tau) < 1e-8
    angles = [start + sweep * i / max(3, math.ceil(segments * sweep / math.tau))
              for i in range(max(3, math.ceil(segments * sweep / math.tau)) + 1)]
    vertices, faces, indices = [], [], {}

    def vertex(x, y, z):
        key = tuple(round(v, 10) for v in (x, y, z))
        if key not in indices:
            indices[key] = len(vertices)
            vertices.append((x, y, z))
        return indices[key]

    def point(a, inner, z):
        return vertex((ix if inner else rx) * math.cos(a), (iy if inner else ry) * math.sin(a), z)

    if item['primitive'] == 'ring_roof':
        thickness = item['roofThickness']
        low, peak = -height * .5 + thickness + item['eaveLift'], height * .5
        mx, my = (rx + ix) * .5, (ry + iy) * .5
        curvature = item.get('roofCurve', 0)
        if curvature:
            top = []
            for i in range(profile_segments * 2 + 1):
                r = i / (profile_segments * 2)
                t = 1 - abs(r * 2 - 1)
                slope = (1 - curvature) * t + curvature * t * t
                z = -height * .5 + thickness + (peak + height * .5 - thickness) * slope + item['eaveLift'] * (1 - t) ** 4
                top.append((ix + (rx - ix) * r, iy + (ry - iy) * r, z))
            profile = top + [(x, y, z - thickness) for x, y, z in reversed(top)]
        else:
            profile = [(ix, iy, low), (mx, my, peak), (rx, ry, low),
                       (rx, ry, low - thickness), (mx, my, peak - thickness), (ix, iy, low - thickness)]
        rows = [[vertex(x * math.cos(a), y * math.sin(a), z) for x, y, z in profile]
                for a in (angles[:-1] if full else angles)]
        row_pairs = ([(rows[i], rows[(i + 1) % len(rows)]) for i in range(len(rows))]
                     if full else list(zip(rows, rows[1:])))
        for a, b in row_pairs:
            for j in range(len(profile)):
                k = (j + 1) % len(profile)
                faces.append((a[j], b[j], b[k], a[k]))
        if not full:
            faces.extend([tuple(reversed(rows[0])), tuple(rows[-1])])
    else:
        openings = []
        levels = [-height * .5, height * .5]
        for opening in item.get('openings', []):
            for i in range(opening['count']):
                a = math.radians(opening['angle'] + opening['step'] * i)
                a = start + (a - start) % math.tau
                tangent = math.hypot(rx * math.sin(a), ry * math.cos(a))
                half = opening['width'] / tangent * .5
                bottom = -height * .5 + opening['sill']
                top = bottom + opening['height']
                for shift in (-math.tau, 0, math.tau):
                    left, right = max(start, a + shift - half), min(end, a + shift + half)
                    if right > left:
                        openings.append((left, right, bottom, top))
                        angles.extend((left, right))
                levels.extend((bottom, top))
        angles = sorted(set(round(a, 12) for a in angles))
        levels = sorted(set(round(z, 12) for z in levels))
        if full and len(angles) > 1:
            angles = angles[:-1]
        columns = len(angles) if full else len(angles) - 1
        angle_pairs = [(angles[j], angles[(j + 1) % columns] if full else angles[j + 1]) for j in range(columns)]
        occupied = [[not any(left < (a + (b if b > a else b + math.tau)) * .5 < right and bottom < (z0 + z1) * .5 < top
                             for left, right, bottom, top in openings)
                     for a, b in angle_pairs] for z0, z1 in zip(levels, levels[1:])]
        for k, (z0, z1) in enumerate(zip(levels, levels[1:])):
            for j, (a, b) in enumerate(angle_pairs):
                if not occupied[k][j]:
                    continue
                o0, o1, o2, o3 = point(a, False, z0), point(b, False, z0), point(b, False, z1), point(a, False, z1)
                i0, i1, i2, i3 = point(a, True, z0), point(b, True, z0), point(b, True, z1), point(a, True, z1)
                faces.extend(((o0, o1, o2, o3), (i1, i0, i3, i2)))
                if k == 0 or not occupied[k - 1][j]:
                    faces.append((i0, i1, o1, o0))
                if k == len(occupied) - 1 or not occupied[k + 1][j]:
                    faces.append((o3, o2, i2, i3))
                if (not full and j == 0) or not occupied[k][(j - 1) % columns]:
                    faces.append((o0, o3, i3, i0))
                if (not full and j == columns - 1) or not occupied[k][(j + 1) % columns]:
                    faces.append((o2, o1, i1, i2))
    mesh = bpy.data.meshes.new(item['name'])
    mesh.from_pydata(vertices, [], faces)
    mesh.update()
    part = bpy.data.objects.new(item['name'], mesh)
    bpy.context.collection.objects.link(part)
    for polygon in mesh.polygons:
        polygon.use_smooth = item['primitive'] == 'ring_roof' or abs(polygon.normal.z) < .95
    return part


def hip_roof(item):
    """Build a closed four-slope roof shell, including a single apex for a zero-length ridge."""
    x, y, z = (value * .5 for value in item['size'])
    thickness = item['roofThickness']
    low = -z + thickness
    vertices = [(-x, -y, low), (x, -y, low), (x, y, low), (-x, y, low)]
    ridge = item['ridgeLength'] * .5
    if ridge:
        vertices.extend([(-ridge, 0, z), (ridge, 0, z)])
        faces = [(0, 1, 5, 4), (1, 2, 5), (2, 3, 4, 5), (3, 0, 4)]
    else:
        vertices.append((0, 0, z))
        faces = [(i, (i + 1) % 4, 4) for i in range(4)]
    count = len(vertices)
    vertices += [(vx, vy, vz - thickness) for vx, vy, vz in vertices[:count]]
    faces += [tuple(i + count for i in reversed(face)) for face in faces[:]]
    faces += [(i, i + count, (i + 1) % 4 + count, (i + 1) % 4) for i in range(4)]
    mesh = bpy.data.meshes.new(item['name'])
    mesh.from_pydata(vertices, [], faces)
    mesh.update()
    part = bpy.data.objects.new(item['name'], mesh)
    bpy.context.collection.objects.link(part)
    return part


def gable_roof(item):
    """Build a closed two-slope gable roof shell with a recessed soffit and fascia edges."""
    x, y, z = (value * .5 for value in item['size'])
    thickness = item.get('roofThickness') or min(.18, z * .28)
    low = -z + thickness
    top_verts = [(-x, -y, low), (x, -y, low), (x, y, low), (-x, y, low), (-x, 0, z), (x, 0, z)]
    bot_verts = [(vx, vy, vz - thickness) for vx, vy, vz in top_verts]
    vertices = top_verts + bot_verts
    faces = [
        (0, 1, 5, 4), (2, 3, 4, 5),
        (7, 6, 10, 11), (9, 8, 11, 10),
        (0, 6, 7, 1), (2, 8, 9, 3),
        (0, 4, 10, 6), (4, 3, 9, 10),
        (1, 7, 11, 5), (5, 11, 8, 2),
    ]
    mesh = bpy.data.meshes.new(item['name'])
    mesh.from_pydata(vertices, [], faces)
    mesh.update()
    part = bpy.data.objects.new(item['name'], mesh)
    bpy.context.collection.objects.link(part)
    return part


def wall_part(item):
    """Build a closed straight wall with through openings in local X/Z coordinates."""
    x, y, z = (value * .5 for value in item['size'])
    cuts, columns, levels = [], [-x, x], [-z, z]
    for opening in item.get('openings', []):
        for i in range(opening['count']):
            center = opening['offset'] + opening['step'] * i
            left, right = center - opening['width'] * .5, center + opening['width'] * .5
            bottom, top = -z + opening['sill'], -z + opening['sill'] + opening['height']
            cuts.append((left, right, bottom, top))
            columns.extend((left, right))
            levels.extend((bottom, top))
    columns = sorted(set(round(v, 10) for v in columns))
    levels = sorted(set(round(v, 10) for v in levels))
    occupied = [[not any(left < (a + b) * .5 < right and bottom < (lo + hi) * .5 < top
                         for left, right, bottom, top in cuts)
                 for a, b in zip(columns, columns[1:])] for lo, hi in zip(levels, levels[1:])]
    return perforated_panel(item['name'], y, columns, levels, occupied)


def window_frame(item):
    """Build one closed perimeter with shared mullions around an evenly spaced pane grid."""
    width, depth, height = item['size']
    bar = item['frameWidth']

    def boundaries(span, count):
        clear = (span - (count + 1) * bar) / count
        edges = [-span / 2]
        for index in range(count):
            start = -span / 2 + bar + index * (clear + bar)
            edges.extend((start, start + clear))
        return [*edges, span / 2]

    columns = boundaries(width, item['columns'])
    levels = boundaries(height, item['rows'])
    occupied = [[j % 2 == 0 or k % 2 == 0 for j in range(len(columns) - 1)]
                for k in range(len(levels) - 1)]
    return perforated_panel(item['name'], depth / 2, columns, levels, occupied)


def perforated_panel(name, y, columns, levels, occupied):
    """Extrude occupied cells, sharing vertices and omitting internal faces."""
    vertices, faces, indices = [], [], {}

    def vertex(vx, vy, vz):
        key = (vx, vy, vz)
        if key not in indices:
            indices[key] = len(vertices)
            vertices.append(key)
        return indices[key]

    for k, (lo, hi) in enumerate(zip(levels, levels[1:])):
        for j, (left, right) in enumerate(zip(columns, columns[1:])):
            if not occupied[k][j]:
                continue
            a, b, c, d = [vertex(vx, -y, vz) for vx, vz in [(left, lo), (right, lo), (right, hi), (left, hi)]]
            e, f, g, h = [vertex(vx, y, vz) for vx, vz in [(left, lo), (right, lo), (right, hi), (left, hi)]]
            faces.extend(((a, b, c, d), (f, e, h, g)))
            if k == 0 or not occupied[k - 1][j]:
                faces.append((e, f, b, a))
            if k == len(occupied) - 1 or not occupied[k + 1][j]:
                faces.append((d, c, g, h))
            if j == 0 or not occupied[k][j - 1]:
                faces.append((a, d, h, e))
            if j == len(occupied[k]) - 1 or not occupied[k][j + 1]:
                faces.append((c, b, f, g))
    mesh = bpy.data.meshes.new(name)
    mesh.from_pydata(vertices, [], faces)
    mesh.update()
    part = bpy.data.objects.new(name, mesh)
    bpy.context.collection.objects.link(part)
    return part
