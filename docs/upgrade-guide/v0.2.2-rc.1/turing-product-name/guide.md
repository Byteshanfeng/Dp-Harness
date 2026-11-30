---
kind: upgrade-guide
description: "Desktop product names and installer filenames change to Turing Harness."
---
# Turing Harness product name

English | [中文](guide.zh.md)

## Change

Desktop and Web display Turing Harness. Desktop applications use `Turing Harness.app` on macOS and `Turing Harness.exe` on Windows. New installer and archive filenames use the `Turing-Harness-` prefix instead of `deepseek-harness-`. Build version discovery recognizes both prefixes.

## Migration

1. Update scripts that select installer files to match `Turing-Harness-<version>-<platform>-<arch>` and retain the existing extension and signing suffix.
2. Update shortcuts or executable paths that refer to `DeepSeek Harness.app` or `DeepSeek Harness.exe`. Open the newly installed Turing Harness application to confirm the shortcut.
3. Preserve the existing application ID, Harness home, profile directories and credentials when installing the renamed application. No Session or project data conversion is required.
