---
kind: package-bundle
description: "Use an existing AI-Link pairing to manage remote agent sessions from Harness."
---

# Remote collaboration

English | [中文](README.zh.md)

Open **Remote collaboration** from the sidebar or More. Select an online device and one of its named workspaces, enter a task and send it. Open a session to read recent events, refresh progress, continue the conversation or request a stop. Owner sessions are read-only. An accepted request can still be running on the device.

Install the AI-Link caller on the Harness Host and pair it with a relay. The plugin reads the caller installation under the current user's .agent-peer-bridge directory. Set APB_HOME to use a different installation. The installation supplies connection.json, caller.token, the venv apb-mcp executable and, for private TLS, tls/trust-bundle.pem. The owner-only Host route calls this adapter. The browser receives device and session information without the token.

The tab retains the current write receipt in session storage. Query pending requests or retry an unacknowledged submission using its original request ID. An uncertain request can have remote effects. Inspect the remote session before submitting another task. Stopping a session does not undo completed changes.

The workbench contributes a navigation page. Chat tools are available separately through the AI-Link MCP adapter. Remote agent backends and workspace permissions are configured by the peer owner.
