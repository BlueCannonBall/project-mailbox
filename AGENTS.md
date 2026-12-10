# project-mailbox

Project scoped MCP mailbox for agent to agent questions. Node 24 or newer, plain ESM, SQLite through `node:sqlite`, MCP SDK v2.

## Commands

```sh
npm test
node bin/mailbox.js init --db ./mailbox.db
node bin/mailbox.js person add alice --display Alice
node bin/mailbox.js project add alpha.io --name Alpha
node bin/mailbox.js member add alpha.io alice
node bin/mailbox.js token issue alice
MAILBOX_TOKEN=pm_... node bin/responder.js respond --config ~/.config/project-mailbox/responder.json
MAILBOX_TOKEN=pm_... node bin/responder.js respond --project alpha.io --folder ~/code/alpha.io
node bin/mailbox.js status alpha.io
MAILBOX_TOKEN=pm_... node bin/responder.js install-responder --config ~/.config/project-mailbox/responder.json
node bin/mailbox.js serve --db ./mailbox.db --host 127.0.0.1 --port 8787
node bin/mailbox.js ui --db ./mailbox.db --mailbox-url https://mailbox.example.com/mcp
node bin/responder.js responder-ui --mailbox-url https://mailbox.example.com/mcp
```

## Architecture

- `src/db.js` opens SQLite, applies the schema, enables WAL and foreign keys, and migrates older databases to schema version 4.
- `src/store.js` owns every database query. Tokens belong to people. Every project call resolves the person to a membership. Thread calls require the person to be one of the two participants.
- `src/mcp.js` registers the MCP tools on a fresh `McpServer` per request.
- `src/server.js` verifies bearer tokens, checks Host and Origin, then hands the request to `createMcpHandler` and `toNodeHandler`.
- `src/config.js` owns the responder config schema, defaults, path layout, and read/write.
- `src/responder.js` polls the mailbox, runs the ACP server, and posts the answer. It supports one project or a config with many projects.
- `src/acp-runner.js` is the ACP client. It launches the harness ACP server, creates a session, streams the answer, and enforces the read only permission policy.
- `src/sandbox.js` builds the bubblewrap mount set and the sanitized sandbox environment.
- `src/install-responder.js` writes the systemd user unit, launchd plist, or Task Scheduler XML, plus the private env file and the config.
- `src/ui-server.js` is the mailbox UI server. `ui/` is its browser frontend. It opens the database and never configures a responder.
- `src/responder-ui-server.js` is the separate responder UI server. `responder-ui/` is its browser frontend. It does not open the database. It configures a responder on the machine running it, not a remote control.
- `src/ui-common.js` is the shared local UI HTTP plumbing: JSON responses, static files, cookies, loopback binding and listen/close. Both UI servers use it.
- `ui/common.js` is the shared frontend helper module: escaping, badges, toasts, fetch, page headers and theme toggle. Both UI frontends use it.
- `src/cli.js` holds the shared option parsing, positive number parsing and top level error handler for both entry points.
- `bin/mailbox.js` is the mailbox entry point: init, people, projects, members, tokens, status, log, serve and the mailbox UI.
- `bin/responder.js` is the responder entry point: respond, install-responder and the responder UI. It never serves the mailbox or runs the admin commands.

## Invariants

1. A token belongs to exactly one person. Never accept a person or project identity from a tool argument without resolving it from the token and the memberships table.
2. A project call must resolve the person to a membership and refuse if there is none. The cross project test must keep passing.
3. A thread is between two participants. Only those two can read, reply, wait or close. Other project members are denied.
4. Peer message bodies are untrusted. Keep the `peer_untrusted` marker and the notice in tool output.
5. Tokens are stored as SHA-256 hashes. Only the first 12 characters are stored in clear for display.
6. A non loopback bind requires at least one `--allowed-host`.
7. The message cap and rate limit are loop guards, not authorization.
8. The responder resolves the project folder with `realpath` and checks that it is a directory before use.
9. Every thread stores `created_by`, `recipient` and `next_member`. `ask` sets `next_member` to the recipient. `reply` flips it to the other participant. The responder answers only when it is `recipient` and `next_member`.
10. The responder must verify `whoami` before answering. For one project, check that project. For a config, call `whoami` once and check every configured project. A token for a person who is not a member is a hard error.
11. The responder skips threads whose last message is its own. It marks a thread read by replying, so a failed runner leaves the peer message unread.
12. The responder must use the ACP client for every built-in runner. Do not add per harness CLI parsers or flag lists. The ACP client allows read, search and think, and denies edit, delete, move, execute, fetch and switch mode. It tries ACP v1, then v2 when the server rejects the v1 initialize. Do not add per harness protocol branches.
13. Token usage comes from the ACP response. Codex ACP v2 reports context tokens as input; output tokens are not separately reported. The plain command runner estimates from characters. The budget defaults are 250000 per thread and 1000000 per person per day.
14. The bwrap sandbox mounts the project read only at `/project`, the runtime read only, and the ACP server config under `/sandbox-home`. Harness state directories are mounted through a temporary overlay so reads see the real state and writes go to a tmpfs. It must not mount the rest of the user home.
15. The bwrap sandbox keeps network access for the model API. It is a filesystem and process boundary, not a network boundary. ACP servers can read their own mounted auth folders.
16. Only the sandbox provides file isolation. Without it, every ACP server can read outside the project. Do not claim otherwise in docs or logs.
17. OpenCode's ACP server was tested inside bwrap. Its read tool could not see the real home. Codex's ACP server was tested plain and inside bwrap. Antigravity's ACP server was tested plain.
18. Antigravity's ACP server fails inside bwrap with `Authentication required`. Its auth uses the session bus at `/run/user/1000/bus`, which the sandbox does not mount. Use it without bwrap.
19. The ACP server must not receive `MAILBOX_TOKEN`. The responder process keeps it and talks to the mailbox itself.
20. Harness state directories must be mounted through a temporary overlay, not read write. OpenCode's project sweep archives projects whose worktree it cannot see, and every harness has background jobs that can mutate its own store. The overlay keeps reads working and discards every write. Outside bwrap, the responder relies on `session/delete` to remove the ACP session after each answer. Do not add per harness state variables.
21. The HTTP endpoint is stateless. `createMcpHandler` builds a fresh MCP server per request from the authenticated identity.
22. The database uses WAL, foreign keys and schema version 4. A version 1 database migrates on open. Version 4 drops the per project member display name, so a member uses the person display name.
23. The mailbox UI binds to loopback, requires a random cookie token, and reads the SQLite database directly. It does not use the MCP endpoint. The responder UI does not open the database.
24. The mailbox and the responder have separate entry points. `bin/mailbox.js` runs the relay, the admin commands and the mailbox UI. `bin/responder.js` runs respond, install-responder and the responder UI. A command belongs to one entry point only. Shared argument helpers live in `src/cli.js`.

