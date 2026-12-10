import { api, badge, escapeHtml, initTheme, pageHead, showToast } from './common.js';

const app = document.getElementById('app');

async function render() {
  const data = await api('/api/status');
  const status = data.status ?? { installed: false, active: false };
  const config = data.config ?? {
    url: data.mailboxUrl ?? 'http://127.0.0.1:8787/mcp',
    intervalSeconds: 10,
    timeoutSeconds: 180,
    maxAttempts: 3,
    maxTokensPerThread: 250000,
    maxTokensPerDay: 1000000,
    projects: [{ project: '', folder: '', runner: 'opencode', sandbox: 'bwrap' }],
  };

  app.innerHTML = `
    ${pageHead('Responder', 'This machine runs the responder. The mailbox is remote.')}
    <div class="banner">
      <strong>This is the responder program.</strong>
      The mailbox is a separate program on another machine. This page only configures the responder on this machine.
    </div>
    <form id="responder-form" class="form-page">
      <section class="card">
        <div class="row between card-header">
          <div>
            <h2>Service</h2>
            <p class="muted">${escapeHtml(status.unitName ?? 'project-mailbox-responder')}</p>
          </div>
          ${status.installed ? (status.active ? badge('installed and active', 'ok') : badge('installed, stopped', '')) : badge('not installed', 'error')}
        </div>
        <div class="row">
          <button type="button" class="small" data-action="start" ${status.installed ? '' : 'disabled'}>Start</button>
          <button type="button" class="small" data-action="stop" ${status.installed ? '' : 'disabled'}>Stop</button>
          <button type="button" class="small" data-action="restart" ${status.installed ? '' : 'disabled'}>Restart</button>
          <button type="button" class="small" data-action="status" ${status.installed ? '' : 'disabled'}>Status</button>
        </div>
        <details class="paths">
          <summary>Paths</summary>
          <p class="muted">Unit ${escapeHtml(status.unitPath ?? '')}</p>
          <p class="muted">Config ${escapeHtml(data.configPath ?? '')}</p>
          <p class="muted">Env ${escapeHtml(data.envPath ?? '')}</p>
        </details>
        <pre id="action-output" class="output"></pre>
        ${
          status.installed && !status.active
            ? `<pre class="output">systemctl --user daemon-reload
systemctl --user enable --now ${escapeHtml(status.unitName ?? 'project-mailbox-responder')}</pre>`
            : ''
        }
      </section>
      <section class="card">
        <h2>Connection</h2>
        <div class="stack">
          <div class="grid two">
            <label>Mailbox URL <input name="url" value="${escapeHtml(config.url)}" required></label>
            <label>Person <input name="person" value="${escapeHtml(config.person ?? '')}" placeholder="bob"></label>
          </div>
          <label>Mailbox token <input name="token" type="password" placeholder="pm_..." autocomplete="off"></label>
          <p class="hint">Paste the person token. It is written to the env file.</p>
        </div>
      </section>
      <section class="card">
        <h2>Limits</h2>
        <div class="stack">
          <div class="grid three">
            <label>Interval seconds <input name="intervalSeconds" type="number" min="1" value="${config.intervalSeconds}"></label>
            <label>Timeout seconds <input name="timeoutSeconds" type="number" min="1" value="${config.timeoutSeconds}"></label>
            <label>Max attempts <input name="maxAttempts" type="number" min="1" value="${config.maxAttempts}"></label>
          </div>
          <div class="grid two">
            <label>Tokens per thread <input name="maxTokensPerThread" type="number" min="1" value="${config.maxTokensPerThread}"></label>
            <label>Tokens per person per day <input name="maxTokensPerDay" type="number" min="1" value="${config.maxTokensPerDay}"></label>
          </div>
        </div>
      </section>
      <section class="card">
        <div class="row between card-header">
          <h2>Projects</h2>
          <button type="button" id="add-project-row" class="small">Add project</button>
        </div>
        <div id="project-rows" class="stack project-list"></div>
      </section>
      <div class="form-actions">
        <button class="primary" type="submit">Save config</button>
        <button type="button" id="install-responder">Install service</button>
      </div>
    </form>
    <section class="card" id="install-result"></section>
  `;

  const rows = document.getElementById('project-rows');

  const addRow = (project = {}) => {
    const row = document.createElement('div');
    row.className = 'project-card';
    row.innerHTML = `
      <div class="grid two">
        <label>Project <input name="project" value="${escapeHtml(project.project ?? '')}" placeholder="alpha.io" required></label>
        <label>Folder <input name="folder" value="${escapeHtml(project.folder ?? '')}" placeholder="/home/me/code/alpha.io" required></label>
      </div>
      <div class="grid two">
        <label>Runner <select name="runner">${['opencode', 'claude', 'hermes', 'grok', 'codex', 'antigravity', 'command']
          .map(
            (runner) =>
              `<option value="${runner}" ${project.runner === runner ? 'selected' : ''}>${runner}</option>`
          )
          .join('')}</select></label>
        <label>Sandbox <select name="sandbox">${['none', 'bwrap']
          .map(
            (sandbox) =>
              `<option value="${sandbox}" ${project.sandbox === sandbox ? 'selected' : ''}>${sandbox}</option>`
          )
          .join('')}</select></label>
      </div>
      <label class="command-field">Command JSON <input name="command" value="${escapeHtml(project.command ? JSON.stringify(project.command) : '')}" placeholder='["my-acp-server"]'></label>
      <div class="row project-actions">
        <button type="button" class="small danger remove-row">Remove project</button>
      </div>
    `;
    rows.appendChild(row);

    const runner = row.querySelector('[name=runner]');
    const commandField = row.querySelector('.command-field');
    const toggleCommand = () => {
      commandField.style.display = runner.value === 'command' ? '' : 'none';
    };
    runner.addEventListener('change', toggleCommand);
    toggleCommand();
    row.querySelector('.remove-row').addEventListener('click', () => row.remove());
  };

  for (const project of config.projects) addRow(project);
  document.getElementById('add-project-row').addEventListener('click', () => {
    addRow({ runner: 'opencode', sandbox: 'bwrap' });
  });

  const readForm = () => {
    const form = new FormData(document.getElementById('responder-form'));
    const projectRows = [...rows.querySelectorAll('.project-card')]
      .map((row) => {
        const runner = row.querySelector('[name=runner]').value;
        const command = row.querySelector('[name=command]').value.trim();
        return {
          project: row.querySelector('[name=project]').value.trim(),
          folder: row.querySelector('[name=folder]').value.trim(),
          runner,
          sandbox: row.querySelector('[name=sandbox]').value,
          ...(runner === 'command' ? { command: JSON.parse(command) } : {}),
        };
      })
      .filter((row) => row.project && row.folder);

    return {
      url: form.get('url'),
      person: form.get('person') || undefined,
      intervalSeconds: Number(form.get('intervalSeconds')),
      timeoutSeconds: Number(form.get('timeoutSeconds')),
      maxAttempts: Number(form.get('maxAttempts')),
      maxTokensPerThread: Number(form.get('maxTokensPerThread')),
      maxTokensPerDay: Number(form.get('maxTokensPerDay')),
      projects: projectRows,
    };
  };

  document.getElementById('responder-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    try {
      const body = readForm();
      if (body.projects.length === 0) throw new Error('add at least one project');
      await api('/api/config', {
        method: 'PUT',
        body: JSON.stringify(body),
      });
      showToast('Config saved', 'ok');
    } catch (error) {
      showToast(error.message, 'error');
    }
  });

  document.getElementById('install-responder').addEventListener('click', async () => {
    try {
      const body = readForm();
      if (body.projects.length === 0) throw new Error('add at least one project');
      if (!body.person) throw new Error('choose a person');
      const token = document.querySelector('[name=token]').value.trim();
      if (!token) throw new Error('paste a mailbox token');
      await api('/api/config', {
        method: 'PUT',
        body: JSON.stringify(body),
      });
      const result = await api('/api/install', {
        method: 'POST',
        body: JSON.stringify({ person: body.person, token }),
      });
      await render();
      document.getElementById('install-result').innerHTML = `
        <h2>Installed</h2>
        <p><strong>Config</strong> <code>${escapeHtml(result.configPath)}</code></p>
        <p><strong>Env</strong> <code>${escapeHtml(result.envPath)}</code></p>
        <p><strong>Service</strong> <code>${escapeHtml(result.unitPath)}</code></p>
        <h3>Next</h3>
        <pre class="output">${escapeHtml(result.commands.join('\n'))}</pre>
      `;
      showToast('Service files written', 'ok');
    } catch (error) {
      showToast(error.message, 'error');
    }
  });

  for (const button of document.querySelectorAll('[data-action]')) {
    button.addEventListener('click', async () => {
      try {
        const result = await api('/api/action', {
          method: 'POST',
          body: JSON.stringify({ action: button.dataset.action }),
        });
        await render();
        const output = document.getElementById('action-output');
        if (output) {
          output.textContent = result.ok
            ? result.stdout || 'ok'
            : result.error || result.stderr || 'failed';
        }
      } catch (error) {
        showToast(error.message, 'error');
      }
    });
  }
}

initTheme();
render().catch((error) => {
  app.innerHTML = pageHead('Error', error.message);
});
