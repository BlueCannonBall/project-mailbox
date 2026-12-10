const app = document.getElementById('app');
const toastNode = document.getElementById('toast');
let toastTimer;

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function badge(text, kind = '') {
  return `<span class="badge ${kind}">${escapeHtml(text)}</span>`;
}

function showToast(message, kind = 'info') {
  toastNode.textContent = message;
  toastNode.className = `toast show ${kind}`;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    toastNode.className = 'toast';
  }, 4000);
}

async function api(path, options = {}) {
  const response = await fetch(path, {
    ...options,
    headers: {
      'Content-Type': 'application/json',
      ...(options.headers ?? {}),
    },
  });
  const text = await response.text();
  const data = text ? JSON.parse(text) : {};
  if (!response.ok) {
    throw new Error(data.error ?? `request failed ${response.status}`);
  }
  return data;
}

function pageHead(title, subtitle) {
  return `<section class="page-head"><div><h1>${escapeHtml(title)}</h1><p class="muted">${escapeHtml(subtitle)}</p></div></section>`;
}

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
    <section class="card">
      <div class="row between">
        <div><h2>Service</h2><p class="muted">${escapeHtml(status.unitPath ?? '')}</p></div>
        ${status.installed ? (status.active ? badge('installed and active', 'ok') : badge('installed, stopped', '')) : badge('not installed', 'error')}
      </div>
      <div class="row">
        <button class="small" data-action="start" ${status.installed ? '' : 'disabled'}>Start</button>
        <button class="small" data-action="stop" ${status.installed ? '' : 'disabled'}>Stop</button>
        <button class="small" data-action="restart" ${status.installed ? '' : 'disabled'}>Restart</button>
        <button class="small" data-action="status" ${status.installed ? '' : 'disabled'}>Status</button>
      </div>
      <pre id="action-output" class="output"></pre>
      ${
        status.installed && !status.active
          ? `<pre class="output">systemctl --user daemon-reload
systemctl --user enable --now ${escapeHtml(status.unitName ?? 'project-mailbox-responder')}</pre>`
          : ''
      }
    </section>
    <section class="card">
      <form id="responder-form" class="stack">
        <div class="grid two">
          <label>Mailbox URL <input name="url" value="${escapeHtml(config.url)}" required></label>
          <label>Person <input name="person" value="${escapeHtml(config.person ?? '')}" placeholder="bob"></label>
        </div>
        <label>Mailbox token <input name="token" type="password" placeholder="pm_..." autocomplete="off" required></label>
        <p class="muted">Paste the person token. It is written to the env file.</p>
        <div class="grid three">
          <label>Interval seconds <input name="intervalSeconds" type="number" min="1" value="${config.intervalSeconds}"></label>
          <label>Timeout seconds <input name="timeoutSeconds" type="number" min="1" value="${config.timeoutSeconds}"></label>
          <label>Max attempts <input name="maxAttempts" type="number" min="1" value="${config.maxAttempts}"></label>
        </div>
        <div class="grid two">
          <label>Tokens per thread <input name="maxTokensPerThread" type="number" min="1" value="${config.maxTokensPerThread}"></label>
          <label>Tokens per person per day <input name="maxTokensPerDay" type="number" min="1" value="${config.maxTokensPerDay}"></label>
        </div>
        <h2>Projects</h2>
        <div id="project-rows" class="stack"></div>
        <button type="button" id="add-project-row" class="small">Add project</button>
        <div class="row">
          <button class="primary" type="submit">Save config</button>
          <button type="button" id="install-responder">Install service</button>
        </div>
      </form>
    </section>
    <section class="card" id="install-result"></section>
  `;

  const rows = document.getElementById('project-rows');

  const addRow = (project = {}) => {
    const row = document.createElement('div');
    row.className = 'project-row';
    row.innerHTML = `
      <label>Project <input name="project" value="${escapeHtml(project.project ?? '')}" placeholder="alpha.io" required></label>
      <label>Folder <input name="folder" value="${escapeHtml(project.folder ?? '')}" placeholder="/home/me/code/alpha.io" required></label>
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
      <label class="command-field">Command JSON <input name="command" value="${escapeHtml(project.command ? JSON.stringify(project.command) : '')}" placeholder='["my-acp-server"]'></label>
      <button type="button" class="small danger remove-row">Remove</button>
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
    const projectRows = [...rows.querySelectorAll('.project-row')]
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
      document.getElementById('install-result').innerHTML = `
        <h2>Installed</h2>
        <p><strong>Config</strong> <code>${escapeHtml(result.configPath)}</code></p>
        <p><strong>Env</strong> <code>${escapeHtml(result.envPath)}</code></p>
        <p><strong>Service</strong> <code>${escapeHtml(result.unitPath)}</code></p>
        <h3>Next</h3>
        <pre class="output">${escapeHtml(result.commands.join('\n'))}</pre>
      `;
      showToast('Service files written', 'ok');
      await render();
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
        document.getElementById('action-output').textContent = result.ok
          ? result.stdout || 'ok'
          : result.error || result.stderr || 'failed';
      } catch (error) {
        showToast(error.message, 'error');
      }
    });
  }
}

function initTheme() {
  const saved = localStorage.getItem('pm_theme');
  if (saved) document.documentElement.dataset.theme = saved;
  const button = document.getElementById('theme-toggle');
  if (!button) return;
  const update = () => {
    const current = document.documentElement.dataset.theme;
    button.textContent =
      current === 'dark' ? 'Dark' : current === 'light' ? 'Light' : 'Auto';
  };
  update();
  button.addEventListener('click', () => {
    const current = document.documentElement.dataset.theme;
    const next = current === 'light' ? 'dark' : current === 'dark' ? '' : 'light';
    if (next) document.documentElement.dataset.theme = next;
    else delete document.documentElement.dataset.theme;
    localStorage.setItem('pm_theme', next);
    update();
  });
}

initTheme();
render().catch((error) => {
  app.innerHTML = pageHead('Error', error.message);
});
