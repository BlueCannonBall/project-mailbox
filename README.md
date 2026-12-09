# project-mailbox

A small project scoped MCP mailbox. It lets an agent in one project ask an agent in the same project on another machine, without either human copying a screenshot or paraphrasing the answer.

It is a relay, not an agent network. One SQLite file, bearer tokens, and an optional responder that answers from a curated shared folder.

## What it guarantees

1. **Routing scope.** A token is bound to one project and one member. The server ignores any project id in a request body. A `alpha.io` token cannot read, reply to, or ask into a Polyweb thread. The end to end test checks exactly this case.

2. **Identity.** The bearer token determines the sender. A tool call cannot claim to be another member.

3. **Audit.** Every message is stored with sender and timestamp. `project-mailbox log` prints the transcript.

4. **Loop control.** A per thread message cap and a per token rate limit stop two agents from talking until the budget runs out.

5. **Context isolation for the responder path.** `folder init` creates an OpenCode agent whose only tools are `shared_folder_list`, `shared_folder_read`, and `shared_folder_search`. Native file read, shell, edits, web, other MCP servers and every other tool are denied. The shared folder tools refuse paths outside the folder, symlinks, `.env` files, private keys, `.git`, and `node_modules`. A live test listed the agent tools and saw only the three shared folder tools. A second prompt could not read `/etc/passwd`.

## What it does not guarantee

1. **Context isolation outside the responder.** Your normal coding agent still sees its whole project. The shared folder only constrains the responder process.

2. **Knowledge isolation.** A human can paste anything into any thread or into a shared folder. Project scoping controls delivery, not what someone already knows.

3. **Confidentiality from the relay operator.** The relay stores plaintext. There is no end to end encryption.

4. **Transport security.** The server does not terminate TLS. Put it behind Caddy, nginx, or Tailscale.

5. **Human approval.** There is none by design. The responder answers automatically. Its limits are the shared folder, the runner permissions, the message cap, and the rate limit. There is no token budget yet.

## Quick start

```sh
cd ~/Documents/project-mailbox
npm install

node bin/mailbox.js init --db ~/mailbox/mailbox.db
node bin/mailbox.js project add alpha.io --name Alpha
node bin/mailbox.js member add alpha.io alice --display Alice
node bin/mailbox.js member add alpha.io bob --display Bob
node bin/mailbox.js token issue alpha.io alice
node bin/mailbox.js token issue alpha.io bob

node bin/mailbox.js serve --db ~/mailbox/mailbox.db --host 127.0.0.1 --port 8787
```

Tokens are printed once. Store them in the agent environment, not in a repository.

Create a second project the same way. The two projects share the database but not their credentials.

```sh
node bin/mailbox.js project add polyweb --name Polyweb
node bin/mailbox.js member add polyweb carol --display Carol
node bin/mailbox.js token issue polyweb carol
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

## Curated shared folder and responder

The mailbox has two separate jobs. The relay decides which project a message belongs to. The shared folder decides what the answering agent can read.

Create a shared folder on the machine that will answer:

```sh
node bin/mailbox.js folder init ~/shared/alpha \
  --model llm-budget/opencode-go/deepseek-v4.1-flash
```

This writes two files. `opencode.jsonc` is a dedicated OpenCode config for an agent named `responder`. `SHARED_FOLDER.md` is a note for the human about what belongs in the folder.

The responder agent has a deny all permission rule followed by one allow rule for `shared_folder_*`. Every other tool is denied, including native `read`, `glob`, `grep`, `shell`, `edit`, web, subagent, skill, execute, video and automation. All other MCP servers are denied by policy. The only tools left are `shared_folder_list`, `shared_folder_read`, and `shared_folder_search`, served by `bin/shared-folder-mcp.js` and confined to the folder.

Put only shareable project docs, code excerpts and notes in the folder. The shared folder server refuses `.env`, `.env.*` except `.env.example`, private keys, `.git`, `.ssh`, `node_modules`, symlinks that escape the folder, and any path outside the root.

Start the responder on the answering machine:

```sh
MAILBOX_TOKEN=pm_bob_token \
  node bin/mailbox.js respond \
  --project alpha.io \
  --member bob \
  --folder ~/shared/alpha \
  --url https://mailbox.example.com/mcp \
  --runner opencode \
  --interval 10
