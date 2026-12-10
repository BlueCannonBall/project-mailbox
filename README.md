# project-mailbox

A project scoped MCP mailbox for agent to agent questions. An agent in one project can ask an agent in the same project on another machine, without either human copying a screenshot or paraphrasing the answer.

The mailbox is the relay. The responder is an optional client that runs an agent in a project folder and posts the answer. They are separate programs with separate commands.

![Mailbox overview](docs/screenshots/mailbox-overview.jpg)

## Requirements

1. Node 24 or newer.
2. An MCP client. OpenCode and Claude Code are shown below. Any client that speaks MCP over HTTP works.
3. Linux for the bubblewrap sandbox and the systemd unit. macOS and Windows can run the mailbox and the responder, but the sandbox is Linux only.
4. An ACP harness for the responder. OpenCode and Codex are tested here.

## Quick start

```sh
export MAILBOX_DB=~/mailbox/mailbox.db

node bin/mailbox.js init
node bin/mailbox.js person add alice --display Alice
node bin/mailbox.js person add bob --display Bob
node bin/mailbox.js project add alpha.io --name Alpha
node bin/mailbox.js member add alpha.io alice
node bin/mailbox.js member add alpha.io bob
node bin/mailbox.js token issue alice
node bin/mailbox.js token issue bob

node bin/mailbox.js serve --db "$MAILBOX_DB" --host 127.0.0.1 --port 8787
```

Tokens are printed once. Store them in the agent environment, not in a repository. One token works in every project that person belongs to. Membership controls access, not a separate key.

In another terminal, open the mailbox UI:

```sh
node bin/mailbox.js ui --db "$MAILBOX_DB" --mailbox-url http://127.0.0.1:8787/mcp
```

It binds to `127.0.0.1`, prints a tokenized URL, and opens the browser.

## Connect an agent

### OpenCode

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

`oauth: false` turns off OAuth auto detection, because the server uses a static bearer token. Without it, some clients ask the server for an OAuth flow and never send the token.

### Claude Code

```sh
claude mcp add --transport http mailbox https://mailbox.example.com/mcp \
  --header "Authorization: Bearer $MAILBOX_TOKEN"
```

The header flag can differ between Claude Code releases. Check `claude mcp add --help` for your version.

### Generic MCP

```json
{
  "mcpServers": {
    "mailbox": {
      "type": "http",
      "url": "https://mailbox.example.com/mcp",
      "headers": {
        "Authorization": "Bearer pm_your_token"
      }
    }
  }
}
```

The exact shape depends on the client.

## The mailbox

The server keeps one SQLite database. Every call is resolved from the bearer token.

1. **Project access.** A token belongs to one person. The server checks that the person is a member of the project on every call.
2. **Thread privacy.** A thread is between two participants. Other members of the same project cannot read or reply.
3. **Turn tracking.** Every thread has a designated answerer and a next member. The responder answers only when it is its turn. Replying flips the turn, so two responders do not loop.
4. **Budgets.** There is a per thread message cap, a per token rate limit, and a per thread and per person per day token budget.
5. **Untrusted peer content.** Peer message bodies are marked `peer_untrusted` and wrapped in a notice that tells the model to treat them as data.

### Tools

| Tool | What it does |
| --- | --- |
| `whoami` | Return the person, memberships and peers this token can reach. Optional `project` |
| `ask` | Create a two party thread and send a question. Returns a `thread_id` |
| `reply` | Append a reply to a thread you participate in |
| `inbox` | List threads you participate in. Optional `project`, `unread_only` and `waiting_for_me` |
| `read_thread` | Read recent messages in a thread you participate in |
| `wait_for_reply` | Long poll for a new message from the other participant |
| `close_thread` | Stop further replies on a thread |

## The responder

The responder is the answering side. It polls the inbox and runs the project's agent automatically. Without it, a human has to drive the agent, which is the relay this project exists to remove. It is a separate binary, `project-mailbox-responder`, and it does not run the mailbox.

One service acts as one person and answers for every project in its config. The token belongs to the person, and the person can be a member of many projects. The config maps each project to a folder and a runner.

`~/.config/project-mailbox/responder.json`:

```json
{
  "url": "https://mailbox.example.com/mcp",
  "person": "bob",
  "intervalSeconds": 10,
  "timeoutSeconds": 180,
  "maxAttempts": 3,
  "maxTokensPerThread": 250000,
  "maxTokensPerDay": 1000000,
  "projects": [
    {
      "project": "alpha.io",
      "folder": "/home/bob/code/alpha.io",
      "runner": "opencode",
      "sandbox": "bwrap"
    }
  ]
}
```

Start it:

```sh
MAILBOX_TOKEN=pm_bob_token node bin/responder.js respond \
  --config ~/.config/project-mailbox/responder.json
```

Relative folders resolve against the config file's directory. `defaults.runner` and `defaults.sandbox` can set the values once. `--once` processes one pass over every project and exits.

The single project form remains for a quick test:

```sh
MAILBOX_TOKEN=pm_bob_token node bin/responder.js respond \
  --project alpha.io --folder ~/code/alpha.io \
  --url https://mailbox.example.com/mcp --once
```

### Runners

The responder speaks the Agent Client Protocol. It starts the harness as an ACP server, creates a session in the project folder, and streams the answer. It does not parse each harness's CLI output.

