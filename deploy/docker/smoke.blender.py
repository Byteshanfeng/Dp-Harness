"""Save a building mass and render it using CPU Cycles without a display."""
import os
import bpy

root = os.environ['DSH_SMOKE_DIR']
bpy.ops.wm.read_factory_settings(use_empty=False)
cube = bpy.data.objects['Cube']
cube.scale = (1.5, 1, 0.5)
scene = bpy.context.scene
scene.render.engine = 'CYCLES'
scene.cycles.device = 'CPU'
scene.cycles.samples = 4
scene.render.resolution_x = 64
scene.render.resolution_y = 64
scene.render.resolution_percentage = 100
scene.render.image_settings.file_format = 'PNG'
scene.render.filepath = os.path.join(root, 'building.png')
bpy.ops.wm.save_as_mainfile(filepath=os.path.join(root, 'building.blend'))
bpy.ops.render.render(write_still=True)
