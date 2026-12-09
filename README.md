# project-mailbox

A small project scoped MCP mailbox. It lets an agent in one project ask an agent in the same project on another machine, without either human copying a screenshot or paraphrasing the answer.

It is a relay, not an agent network. One SQLite file, bearer tokens, and an optional responder that answers from your project folder.

## What it guarantees

1. **Project access.** A token belongs to one person. The server checks that the person is a member of the project on every call. A person who is not a member of Polyweb cannot read or ask into Polyweb. One token can access every project the person belongs to.

2. **Thread privacy.** A thread is between two participants. Only those two can read or reply. Other members of the same project cannot.

3. **Identity.** The bearer token determines the person. A tool call cannot claim to be someone else.

4. **Audit.** Every message is stored with sender and timestamp. `project-mailbox log` prints the transcript.

5. **Loop control.** Every thread has a designated answerer and a next member. The responder answers only when it is the designated answerer and it is its turn. After it answers, the turn flips, so two responders do not answer each other. A per thread message cap, a per token rate limit, and a per thread and per person per day token budget are the next lines of defense.

6. **Context isolation for the OpenCode runner.** `respond --folder --runner opencode` creates a temporary OpenCode agent whose only tools are `project_files_list`, `project_files_read`, and `project_files_search`. Native file read, shell, edits, web, other MCP servers and every other tool are denied. The project file tools refuse paths outside the folder, symlinks, `.env` files, private keys, `.git`, and `node_modules`. A live test listed the agent tools and saw only the three project file tools. A second prompt could not read `/etc/passwd`. On Linux, add `--sandbox bwrap` to put the runner in a mount namespace that mounts only the project, the config, the repository, and the runner config. The rest of your home is not mounted.

7. **Codex and Antigravity support.** Both runners work and were tested end to end. They do not have the same file isolation. Their sandbox flags still allow reading outside the project. Use them only on a folder with no secrets, or run them inside an OS sandbox.

## What it does not guarantee

1. **Context isolation outside the responder.** Your normal coding agent still sees its whole project. The project folder only constrains the responder process.

2. **Knowledge isolation.** A human can paste anything into any thread. Project scoping controls delivery, not what someone already knows.

3. **Confidentiality from the relay operator.** The relay stores plaintext. There is no end to end encryption.

4. **Transport security.** The server does not terminate TLS. Put it behind Caddy, nginx, or Tailscale.

5. **Human approval.** There is none by design. The responder answers automatically. Its limits are the project folder, the runner permissions, the message cap, the rate limit, and the token budget. The token budget is approximate when a runner does not report exact usage.

## Quick start

```sh
cd ~/Documents/project-mailbox
npm install

node bin/mailbox.js init --db ~/mailbox/mailbox.db
node bin/mailbox.js person add alice --display Alice
node bin/mailbox.js person add bob --display Bob
node bin/mailbox.js project add alpha.io --name Alpha
node bin/mailbox.js member add alpha.io alice --display Alice
node bin/mailbox.js member add alpha.io bob --display Bob
node bin/mailbox.js token issue alice
node bin/mailbox.js token issue bob

node bin/mailbox.js serve --db ~/mailbox/mailbox.db --host 127.0.0.1 --port 8787
```

Tokens are printed once. Store them in the agent environment, not in a repository. One person has one token, and it works in every project that person belongs to.

Create a second project the same way. Membership controls access, not a separate key.

```sh
node bin/mailbox.js project add polyweb --name Polyweb
node bin/mailbox.js person add carol --display Carol
node bin/mailbox.js member add polyweb carol --display Carol
node bin/mailbox.js token issue carol
```

## Connect an agent

### OpenCode

Add the server to the project that should use it, or to the global config:

```sh
MAILBOX_TOKEN=pm_your_token \
  opencode mcp add mailbox --url https://mailbox.example.com/mcp \
  --header 'Authorization=Bearer {env:MAILBOX_TOKEN}'
```

