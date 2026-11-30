---
description: "Conversation-specific queues for Chinese offline webpage packages in the Harness left navigation."
kind: "package-bundle"
---
# Webpage packages

English | [中文](README.zh.md)

## Summary

This local bundle adds a webpage package page to the left navigation. Each URL runs the bundled `webpage-zh-package` skill in an ordinary Harness worker conversation using the source conversation’s selected model. Outputs contain Chinese text, downloaded images, offline HTML, Markdown and ZIP.

## Table of Contents

- [Use the panel](#use-the-panel)
- [Execution and recovery](#execution-and-recovery)
- [Configuration](#configuration)
- [Implementation](#implementation)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)

<a id="use-the-panel"></a>
## Use the panel

Open Webpage packages in the left navigation to use the current conversation’s local workspace and model. Paste one HTTP(S) link or a Xiaohongshu note share message per line, or import TXT or CSV. CSV accepts a `url`, `网址` or `链接` column, or the first column when no URL header exists. Quoted commas are supported; malformed rows reject the whole import. Duplicate normalized links within a submission run once.

Leave the destination blank to use the project’s `网页资料包` directory, or select an absolute directory on the Host computer. Start packaging enqueues the batch. While the queue is active, paste additional links or append links from a TXT or CSV file to the current draft. Choose Add to queue to process them after previously submitted links. Each attempt reserves a fresh output subdirectory; retries preserve earlier files and reuse the same task’s verified capture and translation in the project’s `.dsh/webpage-package` directory. On the Desktop workbench, HTML, Markdown and folders open in their default applications. ZIP selects the archive in the file manager. The task card reports the outcome in place. Web and conversation panels preview HTML and Markdown in the document sidebar. Execution details opens the worker conversation and any approval requests. The main page shows the task history of this desktop profile across conversations and restarts, with the most recently added links first. History is readable even before selecting a source conversation. The clear action only affects the selected conversation. Clearing finished records removes queue entries without deleting files or worker logs.

<a id="execution-and-recovery"></a>
## Execution and recovery

Queues and drafts are separated by conversation. Requests persist through the standard storage domain; browser-local drafts survive page reload when localStorage is available. A batch captures the project and model at submission, including for retries. Each conversation processes one URL at a time within the configured Host concurrency limit. A failed URL does not stop the remaining queue.

The progress bar shows fetching, translation, packaging and verification from committed tool events. Pending permission requests show Waiting for approval and a Review approval action; the stage remains unchanged until approval settles. Completed segments mark finished stages; the current segment pulses. Stage counts do not estimate elapsed work or remaining time. After the first successful verification, the task card offers the files while the worker finishes delivery. A task completes only after its worker turn ends successfully and the generated folder and ZIP pass verification. Verification rejects symbolic links, paths outside the attempt directory, missing HTML or Markdown, and differences between ZIP entries and local files. The verifier confirms file integrity; translation quality and webpage completeness still need user review.

Cancel stops only that queue task’s worker. Polling transfers the task list when queue records or worker progress change. Closing a panel stops its polling while Host work continues. Graceful shutdown cancels and drains workers. On restart, running or cancelling tasks become interrupted and require Retry; queued tasks resume automatically. Storage failure stops new execution and reports an actionable error. Unknown submission responses can be retried using the same in-memory request identity.

<a id="configuration"></a>
## Configuration

The bundle is included in the architecture Desktop distribution. Its Host plugin requires Connection, storage domains, Session projections, the Session controller, Agent registry and preset registry. The packaged skill provider must also be installed. Development builds the client with `pnpm --dir local-plugins/dsh-webpage-package run build`; launch the application through a `dsh` profile.

The `webpage-package` row accepts `agentPreset` (default `standard`), `maxURLs` (50 per import), `maxTasks` (200 queued, running or cancelling tasks per conversation), `maxConcurrent` (2 Host workers), `maxImportBytes` (1 MiB), `maxOutputBytes` (256 MiB compressed and expanded), `taskTimeoutMs` (30 minutes), `scriptTimeoutMs` (120000, requested foreground shell wait) and `pollIntervalMs` (1500). The preset must provide the skill, filesystem and shell tools. Desktop supplies Python through `load_workspace_dependencies`; the skill also requires `curl` on PATH. Existing Harness file permissions, approvals and sandbox policy still apply to worker tools.

<a id="implementation"></a>
## Implementation

<details>
<summary>Implementation details</summary>

The owner-only Connection Fetch route validates request JSON before mutating the `webpage_package` domain. The queue owns serial durable mutations and bounded Agent lifetimes. Each worker mounts its configured preset and a scoped `webpage_package_complete` verifier, and records the ordinary user prompt, tools and turn settlement. A fixed-size Session projection reads execution stages and verified tool output; reducers perform no I/O. Browser components receive localized text, injected actions and a renderer-bound queue hook. Plugin disposal unregisters routes and UI, stops polling, drains owned Agents, and closes the domain.

</details>

<a id="model-experience"></a>
## Model Experience

The worker uses the source model without a second translation credential. Its logged prompt requests concurrent skill and Python discovery, one complete translation input, combined translation-file writing and packaging, verification and `present` delivery. Capture checkpoints compare source and image SHA-256 values; cached translations require a matching source checksum and valid fields. Refresh preserves old captures. Shell timeout limits still follow the configured executor; a backgrounded command may require additional polling. The completion tool is scoped to the worker and reads files without changing them. Main conversation history receives no generated worker prompt.

<a id="known-limitations-and-deferred-work"></a>
## Known Limitations and Deferred Work

Directories and native open actions refer to the Host computer. A remotely hosted Web installation cannot browse or operate a visitor’s local files without a local companion. Fetch routes are owner-only and do not implement customer accounts or tenant authorization. Protected and heavily dynamic webpages can require browser assistance; failed or incomplete workers remain visible for inspection and retry. Cancelling preserves partial files. The standalone batch console’s queue is independent.

## Dev Note

None.
