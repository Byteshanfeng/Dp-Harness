---
kind: upgrade-guide
description: Install FreeCAD separately when using its CAD executor with the standard Apple Silicon architecture installer.
---

# Optional FreeCAD for Apple Silicon

English | [中文](guide.zh.md)

## Change

The standard Apple Silicon architecture installer includes Blender. Users of the FreeCAD executor who relied on the previously bundled FreeCAD application need a separate installation. The photo workbench continues to export DWG, SKP and STL with its bundled tools.

## Migration

1. If you use the FreeCAD executor, download the macOS ARM64 disk image from the [FreeCAD 1.1.4 release](https://github.com/FreeCAD/FreeCAD/releases/tag/1.1.4).
2. Drag FreeCAD.app to Applications or your user Applications directory. Reopen Turing Harness.
3. In an Architecture session, run a FreeCAD operation and confirm that it returns the requested solid or STEP file.