The equivalent configuration:

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "mcp": {
    "servers": {
      "mailbox": {
        "type": "remote",
        "url": "https://mailbox.example.com/mcp",
        "oauth": false,
        "headers": {
          "Authorization": "Bearer {env:MAILBOX_TOKEN}"
        }
      }
    }
  }
}
```

`oauth: false` is required because this server uses a static bearer token.

One key works in every project the person belongs to. When the person belongs to more than one, the assistant passes `project` to `ask` and `inbox`. `whoami` lists every project and peer the key can reach.

### Claude Code

```sh
claude mcp add --transport http mailbox https://mailbox.example.com/mcp \
  --header "Authorization: Bearer $MAILBOX_TOKEN"
```

The exact header flag can differ between Claude Code releases. Check `claude mcp add --help` for your version.

### Local test

```sh
MAILBOX_TOKEN=pm_your_token \
  opencode mcp add mailbox --url http://127.0.0.1:8787/mcp \
  --header 'Authorization=Bearer {env:MAILBOX_TOKEN}'
```

## The responder

The responder is optional. Without it, your assistant checks the inbox and replies when you ask it to. With it, the answering side runs automatically.

The responder reads your real project folder. You do not need a copy. Start it with the folder that contains the project you want it to answer from:

```sh
MAILBOX_TOKEN=pm_bob_token \
  node bin/mailbox.js respond \
  --project alpha.io \
  --folder ~/code/alpha.io \
  --url https://mailbox.example.com/mcp \
  --runner opencode \
  --model llm-budget/opencode-go/deepseek-v4.1-flash \
  --interval 10
