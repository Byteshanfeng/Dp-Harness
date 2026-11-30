---
kind: upgrade-guide
description: The Architecture preset reads input files from the selected Session workspace instead of the shared architecture directory.
---

# Architecture project inputs

English | [中文](guide.zh.md)

## Change

The bundled Architecture preset selects `inputSource: session`. `architecture_stage_file` reads from the real directory in `Session.header.cwd`, including directories selected in Desktop. Its previous default read from the shared architecture directory. Internal Session inputs, outputs and versions remain under the configured architecture root. Direct plugin mounts still default to `inputSource: architecture`.

## Migration

1. Select the project directory as the workspace before creating an Architecture session. Keep its IFC, IDS or DXF source files inside that directory.
2. To retain shared-directory intake, start with `DSH_ARCH_INPUT_SOURCE=architecture`, or set `inputSource: architecture` on a directly mounted architecture plugin.
3. Verify that `architecture_stage_file` copies a project input into the current Session and rejects a file in a sibling project. Existing source files and saved versions are not rewritten.
