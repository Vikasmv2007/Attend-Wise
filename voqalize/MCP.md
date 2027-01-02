# Voqalize MCP connection

AttendWise includes a remote Voqalize MCP configuration for supported development assistants. This is an IDE/assistant integration, **not** a replacement for the browser voice panel, `/api/voice/start`, or the separate Cortex Python brain documented in `voqalize/README.md`.

## Server

- Name: `voqalize`
- Remote MCP endpoint: `https://app.voqalize.com/mcp/`
- Transport: HTTP (remote MCP)

## IDE configuration

- **Cursor:** `.cursor/mcp.json` (uses `mcpServers.voqalize.url`).
- **VS Code:** `.vscode/mcp.json` (uses `servers.voqalize.type = http` and `url`).
- **Claude Code:** `claude mcp add --transport http voqalize https://app.voqalize.com/mcp/`
- **Codex CLI:** `codex mcp add voqalize --url https://app.voqalize.com/mcp/` then `codex mcp login voqalize` if authentication is required.

Open the repository in your IDE and approve/connect the Voqalize server when prompted. Sign in to Voqalize if the client requests OAuth authentication. Avoid storing credentials or access tokens in repository files.

> Note: Committing configuration only declares the server to compatible MCP clients. It does not automatically connect or authenticate the deployed AttendWise web application, and it does not verify that the remote endpoint is available.