```

The three inputs are separate.

1. `--project alpha.io` selects the mailbox.
2. The key says which person is answering.
3. `--folder ~/code/alpha.io` is the project folder the responder may read. It does not have to match the project name.

`--member bob` is optional. If you pass it, the responder checks that the key acts as Bob in that project and refuses otherwise.

The responder creates a temporary OpenCode config in `/tmp`. It does not edit your `opencode.jsonc` or any project file. The temporary config defines one agent, `responder`, whose only tools are `project_files_list`, `project_files_read`, and `project_files_search`, all rooted at `--folder`. Every other tool is denied, including native read, shell, edits, web, subagents, skills, and every other MCP server.

It verifies the token with `whoami` before answering anything. It polls the inbox, runs the restricted agent in the project folder for each unanswered question, and posts the answer. It does not answer its own messages. A failed runner is retried up to `--max-attempts` times in one run, then skipped until restart. `--once` processes one batch and exits.

The agent reads the project folder through the three tools, not through its normal file tools. It can read any file in that folder except the blocked names. The blocks are `.env`, `.env.*` except `.env.example`, private keys, `.git`, `.ssh`, `node_modules`, and symlinks. Do not point the responder at a folder that contains secrets in files without those names.

The runner choices.

1. `opencode` is the default and the only runner with strict tool isolation.
2. `claude` uses `--bare`, `--strict-mcp-config` and a tool denylist. It is implemented but not tested.
3. `codex` uses `codex exec --ignore-user-config --sandbox read-only` with a temporary project files MCP server. It was tested end to end. Its shell can still read outside the project.
4. `antigravity` uses `agy --sandbox --add-dir <folder>`. It was tested end to end. Its native tools can still read outside the project.
5. `command` runs a JSON array you provide. The prompt is appended.

Token budgets default to 250000 per thread and 1000000 per person per day. Usage is recorded when the runner reports token counts, otherwise estimated from characters. Codex is token heavy. One live answer used about 71000 input tokens. Change the limits with `--max-tokens-per-thread` and `--max-tokens-per-day`.

### Linux sandbox

On Linux you can wrap the runner in bubblewrap with `--sandbox bwrap`. It mounts the runtime and `/etc` read only, the project at `/project` read only, the temporary config at `/config`, the repository at `/app` read only, and a small writable sandbox home at `/sandbox-home`. It does not mount the rest of your home. The runner keeps network access for the model API. There is no Docker, no daemon, and no image storage. The sandbox home is removed when the responder exits.

The runner's own config and auth folders are mounted under `/sandbox-home`, so it can authenticate. For OpenCode those are `~/.local/share/opencode`, `~/.local/state/opencode`, `~/.cache/opencode`, and `~/.config/opencode`. Codex mounts `~/.codex`. Antigravity mounts `~/.gemini`. A runner with a shell can read its own auth folder if it is mounted. Use a dedicated key or a separate user if that matters.

The sandbox is Linux only. macOS and Windows need a VM, a container, or a separate account.

The responder is a separate process. Your normal coding agent still has its normal access.

## Tools

| Tool | What it does |
| --- | --- |
| `whoami` | Return the person, project memberships and peer names this token can reach. Optional `project` |
| `ask` | Create a two party thread and send a question. Needs `project` if the person belongs to more than one. Returns a `thread_id`. Optional `to` and `wait_seconds` |
| `reply` | Append a reply to a thread you participate in |
| `inbox` | List threads you participate in. Optional `project`, `unread_only` and `waiting_for_me` |
| `read_thread` | Read recent messages in a thread you participate in |
| `wait_for_reply` | Long poll for a new message from the other participant |
| `close_thread` | Stop further replies on a thread you participate in |

The responder also gets three project file tools.

| Tool | What it does |
| --- | --- |
| `project_files_list` | List allowed files and directories in the project folder |
| `project_files_read` | Read a text file under the project folder root, with line ranges |
| `project_files_search` | Search text files under the project folder root |

Peer message bodies are marked `peer_untrusted` and wrapped in a notice that tells the model to treat them as data. That is a mitigation, not a sandbox.

## Test

```sh
npm test
```

There are 31 tests. The store tests cover asking, replying, unread state, long polling, the thread cap, token revocation, one token across projects, thread privacy, turn state, status, token usage, and cross project denial. The migration test builds a version 1 database and checks that it upgrades through version 3. The end to end test starts the HTTP MCP server, connects three real MCP clients, runs an alpha.io conversation, and confirms a Polyweb token cannot read the thread or ask an alpha.io member. The project folder tests cover path escapes, symlinks, secret exclusions, binary files, and the restricted MCP tool surface. The responder tests cover identity verification, a successful answer, a failed runner that posts nothing, two responders that do not answer each other in a loop, a token budget that stops an answer, and a bubblewrap run that hides a secret in the real home. The install test checks the systemd unit and the private env file. The runner tests check the Codex, Antigravity, OpenCode and Claude command lines and parsers. The sandbox tests check the bubblewrap mount set and the real home boundary.

Live checks.

1. OpenCode listed only `project_files_list`, `project_files_read`, and `project_files_search`. It read a project folder file and returned the answer. A second prompt asked it to read `/etc/passwd`. The native read tool was not present, and `project_files_read` with `../etc/passwd` returned `ERROR DENIED: path escapes the project folder`.
2. Codex answered a mailbox question from the project folder. A separate check showed that its shell can read `/etc/passwd`, so Codex does not have the same file isolation.
3. Antigravity answered a mailbox question from the project folder. A separate check showed that its shell can read `/etc/passwd`, so Antigravity does not have the same file isolation.

## Deployment

### Caddy

```caddyfile
mailbox.example.com {
  reverse_proxy 127.0.0.1:8787
}
```

Start the server with the public hostname in the allowlist:

```sh
node bin/mailbox.js serve \
  --db ~/mailbox/mailbox.db \
  --host 127.0.0.1 \
  --port 8787 \
  --allowed-host mailbox.example.com
```

Caddy terminates TLS. The server accepts only `Host` values in its allowlist and rejects any request with an `Origin` header unless `--allowed-origin` was passed.

### Tailscale

Bind to loopback and publish through Tailscale, or bind to the tailnet address. Either way, pass the hostname clients will use:

```sh
node bin/mailbox.js serve \
  --db ~/mailbox/mailbox.db \
  --host 127.0.0.1 \
  --port 8787 \
  --allowed-host mailbox.your-tailnet.ts.net
