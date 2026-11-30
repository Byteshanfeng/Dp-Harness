# DeepSeek Harness architectural concept design proposal

English | [中文](architecture-engineering-design-plan.zh.md)

| Item | Description |
|---|---|
| Owner | DeepSeek Harness architecture design pilot owner |
| Written | 2026-11-11 |
| Review date | 2027-02-11; decide whether to keep, update, or remove this proposal |
| Follow-up documents | Write a formal design decision and plugin documentation after approval |
| Current status | Design proposal; development has not started |

## In one sentence

Let users upload building drawings in DeepSeek Harness, enter project requirements, generate editable floor plans and 3D massing, and revise them in conversation. The system also shows metric calculations and provides downloadable files. The first release covers concept design only; it does not create construction documents or determine compliance with local regulations.

## What the first release can do

Start with one rectangular office building. After a user uploads a DWG or DXF drawing, the system checks its format, layers, units, and coordinates. The user confirms site area, site boundary, and planning requirements. The system calculates concept metrics and creates a DXF floor plan, an OBJ massing model, and previews. It also creates a DWG if a converter is installed. The user can change floor count, dimensions, and other parameters; each change becomes a new version. The configured image model can create a rendering for illustration only.

The workflow is: upload a drawing → read the inspection result → supply and confirm project requirements → generate a plan and massing model → review metrics and previews → revise the design → download a chosen version. If site area or another required fact is missing, the system asks the user for it; a drawing's bounding box cannot stand in for site area.

The first release does not handle irregular buildings, detailed construction documents, or structural and MEP calculations. IFC/BIM and multidisciplinary design belong to later phases.

## How it fits the existing system

Build the architecture features as Harness plugins. Use `ctx.tools` to expose four tools: inspect drawing, calculate metrics, generate plan, and generate massing. The plugins run Python drawing programs through `ctx.subprocess`, use existing attachments and workspaces to receive and save files, and use `present` to deliver finished files. The Web UI shows tool results and design versions. A dedicated configuration patch or bundle mounts the plugins in the Web profile; the agent loop stays as it is.

The neighboring `arch-agent` project already has Python scripts for CAD inspection, floor plans, OBJ massing, and previews. Extract reusable functions, declare their dependencies and inputs and outputs, then test them inside a managed Harness process. Its current setback and parking assumptions based on drawing bounds are illustrative and cannot be used as regulatory calculations. Its LangGraph workflow, HTTP service, and session store do not need to move into Harness.

## Components to build

| Component | What it does | What happens on failure |
|---|---|---|
| Drawing inspection | Read the uploaded DWG/DXF and report format, units, layers, bounds, and obvious coordinate problems. | Explain which file failed and why; keep the original file. |
| Project requirements | Save the confirmed area, boundary source, coordinate system, use, dimensions, and planning targets. | Stop calculations that need a missing value or unit and request it. |
| Metric calculation | Calculate areas and other metrics from confirmed inputs; show formulas and assumptions. | Label unverified setback and parking rules as estimates, never as compliant. |
| Drawing and model generation | Generate DXF, OBJ, and previews from parameters; generate DWG when a converter is available. | Keep usable DXF and OBJ files if DWG conversion fails and explain the failure. |
| Versions and delivery | Save each set of inputs, outputs, and edits; show version differences and provide downloads. | Do not show “complete” before both files and version records are saved. |

Proposed tool names are `inspect_arch_drawing`, `calculate_arch_metrics`, `generate_arch_plan`, and `generate_arch_massing`. The existing image tool handles optional renderings. Tool results state units, input values, warnings, and file paths. The Web UI must show the same results after reopening a session. For long generation tasks, use Harness background jobs to manage progress and cancellation.

## How to save data and versions

Every generation creates a new version without overwriting earlier files. The version record stores its parent, the source drawing digest, confirmed parameters, generator version, output file digests, and time. Initially, save one directory and JSON manifest per version in the workspace. Build a project library later if users need to manage multiple projects across sessions.

Every number needs a unit and a source. For example, say whether site area came from the user, a survey drawing, or another document; write “unknown” when the coordinate system is unknown. Use SI units for internal calculations and retain original units and conversions in reports. The UI distinguishes “confirmed facts,” “values computed from formulas,” and “illustrative content.” An image rendering cannot replace dimensional checks against CAD files.

Without a chosen jurisdiction, current rules, and professional reviewer, call planning results “preliminary estimates.” If regulatory checks are added later, each result must identify its rule, jurisdiction, effective date, and reviewer. The Session log records inputs shown to the model and tool results; the version manifest records design parameters and file sources. Python jobs support cancellation, timeouts, and output limits, and all files go through the Harness filesystem.

## Implementation phases

| Phase | Work | Completion criterion |
|---|---|---|
| 0. Prepare a sample | Choose an office building; gather its drawing, trusted site area, unit and coordinate information, and name an architectural reviewer. | Developers and testers have the sample and expected results; missing facts are listed. |
| 1. Inspect and calculate | Add drawing inspection and metric tools. | The sample can be inspected; changing site area recalculates metrics; unknown area blocks area metrics. |
| 2. Generate and save | Add Python generators for DXF, OBJ, previews, and optional DWG; save versions. | Two parameter sets make two reopenable versions; DWG failure does not invalidate DXF/OBJ. |
| 3. Web UI and rendering | Show metrics, previews, versions, and downloads in Web; add optional rendering. | Users can compare versions and open files; renderings are clearly labeled illustrative. |
| 4. Professional review | Have an architecture professional review dimensions, coordinates, layers, formulas, and missing-data behavior. | Findings are fixed or clearly listed as limitations before a wider pilot. |

With one developer and timely architectural review, phases 0–3 are roughly estimated at 2–4 weeks. Actual time depends on the sample drawing and DWG conversion environment; this is not a delivery commitment.

## What comes later

A second phase can evaluate IFC/BIM import, component queries, quantity extraction, geometry checks, and previews. A third phase can consider structural and MEP calculations; each needs reliable input, a validated calculation program, and professional sign-off. Check licensing, file handling, and the ability to review results before adopting open-source libraries or MCP tools.

## Acceptance and costs

For acceptance, a designer must be able to upload the sample, understand inspection results, fill in missing requirements, generate and reopen two versions, download valid DXF/OBJ files, see formulas and units for every metric, and distinguish renderings from geometric evidence. Focused tests cover damaged drawings, missing area or units, cancellation, DWG conversion failure, and version saving. A recorded Session without API keys checks conversation and Web presentation. Test the selected image model through its real API before promising that it works for users.

Harness and open-source CAD tools do not require purchasing an architecture plugin. Chat and image models may still charge per call. A DWG converter may need separate installation and license review. Drawings and multiple versions use disk space; measure model calls and file sizes before expanding usage.

## References

- [Harness architecture](../architecture.md) and [tool authoring](../cookbook/adding-a-tool.md): how to add plugins.
- [Attachments](../../packages/attachment/attachment/README.md), [workspaces](../../packages/workspace/workspace/README.md), and [file delivery](../../packages/deliverables/tool-present/README.md): how files are stored, accessed, and delivered.
- Neighboring workspace repository `arch-agent`: inspect `README.md`, `agent/tool-specs.js`, and `scripts/` for reusable code; this code is not currently part of Harness.

## Open decisions

Before development starts, the project owner must choose the sample drawing, jurisdiction, professional reviewer, and whether the first release must deliver DWG. These choices determine the exact rules, test sample, and pilot scope.
