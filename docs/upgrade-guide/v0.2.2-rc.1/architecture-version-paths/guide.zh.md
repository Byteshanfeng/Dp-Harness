---
kind: upgrade-guide
description: 建筑版本清单使用相对路径，外部读取器需要识别格式版本。
---

# 建筑版本清单

[English](guide.md) | 中文

## 变更

本地建筑 bundle 写入格式 2 的版本清单，文件名相对于各自版本目录。将 `files[].path` 视为绝对路径的外部脚本需要检查 `formatVersion`。工具结果仍返回绝对路径。bundle 不改写格式 1 清单，在当前版本目录内查找复制的文件。保存的版本是未审查快照；`architecture_review_version` 单独记录经过审批的设计师审查。

## 迁移

1. 更新外部清单读取器，将格式 2 的 `files[].path` 相对于清单目录解析。读取旧导出时保留格式 1 的处理。
2. 迁移 Harness home 时复制完整的建筑会话目录，包括 `versions`、`briefs`、`outputs` 和 `reviews`。保留原始清单。
3. 对两个方案版本运行 `architecture_compare_versions`，验证文件哈希与迁移。交付获批版本前，用 `architecture_review_version` 记录设计师审查。
