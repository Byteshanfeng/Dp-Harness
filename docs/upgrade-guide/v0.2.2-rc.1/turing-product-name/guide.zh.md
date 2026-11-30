---
kind: upgrade-guide
description: "Desktop 产品名称和安装包文件名改为 Turing Harness。"
---
# Turing Harness 产品名称

[English](guide.md) | 中文

## 变更

Desktop 和 Web 显示 Turing Harness。macOS 应用名称为 `Turing Harness.app`，Windows 可执行文件名称为 `Turing Harness.exe`。新安装包和归档文件使用 `Turing-Harness-` 前缀，替代 `deepseek-harness-`。构建版本检测同时识别两个前缀。

## 迁移

1. 将筛选安装包的脚本改为匹配 `Turing-Harness-<version>-<platform>-<arch>`，保留原扩展名与签名状态后缀。
2. 更新引用 `DeepSeek Harness.app` 或 `DeepSeek Harness.exe` 的快捷方式和可执行文件路径。打开新安装的 Turing Harness，确认快捷方式指向正确。
3. 安装改名后的应用时，保留现有应用 ID、Harness home、profile 目录和凭据。Session 和项目数据无需转换。
