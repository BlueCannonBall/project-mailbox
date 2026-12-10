# project-mailbox

A small project scoped MCP mailbox. It lets an agent in one project ask an agent in the same project on another machine, without either human copying a screenshot or paraphrasing the answer.

It is a relay, not an agent network. One SQLite file, bearer tokens, and a responder that answers from your project folder.

## What it guarantees

1. **Project access.** A token belongs to one person. The server checks that the person is a member of the project on every call. A person who is not a member of Polyweb cannot read or ask into Polyweb. One token can access every project the person belongs to.

2. **Thread privacy.** A thread is between two participants. Only those two can read or reply. Other members of the same project cannot.

3. **Identity.** The bearer token determines the person. A tool call cannot claim to be someone else.

4. **Audit.** Every message is stored with sender and timestamp. `project-mailbox log` prints the transcript.

5. **Loop control.** Every thread has a designated answerer and a next member. The responder answers only when it is the designated answerer and it is its turn. After it answers, the turn flips, so two responders do not answer each other. A per thread message cap, a per token rate limit, and a per thread and per person per day token budget are the next lines of defense.

6. **Runner behavior is consistent.** The responder speaks ACP for every built-in runner. It starts the same kind of ACP server, creates a session in the project folder, and sends the prompt. `--sandbox bwrap` runs the ACP server inside a Linux mount namespace that mounts only the project, the runtime, and the runner config. The rest of your home is not mounted. The sandbox does not change the runner's tools. It changes what the process can see.

7. **Read only ACP policy.** The ACP client allows read, search and think. It denies edit, delete, move, execute, fetch and switch mode. This is a permission gate at the protocol level, not a prompt instruction. A harness that auto-approves a tool without asking can bypass it. The sandbox is the hard boundary.

8. **Mailbox token isolation.** The ACP server does not receive `MAILBOX_TOKEN`. The responder process keeps it and talks to the mailbox itself.

## What it does not guarantee

1. **Context isolation outside the responder.** Your normal coding agent still sees its whole project. The responder's sandbox only applies to the responder process.

2. **Knowledge isolation.** A human can paste anything into any thread. Project scoping controls delivery, not what someone already knows.

3. **Confidentiality from the relay operator.** The relay stores plaintext. There is no end to end encryption.

4. **Transport security.** The server does not terminate TLS. Put it behind Caddy, nginx, or Tailscale.

5. **Human approval.** There is none by design. The responder answers automatically. Its limits are the project folder, the runner permissions, the message cap, the rate limit, and the token budget. The token budget is approximate when a runner does not report exact usage.

6. **Client filesystem and terminal methods.** The ACP client does not implement them. A harness that relies on the client to read files or run terminals may not work.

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

# In another terminal, the local admin UI
node bin/mailbox.js ui --db ~/mailbox/mailbox.db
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

The responder is the answering side. It polls the inbox and runs the project's agent automatically. Without it, a human has to drive the agent, which is the relay this project exists to remove.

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
    },
    {
      "project": "polyweb.dev",
      "folder": "/home/bob/code/polyweb",
      "runner": "claude",
      "sandbox": "bwrap"
    }
  ]
}
```

Start it:

```sh
MAILBOX_TOKEN=pm_bob_token node bin/mailbox.js respond \
  --config ~/.config/project-mailbox/responder.json
```

Relative folders resolve against the config file's directory. `defaults.runner` and `defaults.sandbox` can set the values once, and each project only names the fields that differ.

The responder verifies the token with `whoami` once, then checks that the token is a member of every configured project. A project the token cannot reach is a hard error. It polls each project in turn. A failed runner is retried up to `maxAttempts` times, then skipped until restart. `--once` processes one pass over every project and exits.

The single project form still works for a quick test:

```sh
MAILBOX_TOKEN=pm_bob_token node bin/mailbox.js respond \
  --project alpha.io --folder ~/code/alpha.io \
  --url https://mailbox.example.com/mcp --once
