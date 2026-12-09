# project-mailbox

A small project scoped MCP mailbox. It lets an agent in one project ask an agent in the same project on another machine, without either human copying a screenshot or paraphrasing the answer.

It is a relay, not an agent network. One SQLite file, bearer tokens, and seven MCP tools.

## What it guarantees

1. **Routing scope.** A token is bound to one project and one member. The server ignores any project id in a request body. A `alpha.io` token cannot read, reply to, or ask into a Polyweb thread. The end to end test checks exactly this case.

2. **Identity.** The bearer token determines the sender. A tool call cannot claim to be another member.

3. **Audit.** Every message is stored with sender and timestamp. `project-mailbox log` prints the transcript.

4. **Loop control.** A per thread message cap and a per token rate limit stop two agents from talking until the budget runs out.

## What it does not guarantee

1. **Context isolation.** If your friend's agent has Polyweb files open in the same session, it can answer from them. Run one agent session per project.

2. **Knowledge isolation.** A human can paste anything into any thread. Project scoping controls delivery, not what someone already knows.

3. **Confidentiality from the relay operator.** The relay stores plaintext. There is no end to end encryption.

4. **Transport security.** The server does not terminate TLS. Put it behind Caddy, nginx, or Tailscale.

5. **Human approval.** There is no approval gate. A peer message is untrusted input, but the receiving agent still decides whether to act. Add an approval step before fully automatic use.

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

Peer message bodies are marked `peer_untrusted` and wrapped in a notice that tells the model to treat them as data. That is a mitigation, not a sandbox.

## Test

```sh
npm test
```

The store tests cover asking, replying, unread state, long polling, the thread cap, token revocation, and cross project denial. The end to end test starts the HTTP MCP server, connects three real MCP clients, runs a alpha.io conversation, and confirms a Polyweb token cannot read the thread or ask a alpha.io member.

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
```

There is no web inbox. The admin CLI reads the local database. Add a read-only web view later if a human needs one.

## Design notes

1. The HTTP endpoint is stateless. `createMcpHandler` builds a fresh MCP server per request from the authenticated identity.

2. Tokens are random 32 byte values with a `pm_` prefix. The database stores a SHA-256 hash and the first 12 characters for display.

3. `thread_id` lookups always include the project id from the token. There is no code path that looks up a thread by id alone.

4. The message cap defaults to 40 per thread. The rate limit defaults to 120 tool calls per token per minute.

5. The database uses WAL and has foreign keys enabled. Deleting a project removes its members, tokens, threads and messages.

## Next steps

1. Add an approval queue before an agent can send. That turns the relay into a human in the loop system.

2. Add push notifications so `inbox` does not need polling.

3. Add an A2A facade for agents that do not speak MCP.

4. Run one relay per project if you want hard isolation rather than token based isolation.