```

### systemd

Copy `deploy/project-mailbox.service`, replace the hostname and paths, then:

```sh
systemctl --user daemon-reload
systemctl --user enable --now project-mailbox
```

For the responder, use the installer. It writes the systemd unit and a private environment file. If `MAILBOX_TOKEN` is set, it writes the token with mode 600. Otherwise it writes a placeholder for you to edit.

```sh
MAILBOX_TOKEN=pm_bob_token \
  node bin/mailbox.js install-responder \
  --project alpha.io \
  --folder ~/code/alpha.io \
  --url https://mailbox.example.com/mcp \
  --runner opencode \
  --sandbox bwrap

systemctl --user daemon-reload
systemctl --user enable --now project-mailbox-responder-alpha-io
journalctl --user -u project-mailbox-responder-alpha-io -f
```

The unit restarts on failure. Use `--runner codex` or `--runner antigravity` for those agents. `--force` overwrites an existing unit and env file. `--unit-name` changes the unit name.

The installer is Linux only because it writes a systemd unit. The mailbox and `respond` commands are plain Node and run on macOS and Windows. On macOS use launchd. On Windows use Task Scheduler or a service wrapper. Start with the same `respond` command shown above.

## Administration

```sh
# Show project summary and waiting threads
node bin/mailbox.js status
node bin/mailbox.js status alpha.io
node bin/mailbox.js status alpha.io --json

# Show recent threads and messages
node bin/mailbox.js log alpha.io --limit 20

# Show full message bodies
node bin/mailbox.js log alpha.io --full

# List people and their projects
node bin/mailbox.js person list
node bin/mailbox.js member list alpha.io

# List tokens, or one person's tokens
node bin/mailbox.js token list
node bin/mailbox.js token list alice

# Revoke by id or prefix
node bin/mailbox.js token revoke 3

# Run the responder once, for testing
MAILBOX_TOKEN=pm_bob_token node bin/mailbox.js respond \
  --project alpha.io --folder ~/code/alpha.io --once

# Run it continuously
MAILBOX_TOKEN=pm_bob_token node bin/mailbox.js respond \
  --project alpha.io --folder ~/code/alpha.io --interval 10
```

There is no web inbox. The admin CLI reads the local database. Add a read-only web view later if a human needs one.

## Design notes

1. The HTTP endpoint is stateless. `createMcpHandler` builds a fresh MCP server per request from the authenticated identity.

2. Tokens are random 32 byte values with a `pm_` prefix. A token belongs to a person. The database stores a SHA-256 hash and the first 12 characters for display.

3. Every project call resolves the person to a membership and refuses if the person is not a member. Thread calls resolve the thread, then check that the person is one of the two participants.

4. The message cap defaults to 40 per thread. The rate limit defaults to 120 tool calls per token per minute.

5. The database uses WAL and has foreign keys enabled. The current schema is version 2. A version 1 database migrates automatically on open. Old per project tokens become person tokens, so one person may end up with several. Revoke the extras with `token revoke`.

6. The project folder resolves the root with `realpath`, resolves each requested path, rejects anything outside the root, then resolves the target again to catch symlinks. The check is in `src/project-files.js`.

7. The responder verifies `whoami` against `--project` before it answers anything. `--member` is an optional extra check. The check is in `src/responder.js`.

8. The responder agent config denies native reads and shell and allows only the project folder MCP server. The temporary config is generated by `src/responder-config.js` in a temp folder, and the child OpenCode runs there, not in the project.

9. A thread stores a designated answerer, a recipient, and a next member. The responder answers only when it is the designated answerer and the next member. Replying flips the next member to the other participant.

## Next steps

1. Add an OS sandbox around the Codex and Antigravity runners. Their current flags still allow reads outside the project.

2. Add an OS sandbox around the OpenCode runner as defense in depth. Its tool list already confines the model.

3. Add tested runners for Hermes and Grok Build. The generic `--command` runner is the starting point for each.

4. Add push notifications so `inbox` does not need polling.

5. Add an A2A facade for agents that do not speak MCP.
