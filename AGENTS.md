# project-mailbox

Project scoped MCP mailbox for agent to agent questions. Node 24 or newer, plain ESM, SQLite through `node:sqlite`, MCP SDK v2.

## Commands

```sh
npm test
node bin/mailbox.js init --db ./mailbox.db
node bin/mailbox.js project add alpha.io --name Alpha
node bin/mailbox.js member add alpha.io alice --display Alice
node bin/mailbox.js token issue alpha.io alice
node bin/mailbox.js folder init ~/shared/alpha
MAILBOX_TOKEN=pm_... node bin/mailbox.js respond --project alpha.io --member bob --folder ~/shared/alpha
node bin/mailbox.js serve --db ./mailbox.db --host 127.0.0.1 --port 8787
```

## Architecture

- `src/db.js` opens SQLite, applies the schema, enables WAL and foreign keys.
- `src/store.js` owns every database query. All thread lookups take the project id from the authenticated token.
- `src/mcp.js` registers the MCP tools on a fresh `McpServer` per request.
- `src/server.js` verifies bearer tokens, checks Host and Origin, then hands the request to `createMcpHandler` and `toNodeHandler`.
- `src/shared-folder.js` is the guarded, read only view of one folder.
- `src/shared-folder-init.js` writes the responder `opencode.jsonc` and the shared folder notes.
- `src/responder.js` polls the mailbox, runs a confined agent, and posts the answer.
- `bin/shared-folder-mcp.js` is the stdio MCP server for `shared_folder_list`, `shared_folder_read`, and `shared_folder_search`.
- `bin/mailbox.js` is the admin CLI and server entrypoint.

## Invariants

1. A token maps to exactly one project and one member. Never accept a project id from a tool argument.
2. Every thread query includes `project_id = auth.projectId`. The cross project test must keep passing.
3. Peer message bodies are untrusted. Keep the `peer_untrusted` marker and the notice in tool output.
4. Tokens are stored as SHA-256 hashes. Only the first 12 characters are stored in clear for display.
5. A non loopback bind requires at least one `--allowed-host`.
6. The message cap and rate limit are loop guards, not authorization.
7. The shared folder root is resolved with `realpath`, every requested path is checked against it, and the target is resolved again to catch symlinks. Never weaken this to a string prefix check.
8. The shared folder server denies `.env`, `.env.*` except `.env.example`, private keys, `.git`, `.ssh`, `node_modules`, symlinks and binary files.
9. The responder must verify `whoami` against `--project` and `--member` before answering. A token for the wrong member is a hard error.
10. The responder skips threads whose last message is its own. It marks a thread read by replying, so a failed runner leaves the peer message unread.
11. The generated `opencode.jsonc` must keep a final `*` deny followed by a `shared_folder_*` allow, and must keep `mcp.use *` denied with `shared_folder` allowed. The live tool list should contain only the three shared folder tools.

## Testing

`test/store.test.js` covers the data layer. `test/e2e.test.js` starts the HTTP server and connects real MCP clients, including a negative cross project case. `test/shared-folder.test.js` covers path escapes, symlinks, secret exclusions, binary files and the stdio MCP surface. `test/responder.test.js` covers identity verification, a successful answer, and a failed runner that posts nothing. Run all of them with `npm test`.

A live OpenCode check is documented in the README. It read a shared folder file and then failed to read `/etc/passwd`. Do not treat the unit tests alone as proof of agent confinement.

## Known limits

- No TLS. Use Caddy, nginx, or Tailscale.
- No web UI. Admin access is the local CLI.
- No approval queue, by design. The responder answers automatically.
- No token budget yet. The message cap and rate limit are the current loop guards.
- No OS sandbox around the runner. The shared folder tools confine the model, not the process.
- The Claude runner is implemented but untested.
- Plaintext at rest. The relay operator can read every message.
