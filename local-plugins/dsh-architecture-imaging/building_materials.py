"""Self-contained architectural PBR materials with generated, packed image maps."""
import math
import bpy


def material_for(item, resolution, cache):
    """Share equal materials, pack albedo and normal images, and retain editable shaders."""
    kind = item.get('material', 'plain')
    roughness = item.get('roughness', {'glass': .12, 'metal': .28, 'tile': .38, 'wood': .55}.get(kind, .8))
    metallic = item.get('metallic', .85 if kind == 'metal' else 0)
    opacity = item.get('opacity', .28 if kind == 'glass' else 1)
    key = (kind, tuple(item['color']), roughness, metallic, opacity)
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
    if kind == 'glass':
        shader.inputs['Transmission Weight'].default_value = .65
        shader.inputs['IOR'].default_value = 1.45
    if opacity < 1:
        mat.surface_render_method = 'DITHERED'
    if kind not in ('plain', 'glass', 'metal'):
        size = resolution
        heights = []
        for y in range(size):
            for x in range(size):
                u, v = x / size, y / size
                noise = (math.sin(x * 127.1 + y * 311.7) * 43758.5453) % 1
                h = .45 + noise * .1
                if kind == 'wood':
                    h += .2 * math.sin(u * math.tau * 24 + 2 * math.sin(v * math.tau * 2))
                elif kind == 'tile':
                    h += .25 * math.cos(u * math.tau * 8)
                    if v * 5 % 1 < .05:
                        h -= .25
                elif kind == 'stone':
                    row = int(v * 5)
                    if v * 5 % 1 < .045 or (u * 4 + row * .5) % 1 < .045:
                        h -= .3
                elif kind == 'earth':
                    h += .08 * math.sin(v * math.tau * 12 + .4 * math.sin(u * math.tau))
                heights.append(h)
        albedo, normals, rough = [], [], []
        for y in range(size):
            for x in range(size):
                h = heights[y * size + x]
                variation = .82 + h * .3
                albedo.extend((*[min(1, c * variation) for c in item['color']], opacity))
                dx = heights[y * size + (x + 1) % size] - heights[y * size + (x - 1) % size]
                dy = heights[((y + 1) % size) * size + x] - heights[((y - 1) % size) * size + x]
                scale = 1 / math.sqrt(dx * dx + dy * dy + 1)
                normals.extend((.5 - dx * scale * .5, .5 - dy * scale * .5, .5 + scale * .5, 1))
                r = min(1, max(0, roughness + (h - .5) * .15))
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
    for polygon in mesh.polygons:
        axis = max(range(3), key=lambda i: abs(polygon.normal[i]))
        reference = math.atan2(polygon.center.y / ry, polygon.center.x / rx) if ring else 0
        for index in polygon.loop_indices:
            v = mesh.vertices[mesh.loops[index].vertex_index].co
            if ring:
                angle = math.atan2(v.y / ry, v.x / rx)
                # A face crossing atan2's seam must not stretch a full circumference of texture.
                angle = reference + (angle - reference + math.pi) % math.tau - math.pi
                uv.data[index].uv = (angle * (rx + ry) * .25, v.z * .5 if axis != 2 else math.hypot(v.x, v.y) * .5)
            else:
                uv.data[index].uv = ((v.y if axis == 0 else v.x) * .5, (v.y if axis == 2 else v.z) * .5)
