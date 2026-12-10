import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';

const LOOPBACK = new Set(['127.0.0.1', 'localhost', '::1']);

export function sendJson(res, statusCode, body) {
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(JSON.stringify(body));
}

export function sendText(res, statusCode, body, type = 'text/plain; charset=utf-8') {
  res.writeHead(statusCode, {
    'Content-Type': type,
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

export function serveFile(res, path, type) {
  if (!existsSync(path)) {
    sendText(res, 404, 'not found');
    return;
  }
  res.writeHead(200, {
    'Content-Type': type,
    'Cache-Control': 'no-store',
  });
  res.end(readFileSync(path));
}

export function readBody(req, limit = 1_000_000) {
  return new Promise((resolve, reject) => {
    let body = '';
    req.setEncoding('utf8');
    req.on('data', (chunk) => {
      body += chunk;
      if (body.length > limit) {
        reject(new Error('request body too large'));
        req.destroy();
      }
    });
    req.on('end', () => resolve(body));
    req.on('error', reject);
  });
}

export async function readJson(req) {
  const body = await readBody(req);
  if (!body.trim()) return {};
  try {
    return JSON.parse(body);
  } catch {
    throw new Error('request body must be valid JSON');
  }
}

export function parseCookies(header) {
  const cookies = {};
  for (const part of String(header ?? '').split(';')) {
    const index = part.indexOf('=');
    if (index === -1) continue;
    const name = part.slice(0, index).trim();
    const value = part.slice(index + 1).trim();
    if (name) cookies[name] = decodeURIComponent(value);
  }
  return cookies;
}

export function openBrowser(url) {
  const command =
    process.platform === 'darwin'
      ? 'open'
      : process.platform === 'win32'
        ? 'cmd'
        : 'xdg-open';
  const args =
    process.platform === 'win32' ? ['/c', 'start', '', url] : [url];
  try {
    const child = spawn(command, args, { detached: true, stdio: 'ignore' });
    child.unref();
  } catch {
    // The URL is printed. Opening the browser is a convenience.
  }
}

export async function startLocalUiServer({
  host = '127.0.0.1',
  port,
  token,
  open = false,
  quiet = false,
  service,
  cookieName,
  staticFiles,
  handler,
  onClose,
}) {
  if (!LOOPBACK.has(host)) {
    throw new Error('the UI only binds to a loopback address');
  }

  const uiToken = token ?? randomBytes(24).toString('base64url');

  const authorized = (req) => {
    const header = req.headers['x-ui-token'];
    if (typeof header === 'string' && header === uiToken) return true;
    const cookie = parseCookies(req.headers.cookie ?? '');
    return cookie[cookieName] === uiToken;
  };

  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    const path = url.pathname;

    try {
      if (path === '/' && url.searchParams.get('token') === uiToken) {
        res.writeHead(302, {
          'Set-Cookie': `${cookieName}=${encodeURIComponent(uiToken)}; HttpOnly; SameSite=Strict; Path=/`,
          Location: '/',
        });
        res.end();
        return;
      }

      if (path === '/health') {
        sendJson(res, 200, { ok: true, service });
        return;
      }

      if (path.startsWith('/api/')) {
        if (!authorized(req)) {
          sendJson(res, 401, { error: 'unauthorized' });
          return;
        }
        await handler(req, res, path, url);
        return;
      }

      const entry = staticFiles[path] ?? (path === '/index.html' ? staticFiles['/'] : undefined);
      if (entry) {
        if (entry.auth && !authorized(req)) {
          sendText(
            res,
            401,
            `<!doctype html><meta charset="utf-8"><title>${service}</title><p>Open the URL printed by the command that started this UI.</p>`,
            'text/html; charset=utf-8'
          );
          return;
        }
        serveFile(res, entry.file, entry.type);
        return;
      }

      sendText(res, 404, 'not found');
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (res.headersSent) {
        res.end();
        return;
      }
      sendJson(res, 400, { error: message });
    }
  });

  await new Promise((resolveListen, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => {
      server.off('error', reject);
      resolveListen();
    });
  });

  const address = server.address();
  const actualPort = typeof address === 'object' && address ? address.port : port;
  const displayHost = host === '0.0.0.0' || host === '::' ? '127.0.0.1' : host;
  const baseUrl = `http://${displayHost.includes(':') ? `[${displayHost}]` : displayHost}:${actualPort}`;
  const url = `${baseUrl}/?token=${encodeURIComponent(uiToken)}`;

  if (open) openBrowser(url);
  if (!quiet) {
    console.error(
      JSON.stringify({
        time: new Date().toISOString(),
        event: 'ui_started',
        service,
        url: baseUrl,
      })
    );
  }

  return {
    server,
    port: actualPort,
    url,
    token: uiToken,
    async close() {
      await new Promise((resolveClose) => {
        server.close(() => resolveClose());
        server.closeAllConnections?.();
      });
      await onClose?.();
    },
  };
}
