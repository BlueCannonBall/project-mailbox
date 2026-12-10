import { createServer as createHttpServer } from 'node:http';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { openDatabase } from './db.js';
import {
  addMember,
  addPerson,
  adminCloseThread,
  createProject,
  issueToken,
  listPeople,
  listProjects,
  listTokens,
  projectLog,
  revokeToken,
  status,
  threadDetail,
} from './store.js';

const UI_DIR = join(import.meta.dirname, '..', 'ui');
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

export async function startUiServer({
  dbPath,
  host = '127.0.0.1',
  port = 8788,
  token,
  open = false,
  quiet = false,
  mailboxUrl,
} = {}) {
  if (!dbPath) throw new Error('dbPath is required');
  if (!LOOPBACK.has(host)) {
    throw new Error('the UI only binds to a loopback address');
  }

  const db = openDatabase(dbPath);
  const uiToken = token ?? randomBytes(24).toString('base64url');

  const authorized = (req) => {
    const header = req.headers['x-ui-token'];
    if (typeof header === 'string' && header === uiToken) return true;
    const cookie = parseCookies(req.headers.cookie ?? '');
    return cookie.pm_ui === uiToken;
  };

  const handleApi = async (req, res, path, url) => {
    const method = req.method ?? 'GET';

    if (method === 'GET' && path === '/api/overview') {
      const summaries = status(db);
      sendJson(res, 200, {
        people: listPeople(db),
        projects: summaries.projects,
        tokens: listTokens(db),
        mailboxUrl: mailboxUrl ?? null,
        platform: process.platform,
      });
      return;
    }

    if (method === 'GET' && path === '/api/projects') {
      const projects = listProjects(db).map((project) => {
        const detail = status(db, project.slug);
        return {
          slug: project.slug,
          name: project.name,
          created_at: project.created_at,
          members: detail.members,
          threads: detail.threads,
        };
      });
      sendJson(res, 200, { projects });
      return;
    }

    if (method === 'POST' && path === '/api/projects') {
      const body = await readJson(req);
      const project = createProject(db, { slug: body.slug, name: body.name });
      sendJson(res, 201, { project });
      return;
    }

    if (method === 'GET' && path === '/api/people') {
      sendJson(res, 200, { people: listPeople(db) });
      return;
    }

    if (method === 'POST' && path === '/api/people') {
      const body = await readJson(req);
      const person = addPerson(db, {
        name: body.name,
        displayName: body.displayName,
      });
      sendJson(res, 201, { person });
      return;
    }

    if (method === 'POST' && path === '/api/members') {
      const body = await readJson(req);
      const member = addMember(db, body.project, {
        personName: body.person,
        displayName: body.displayName,
      });
      sendJson(res, 201, { member });
      return;
    }

    if (method === 'GET' && path === '/api/tokens') {
      sendJson(res, 200, { tokens: listTokens(db) });
      return;
    }

    if (method === 'POST' && path === '/api/tokens') {
      const body = await readJson(req);
      const tokenInfo = issueToken(db, body.person);
      sendJson(res, 201, { token: tokenInfo });
      return;
    }

    if (method === 'POST' && path === '/api/tokens/revoke') {
      const body = await readJson(req);
      const count = revokeToken(db, body.selector);
      sendJson(res, 200, { revoked: count });
      return;
    }

    if (method === 'GET' && path === '/api/threads') {
      const project = url.searchParams.get('project');
      if (!project) {
        sendJson(res, 400, { error: 'project is required' });
        return;
      }
      sendJson(res, 200, {
        threads: projectLog(db, project, { limit: 100, full: true }),
      });
      return;
    }

    const threadMatch = /^\/api\/threads\/(\d+)$/.exec(path);
    if (method === 'GET' && threadMatch) {
      const detail = threadDetail(db, Number(threadMatch[1]), {
        limit: 200,
        full: true,
      });
      sendJson(res, 200, detail);
      return;
    }

    const closeMatch = /^\/api\/threads\/(\d+)\/close$/.exec(path);
    if (method === 'POST' && closeMatch) {
      const result = adminCloseThread(db, Number(closeMatch[1]));
      sendJson(res, 200, result);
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
          'Set-Cookie': `pm_ui=${encodeURIComponent(uiToken)}; HttpOnly; SameSite=Strict; Path=/`,
          Location: '/',
        });
        res.end();
        return;
      }

      if (path === '/health') {
        sendJson(res, 200, { ok: true, service: 'project-mailbox-ui' });
        return;
      }

      if (path.startsWith('/api/')) {
        if (!authorized(req)) {
          sendJson(res, 401, { error: 'unauthorized' });
          return;
        }
        await handleApi(req, res, path, url);
        return;
      }

      if (path === '/' || path === '/index.html') {
        if (!authorized(req)) {
          sendText(
            res,
            401,
            '<!doctype html><meta charset="utf-8"><title>project-mailbox</title><p>Open the URL printed by <code>project-mailbox ui</code>.</p>',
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
        serveFile(res, join(UI_DIR, 'style.css'), 'text/css; charset=utf-8');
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
        url: baseUrl,
      })
    );
  }

  return {
    server,
    db,
    port: actualPort,
    url,
    token: uiToken,
    async close() {
      await new Promise((resolveClose) => {
        server.close(() => resolveClose());
        server.closeAllConnections?.();
      });
      db.close();
    },
  };
}
