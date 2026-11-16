---
kind: upgrade-guide
description: Architecture version manifests use relative paths and require format-aware external readers.
---

# Architecture version manifests

English | [中文](guide.zh.md)

## Change

The local Architecture bundle writes format 2 version manifests with filenames relative to each version directory. External scripts that treat `files[].path` as an absolute path must inspect `formatVersion`. Tool results still return absolute paths. The bundle reads format 1 manifests without modifying them and locates their copied files in the current version directory. A saved version is an unreviewed snapshot; `architecture_review_version` records a separately approved designer review.

## Migration

1. Update external manifest readers to resolve format 2 `files[].path` against the manifest directory. Preserve format 1 handling when reading older exports.
2. Copy complete architecture Session directories, including `versions`, `briefs`, `outputs` and `reviews`, when relocating Harness home. Keep original manifests intact.
3. Run `architecture_compare_versions` on two scheme versions to verify hashes and relocation. Record a designer review with `architecture_review_version` before delivering an approved version.