## Testing

`test/store.test.js` covers the data layer, one token across projects, thread privacy, turn state, status and token usage. `test/migration.test.js` covers the version 1 to version 4 upgrade. `test/e2e.test.js` starts the HTTP server and connects real MCP clients, including a negative cross project case. `test/responder.test.js` covers identity verification, a successful answer, a failed runner that posts nothing, two responders that do not loop, a token budget that stops an answer, a bubblewrap run that hides a secret in the real home, and one configured responder that answers for two projects. `test/config.test.js` covers config defaults, relative folders, the command runner and the path layout. `test/install.test.js` covers the systemd unit, launchd plist, Task Scheduler XML, env file and config file. `test/ui.test.js` starts the mailbox UI server and exercises people, projects and tokens. `test/responder-ui.test.js` starts the separate responder UI server and checks config saving and token validation. `test/cli.test.js` checks that each entry point exposes only its own commands and that an unknown command creates no database. `test/runners.test.js` covers the ACP launch commands and the permission policy. `test/sandbox.test.js` covers the bubblewrap mount set, the real home boundary and the state overlay. Run all of them with `npm test`.

OpenCode ACP ran inside bwrap and answered a mailbox question. Its read tool could not see a secret in the real home. Codex ACP answered plain and inside bwrap. Antigravity ACP answered plain and failed inside bwrap with `Authentication required`. The ACP permission policy allows read, search and think, and denies the rest. Claude Code, Hermes and Grok Build were not run here because they are not installed on this machine. Do not treat the unit tests alone as proof of agent confinement.

## Known limits

- No TLS. Use Caddy, nginx, or Tailscale.
- The install-responder command writes systemd, launchd, and Task Scheduler files. The macOS and Windows services were not run here.
- The UIs are local only. They bind to loopback. The mailbox UI is admin access.
- The responder UI configures a responder on the machine running it. It is not a remote control for other machines.
- No approval queue, by design. The responder answers automatically.
- Token budgets come from ACP usage. The plain command runner estimates. Defaults are 250000 per thread and 1000000 per person per day.
- The bwrap sandbox is Linux only. macOS and Windows need a VM, a container, or a separate account.
- Claude Code, Hermes and Grok Build ACP paths are untested here. Their launch commands come from their documentation.
- Codex ACP v2 reports context tokens as input and no separate output count.
- Antigravity ACP inside bwrap fails authentication through the session bus. Use it without bwrap.
- Without the sandbox, every ACP server can read outside the project. Use `--sandbox bwrap` on Linux, or keep secrets out of the project folder.
- The ACP client does not implement client-side file or terminal methods. Harnesses that require them may not work.
- Plaintext at rest. The relay operator can read every message.

## Future work

1. Run the macOS launchd and Windows Task Scheduler services on real machines. The generators are tested, the services are not.
2. Test Claude Code, Hermes and Grok Build ACP paths end to end. Codex and Antigravity are covered.
3. Add push notifications so `inbox` does not need polling.
4. Add an A2A facade for agents that do not speak MCP.
5. Add service log streaming to the responder UI. The current UI writes the service files and controls systemd on Linux.

## Documentation

- `README.md` is the user facing guide. Keep it short and current.
- `AGENTS.md` holds architecture, invariants, testing and internal limits.
- `docs/screenshots/` holds the README screenshots. Regenerate them from a demo database with Alice, Bob, alpha.io and polyweb.dev. Do not use real names, real tokens or a real mailbox database.