```

The responder speaks the Agent Client Protocol. It starts the chosen harness as an ACP server, creates a session in the project folder, sends the question, and streams the answer. It does not parse each harness's CLI output or flags.

The ACP client enforces a read only tool policy. It allows read, search and think. It denies edit, delete, move, execute, fetch and switch mode. This is a permission gate at the protocol level, not a prompt instruction. If a harness auto-approves a tool without asking, the client cannot block it. The sandbox is still the hard boundary.

It verifies the token with `whoami` before answering anything. It polls the inbox, runs the ACP server in the project folder for each unanswered question, and posts the answer. It does not answer its own messages. A failed runner is retried up to `--max-attempts` times in one run, then skipped until restart. `--once` processes one batch and exits.

The runner choices.

1. `opencode` starts `opencode acp`. Tested end to end, including inside bwrap.
2. `claude` starts `claude-agent-acp`. Install it with `npm install -g @agentclientprotocol/claude-agent-acp`. Not tested here.
3. `hermes` starts `hermes acp`. Not tested here.
4. `grok` starts `grok agent stdio`. Not tested here.
5. `codex` starts `codex-acp`. Install it with `npm install -g @agentclientprotocol/codex-acp`. Tested end to end, including inside bwrap. It uses ACP v2. It reports context tokens as input tokens; output tokens are not separately reported.
6. `antigravity` starts `agy acp`. Tested without bwrap. Inside bwrap it fails authentication because it needs the session bus.
7. `command` starts a custom ACP server from a JSON array.

The client tries ACP v1, then v2 when the server rejects the v1 initialize. That is protocol negotiation, not a per harness branch.

Token budgets default to 250000 per thread and 1000000 per person per day. Usage comes from the ACP response. Codex ACP v2 reports context tokens as input, so its output count is zero. Change the limits with `--max-tokens-per-thread` and `--max-tokens-per-day`.

Every ACP answer is followed by `session/delete`, so the responder session is removed from the harness session store after it runs. Without bwrap, an OpenCode session can appear briefly in your normal list while the answer is being produced. The client ignores a delete failure for a harness that does not implement it.

With `--sandbox bwrap`, every harness state directory is mounted through a temporary overlay. The harness reads its real auth and config, but every write goes to a tmpfs and is discarded with the sandbox. No harness can modify its real state. That protects the real OpenCode database from its project sweep, and it gives the same protection to every other harness without a database flag for each one.

That isolation matters. OpenCode's hourly project sweep archives a project when its worktree directory is not visible. A sandboxed OpenCode cannot see any host worktree, so if it could write your real database it would archive your real projects. The overlay makes its writes temporary.

The model is configured in the harness. The responder does not choose a model.

### Install the service

`install-responder` writes the config, the environment file, and a user service for the current platform.

```sh
MAILBOX_TOKEN=pm_bob_token node bin/mailbox.js install-responder \
  --config ~/.config/project-mailbox/responder.json
```

It writes a systemd user unit on Linux, a launchd plist on macOS, and a Task Scheduler XML plus a cmd wrapper on Windows. It prints the next command for your platform. The macOS and Windows generators are tested, but the services themselves were not run on those platforms here.

To build a one project config from flags:

```sh
MAILBOX_TOKEN=pm_bob_token node bin/mailbox.js install-responder \
  --project alpha.io --folder ~/code/alpha.io \
  --url https://mailbox.example.com/mcp --runner opencode --sandbox bwrap
```

`--unit-name` changes the unit, config, and environment file names. Use it when one machine runs responders for more than one person.

The service reads `MAILBOX_TOKEN` from the environment file. The token is not in the unit.

### Linux sandbox

On Linux you can wrap the runner in bubblewrap with `--sandbox bwrap`. It mounts the runtime and `/etc` read only, the project at `/project` read only, a small writable sandbox home at `/sandbox-home`, and the harness state directories through a temporary overlay. It does not mount the rest of your home. The runner keeps network access for the model API. There is no Docker, no daemon, and no image storage. The sandbox home is removed when the responder exits.

The ACP server's own config and auth folders are mounted under `/sandbox-home`, so it can authenticate. For OpenCode those are `~/.local/share/opencode`, `~/.local/state/opencode`, `~/.cache/opencode`, and `~/.config/opencode`. Claude mounts `~/.claude` and `~/.config/claude`. Hermes mounts `~/.hermes`. Grok mounts `~/.grok` and `~/.config/grok`. Codex mounts `~/.codex`. Antigravity mounts `~/.gemini` and `~/.config/antigravity`. An ACP server with a shell can read its own auth folder if it is mounted. Use a dedicated key or a separate user if that matters.

The ACP server runs inside bwrap. The ACP client runs outside and talks to it over stdio. OpenCode's ACP server was tested inside bwrap and its read tool could not see the real home. Antigravity's ACP server uses the same session bus auth, so expect the same authentication failure inside bwrap. It is untested. The other ACP servers were not tested here.

The bwrap sandbox is Linux only. The service installer supports Linux, macOS, and Windows, but the sandbox does not.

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

Peer message bodies are marked `peer_untrusted` and wrapped in a notice that tells the model to treat them as data. That is a mitigation, not a sandbox.

## Test

```sh
npm test
```

There are 44 tests. The store tests cover asking, replying, unread state, long polling, the thread cap, token revocation, one token across projects, thread privacy, turn state, status, token usage, and cross project denial. The migration test builds a version 1 database and checks that it upgrades through version 4. The end to end test starts the HTTP MCP server, connects three real MCP clients, runs an alpha.io conversation, and confirms a Polyweb token cannot read the thread or ask an alpha.io member. The responder tests cover identity verification, a successful answer, a failed runner that posts nothing, two responders that do not answer each other in a loop, a token budget that stops an answer, a bubblewrap run that hides a secret in the real home, and one configured responder that answers for two projects. The config tests cover defaults, relative folders, the command runner, and the path layout. The install tests check the systemd unit, the launchd plist, the Task Scheduler XML, the environment file, and the config file. The mailbox UI test starts the server and exercises people, projects, and tokens. The responder UI test starts the separate responder server and checks config saving and token validation. The runner tests check the ACP launch commands and the permission policy. The sandbox tests check the bubblewrap mount set, the real home boundary, and the state overlay.

Live checks.

1. OpenCode ACP ran inside bwrap and answered a real mailbox question from the project folder. Its read tool could not see a secret in the real home.
2. Codex ACP answered `OK` both plain and inside bwrap. It uses ACP v2, and the client fell back from v1. It reported 19726 input tokens plain and 17243 inside bwrap, with no separate output count.
3. Antigravity ACP answered `OK` without bwrap. Inside bwrap it failed with `Authentication required`, because it needs the session bus.
4. The ACP permission policy allows read, search and think, and denies execute, edit, delete, move, fetch and switch mode.
5. Claude Code, Hermes and Grok Build were not run here because they are not installed on this machine. Their ACP launch commands come from their documentation.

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

For the responder, use the installer. It writes the config, the environment file, and a service for the current platform. If `MAILBOX_TOKEN` is set, it writes the token with mode 600. Otherwise it writes a placeholder for you to edit.

```sh
MAILBOX_TOKEN=pm_bob_token \
  node bin/mailbox.js install-responder \
  --config ~/.config/project-mailbox/responder.json
