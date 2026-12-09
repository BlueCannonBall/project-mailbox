import { createServer as createHttpServer } from 'node:http';
import { createMcpHandler } from '@modelcontextprotocol/server';
import { toNodeHandler } from '@modelcontextprotocol/node';
import { openDatabase } from './db.js';
import { authenticate } from './store.js';
import { createServerForAuth } from './mcp.js';
import { RateLimiter } from './rate-limit.js';

const LOOPBACK = new Set(['localhost', '127.0.0.1', '::1']);

function hostnameOf(hostHeader) {
  if (!hostHeader) return '';
  if (hostHeader.startsWith('[')) {
    const end = hostHeader.indexOf(']');
    return end === -1 ? hostHeader : hostHeader.slice(1, end);
  }
  return hostHeader.split(':')[0];
}

function isLoopback(host) {
  return LOOPBACK.has(hostnameOf(host));
}

function hostAllowed(req, allowedHosts) {
  const header = req.headers.host;
  if (!header) return false;
  if (isLoopback(header)) return true;
  return allowedHosts.some((allowed) => allowed === header || allowed === hostnameOf(header));
}

function originAllowed(req, allowedOrigins) {
  const origin = req.headers.origin;
  if (!origin) return true;
  return allowedOrigins.includes(origin);
}

function parseBearer(header) {
  if (typeof header !== 'string') return null;
  const match = /^Bearer\s+(.+)$/i.exec(header.trim());
  return match ? match[1].trim() : null;
}

function sendJson(res, status, body, headers = {}) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...headers,
  });
  res.end(JSON.stringify(body));
}

export async function startServer({
  dbPath,
  host = '127.0.0.1',
  port = 8787,
  allowedHosts = [],
  allowedOrigins = [],
  maxMessagesPerThread = 40,
  rateLimit = 120,
  rateWindowMs = 60_000,
  quiet = false,
} = {}) {
  if (!dbPath) throw new Error('dbPath is required');
  if (!isLoopback(host) && allowedHosts.length === 0) {
    throw new Error(
      `refusing to bind ${host} without --allowed-host. Pass the public hostname you will use`
    );
  }

  const db = openDatabase(dbPath);
  const limiter = new RateLimiter({ limit: rateLimit, windowMs: rateWindowMs });
  const config = { maxMessagesPerThread };

  const mcpHandler = createMcpHandler(
    ({ authInfo }) => {
      const extra = authInfo?.extra;
      if (!extra) {
        throw new Error('missing authenticated mailbox identity');
      }
      return createServerForAuth({
        db,
        auth: {
          tokenId: extra.tokenId,
          memberId: extra.memberId,
          memberName: extra.memberName,
          displayName: extra.displayName,
          projectId: extra.projectId,
          projectSlug: extra.projectSlug,
          projectName: extra.projectName,
        },
        config,
        limiter,
      });
    }
  );

  const nodeHandler = toNodeHandler(mcpHandler, {
    onerror: (error) => {
      console.error(
        JSON.stringify({
          time: new Date().toISOString(),
          event: 'mcp_handler_error',
          error: error.message,
        })
      );
    },
  });

  const server = createHttpServer(async (req, res) => {
    const path = (req.url ?? '/').split('?')[0];

    if (!hostAllowed(req, allowedHosts)) {
      sendJson(res, 403, { error: 'host not allowed' });
      return;
    }
    if (!originAllowed(req, allowedOrigins)) {
      sendJson(res, 403, { error: 'origin not allowed' });
      return;
    }

    if (path === '/health') {
      sendJson(res, 200, { ok: true, service: 'project-mailbox', version: '0.1.0' });
      return;
    }

    if (path !== '/mcp') {
      sendJson(res, 404, { error: 'not found' });
      return;
    }

    const token = parseBearer(req.headers.authorization);
    if (!token) {
      sendJson(
        res,
        401,
        { error: 'missing bearer token' },
        { 'WWW-Authenticate': 'Bearer realm="project-mailbox"' }
      );
      return;
    }

    const auth = authenticate(db, token);
    if (!auth) {
      sendJson(
        res,
        401,
        { error: 'invalid or revoked bearer token' },
        { 'WWW-Authenticate': 'Bearer realm="project-mailbox"' }
      );
      return;
    }

    req.auth = {
      token,
      clientId: `${auth.projectSlug}/${auth.memberName}`,
      scopes: [`project:${auth.projectSlug}`],
      extra: {
        tokenId: auth.tokenId,
        memberId: auth.memberId,
        memberName: auth.memberName,
        displayName: auth.displayName,
        projectId: auth.projectId,
        projectSlug: auth.projectSlug,
        projectName: auth.projectName,
      },
    };

    await nodeHandler(req, res);
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => {
      server.off('error', reject);
      resolve();
    });
  });

  const address = server.address();
  const actualPort = typeof address === 'object' && address ? address.port : port;
  const displayHost = host === '0.0.0.0' || host === '::' ? '127.0.0.1' : host;
  const url = `http://${displayHost.includes(':') ? `[${displayHost}]` : displayHost}:${actualPort}`;

  if (!quiet) {
    console.error(
      JSON.stringify({
        time: new Date().toISOString(),
        event: 'server_started',
        url,
        mcp: `${url}/mcp`,
        allowed_hosts: allowedHosts,
      })
    );
  }

  return {
    server,
    db,
    port: actualPort,
    url,
    async close() {
      await new Promise((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections?.();
      });
      await mcpHandler.close();
      db.close();
    },
  };
}
