---
kind: upgrade-guide
description: 在 Apple Silicon 建筑标准版中使用 FreeCAD 执行器时，单独安装 FreeCAD。
---

# Apple Silicon 标准版选装 FreeCAD

[English](guide.md) | 中文

## 变更

Apple Silicon 建筑标准版内置 Blender。此前依赖随包 FreeCAD 执行器的用户需要单独安装 FreeCAD。影像工作台继续使用内置工具导出 DWG、SKP 和 STL。

## 迁移

1. 如果使用 FreeCAD 执行器，从 [FreeCAD 1.1.4 发行页](https://github.com/FreeCAD/FreeCAD/releases/tag/1.1.4) 下载 macOS ARM64 镜像。
2. 将 FreeCAD.app 拖入系统或当前用户的“应用程序”目录，重新打开 Turing Harness。
3. 在建筑设计会话中运行一项 FreeCAD 操作，确认返回所需的实体或 STEP 文件。