```

On Linux the unit is `project-mailbox-responder.service`:

```sh
systemctl --user daemon-reload
systemctl --user enable --now project-mailbox-responder
journalctl --user -u project-mailbox-responder -f
```

The unit restarts on failure. Use `--runner` and `--sandbox` per project in the config. `--force` overwrites an existing service, config, and environment file. `--unit-name` changes the unit name.

The installer writes a systemd user unit on Linux, a launchd plist on macOS, and a Task Scheduler XML plus a cmd wrapper on Windows. The macOS and Windows generators are tested. The services themselves were not run on those platforms here.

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

# Run every project in the config
MAILBOX_TOKEN=pm_bob_token node bin/mailbox.js respond \
  --config ~/.config/project-mailbox/responder.json
```

There are two separate programs.

The mailbox UI is the central admin page:

```sh
node bin/mailbox.js ui --db ~/mailbox/mailbox.db \
  --mailbox-url https://mailbox.example.com/mcp
```

It binds to `127.0.0.1`, prints a tokenized URL, and opens the browser. It covers the overview, projects and members, people and tokens, and thread transcripts. It reads the SQLite database directly and issues tokens. Do not expose it on a public interface.

The responder UI is a separate local program:

```sh
node bin/mailbox.js responder-ui \
  --mailbox-url https://mailbox.example.com/mcp
```

It binds to `127.0.0.1:8790`, prints a tokenized URL, and opens the browser. It does not open the database. It configures the responder on the machine where it runs. Paste a person token from the mailbox UI, add the project folder, save the config, and install the service.

The mailbox UI never configures a responder. The responder UI never touches the mailbox database.

They share the low-level HTTP and frontend helpers in `src/ui-common.js` and `ui/common.js`. Their routes and pages stay separate.

## Design notes

1. The HTTP endpoint is stateless. `createMcpHandler` builds a fresh MCP server per request from the authenticated identity.

2. Tokens are random 32 byte values with a `pm_` prefix. A token belongs to a person. The database stores a SHA-256 hash and the first 12 characters for display.

3. Every project call resolves the person to a membership and refuses if the person is not a member. Thread calls resolve the thread, then check that the person is one of the two participants.

4. The message cap defaults to 40 per thread. The rate limit defaults to 120 tool calls per token per minute.

5. The database uses WAL and has foreign keys enabled. The current schema is version 4. Version 4 drops the per project member display name, so a member uses the person's display name. A version 1 database migrates automatically on open. Old per project tokens become person tokens, so one person may end up with several. Revoke the extras with `token revoke`.

6. The responder uses one ACP client for every built-in runner. It starts the harness's ACP server, creates a session in the project folder, and streams the answer. The ACP client enforces a read only permission policy. With `--sandbox bwrap`, the ACP server runs inside the sandbox and the ACP client stays outside.

7. One responder service acts as one person. The config lists the projects it serves. The responder verifies `whoami` once, then checks that the token is a member of every configured project. The single project `--project` and `--member` flags remain for a quick test. The check is in `src/responder.js`.

8. bwrap is Linux only. It is a filesystem and process boundary, not a network boundary. ACP servers can read their own mounted auth folders.

9. A thread stores a designated answerer, a recipient, and a next member. The responder answers only when it is the designated answerer and the next member. Replying flips the next member to the other participant.

10. The UI is a separate local HTTP server. It opens the same SQLite database, binds to loopback, and requires a random token in a cookie. It does not use the MCP endpoint.

## Next steps

1. Run the macOS launchd and Windows Task Scheduler services on real machines. The generators are tested, the services are not.

2. Test Claude Code, Hermes, Grok Build, Codex and Antigravity ACP servers end to end. They are not installed here.

3. Add push notifications so `inbox` does not need polling.

4. Add an A2A facade for agents that do not speak MCP.

5. Add service log streaming to the UI. The current UI writes the service files and controls systemd on Linux.
