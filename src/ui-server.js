import { join } from 'node:path';
import { openDatabase } from './db.js';
import { readJson, sendJson, startLocalUiServer } from './ui-common.js';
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

const STATIC_FILES = {
  '/': {
    file: join(UI_DIR, 'index.html'),
    type: 'text/html; charset=utf-8',
    auth: true,
  },
  '/app.js': {
    file: join(UI_DIR, 'app.js'),
    type: 'text/javascript; charset=utf-8',
  },
  '/common.js': {
    file: join(UI_DIR, 'common.js'),
    type: 'text/javascript; charset=utf-8',
  },
  '/style.css': {
    file: join(UI_DIR, 'style.css'),
    type: 'text/css; charset=utf-8',
  },
};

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

  const db = openDatabase(dbPath);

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

  const instance = await startLocalUiServer({
    host,
    port,
    token,
    open,
    quiet,
    service: 'project-mailbox-ui',
    cookieName: 'pm_ui',
    staticFiles: STATIC_FILES,
    handler: handleApi,
    onClose: () => db.close(),
  });

  return { ...instance, db };
}
