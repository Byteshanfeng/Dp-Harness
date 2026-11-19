"""Create independently editable architectural parts from validated meter-based primitives."""
import json
import math
import sys
from pathlib import Path

import bpy
import bmesh
from mathutils import Vector

sys.path.insert(0, str(Path(__file__).parent))
from building_geometry import ring_part, hip_roof, wall_part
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
    elif item['primitive'] == 'wall':
        part = wall_part(item)
        bpy.context.view_layer.objects.active = part
        part.select_set(True)
    else:
        x, y, z = (value * .5 for value in size)
        mesh = bpy.data.meshes.new(item['name'])
        mesh.from_pydata([(-x, -y, -z), (x, -y, -z), (x, y, -z), (-x, y, -z), (-x, 0, z), (x, 0, z)], [],
                         [(0, 3, 2, 1), (0, 1, 5, 4), (3, 4, 5, 2), (0, 4, 3), (1, 2, 5)])
        mesh.update()
        part = bpy.data.objects.new(item['name'], mesh)
        bpy.context.collection.objects.link(part)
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
    if bevel and not item['primitive'].startswith('ring_') and item.get('material') != 'glass':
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
scene.world.use_nodes = True
background = scene.world.node_tree.nodes.get('Background')
background.inputs['Color'].default_value = (.12, .14, .18, 1)
background.inputs['Strength'].default_value = .4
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
ground_material.node_tree.nodes.get('Principled BSDF').inputs['Base Color'].default_value = (.12, .14, .18, 1)
ground_material.node_tree.nodes.get('Principled BSDF').inputs['Roughness'].default_value = 1
ground.data.materials.append(ground_material)
preview_object(ground)
bpy.ops.object.camera_add(location=center + Vector((extent * 1.4, -extent * 1.4, extent)))
camera = bpy.context.object
camera.rotation_euler = (center - camera.location).to_track_quat('-Z', 'Y').to_euler()
camera.data.type = 'ORTHO'
camera.data.ortho_scale = extent * 1.6
scene.camera = camera
preview_object(camera)
for offset, energy in [((1, -1, 2), 150), ((-1, -1, .8), 35), ((0, 1, 1.5), 60)]:
    bpy.ops.object.light_add(type='AREA', location=center + Vector(offset) * extent)
    light = bpy.context.object
    light.data.energy = energy * extent * extent
    light.data.size = extent * 2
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
          'requested': spec['requested'], 'assumptions': spec['assumptions'], 'source': spec.get('source', 'chat-model-blender'), 'photoInputs': spec.get('photoInputs', []),
          'materials': len(materials), 'embeddedTextures': len(bpy.data.images),
          'previewStudioExcludedFromExports': True,
          'editedFrom': spec.get('editedFrom'), 'designStatus': 'requires_designer_review', 'approximation': False}
(output / 'model-report.json').write_text(json.dumps(report, ensure_ascii=False, indent=2) + '\n')
