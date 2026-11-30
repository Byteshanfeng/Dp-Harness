"""Import self-contained mesh data, prepare explicit scale, and export verified new artifacts."""
import json
import math
import os
import struct
import sys
from pathlib import Path

import bpy
import bmesh
from mathutils import Matrix, Vector

spec = json.loads(Path(sys.argv[sys.argv.index('--') + 1]).read_text())
output = Path(spec['output'])
report_name = {'print': 'print-report.json', 'cad': 'cad-report.json'}.get(spec['mode'], 'model-report.json')


def write_report(value):
    (output / report_name).write_text(json.dumps(value, ensure_ascii=False, indent=2) + '\n')


def reject(code, details=None):
    write_report({**(details or {}), 'error': code})
    raise RuntimeError(code)


def import_model(path):
    suffix = path.suffix.lower()
    if suffix == '.glb':
        with path.open('rb') as stream:
            header = stream.read(20)
            if len(header) != 20 or header[:4] != b'glTF' or struct.unpack('<I', header[4:8])[0] != 2 or header[16:20] != b'JSON':
                reject('ASSET_INVALID')
            length = struct.unpack('<I', header[12:16])[0]
            if length > 4 * 1024 * 1024:
                reject('ASSET_INVALID')
            document = json.loads(stream.read(length))
        def check_uris(value):
            if isinstance(value, dict):
                for key, child in value.items():
                    if key == 'uri' and (not isinstance(child, str) or not child.startswith('data:')):
                        reject('MODEL_EXTERNAL_FILES')
                    check_uris(child)
            elif isinstance(value, list):
                for child in value:
                    check_uris(child)
        check_uris(document)
        bpy.ops.import_scene.gltf(filepath=str(path))
    elif suffix == '.obj':
        # Material-library paths can refer outside the project; geometry imports omit those directives.
        cleaned = output / 'geometry.obj'
        with path.open('r', encoding='utf8') as source, cleaned.open('w', encoding='utf8') as destination:
            for line in source:
                if not line.lstrip().startswith('mtllib'):
                    destination.write(line)
        bpy.ops.wm.obj_import(filepath=str(cleaned))
    elif suffix == '.stl':
        bpy.ops.wm.stl_import(filepath=str(path))
    elif suffix == '.ply':
        bpy.ops.wm.ply_import(filepath=str(path))
    else:
        reject('ASSET_INVALID')


