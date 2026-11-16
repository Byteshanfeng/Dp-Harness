"""Exercise the console CAD backend and verify an exported STEP round trip."""
import os
import FreeCAD
import Part

shape = Part.makeBox(1000, 2000, 3000)
assert abs(shape.Volume - 6000000000) < 1
path = os.path.join(os.environ['DSH_SMOKE_DIR'], 'building.step')
shape.exportStep(path)
restored = Part.Shape()
restored.read(path)
assert abs(restored.Volume - shape.Volume) < 1
with open(os.path.join(os.environ['DSH_SMOKE_DIR'], 'freecad.ok'), 'w') as result:
    result.write('STEP round trip passed\n')
