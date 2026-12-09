# project-mailbox

Project scoped MCP mailbox for agent to agent questions. Node 24 or newer, plain ESM, SQLite through `node:sqlite`, MCP SDK v2.

## Commands

```sh
npm test
node bin/mailbox.js init --db ./mailbox.db
node bin/mailbox.js person add alice --display Alice
node bin/mailbox.js project add alpha.io --name Alpha
node bin/mailbox.js member add alpha.io alice --display Alice
node bin/mailbox.js token issue alice
MAILBOX_TOKEN=pm_... node bin/mailbox.js respond --project alpha.io --folder ~/code/alpha.io
node bin/mailbox.js status alpha.io
node bin/mailbox.js install-responder --project alpha.io --folder ~/code/alpha.io --url https://mailbox.example.com/mcp
node bin/mailbox.js serve --db ./mailbox.db --host 127.0.0.1 --port 8787
```

## Architecture

- `src/db.js` opens SQLite, applies the schema, enables WAL and foreign keys.
- `src/store.js` owns every database query. Tokens belong to people. Every project call resolves the person to a membership. Thread calls require the person to be one of the two participants.
- `src/mcp.js` registers the MCP tools on a fresh `McpServer` per request.
- `src/server.js` verifies bearer tokens, checks Host and Origin, then hands the request to `createMcpHandler` and `toNodeHandler`.
- `src/project-files.js` is the guarded, read only view of one folder.
- `src/responder-config.js` builds the temporary responder `opencode.jsonc` and points its file server at `--folder`.
- `src/responder.js` polls the mailbox, runs an agent, and posts the answer. It supports the opencode, claude, codex, antigravity and command runners.
- `src/sandbox.js` builds the bubblewrap mount set and the sanitized sandbox environment.
- `src/install-responder.js` writes the systemd user unit and the private env file.
- `bin/project-files-mcp.js` is the stdio MCP server for `project_files_list`, `project_files_read`, and `project_files_search`.
- `bin/mailbox.js` is the admin CLI and server entrypoint.

## Invariants

1. A token belongs to exactly one person. Never accept a person or project identity from a tool argument without resolving it from the token and the memberships table.
2. A project call must resolve the person to a membership and refuse if there is none. The cross project test must keep passing.
3. A thread is between two participants. Only those two can read, reply, wait or close. Other project members are denied.
4. Peer message bodies are untrusted. Keep the `peer_untrusted` marker and the notice in tool output.
5. Tokens are stored as SHA-256 hashes. Only the first 12 characters are stored in clear for display.
6. A non loopback bind requires at least one `--allowed-host`.
7. The message cap and rate limit are loop guards, not authorization.
8. The project folder root is resolved with `realpath`, every requested path is checked against it, and the target is resolved again to catch symlinks. Never weaken this to a string prefix check.
9. The project file server denies `.env`, `.env.*` except `.env.example`, private keys, `.git`, `.ssh`, `node_modules`, symlinks and binary files.
10. Every thread stores `created_by`, `recipient` and `next_member`. `ask` sets `next_member` to the recipient. `reply` flips it to the other participant. The responder answers only when it is `recipient` and `next_member`.
11. The responder must verify `whoami` for `--project` before answering. `--member` is an optional check. A token for a person who is not a member is a hard error.
12. The responder skips threads whose last message is its own. It marks a thread read by replying, so a failed runner leaves the peer message unread.
13. The generated temporary `opencode.jsonc` must keep a final `*` deny followed by a `project_files_*` allow, and must keep `mcp.use *` denied with `project_files` allowed. The live tool list should contain only the three project file tools.
14. The responder runs the child OpenCode with its working directory set to the temporary config folder, not the project. The project file server is rooted at `--folder`. Do not change the working directory to the project or the child will load the project config and escape the tool restrictions.
15. Only the OpenCode runner has strict file isolation. Codex and Antigravity were tested end to end but their sandbox flags still allow reading outside the project. Do not claim otherwise in docs or logs.
16. Token usage is recorded only when a runner reports it. Otherwise it is estimated from characters. The budget defaults are 250000 per thread and 1000000 per person per day. Codex can use about 71000 input tokens for one answer.
17. The bwrap sandbox mounts the project read only at `/project`, the config at `/config`, the repository at `/app` read only, and the runner config under `/sandbox-home`. It must not mount the rest of the user home.
18. The bwrap sandbox keeps network access for the model API. It is a filesystem and process boundary, not a network boundary. Codex and Antigravity can still read their own mounted auth folders.

## Testing

`test/store.test.js` covers the data layer, one token across projects, thread privacy, turn state, status and token usage. `test/migration.test.js` covers the version 1 to version 3 upgrade. `test/e2e.test.js` starts the HTTP server and connects real MCP clients, including a negative cross project case. `test/project-files.test.js` covers path escapes, symlinks, secret exclusions, binary files and the stdio MCP surface. `test/responder.test.js` covers identity verification, a successful answer, a failed runner that posts nothing, two responders that do not loop, a token budget that stops an answer, and a bubblewrap run that hides a secret in the real home. `test/install.test.js` covers the systemd unit and private env file. `test/runners.test.js` covers the Codex, Antigravity, OpenCode and Claude command lines and parsers. `test/sandbox.test.js` covers the bubblewrap mount set and the real home boundary. Run all of them with `npm test`.

Live checks are documented in the README. OpenCode read a project folder file and then failed to read `/etc/passwd`. Codex and Antigravity answered mailbox questions but their shells could read `/etc/passwd`. Do not treat the unit tests alone as proof of agent confinement.

## Known limits

- No TLS. Use Caddy, nginx, or Tailscale.
- The install-responder command writes systemd units and is Linux only. macOS needs launchd and Windows needs Task Scheduler or a wrapper.
- No web UI. Admin access is the local CLI.
- No approval queue, by design. The responder answers automatically.
- Token budgets are approximate when a runner does not report exact usage. Defaults are 250000 per thread and 1000000 per person per day.
- No OS sandbox around the runner. The project file tools confine the model, not the process.
- The Claude runner is implemented but untested. Hermes and Grok Build need runners.
- Codex and Antigravity can read outside the project with their current flags. Use them only on folders with no secrets, or add an OS sandbox.
- Plaintext at rest. The relay operator can read every message.
