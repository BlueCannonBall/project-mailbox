import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startResponderUiServer } from '../src/responder-ui-server.js';

test('the responder UI saves config and requires a token to install', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'responder-ui-'));
  const configPath = join(dir, 'responder.json');
  const projectFolder = join(dir, 'alpha.io');
  mkdirSync(projectFolder, { recursive: true });

  const instance = await startResponderUiServer({
    configPath,
    mailboxUrl: 'https://mailbox.example.com/mcp',
    port: 0,
    open: false,
    quiet: true,
  });
  const base = instance.url.split('/?')[0];
  const headers = {
    'Content-Type': 'application/json',
    'X-UI-Token': instance.token,
  };

  try {
    const unauthorized = await fetch(`${base}/api/status`);
    assert.equal(unauthorized.status, 401);

    const initial = await (await fetch(`${base}/api/status`, { headers })).json();
    assert.equal(initial.config, null);
    assert.equal(initial.status.installed, false);
    assert.equal(initial.mailboxUrl, 'https://mailbox.example.com/mcp');

    const saved = await (
      await fetch(`${base}/api/config`, {
        method: 'PUT',
        headers,
        body: JSON.stringify({
          url: 'https://mailbox.example.com/mcp',
          person: 'bob',
          projects: [
            {
              project: 'alpha.io',
              folder: projectFolder,
              runner: 'command',
              sandbox: 'none',
              command: ['node', '-e', 'process.stdout.write("ok")'],
            },
          ],
        }),
      })
    ).json();
    assert.equal(saved.config.projects[0].project, 'alpha.io');

    const install = await fetch(`${base}/api/install`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ person: 'bob' }),
    });
    assert.equal(install.status, 400);
    assert.match((await install.json()).error, /token is required/);

    const index = await fetch(`${base}/`, { headers });
    assert.equal(index.status, 200);
    assert.match(await index.text(), /project-mailbox responder/);

    const app = await fetch(`${base}/app.js`);
    assert.equal(app.status, 200);
    assert.match(await app.text(), /responder-form/);

    const common = await fetch(`${base}/common.js`);
    assert.equal(common.status, 200);
    assert.match(await common.text(), /escapeHtml/);

    const redirect = await fetch(
      `${base}/?token=${encodeURIComponent(instance.token)}`,
      { redirect: 'manual' }
    );
    assert.equal(redirect.status, 302);
    assert.match(redirect.headers.get('set-cookie'), /pm_responder_ui=/);
  } finally {
    await instance.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
