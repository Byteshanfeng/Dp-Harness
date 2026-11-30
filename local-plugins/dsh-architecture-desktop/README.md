---
description: "Architecture Desktop ships local plugins and opens a project workspace without official account login."
kind: "package-bundle"
---

# Architecture Desktop

English | [中文](README.zh.md)

## Summary

This bundle is included in the optional Architecture Desktop distribution. New installations open the local workspace, where users select project directories and configure provider API keys in Settings. The ordinary Desktop distribution retains its account welcome. Local interface authentication and tool approval remain enabled.

For Xiaohongshu note shares, the capture helper requests the public mobile page without logging in and saves the matching note’s text, author and photo album in order. It accepts the full pasted share text and uses its single note link. An app-only notice directs the reader to the Xiaohongshu app. If the site requires login or a security check, or returns an empty note, the task stops before packaging and names the cause.

## Table of Contents

- [Use this package](#use-this-package)
- [External software](#external-software)
- [Understand the implementation](#understand-the-implementation)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)

<a id="use-this-package"></a>
## Use this package

After the repository build, select `DSH_DESKTOP_DISTRIBUTION=architecture` for the supported Desktop launcher. Development uses an isolated dependency project; plugin archives are packed from checked-in sources, with shared Host packages linked to the checkout. Packaged runtimes materialize those dependencies and carry their own product defaults.

```sh
DSH_DESKTOP_DISTRIBUTION=architecture pnpm run start:desktop
```

The distribution includes the architecture preset, IFClite MCP, CAD, Blender integration, image generation, media desk, vision router, context compression and cost meter. Credentials, user profiles, model proxy settings and development directories are not copied into the package. First-run defaults apply only when creating a profile; existing profiles retain their selections.

Choose Add workspace, select a local project directory, create a session and select Architecture. Configure model access in Settings before sending a request. See the [architecture workflow](../dsh-architecture-bundle/README.md) for supported inputs, approvals and output directories.

The bundled `webpage-zh-package` skill translates webpage text with the current conversation model and preserves downloaded images in offline HTML, Markdown and ZIP deliverables. Ask “Translate this webpage into Chinese and package its images in my project.” The default output is the project’s `网页资料包` directory; an explicit destination takes precedence. Pages, images and redirects use HTTP or HTTPS. ZIP archives store already-compressed images directly and compress text entries. Marked related-project and recommended-article sections are excluded before images are downloaded. Both documents label the body according to which paragraphs were preserved or translated. Each downloaded illustration keeps its position relative to surrounding paragraphs. Scripts use Desktop’s bundled Python; `curl` must be on PATH. For batch controls and per-conversation queues, open [Webpage packages](../dsh-webpage-package/README.md) in the right sidebar. The standalone batch console has a separate queue.

<a id="external-software"></a>
## External software

Node and Python use Desktop’s primary runtime. IFClite and the default CAD kernel are package dependencies. Architecture packaging automatically prepares the pinned Blender application for Mac Apple Silicon when `DSH_DESKTOP_EXTERNAL_TOOLS_DIR` is absent. The standard installer handles photo modeling and DWG, SKP and STL export. For the FreeCAD modeling and STEP executor, download the macOS ARM64 disk image from the [FreeCAD release](https://github.com/FreeCAD/FreeCAD/releases/tag/1.1.4), move FreeCAD.app to Applications and reopen Turing Harness. The software lock records official download URLs, SHA-256 checksums, versions and source releases. Preparation retains bundled licenses and writes third-party notices. For a full offline installer, run prepare-architecture-software with `--with-freecad` and set `DSH_DESKTOP_EXTERNAL_TOOLS_DIR` to the resulting directory; other targets require that explicit payload. Development startup without a tools directory retains installed-software discovery.

The directory contains `tools.json`, complete application files, dependencies and license notices. Executable paths use forward slashes relative to that directory. Only `blender`, `freecad` and `tesseract` entries are accepted; entries may be omitted. The platform and architecture must match the installer.

```json
{
  "schemaVersion": 1,
  "platform": "darwin",
  "arch": "arm64",
  "tools": { "blender": "Blender.app/Contents/MacOS/Blender" }
}
```

Resources enter the runtime integrity inventory and are unpacked into `app.asar.unpacked/dsh/external-tools` so native processes can execute them. Startup resolves bundled paths after installation or relocation, supplies `DSH_BLENDER_EXE` and `FREECAD_BIN`, and prepends executable directories to PATH. Missing executables, target mismatches and links escaping the resource directory stop resource validation. Architecture package checks exercise a Blender scene, GLB export and CPU rendering, before and after application assembly. Packages that include FreeCAD also verify native and STEP exports. They use a system-only PATH on macOS and separate software configuration directories. Preparation installs compiled `sitecustomize` hooks and retains their source under `support/`; the hooks prevent both applications from writing bytecode into immutable resources while preserving Blender’s upstream library setup. Encoding modules and site helpers loaded before the hook use precompiled hash-based caches. Conflicting initialization files stop preparation for review.

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation details</summary>

The bundle patch disables official account UI, the account model provider and product analytics, and mounts the packaged webpage skill through the shared filesystem skill provider. `desktop-distribution.json` selects workspace startup and the initial bundle list. The Desktop Host resolves plugins from the runtime package manifest, so installed clients do not depend on repository paths or profile-time downloads. Existing account credentials are not deleted.

</details>

<a id="model-experience"></a>
## Model Experience

The skill catalog includes `webpage-zh-package`. Loading it records instructions for webpage extraction, translation with the current conversation model, and delivery through `present`. Python scripts and translation references load only when needed; no separate translation API credential is required.

<a id="known-limitations-and-deferred-work"></a>
## Known Limitations and Deferred Work

Automatic official-software preparation is qualified for Mac Apple Silicon. Other platforms require complete application payloads and native acceptance. Model API keys and user projects are not bundled. Unsigned local packages are acceptance artifacts; customer release signing and notarization remain separate release operations.

## Dev Note

None.