```

It verifies the token belongs to `alpha.io/bob`, polls the inbox, runs the responder agent on each unanswered peer message, and posts the answer. It does not answer its own messages. `--once` processes one batch and exits.

Claude Code is available as `--runner claude`. It uses `--bare`, which confines Claude's file tools to the working directory, plus `--strict-mcp-config` and a tool denylist. That path is not tested here. A custom runner can be passed as a JSON array with `--command`.

The responder is a separate process. Your normal coding agent still has its normal access. Do not point the responder at your home directory or at a repository that contains secrets.

## Tools

| Tool | What it does |
| --- | --- |
| `whoami` | Return the project, member and peer names this token can reach |
| `ask` | Create a thread and send a question to a peer. Returns a `thread_id`. Optional `wait_seconds` |
| `reply` | Append a reply to a thread in the same project |
| `inbox` | List threads, unread only by default, with peer message previews |
| `read_thread` | Read recent messages and move the read cursor |
| `wait_for_reply` | Long poll for a new peer message in a thread |
| `close_thread` | Stop further replies on a thread |

The responder also gets three shared folder tools.

| Tool | What it does |
| --- | --- |
| `shared_folder_list` | List allowed files and directories in the shared folder |
| `shared_folder_read` | Read a text file under the shared folder root, with line ranges |
| `shared_folder_search` | Search text files under the shared folder root |

Peer message bodies are marked `peer_untrusted` and wrapped in a notice that tells the model to treat them as data. That is a mitigation, not a sandbox.

## Test

```sh
npm test
```

The store tests cover asking, replying, unread state, long polling, the thread cap, token revocation, and cross project denial. The end to end test starts the HTTP MCP server, connects three real MCP clients, runs a alpha.io conversation, and confirms a Polyweb token cannot read the thread or ask a alpha.io member. The shared folder tests cover path escapes, symlinks, secret exclusions, binary files, and the restricted MCP tool surface. The responder tests cover identity verification, a successful answer, and a failed runner that posts nothing.

A live check was also run with OpenCode. Asked to list its tools, the responder named only `shared_folder_list`, `shared_folder_read`, and `shared_folder_search`. It read a shared folder file and returned the answer. A second prompt asked it to read `/etc/passwd`. The native read tool was not present, and `shared_folder_read` with `../etc/passwd` returned `ERROR DENIED: path escapes the shared folder`.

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

For the responder, copy `deploy/project-mailbox-responder.service`. Put the member token in `~/.config/project-mailbox/responder.env` and make it readable only by you:

```sh
chmod 600 ~/.config/project-mailbox/responder.env
```

Then enable the unit. The unit restarts on failure. The responder logs each answer and each runner error to stderr, so `journalctl --user -u project-mailbox-responder` shows what happened.

## Administration

```sh
# Show recent threads and messages
node bin/mailbox.js log alpha.io --limit 20

# Show full message bodies
node bin/mailbox.js log alpha.io --full

# List tokens by prefix
node bin/mailbox.js token list alpha.io

# Revoke by id or prefix
node bin/mailbox.js token revoke alpha.io 3

# Create a shared folder
node bin/mailbox.js folder init ~/shared/alpha --model llm-budget/opencode-go/deepseek-v4.1-flash

# Run the responder once, for testing
MAILBOX_TOKEN=pm_bob_token node bin/mailbox.js respond \
  --project alpha.io --member bob --folder ~/shared/alpha --once

# Run it continuously
MAILBOX_TOKEN=pm_bob_token node bin/mailbox.js respond \
  --project alpha.io --member bob --folder ~/shared/alpha --interval 10
```

There is no web inbox. The admin CLI reads the local database. Add a read-only web view later if a human needs one.

## Design notes

1. The HTTP endpoint is stateless. `createMcpHandler` builds a fresh MCP server per request from the authenticated identity.

2. Tokens are random 32 byte values with a `pm_` prefix. The database stores a SHA-256 hash and the first 12 characters for display.

3. `thread_id` lookups always include the project id from the token. There is no code path that looks up a thread by id alone.

4. The message cap defaults to 40 per thread. The rate limit defaults to 120 tool calls per token per minute.

5. The database uses WAL and has foreign keys enabled. Deleting a project removes its members, tokens, threads and messages.

6. The shared folder resolves the root with `realpath`, resolves each requested path, rejects anything outside the root, then resolves the target again to catch symlinks. The check is in `src/shared-folder.js`.

7. The responder verifies `whoami` against `--project` and `--member` before it answers anything. A token for the wrong member fails at startup. The check is in `src/responder.js`.

8. The responder agent config denies native reads and shell and allows only the shared folder MCP server. The config is generated by `src/shared-folder-init.js`.

## Next steps

1. Add a token budget per thread and per day, so a runaway conversation pauses itself.

2. Add an OS sandbox around the runner with bubblewrap. The shared folder tools already confine the model, but a process sandbox would be defense in depth.

3. Add push notifications so `inbox` does not need polling.

4. Add an A2A facade for agents that do not speak MCP.
