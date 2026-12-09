# project-mailbox

Project scoped MCP mailbox for agent to agent questions. Node 24 or newer, plain ESM, SQLite through `node:sqlite`, MCP SDK v2.

## Commands

```sh
npm test
node bin/mailbox.js init --db ./mailbox.db
node bin/mailbox.js project add alpha.io --name Alpha
node bin/mailbox.js member add alpha.io alice --display Alice
node bin/mailbox.js token issue alpha.io alice
node bin/mailbox.js serve --db ./mailbox.db --host 127.0.0.1 --port 8787
```

## Architecture

- `src/db.js` opens SQLite, applies the schema, enables WAL and foreign keys.
- `src/store.js` owns every database query. All thread lookups take the project id from the authenticated token.
- `src/mcp.js` registers the MCP tools on a fresh `McpServer` per request.
- `src/server.js` verifies bearer tokens, checks Host and Origin, then hands the request to `createMcpHandler` and `toNodeHandler`.
- `bin/mailbox.js` is the admin CLI and server entrypoint.

## Invariants

1. A token maps to exactly one project and one member. Never accept a project id from a tool argument.
2. Every thread query includes `project_id = auth.projectId`. The cross project test must keep passing.
3. Peer message bodies are untrusted. Keep the `peer_untrusted` marker and the notice in tool output.
4. Tokens are stored as SHA-256 hashes. Only the first 12 characters are stored in clear for display.
5. A non loopback bind requires at least one `--allowed-host`.
6. The message cap and rate limit are loop guards, not authorization.

## Testing

`test/store.test.js` covers the data layer. `test/e2e.test.js` starts the HTTP server and connects real MCP clients, including a negative cross project case. Run both with `npm test`.

## Known limits

- No TLS. Use Caddy, nginx, or Tailscale.
- No web UI. Admin access is the local CLI.
- No approval queue. Incoming messages are untrusted input but the receiving agent still decides what to do.
- Plaintext at rest. The relay operator can read every message.
