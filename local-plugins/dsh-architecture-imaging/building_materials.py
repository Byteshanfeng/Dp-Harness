"""Self-contained architectural PBR materials with generated, packed image maps."""
import math
import random
import bpy


# One repeating elevation tile contains 16 bays across eight floors.
BAYS, FLOORS = 16, 8


def add_window_light(mat, shader, resolution, coverage):
    """Pack a deterministic room-light map with ceiling glow, depth gradient and mullion lines."""
    rng = random.Random(1729)
    rooms = []
    for _ in range(FLOORS):
        row = []
        while len(row) < BAYS:
            occupied = rng.random() < coverage
            level = rng.uniform(.48, 1) if occupied else 0
            warmth = rng.uniform(.36, .86)
            partition = rng.uniform(.35, .65) if occupied and rng.random() < .35 else -1
            for _ in range(min(BAYS - len(row), rng.randint(1, 4))):
                brightness = level * rng.uniform(.82, 1)
                row.append((brightness, brightness * (.64 + warmth * .32), brightness * warmth, partition))
        rooms.extend(row)
    pixels = []
    for y in range(resolution):
        row, v = divmod((y + .5) * FLOORS / resolution, 1)
        for x in range(resolution):
            col, u = divmod((x + .5) * BAYS / resolution, 1)
            room = rooms[int(row) * BAYS + int(col)]
            # Keep a dark spandrel, jambs, subtle ceiling strip, depth gradient and interior partition shadow.
            if v < .20 or v > .94 or u < .055 or u > .945:
                gain = 0
            else:
                depth = .52 + .48 * ((v - .20) / .74) ** .72
                ceiling = 1.24 if .83 < v < .91 and .10 < u < .90 else 1
                desk = 1.14 if .24 < v < .36 and .22 < u < .78 else 1
                blind = .89 + .11 * math.sin(v * math.tau * 18) if v > .52 else 1
                divider = .32 if room[3] > 0 and abs(u - room[3]) < .024 and v < .84 else 1
                mullion = .45 if abs(u - .5) < .014 else 1
                gain = depth * ceiling * desk * blind * divider * mullion
            pixels.extend((min(1, room[0] * gain), min(1, room[1] * gain), min(1, room[2] * gain), 1))
    image = bpy.data.images.new(mat.name + '-room-light', width=resolution, height=resolution)
    image.pixels.foreach_set(pixels)
    image.pack()
    texture = mat.node_tree.nodes.new('ShaderNodeTexImage')
    texture.image = image
    mat.node_tree.links.new(texture.outputs['Color'], shader.inputs['Emission Color'])
    shader.inputs['Emission Strength'].default_value = 3.2