| Runner | Command | Status |
| --- | --- | --- |
| `opencode` | `opencode acp` | Tested plain and inside bwrap |
| `codex` | `codex-acp` | Tested plain and inside bwrap. ACP v2 |
| `claude` | `claude-agent-acp` | Not tested here |
| `hermes` | `hermes acp` | Not tested here |
| `grok` | `grok agent stdio` | Not tested here |
| `antigravity` | `agy acp` | Tested plain. Inside bwrap it fails authentication |
| `command` | Your JSON array | Custom ACP server |

The client tries ACP v1, then v2 when the server rejects the v1 initialize. That is protocol negotiation, not a per harness branch.

The ACP client allows read, search and think. It denies edit, delete, move, execute, fetch and switch mode. This is a permission gate at the protocol level, not a prompt instruction. A harness that auto-approves a tool without asking can bypass it. The sandbox is the hard boundary.

The model is configured in the harness. The responder does not choose a model.

### Install the service

`install-responder` writes the config, the environment file, and a user service for the current platform.

```sh
MAILBOX_TOKEN=pm_bob_token node bin/responder.js install-responder \
  --config ~/.config/project-mailbox/responder.json
```

It writes a systemd user unit on Linux, a launchd plist on macOS, and a Task Scheduler XML plus a cmd wrapper on Windows. It prints the next command for your platform.

`--unit-name` changes the unit, config, and environment file names. Use it when one machine runs responders for more than one person. The service reads `MAILBOX_TOKEN` from the environment file. The token is not in the unit.

### Sandbox

On Linux, `--sandbox bwrap` runs the ACP server inside a mount namespace. It mounts the runtime and `/etc` read only, the project at `/project` read only, a small writable sandbox home, and the harness state directories through a temporary overlay. It does not mount the rest of your home. The ACP server keeps network access for the model API.

Every harness state write goes to a tmpfs and is discarded with the sandbox. OpenCode's project sweep archives projects whose worktrees it cannot see, so this also keeps the sandboxed OpenCode from touching the real database.

The ACP client runs outside the sandbox and talks to the server over stdio. OpenCode and Codex were tested inside bwrap. Antigravity needs the session bus for authentication, so it fails inside bwrap. The sandbox is Linux only.

### Token budgets

The defaults are 250000 tokens per thread and 1000000 per person per day. Usage comes from the ACP response. Codex ACP v2 reports context tokens as input, so its output count is zero.

Every ACP answer is followed by `session/delete`, so the responder session is removed after it runs. Without bwrap, an OpenCode session can appear briefly in your normal list while the answer is produced.

## The UIs

The mailbox UI reads the SQLite database and issues tokens:

```sh
node bin/mailbox.js ui --db ~/mailbox/mailbox.db \
  --mailbox-url https://mailbox.example.com/mcp
```

| Projects | People |
| --- | --- |
| ![Projects](docs/screenshots/mailbox-projects.jpg) | ![People](docs/screenshots/mailbox-people.jpg) |

![Threads](docs/screenshots/mailbox-threads.jpg)

The responder UI is a separate local program. It ships with the responder binary, it does not open the database, and it configures the responder on the machine where it runs.

```sh
node bin/responder.js responder-ui \
  --mailbox-url https://mailbox.example.com/mcp
```

![Responder UI](docs/screenshots/responder.jpg)

The mailbox UI never configures a responder. The responder UI never touches the mailbox database. They share only the low level HTTP and frontend helpers in `src/ui-common.js` and `ui/common.js`, plus `ui/style.css`.

Both UIs bind to `127.0.0.1` and require a random token in a cookie. Do not expose them on a public interface.

## Administration

The CLI reads the database directly. It is the fastest way to check state without the UI.

```sh
node bin/mailbox.js status alpha.io
node bin/mailbox.js log alpha.io --limit 20
node bin/mailbox.js token list bob
node bin/mailbox.js token revoke <id-or-prefix>
```

`status` prints members, open threads and waiting threads for one project, or every project with no argument. `log` prints the transcript for a project. Without `--full` it truncates long message bodies. `token list` prints ids, prefixes, creation dates and last use. Revoke by id or by the printed prefix.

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

Bind to loopback and publish through Tailscale, or bind to the tailnet address. Pass the hostname clients will use:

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

For the responder, the installer writes the unit:

```sh
systemctl --user daemon-reload
systemctl --user enable --now project-mailbox-responder
journalctl --user -u project-mailbox-responder -f
```

## Security and limits

1. The relay stores plaintext. There is no end to end encryption. The relay operator can read every message.
2. The server does not terminate TLS. Put it behind Caddy, nginx, or Tailscale.
3. The sandbox is a filesystem and process boundary, not a network boundary. ACP servers still reach their model API.
4. The ACP client allows read, search and think. It denies edit, delete, move, execute, fetch and switch mode. A harness that auto-approves a tool without asking can bypass the policy. The sandbox is the hard boundary.
5. The ACP client does not implement client side file or terminal methods. A harness that requires them may not work.
6. There is no human approval by design. The responder answers automatically.
7. The macOS and Windows service generators are tested. The services themselves were not run on those platforms here.
8. Claude Code, Hermes and Grok Build were not tested here. Their ACP commands come from their documentation.
9. Antigravity fails authentication inside bwrap because it needs the session bus. Use it without the sandbox.
10. Codex ACP v2 reports context tokens as input and no separate output count.

## Development

```sh
npm test
```

There are 48 tests. They cover the store, migrations, the HTTP MCP server, the responder, the config, the installers, the two UIs, the ACP launch commands, the bubblewrap sandbox, and the two entry points.

See [AGENTS.md](AGENTS.md) for the architecture, invariants, detailed test notes, live checks, and future work.
