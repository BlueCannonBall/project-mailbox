import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { installResponder } from './install-responder.js';
import {
  envPathForConfig,
  readResponderConfig,
  responderPaths,
  writeResponderConfig,
} from './config.js';
import { readJson, sendJson, startLocalUiServer } from './ui-common.js';

const UI_DIR = join(import.meta.dirname, '..', 'responder-ui');
const STYLE_DIR = join(import.meta.dirname, '..', 'ui');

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
    file: join(STYLE_DIR, 'common.js'),
    type: 'text/javascript; charset=utf-8',
  },
  '/style.css': {
    file: join(STYLE_DIR, 'style.css'),
    type: 'text/css; charset=utf-8',
  },
};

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

  const instance = await startLocalUiServer({
    host,
    port,
    token,
    open,
    quiet,
    service: 'project-mailbox-responder-ui',
    cookieName: 'pm_responder_ui',
    staticFiles: STATIC_FILES,
    handler: handleApi,
  });

  return { ...instance, configPath: finalConfigPath };
}