try:
    bpy.ops.object.select_all(action='SELECT')
    bpy.ops.object.delete(use_global=False)
    import_model(Path(spec['input']))
    objects = [obj for obj in bpy.context.scene.objects if obj.type == 'MESH']
    if not objects:
        reject('MODEL_HAS_NO_SURFACE')
    # Snapshot evaluated geometry before changing any parent or shared mesh.
    depsgraph = bpy.context.evaluated_depsgraph_get()
    meshes = []
    for obj in objects:
        evaluated = obj.evaluated_get(depsgraph)
        mesh = bpy.data.meshes.new_from_object(evaluated, preserve_all_data_layers=True, depsgraph=depsgraph)
        if not mesh.vertices:
            reject('MODEL_HAS_NO_SURFACE')
        # Weld exporter seams before world-coordinate rounding can merge nearby distinct edges.
        local_extent = max(max(v.co[axis] for v in mesh.vertices) - min(v.co[axis] for v in mesh.vertices) for axis in range(3))
        bm = bmesh.new()
        bm.from_mesh(mesh)
        bmesh.ops.remove_doubles(bm, verts=list(bm.verts), dist=local_extent * .000001)
        bm.to_mesh(mesh)
        bm.free()
        mesh.transform(evaluated.matrix_world)
        meshes.append(mesh)
    for obj, mesh in zip(objects, meshes):
        obj.parent = None
        obj.animation_data_clear()
        obj.constraints.clear()
        obj.modifiers.clear()
        obj.data = mesh
        obj.matrix_world = Matrix.Identity(4)
    bpy.context.view_layer.update()
    # Reorient baked parts independently; coincident vertices on different solids remain separate.
    for obj in objects:
        if not obj.data.vertices:
            reject('MODEL_HAS_NO_SURFACE')
        bm = bmesh.new()
        bm.from_mesh(obj.data)
        bmesh.ops.recalc_face_normals(bm, faces=list(bm.faces))
        bm.to_mesh(obj.data)
        bm.free()
    approximation = spec.get('method') == 'envelope'
    if approximation:
        bpy.ops.object.select_all(action='DESELECT')
        for obj in objects:
            obj.select_set(True)
        bpy.context.view_layer.objects.active = objects[0]
        bpy.ops.object.join()
        model = bpy.context.object
        bm = bmesh.new()
        bm.from_mesh(model.data)
        positions = [vert.co.copy() for vert in bm.verts]
        bm.free()
        bm = bmesh.new()
        for position in positions:
            bm.verts.new(position)
        if len(bm.verts) < 4:
            reject('MODEL_HAS_NO_SURFACE')
        bmesh.ops.convex_hull(bm, input=list(bm.verts), use_existing_faces=False)
        loose = [vert for vert in bm.verts if not vert.link_faces]
        if loose:
            bmesh.ops.delete(bm, geom=loose, context='VERTS')
        bmesh.ops.recalc_face_normals(bm, faces=list(bm.faces))
        bm.to_mesh(model.data)
        bm.free()
        objects = [model]
    minimum = Vector(tuple(min(vertex.co[axis] for obj in objects for vertex in obj.data.vertices) for axis in range(3)))
    maximum = Vector(tuple(max(vertex.co[axis] for obj in objects for vertex in obj.data.vertices) for axis in range(3)))
    extent = max(maximum - minimum)
    if not math.isfinite(extent) or extent <= 0:
        reject('MODEL_OPTIONS_INVALID')
    target = extent if spec['mode'] == 'cad' else spec['lengthMm'] if spec['mode'] == 'print' else spec['lengthMeters']
    scale = target / extent
    offset = Vector((0, 0, 0)) if spec['mode'] == 'cad' else Vector(((minimum.x + maximum.x) * .5, (minimum.y + maximum.y) * .5, minimum.z))
    non_manifold = degenerate = vertices = faces = 0
    volume = 0
    issues = []
    for obj in objects:
        for vertex in obj.data.vertices:
            vertex.co = (vertex.co - offset) * scale
        bm = bmesh.new()
        bm.from_mesh(obj.data)
        if not bm.faces:
            bm.free()
            reject('MODEL_HAS_NO_SURFACE')
        bmesh.ops.triangulate(bm, faces=list(bm.faces))
        part_non_manifold = sum(not edge.is_manifold for edge in bm.edges)
        part_degenerate = sum(face.calc_area() <= target * target * 1e-12 for face in bm.faces)
        part_volume = abs(bm.calc_volume(signed=True))
        non_manifold += part_non_manifold
        degenerate += part_degenerate
        volume += part_volume
        if part_non_manifold or part_degenerate or part_volume <= 0:
            issues.append({'name': obj.name, 'nonManifoldEdges': part_non_manifold,
                           'degenerateFaces': part_degenerate, 'zeroVolume': part_volume <= 0})
        vertices += len(bm.verts)
        faces += len(bm.faces)
        bm.to_mesh(obj.data)
        bm.free()
        obj.data.update()
    bpy.context.view_layer.update()
    dimensions = list((maximum - minimum) * scale)
    closed = faces > 0 and non_manifold == 0 and degenerate == 0 and volume > 0
    summary = {'objects': len(objects), 'partNames': [obj.name for obj in objects], 'vertices': vertices, 'faces': faces,
               'nonManifoldEdges': non_manifold, 'degenerateFaces': degenerate, 'closed': closed,
               'dimensions': dimensions, 'objectsWithIssues': issues, 'approximation': approximation or spec.get('sourceApproximation', False)}
    bpy.ops.object.select_all(action='DESELECT')
    for obj in objects:
        obj.select_set(True)
    bpy.context.view_layer.objects.active = objects[0]
    if spec['mode'] == 'cad':
        if faces > spec['maxFaces']:
            reject('CAD_FACE_LIMIT')
        mesh_parts = []
        used_layers = set()
        for obj in objects:
            # Prefix avoids reserved CAD names and collisions with DXF writer table properties.
            stem = 'M-' + ''.join(ch if ch.isalnum() or ch in ' ._-' else '_' for ch in obj.name).strip()
            layer = stem
            suffix = 2
            while layer.casefold() in used_layers:
                layer = f'{stem}-{suffix}'
                suffix += 1
            used_layers.add(layer.casefold())
            obj.data.calc_loop_triangles()
            mesh_parts.append({'layer': layer, 'name': obj.name, 'color': list(obj.data.materials[0].diffuse_color[:3]) if len(obj.data.materials) else [0.7, 0.7, 0.7], 'vertices': [list(v.co) for v in obj.data.vertices],
                               'triangles': [list(t.vertices) for t in obj.data.loop_triangles]})
        (output / 'cad-mesh.json').write_text(json.dumps(mesh_parts))
        summary.update({'unit': 'm', 'representation': '3DFACE', 'layers': {part['layer']: part['name'] for part in mesh_parts}})
        write_report(summary)
    elif spec['mode'] == 'print':
        summary.update({'unit': 'mm', 'volumeMm3': volume,
                        'checks': {'manifold': 'passed' if closed else 'failed', 'selfIntersection': 'not_checked',
                                   'wallThickness': 'not_checked', 'supportsAndPrinterProfile': 'not_checked'}})
        if not closed:
            reject('PRINT_NOT_CLOSED', summary)
        bpy.ops.wm.stl_export(filepath=str(output / 'print.stl'), export_selected_objects=True,
                              apply_modifiers=True, global_scale=1.0, use_scene_unit=False)
        write_report(summary)
    else:
        summary.update({'unit': 'm', 'volumeM3': volume, 'method': spec['method']})
        bpy.ops.export_scene.gltf(filepath=str(output / 'model.glb'), export_format='GLB', use_selection=True)
        bpy.ops.wm.obj_export(filepath=str(output / 'model.obj'), export_selected_objects=True, export_materials=False)
        scene = bpy.context.scene
        scene.render.engine = 'CYCLES'
        scene.cycles.device = 'CPU'
        scene.cycles.samples = spec['samples']
        scene.render.resolution_x = spec['resolution']
        scene.render.resolution_y = spec['resolution']
        scene.render.resolution_percentage = 100
        scene.render.image_settings.file_format = 'PNG'
        scene.world.color = (.18, .18, .18)
        longest = max(dimensions)
        look_at = Vector((0, 0, dimensions[2] * .5))
        bpy.ops.object.camera_add(location=look_at + Vector((longest * 1.4, -longest * 1.4, longest)))
        camera = bpy.context.object
        camera.rotation_euler = (look_at - camera.location).to_track_quat('-Z', 'Y').to_euler()
        camera.data.type = 'ORTHO'
        camera.data.ortho_scale = longest * 1.6
        scene.camera = camera
        bpy.ops.object.light_add(type='AREA', location=(longest, -longest, longest * 2))
        light = bpy.context.object
        light.data.energy = 150 * longest * longest
        light.data.shape = 'DISK'
        light.data.size = longest * 2
        light.rotation_euler = (look_at - light.location).to_track_quat('-Z', 'Y').to_euler()
        bpy.ops.object.select_all(action='DESELECT')
        for obj in objects:
            obj.select_set(True)
        bpy.context.view_layer.objects.active = objects[0]
        bpy.ops.wm.save_as_mainfile(filepath=str(output / 'model.blend'))
        scene.render.filepath = str(output / 'model-view.png')
        bpy.ops.render.render(write_still=True)
        write_report(summary)
except Exception as error:
    if not (output / report_name).exists():
        write_report({'error': 'MODEL_PROCESS_FAILED'})
    raise
