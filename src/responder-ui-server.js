import { createServer as createHttpServer } from 'node:http';
import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { installResponder } from './install-responder.js';
import {
  envPathForConfig,
  readResponderConfig,
  responderPaths,
  writeResponderConfig,
} from './config.js';

const UI_DIR = join(import.meta.dirname, '..', 'responder-ui');
const STYLE_PATH = join(import.meta.dirname, '..', 'ui', 'style.css');
const LOOPBACK = new Set(['127.0.0.1', 'localhost', '::1']);

function sendJson(res, statusCode, body) {
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(JSON.stringify(body));
}

function sendText(res, statusCode, body, type = 'text/plain; charset=utf-8') {
  res.writeHead(statusCode, {
    'Content-Type': type,
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function serveFile(res, path, type) {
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

function readBody(req, limit = 1_000_000) {
  return new Promise((resolveBody, reject) => {
    let body = '';
    req.setEncoding('utf8');
    req.on('data', (chunk) => {
      body += chunk;
      if (body.length > limit) {
        reject(new Error('request body too large'));
        req.destroy();
      }
    });
    req.on('end', () => resolveBody(body));
    req.on('error', reject);
  });
}

async function readJson(req) {
  const body = await readBody(req);
  if (!body.trim()) return {};
  try {
    return JSON.parse(body);
  } catch {
    throw new Error('request body must be valid JSON');
  }
}

function parseCookies(header) {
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

function openBrowser(url) {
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

function serviceAction({ action, unitName }) {
  if (process.platform !== 'linux') {
    return { ok: false, error: 'service control is only implemented on Linux' };
  }
  if (!['start', 'stop', 'restart', 'status'].includes(action)) {
    return { ok: false, error: `unknown action ${action}` };
  }
  const args =
    action === 'status'
      ? ['--user', 'is-active', unitName]
      : ['--user', action, unitName];
  const result = spawnSync('systemctl', args, {
    encoding: 'utf8',
    timeout: 10_000,
  });
  return {
    ok: result.status === 0,
    code: result.status,
    stdout: String(result.stdout ?? '').trim(),
    stderr: String(result.stderr ?? '').trim(),
  };
}

export async function startResponderUiServer({
  host = '127.0.0.1',
  port = 8790,
  configPath,
  token,
  open = false,
  quiet = false,
  mailboxUrl,
} = {}) {
  if (!LOOPBACK.has(host)) {
    throw new Error('the responder UI only binds to a loopback address');
  }

  const uiToken = token ?? randomBytes(24).toString('base64url');
  const finalConfigPath = resolve(configPath ?? responderPaths().configPath);

  const status = () => {
    const paths = responderPaths();
    const installed = existsSync(paths.unitPath);
    let active = false;
    if (installed && process.platform === 'linux') {
      const result = spawnSync(
        'systemctl',
        ['--user', 'is-active', paths.unitName],
        { encoding: 'utf8', timeout: 5000 }
      );
      active = result.status === 0;
    }
    return {
      installed,
      active,
      unitName: paths.unitName,
      unitPath: paths.unitPath,
    };
  };

  const authorized = (req) => {
    const header = req.headers['x-ui-token'];
    if (typeof header === 'string' && header === uiToken) return true;
    const cookie = parseCookies(req.headers.cookie ?? '');
    return cookie.pm_responder_ui === uiToken;
  };

  const handleApi = async (req, res, path) => {
    const method = req.method ?? 'GET';

    if (method === 'GET' && path === '/api/status') {
      const paths = responderPaths();
      sendJson(res, 200, {
        config: existsSync(finalConfigPath)
          ? readResponderConfig(finalConfigPath)
          : null,
        configPath: finalConfigPath,
        envPath: envPathForConfig(finalConfigPath, paths),
        unitPath: paths.unitPath,
        mailboxUrl: mailboxUrl ?? null,
        platform: process.platform,
        status: status(),
      });
      return;
    }

    if (method === 'PUT' && path === '/api/config') {
      const body = await readJson(req);
      const config = writeResponderConfig(finalConfigPath, body);
      sendJson(res, 200, { config, configPath: finalConfigPath });
      return;
    }

    if (method === 'POST' && path === '/api/install') {
      const body = await readJson(req);
      if (!existsSync(finalConfigPath)) {
        sendJson(res, 400, { error: 'save the config first' });
        return;
      }
      const config = readResponderConfig(finalConfigPath);
      const person = body.person ?? config.person;
      if (!person) {
        sendJson(res, 400, { error: 'person is required' });
        return;
      }
      if (!body.token) {
        sendJson(res, 400, { error: 'mailbox token is required' });
        return;
      }
      if (config.person !== person) {
        config.person = person;
        writeResponderConfig(finalConfigPath, config);
      }
      const result = installResponder({
        config,
        configPath: finalConfigPath,
        token: body.token,
        force: true,
        writeConfig: false,
      });
      sendJson(res, 200, { ...result, tokenInstalled: true });
      return;
    }

    if (method === 'POST' && path === '/api/action') {
      const body = await readJson(req);
      const paths = responderPaths();
      sendJson(
        res,
        200,
        serviceAction({ action: body.action, unitName: paths.unitName })
      );
      return;
    }

    sendJson(res, 404, { error: 'not found' });
  };

  const server = createHttpServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    const path = url.pathname;

    try {
      if (path === '/' && url.searchParams.get('token') === uiToken) {
        res.writeHead(302, {
          'Set-Cookie': `pm_responder_ui=${encodeURIComponent(uiToken)}; HttpOnly; SameSite=Strict; Path=/`,
          Location: '/',
        });
        res.end();
        return;
      }

      if (path === '/health') {
        sendJson(res, 200, { ok: true, service: 'project-mailbox-responder-ui' });
        return;
      }

      if (path.startsWith('/api/')) {
        if (!authorized(req)) {
          sendJson(res, 401, { error: 'unauthorized' });
          return;
        }
        await handleApi(req, res, path);
        return;
      }

      if (path === '/' || path === '/index.html') {
        if (!authorized(req)) {
          sendText(
            res,
            401,
            '<!doctype html><meta charset="utf-8"><title>project-mailbox responder</title><p>Open the URL printed by <code>project-mailbox responder-ui</code>.</p>',
            'text/html; charset=utf-8'
          );
          return;
        }
        serveFile(res, join(UI_DIR, 'index.html'), 'text/html; charset=utf-8');
        return;
      }

      if (path === '/app.js') {
        serveFile(res, join(UI_DIR, 'app.js'), 'text/javascript; charset=utf-8');
        return;
      }

      if (path === '/style.css') {
        serveFile(res, STYLE_PATH, 'text/css; charset=utf-8');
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
        event: 'responder_ui_started',
        url: baseUrl,
      })
    );
  }

  return {
    server,
    port: actualPort,
    url,
    token: uiToken,
    configPath: finalConfigPath,
    async close() {
      await new Promise((resolveClose) => {
        server.close(() => resolveClose());
        server.closeAllConnections?.();
      });
    },
  };
}
