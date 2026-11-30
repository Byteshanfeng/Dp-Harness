"""Create independently editable architectural parts from validated meter-based primitives."""
import json
import math
import sys
from pathlib import Path

import bpy
import bmesh
from mathutils import Vector

sys.path.insert(0, str(Path(__file__).parent))
from building_geometry import ring_part, hip_roof, gable_roof, wall_part, window_frame
from building_materials import material_for, texture_coordinates

spec = json.loads(Path(sys.argv[sys.argv.index('--') + 1]).read_text())
output = Path(spec['output'])
bpy.ops.object.select_all(action='SELECT')
bpy.ops.object.delete(use_global=False)
parts = []
vertices = 0
triangles = 0
non_manifold = 0
volume = 0
materials = {}
for item in spec['objects']:
    size = item['size']
    if item['primitive'].startswith('ring_'):
        part = ring_part(item, spec.get('curveSegments', 96), spec.get('roofProfileSegments', 8))
        bpy.context.view_layer.objects.active = part
        part.select_set(True)
    elif item['primitive'] == 'box':
        bpy.ops.mesh.primitive_cube_add(size=1)
        part = bpy.context.object
        part.scale = size
    elif item['primitive'] == 'ellipsoid':
        bpy.ops.mesh.primitive_uv_sphere_add(segments=32, ring_count=16, radius=.5)
        part = bpy.context.object
        part.scale = size
        for polygon in part.data.polygons:
            polygon.use_smooth = True
    elif item['primitive'] == 'cylinder':
        bpy.ops.mesh.primitive_cylinder_add(vertices=spec.get('curveSegments', 96), radius=.5, depth=1)
        part = bpy.context.object
        part.scale = size
        for polygon in part.data.polygons:
            polygon.use_smooth = abs(polygon.normal.z) < .95
    elif item['primitive'] == 'hip_roof':
        part = hip_roof(item)
        bpy.context.view_layer.objects.active = part
        part.select_set(True)
    elif item['primitive'] in ('wall', 'window_frame'):
        part = wall_part(item) if item['primitive'] == 'wall' else window_frame(item)
        bpy.context.view_layer.objects.active = part
        part.select_set(True)
    else:
        part = gable_roof(item)
        bpy.context.view_layer.objects.active = part
        part.select_set(True)
    part.name = item['name']
    part.location = item['position']
    part.rotation_euler[2] = math.radians(item['rotation'])
    bpy.context.view_layer.objects.active = part
    bpy.ops.object.transform_apply(location=False, rotation=False, scale=True)
    material = material_for(item, spec.get('textureResolution', 256), materials)
    part.data.materials.append(material)
    bm = bmesh.new()
    bm.from_mesh(part.data)
    bmesh.ops.recalc_face_normals(bm, faces=list(bm.faces))
    bevel = min(spec.get('edgeBevelMillimeters', 0) * .001, min(size) * .1)
    if bevel and item['primitive'] != 'ellipsoid' and not item['primitive'].startswith('ring_') and item.get('material') != 'glass':
        edges = [edge for edge in bm.edges if edge.is_manifold and edge.calc_face_angle() > math.radians(30)]
        if edges:
            result = bmesh.ops.bevel(bm, geom=edges, offset=bevel, segments=spec.get('edgeBevelSegments', 2),
                                    affect='EDGES', clamp_overlap=True)
            for face in result['faces']:
                face.smooth = True
            bmesh.ops.recalc_face_normals(bm, faces=list(bm.faces))
    if not bm.faces or abs(bm.calc_volume(signed=True)) <= 0:
        bm.free()
        raise RuntimeError('Architectural part has no solid geometry')
    non_manifold += sum(not edge.is_manifold for edge in bm.edges)
    volume += abs(bm.calc_volume(signed=True))
    triangles += sum(len(face.verts) - 2 for face in bm.faces)
    vertices += len(bm.verts)
    bm.to_mesh(part.data)
    bm.free()
    part.data.update()
    texture_coordinates(part, item)
    part.data.set_sharp_from_angle(angle=math.radians(30))
    parts.append(part)
    part.select_set(False)

bpy.context.view_layer.update()
minimum = Vector(tuple(min((obj.matrix_world @ vertex.co)[axis] for obj in parts for vertex in obj.data.vertices) for axis in range(3)))
maximum = Vector(tuple(max((obj.matrix_world @ vertex.co)[axis] for obj in parts for vertex in obj.data.vertices) for axis in range(3)))
# World-axis wall extents exclude roofs, railings made from other primitives and site geometry.
wall_min = [math.inf, math.inf]
wall_max = [-math.inf, -math.inf]
circles = []
for part, item in zip(parts, spec['objects']):
    if item['primitive'] == 'wall':
        for vertex in part.data.vertices:
            point = part.matrix_world @ vertex.co
            for axis in range(2):
                wall_min[axis] = min(wall_min[axis], point[axis])
                wall_max[axis] = max(wall_max[axis], point[axis])
    elif item['primitive'] == 'ring_wall' and math.isclose(item['size'][0], item['size'][1]):
        # Ring vertices are centered in the local XY plane, including partial arcs and openings.
        radius = max(math.hypot(v.co.x, v.co.y) for v in part.data.vertices)
        circles.append({'name': part.name, 'diameter': 2 * radius})
