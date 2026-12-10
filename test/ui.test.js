import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startUiServer } from '../src/ui-server.js';

test('the UI server manages people, projects, tokens and the responder config', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'mailbox-ui-'));
  const dbPath = join(dir, 'mailbox.db');
  const configPath = join(dir, 'responder.json');
  const projectFolder = join(dir, 'alpha.io');
  mkdirSync(projectFolder, { recursive: true });
  writeFileSync(join(projectFolder, 'README.md'), 'notes\n');

  const instance = await startUiServer({
    dbPath,
    port: 0,
    configPath,
    mailboxUrl: 'https://mailbox.example.com/mcp',
    open: false,
    quiet: true,
  });
  const base = instance.url.split('/?')[0];
  const headers = {
    'Content-Type': 'application/json',
    'X-UI-Token': instance.token,
  };

  try {
    const unauthorized = await fetch(`${base}/api/overview`);
    assert.equal(unauthorized.status, 401);

    const overview = await (await fetch(`${base}/api/overview`, { headers })).json();
    assert.equal(overview.people.length, 0);
    assert.equal(overview.projects.length, 0);
    assert.equal(overview.responder, true);
    assert.equal(overview.mailboxUrl, 'https://mailbox.example.com/mcp');

    const person = await (
      await fetch(`${base}/api/people`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ name: 'alice', displayName: 'Alice' }),
      })
    ).json();
    assert.equal(person.person.name, 'alice');

    const project = await (
      await fetch(`${base}/api/projects`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ slug: 'alpha.io', name: 'Alpha' }),
      })
    ).json();
    assert.equal(project.project.slug, 'alpha.io');

    const member = await (
      await fetch(`${base}/api/members`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ project: 'alpha.io', person: 'alice' }),
      })
    ).json();
    assert.equal(member.member.person_name, 'alice');

    const issued = await (
      await fetch(`${base}/api/tokens`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ person: 'alice' }),
      })
    ).json();
    assert.match(issued.token.token, /^pm_/);

    const tokens = await (await fetch(`${base}/api/tokens`, { headers })).json();
    assert.equal(tokens.tokens.length, 1);
    assert.equal(tokens.tokens[0].token_prefix, issued.token.token.slice(0, 12));

    const configBody = {
      url: 'https://mailbox.example.com/mcp',
      person: 'alice',
      intervalSeconds: 5,
      timeoutSeconds: 60,
      maxAttempts: 2,
      maxTokensPerThread: 1000,
      maxTokensPerDay: 2000,
      projects: [
        {
          project: 'alpha.io',
          folder: projectFolder,
          runner: 'opencode',
          sandbox: 'bwrap',
        },
      ],
    };
    const saved = await (
      await fetch(`${base}/api/responder`, {
        method: 'PUT',
        headers,
        body: JSON.stringify(configBody),
      })
    ).json();
    assert.equal(saved.config.intervalSeconds, 5);
    assert.equal(saved.config.projects[0].project, 'alpha.io');

    const responder = await (
      await fetch(`${base}/api/responder`, { headers })
    ).json();
    assert.equal(responder.config.projects.length, 1);
    assert.equal(responder.configPath, configPath);
    assert.equal(responder.status.installed, false);
    assert.equal(responder.mailboxUrl, 'https://mailbox.example.com/mcp');

    const updatedOverview = await (
      await fetch(`${base}/api/overview`, { headers })
    ).json();
    assert.equal(updatedOverview.people.length, 1);
    assert.equal(updatedOverview.projects.length, 1);

    const index = await fetch(`${base}/`, { headers });
    assert.equal(index.status, 200);
    assert.match(await index.text(), /project-mailbox/);

    const app = await fetch(`${base}/app.js`);
    assert.equal(app.status, 200);
    assert.match(await app.text(), /renderOverview/);

    const redirect = await fetch(`${base}/?token=${encodeURIComponent(instance.token)}`, {
      redirect: 'manual',
    });
    assert.equal(redirect.status, 302);
    assert.match(redirect.headers.get('set-cookie'), /pm_ui=/);
  } finally {
    await instance.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the UI can hide the responder page', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'mailbox-ui-'));
  const dbPath = join(dir, 'mailbox.db');
  const instance = await startUiServer({
    dbPath,
    port: 0,
    responder: false,
    open: false,
    quiet: true,
  });
  const base = instance.url.split('/?')[0];
  const headers = { 'X-UI-Token': instance.token };

  try {
    const overview = await (await fetch(`${base}/api/overview`, { headers })).json();
    assert.equal(overview.responder, false);
    assert.equal(overview.configPath, null);
    assert.equal(overview.unitPath, null);

    const responder = await fetch(`${base}/api/responder`, { headers });
    assert.equal(responder.status, 404);
  } finally {
    await instance.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the responder only UI works without a database', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'mailbox-ui-'));
  const configPath = join(dir, 'responder.json');
  const projectFolder = join(dir, 'alpha.io');
  mkdirSync(projectFolder, { recursive: true });
  const instance = await startUiServer({
    responderOnly: true,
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
    const overview = await (await fetch(`${base}/api/overview`, { headers })).json();
    assert.equal(overview.responderOnly, true);
    assert.equal(overview.mailboxUrl, 'https://mailbox.example.com/mcp');
    assert.equal(overview.people, undefined);

    const projects = await fetch(`${base}/api/projects`, { headers });
    assert.equal(projects.status, 404);

    const responder = await (
      await fetch(`${base}/api/responder`, { headers })
    ).json();
    assert.equal(responder.config, null);
    assert.equal(responder.mailboxUrl, 'https://mailbox.example.com/mcp');

    await fetch(`${base}/api/responder`, {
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
    });

    const install = await fetch(`${base}/api/responder/install`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ person: 'bob' }),
    });
    assert.equal(install.status, 400);
    assert.match((await install.json()).error, /token is required/);
  } finally {
    await instance.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
