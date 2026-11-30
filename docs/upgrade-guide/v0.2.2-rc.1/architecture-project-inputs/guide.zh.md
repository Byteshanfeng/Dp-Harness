---
kind: upgrade-guide
description: 建筑预设从所选会话工作区读取输入文件，替代共享建筑目录。
---

# 建筑项目输入目录

[English](guide.md) | 中文

## 变更

随包建筑预设选择 `inputSource: session`。`architecture_stage_file` 从 `Session.header.cwd` 指定的真实目录读取输入，包括桌面端所选目录；此前默认读取共享建筑目录。内部会话的输入、输出和版本仍保存在配置的建筑根目录下。直接挂载插件时仍默认使用 `inputSource: architecture`。

## 迁移

1. 创建建筑会话前，将项目目录选为工作区，并把 IFC、IDS 或 DXF 源文件放在该目录内。
2. 如需保留共享目录读取，启动时设置 `DSH_ARCH_INPUT_SOURCE=architecture`，或在直接挂载的建筑插件上配置 `inputSource: architecture`。
3. 确认 `architecture_stage_file` 能将项目输入复制到当前会话，并拒绝其他项目目录中的文件。已有源文件和保存的版本不会被重写。