def material_for(item, resolution, cache):
    """Share equal materials, pack albedo and normal images, and retain editable shaders."""
    kind = item.get('material', 'plain')
    light = item.get('windowLight')
    roughness = item.get('roughness', {'photovoltaic': .24, 'glass': .08, 'metal': .26, 'tile': .34, 'wood': .5, 'stone': .58, 'concrete': .68, 'plaster': .74}.get(kind, .78))
    metallic = item.get('metallic', {'metal': .88, 'photovoltaic': .32, 'glass': .08}.get(kind, .38 if light else 0))
    opacity = item.get('opacity', .32 if kind == 'glass' and not light else 1)
    key = (kind, tuple(item['color']), roughness, metallic, opacity, light['coverage'] if light else None)
    if key in cache:
        return cache[key]
    mat = bpy.data.materials.new(f'{kind}-{len(cache) + 1}')
    mat.use_nodes = True
    mat.diffuse_color = (*item['color'], opacity)
    nodes = mat.node_tree.nodes
    shader = nodes.get('Principled BSDF')
    shader.inputs['Base Color'].default_value = (*item['color'], opacity)
    shader.inputs['Roughness'].default_value = roughness
    shader.inputs['Metallic'].default_value = metallic
    shader.inputs['Alpha'].default_value = opacity
    if kind in ('glass', 'photovoltaic', 'tile', 'metal') and 'Coat Weight' in shader.inputs:
        shader.inputs['Coat Weight'].default_value = .6 if kind in ('glass', 'photovoltaic') else .25
        shader.inputs['Coat Roughness'].default_value = .06 if kind in ('glass', 'photovoltaic') else .2
    if light:
        add_window_light(mat, shader, resolution, light['coverage'])
    elif kind == 'glass':
        shader.inputs['Transmission Weight'].default_value = .72
        shader.inputs['IOR'].default_value = 1.5
    if opacity < 1:
        mat.surface_render_method = 'DITHERED'
    if kind not in ('plain', 'glass'):
        size = resolution
        heights = []
        for y in range(size):
            for x in range(size):
                u, v = x / size, y / size
                noise = (math.sin(x * 127.1 + y * 311.7) * 43758.5453) % 1
                fine = (math.sin(x * 269.5 + y * 183.3) * 19753.1357) % 1
                h = .48 + (noise - .5) * .08
                if kind == 'wood':
                    h += .22 * math.sin(u * math.tau * 24 + 2 * math.sin(v * math.tau * 2)) + (fine - .5) * .05
                elif kind == 'tile':
                    h += .26 * math.cos(u * math.tau * 8)
                    if v * 6 % 1 < .055:
                        h -= .28
                elif kind == 'stone':
                    row = int(v * 5)
                    if v * 5 % 1 < .045 or (u * 4 + row * .5) % 1 < .045:
                        h -= .32
                    else:
                        h += .06 * math.sin(u * math.tau * 3 + row * 1.7)
                elif kind == 'concrete':
                    # Architectural board-formed / tie-hole concrete panels.
                    if u * 2 % 1 < .018 or v * 2 % 1 < .018:
                        h -= .24
                    tie_u, tie_v = (u * 4) % 1 - .5, (v * 4) % 1 - .5
                    if math.hypot(tie_u, tie_v) < .038:
                        h -= .26
                    h += .04 * math.sin(v * math.tau * 16) + (fine - .5) * .06
                elif kind == 'plaster':
                    h += .045 * math.sin(u * math.tau * 7) * math.cos(v * math.tau * 7) + (fine - .5) * .05
                elif kind == 'metal':
                    # Brushed anodised / cladding seam detail.
                    h += .035 * math.sin(u * math.tau * 32)
                    if u * 4 % 1 < .014:
                        h -= .16
                elif kind == 'photovoltaic':
                    # Monocrystalline solar cell grid with busbars and frame border.
                    cu, cv = (u * 6) % 1, (v * 10) % 1
                    if u < .02 or u > .98 or v < .02 or v > .98:
                        h += .22
                    elif cu < .045 or cv < .045:
                        h -= .18
                    elif abs(cu - .33) < .015 or abs(cu - .67) < .015:
                        h += .08
                elif kind == 'earth':
                    h += .09 * math.sin(v * math.tau * 12 + .4 * math.sin(u * math.tau)) + (fine - .5) * .05
                heights.append(h)
        albedo, normals, rough = [], [], []
        for y in range(size):
            for x in range(size):
                h = heights[y * size + x]
                if kind == 'photovoltaic':
                    variation = 1.45 if h > .62 else (1.18 if h < .35 else .88 + h * .22)
                elif kind == 'metal':
                    variation = .92 + h * .16
                else:
                    variation = .82 + h * .32
                albedo.extend((*[min(1, c * variation) for c in item['color']], opacity))
                dx = (heights[y * size + (x + 1) % size] - heights[y * size + (x - 1) % size]) * 1.4
                dy = (heights[((y + 1) % size) * size + x] - heights[((y - 1) % size) * size + x]) * 1.4
                scale = 1 / math.sqrt(dx * dx + dy * dy + 1)
                normals.extend((.5 - dx * scale * .5, .5 - dy * scale * .5, .5 + scale * .5, 1))
                r = min(1, max(.04, roughness + (h - .5) * (.18 if kind != 'photovoltaic' else -.22)))
                rough.extend((r, r, r, 1))
        for suffix, pixels, socket in [('color', albedo, 'Base Color'), ('normal', normals, None), ('roughness', rough, 'Roughness')]:
            image = bpy.data.images.new(f'{mat.name}-{suffix}', width=size, height=size, alpha=True)
            if suffix != 'color':
                image.colorspace_settings.name = 'Non-Color'
            image.pixels.foreach_set(pixels)
            image.pack()
            tex = nodes.new('ShaderNodeTexImage')
            tex.image = image
            if socket:
                mat.node_tree.links.new(tex.outputs['Color'], shader.inputs[socket])
            else:
                normal = nodes.new('ShaderNodeNormalMap')
                mat.node_tree.links.new(tex.outputs['Color'], normal.inputs['Color'])
                mat.node_tree.links.new(normal.outputs['Normal'], shader.inputs['Normal'])
    cache[key] = mat
    return mat


def texture_coordinates(part, item):
    """Use meter-scaled UVs so a long wall does not stretch one texture over its length."""
    mesh = part.data
    uv = mesh.uv_layers.get('UVMap') or mesh.uv_layers.new(name='UVMap')
    ring = item['primitive'].startswith('ring_')
    rx, ry = item['size'][0] * .5, item['size'][1] * .5
    light = item.get('windowLight')
    if light:
        # Project the world origin into this pane's axes so repeated floors share a grid,
        # while distinct elevations stagger whole bays/floors so parallel towers do not look cloned.
        px, py, pz = item['position']
        angle = math.radians(item['rotation'])
        stagger_bays = int(abs(round(px * 3.7 + py * 5.3))) % BAYS
        stagger_floors = int(abs(round(px * 1.9 - py * 2.3))) % FLOORS
        ox = px * math.cos(angle) + py * math.sin(angle) + stagger_bays * light['bayWidth']
        oy = -px * math.sin(angle) + py * math.cos(angle) + stagger_bays * light['bayWidth']
        oz = pz + stagger_floors * light['floorHeight']
    for polygon in mesh.polygons:
        axis = max(range(3), key=lambda i: abs(polygon.normal[i]))
        reference = math.atan2(polygon.center.y / ry, polygon.center.x / rx) if ring else 0
        for index in polygon.loop_indices:
            v = mesh.vertices[mesh.loops[index].vertex_index].co
            if light:
                along = v.y + oy if axis == 0 else v.x + ox
                uv.data[index].uv = ((along / (BAYS * light['bayWidth']),
                                      (v.z + oz) / (FLOORS * light['floorHeight']))
                                     if axis != 2 else (.5 / BAYS, .05 / FLOORS))
            elif ring:
                angle = math.atan2(v.y / ry, v.x / rx)
                # A face crossing atan2's seam must not stretch a full circumference of texture.
                angle = reference + (angle - reference + math.pi) % math.tau - math.pi
                uv.data[index].uv = (angle * (rx + ry) * .25, v.z * .5 if axis != 2 else math.hypot(v.x, v.y) * .5)
            else:
                uv.data[index].uv = ((v.y if axis == 0 else v.x) * .5, (v.y if axis == 2 else v.z) * .5)