wall_review = {'ringWalls': circles}
if math.isfinite(wall_min[0]):
    wall_review['straightWallSpan'] = [wall_max[i] - wall_min[i] for i in range(2)]
center = (minimum + maximum) * .5
extent = max(maximum - minimum)
if not math.isfinite(extent) or extent <= 0:
    raise RuntimeError('Empty architecture model')
for part in parts:
    part.select_set(True)
bpy.context.view_layer.objects.active = parts[0]
bpy.ops.export_scene.gltf(filepath=str(output / 'model.glb'), export_format='GLB', use_selection=True)
bpy.ops.wm.obj_export(filepath=str(output / 'model.obj'), export_selected_objects=True, export_materials=False)
scene = bpy.context.scene
scene.unit_settings.system = 'METRIC'
scene.unit_settings.scale_length = 1
scene.render.engine = 'CYCLES'
scene.cycles.device = 'CPU'
scene.cycles.samples = spec['samples']
scene.cycles.use_denoising = True
scene.render.resolution_x = spec['resolution']
scene.render.resolution_y = spec['resolution']
scene.render.resolution_percentage = 100
scene.render.image_settings.file_format = 'PNG'
if hasattr(scene, 'view_settings'):
    scene.view_settings.exposure = .15
scene.world.use_nodes = True
background = scene.world.node_tree.nodes.get('Background')
background.inputs['Color'].default_value = (.16, .19, .24, 1)
background.inputs['Strength'].default_value = .55
studio = bpy.data.collections.new('Preview studio')
scene.collection.children.link(studio)


def preview_object(obj):
    """Keep studio objects separate from independently editable building parts."""
    for collection in list(obj.users_collection):
        collection.objects.unlink(obj)
    studio.objects.link(obj)


bpy.ops.mesh.primitive_plane_add(size=extent * 6, location=(center.x, center.y, minimum.z - extent * .0001))
ground = bpy.context.object
ground.name = 'Preview ground'
ground.hide_select = True
ground_material = bpy.data.materials.new('Preview ground')
ground_material.use_nodes = True
ground_bsdf = ground_material.node_tree.nodes.get('Principled BSDF')
ground_bsdf.inputs['Base Color'].default_value = (.14, .16, .20, 1)
ground_bsdf.inputs['Roughness'].default_value = .78
ground_bsdf.inputs['Metallic'].default_value = .05
ground.data.materials.append(ground_material)
preview_object(ground)
# Tall, narrow subjects read best from a lower elevation with the front facade visible.
span = maximum - minimum
tower_weight = max(0, min(1, span.z / max(span.x, span.y) - 1))
view = Vector((1 - .74 * tower_weight, -1, .75 - .55 * tower_weight))
bpy.ops.object.camera_add(location=center + view * extent * 1.4)
camera = bpy.context.object
camera.rotation_euler = (center - camera.location).to_track_quat('-Z', 'Y').to_euler()
camera.data.type = 'ORTHO'
camera.data.ortho_scale = extent * 1.52
# Include the far facade and the ground behind large campuses in the studio frame.
camera.data.clip_end = max(camera.data.clip_end, (camera.location - center).length + extent * 4)
scene.camera = camera
preview_object(camera)
for offset, energy, color, size_scale in [
    ((1.15, -1.05, 1.85), 175, (1.0, .97, .92), 1.6),
    ((-1.1, -.85, .9), 52, (.84, .91, 1.0), 2.4),
    ((-.15, 1.25, 1.45), 78, (.94, .97, 1.0), 2.0),
]:
    bpy.ops.object.light_add(type='AREA', location=center + Vector(offset) * extent)
    light = bpy.context.object
    light.data.energy = energy * extent * extent
    light.data.color = color
    light.data.size = extent * size_scale
    light.rotation_euler = (center - light.location).to_track_quat('-Z', 'Y').to_euler()
    preview_object(light)
bpy.ops.object.select_all(action='DESELECT')
for part in parts:
    part.select_set(True)
bpy.context.view_layer.objects.active = parts[0]
bpy.ops.wm.save_as_mainfile(filepath=str(output / 'model.blend'))
scene.render.filepath = str(output / 'model-view.png')
bpy.ops.render.render(write_still=True)
report = {'objects': len(parts), 'partNames': [obj.name for obj in parts], 'vertices': vertices,
          'faces': triangles, 'closed': non_manifold == 0, 'nonManifoldEdges': non_manifold,
          'volumeM3': volume, 'dimensions': list(maximum - minimum), 'unit': 'm',
          'wallReview': wall_review, 'requested': spec['requested'], 'assumptions': spec['assumptions'], 'source': spec.get('source', 'chat-model-blender'), 'photoInputs': spec.get('photoInputs', []),
          'materials': len(materials), 'embeddedTextures': len(bpy.data.images),
          'previewStudioExcludedFromExports': True,
          'editedFrom': spec.get('editedFrom'), 'designStatus': 'requires_designer_review', 'approximation': False}
(output / 'model-report.json').write_text(json.dumps(report, ensure_ascii=False, indent=2) + '\n')
