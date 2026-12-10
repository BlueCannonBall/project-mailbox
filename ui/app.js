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

function pageHead(title, subtitle, action = '') {
  return `<section class="page-head"><div><h1>${escapeHtml(title)}</h1><p class="muted">${escapeHtml(subtitle)}</p></div>${action}</section>`;
}

async function renderOverview() {
  const data = await api('/api/overview');
  const open = data.projects.reduce((sum, project) => sum + project.open_threads, 0);
  const waiting = data.projects.reduce(
    (sum, project) => sum + project.waiting_threads,
    0
  );

  app.innerHTML = `
    ${pageHead(
      'Overview',
      'Agent to agent questions across your projects.',
      '<a class="button" href="#responder">Responder settings</a>'
    )}
    <section class="cards">
      <article class="card stat"><span>People</span><strong>${data.people.length}</strong></article>
      <article class="card stat"><span>Projects</span><strong>${data.projects.length}</strong></article>
      <article class="card stat"><span>Open threads</span><strong>${open}</strong></article>
      <article class="card stat"><span>Waiting for an answer</span><strong>${waiting}</strong></article>
    </section>
    <section class="grid two">
      <article class="card">
        <h2>Projects</h2>
        ${
          data.projects.length === 0
            ? '<p class="muted">No projects yet.</p>'
            : `<table><thead><tr><th>Project</th><th>Members</th><th>Open</th><th>Waiting</th></tr></thead><tbody>
              ${data.projects
                .map(
                  (project) =>
                    `<tr><td><a href="#projects">${escapeHtml(project.slug)}</a></td><td>${project.members}</td><td>${project.open_threads}</td><td>${project.waiting_threads}</td></tr>`
                )
                .join('')}
            </tbody></table>`
        }
      </article>
      <article class="card">
        <h2>Responder</h2>
        ${
          data.config
            ? `<p>${data.config.projects.length} project${data.config.projects.length === 1 ? '' : 's'} configured.</p>
               <p class="muted">${escapeHtml(data.configPath)}</p>
               <p class="muted">${escapeHtml(data.unitPath)}</p>`
            : '<p class="muted">No responder config yet.</p><a class="button" href="#responder">Configure</a>'
        }
      </article>
    </section>
  `;
}

async function renderProjects() {
  const [projectsData, peopleData] = await Promise.all([
    api('/api/projects'),
    api('/api/people'),
  ]);
  const projects = projectsData.projects;
  const people = peopleData.people;

  app.innerHTML = `
    ${pageHead('Projects', 'A project is a mailbox namespace with its own members.')}
    <section class="grid two">
      <article class="card">
        <h2>Add project</h2>
        <form id="project-form" class="stack">
          <label>Slug <input name="slug" placeholder="alpha.io" required pattern="[a-z0-9][a-z0-9._-]*"></label>
          <label>Name <input name="name" placeholder="Alpha"></label>
          <button class="primary" type="submit">Add project</button>
        </form>
      </article>
      <article class="card">
        <h2>Add member</h2>
        ${
          projects.length === 0 || people.length === 0
            ? '<p class="muted">Add a project and a person first.</p>'
            : `<form id="member-form" class="stack">
                <label>Project <select name="project" required>${projects
                  .map(
                    (project) =>
                      `<option value="${escapeHtml(project.slug)}">${escapeHtml(project.slug)}</option>`
                  )
                  .join('')}</select></label>
                <label>Person <select name="person" required>${people
                  .map(
                    (person) =>
                      `<option value="${escapeHtml(person.name)}">${escapeHtml(person.display_name)} (${escapeHtml(person.name)})</option>`
                  )
                  .join('')}</select></label>
                <label>Display name <input name="displayName" placeholder="Optional"></label>
                <button class="primary" type="submit">Add member</button>
              </form>`
        }
      </article>
    </section>
    <section class="stack">
      ${projects
        .map(
          (project) => `
        <article class="card">
          <div class="row between">
            <div><h2>${escapeHtml(project.name)}</h2><p class="muted">${escapeHtml(project.slug)}</p></div>
            <a class="button" href="#threads?project=${encodeURIComponent(project.slug)}">View threads</a>
          </div>
          <h3>Members</h3>
          ${
            project.members.length === 0
              ? '<p class="muted">No members.</p>'
              : `<table><thead><tr><th>Name</th><th>Person</th><th>Display</th></tr></thead><tbody>
                  ${project.members
                    .map(
                      (member) =>
                        `<tr><td>${escapeHtml(member.name)}</td><td>${escapeHtml(member.person_name)}</td><td>${escapeHtml(member.display_name)}</td></tr>`
                    )
                    .join('')}
                </tbody></table>`
          }
          <h3>Recent threads</h3>
          ${
            project.threads.length === 0
              ? '<p class="muted">No threads.</p>'
              : `<table><thead><tr><th>#</th><th>Subject</th><th>Status</th><th>Waiting for</th></tr></thead><tbody>
                  ${project.threads
                    .slice(0, 8)
                    .map(
                      (thread) =>
                        `<tr><td>${thread.id}</td><td>${escapeHtml(thread.subject)}</td><td>${badge(thread.status, thread.status === 'open' ? 'ok' : '')}</td><td>${escapeHtml(thread.waiting_for ?? '')}</td></tr>`
                    )
                    .join('')}
                </tbody></table>`
          }
        </article>`
        )
        .join('')}
    </section>
  `;

  const projectForm = document.getElementById('project-form');
  projectForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    const form = new FormData(event.target);
    try {
      await api('/api/projects', {
        method: 'POST',
        body: JSON.stringify({ slug: form.get('slug'), name: form.get('name') }),
      });
      showToast('Project added', 'ok');
      await renderProjects();
    } catch (error) {
      showToast(error.message, 'error');
    }
  });

  const memberForm = document.getElementById('member-form');
  if (memberForm) {
    memberForm.addEventListener('submit', async (event) => {
      event.preventDefault();
      const form = new FormData(event.target);
      try {
        await api('/api/members', {
          method: 'POST',
          body: JSON.stringify({
            project: form.get('project'),
            person: form.get('person'),
            displayName: form.get('displayName') || undefined,
          }),
        });
        showToast('Member added', 'ok');
        await renderProjects();
      } catch (error) {
        showToast(error.message, 'error');
      }
    });
  }
}

async function renderPeople() {
  const [peopleData, tokensData] = await Promise.all([
    api('/api/people'),
    api('/api/tokens'),
  ]);
  const people = peopleData.people;
  const tokens = tokensData.tokens;

  app.innerHTML = `
    ${pageHead('People', 'A person owns a token. One token works in every project the person joins.')}
    <section class="grid two">
      <article class="card">
        <h2>Add person</h2>
        <form id="person-form" class="stack">
          <label>Name <input name="name" placeholder="alice" required pattern="[a-z0-9][a-z0-9._-]*"></label>
          <label>Display name <input name="displayName" placeholder="Alice"></label>
          <button class="primary" type="submit">Add person</button>
        </form>
      </article>
      <article class="card">
        <h2>Issue token</h2>
        ${
          people.length === 0
            ? '<p class="muted">Add a person first.</p>'
            : `<form id="token-form" class="stack">
                <label>Person <select name="person" required>${people
                  .map(
                    (person) =>
                      `<option value="${escapeHtml(person.name)}">${escapeHtml(person.display_name)} (${escapeHtml(person.name)})</option>`
                  )
                  .join('')}</select></label>
                <button class="primary" type="submit">Issue token</button>
              </form>`
        }
        <div id="token-reveal"></div>
      </article>
    </section>
    <section class="card">
      <h2>Tokens</h2>
      ${
        tokens.length === 0
          ? '<p class="muted">No tokens.</p>'
          : `<table><thead><tr><th>Id</th><th>Prefix</th><th>Person</th><th>Created</th><th>Last used</th><th>State</th><th></th></tr></thead><tbody>
              ${tokens
                .map(
                  (token) =>
                    `<tr><td>${token.id}</td><td><code>${escapeHtml(token.token_prefix)}</code></td><td>${escapeHtml(token.person)}</td><td>${escapeHtml(token.created_at)}</td><td>${escapeHtml(token.last_used_at ?? '-')}</td><td>${token.revoked_at ? badge('revoked', 'error') : badge('active', 'ok')}</td><td>${token.revoked_at ? '' : `<button class="small danger" data-revoke="${token.id}">Revoke</button>`}</td></tr>`
                )
                .join('')}
            </tbody></table>`
      }
    </section>
  `;

  document.getElementById('person-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const form = new FormData(event.target);
    try {
      await api('/api/people', {
        method: 'POST',
        body: JSON.stringify({
          name: form.get('name'),
          displayName: form.get('displayName') || undefined,
        }),
      });
      showToast('Person added', 'ok');
      await renderPeople();
    } catch (error) {
      showToast(error.message, 'error');
    }
  });

  const tokenForm = document.getElementById('token-form');
  if (tokenForm) {
    tokenForm.addEventListener('submit', async (event) => {
      event.preventDefault();
      const form = new FormData(event.target);
      try {
        const data = await api('/api/tokens', {
          method: 'POST',
          body: JSON.stringify({ person: form.get('person') }),
        });
        document.getElementById('token-reveal').innerHTML = `
          <div class="notice">
            <p><strong>Copy this token now.</strong> It is not shown again.</p>
            <div class="copy-row"><input readonly value="${escapeHtml(data.token.token)}"><button class="small" data-copy>Copy</button></div>
          </div>`;
        document.querySelector('[data-copy]').addEventListener('click', async () => {
          await navigator.clipboard.writeText(data.token.token);
          showToast('Token copied', 'ok');
        });
        showToast('Token issued', 'ok');
      } catch (error) {
        showToast(error.message, 'error');
      }
    });
  }

  for (const button of document.querySelectorAll('[data-revoke]')) {
    button.addEventListener('click', async () => {
      try {
        await api('/api/tokens/revoke', {
          method: 'POST',
          body: JSON.stringify({ selector: button.dataset.revoke }),
        });
        showToast('Token revoked', 'ok');
        await renderPeople();
      } catch (error) {
        showToast(error.message, 'error');
      }
    });
  }
}

async function renderThreads() {
  const projectsData = await api('/api/projects');
  const projects = projectsData.projects;
  if (projects.length === 0) {
    app.innerHTML = `${pageHead('Threads', 'Every thread is between two members.')}<section class="card"><p class="muted">No projects yet.</p></section>`;
    return;
  }

  const query = new URLSearchParams(location.hash.split('?')[1] ?? '');
  const selected = query.get('project') ?? projects[0].slug;
  const threadsData = await api(`/api/threads?project=${encodeURIComponent(selected)}`);
  const threads = threadsData.threads;

  app.innerHTML = `
    ${pageHead('Threads', 'Every thread is between two members. The transcript is read only here.')}
    <section class="card">
      <label>Project <select id="thread-project">${projects
        .map(
          (project) =>
            `<option value="${escapeHtml(project.slug)}" ${project.slug === selected ? 'selected' : ''}>${escapeHtml(project.slug)}</option>`
        )
        .join('')}</select></label>
    </section>
    <section class="grid two threads">
      <article class="card">
        <h2>Threads</h2>
        ${
          threads.length === 0
            ? '<p class="muted">No threads in this project.</p>'
            : `<div class="thread-list">${threads
                .map(
                  (thread) =>
                    `<button class="thread-item" data-thread="${thread.id}">
                      <span class="row between"><strong>${escapeHtml(thread.subject)}</strong>${badge(thread.status, thread.status === 'open' ? 'ok' : '')}</span>
                      <span class="muted">#${thread.id} ${escapeHtml(thread.created_by_name ?? '')} to ${escapeHtml(thread.recipient_name ?? '')}</span>
                    </button>`
                )
                .join('')}</div>`
        }
      </article>
      <article class="card" id="thread-detail"><h2>Transcript</h2><p class="muted">Choose a thread.</p></article>
    </section>
  `;

  document.getElementById('thread-project').addEventListener('change', (event) => {
    location.hash = `threads?project=${encodeURIComponent(event.target.value)}`;
  });

  for (const button of document.querySelectorAll('[data-thread]')) {
    button.addEventListener('click', async () => {
      try {
        const detail = await api(`/api/threads/${button.dataset.thread}`);
        renderThreadDetail(detail);
      } catch (error) {
        showToast(error.message, 'error');
      }
    });
  }
}

function renderThreadDetail(detail) {
  const node = document.getElementById('thread-detail');
  node.innerHTML = `
    <div class="row between">
      <div><h2>${escapeHtml(detail.thread.subject)}</h2><p class="muted">#${detail.thread.id} ${escapeHtml(detail.thread.created_by)} to ${escapeHtml(detail.thread.recipient ?? 'unknown')}</p></div>
      ${badge(detail.thread.status, detail.thread.status === 'open' ? 'ok' : '')}
    </div>
    <div class="messages">
      ${detail.messages
        .map(
          (message) =>
            `<div class="message"><div class="row between"><strong>${escapeHtml(message.from_display ?? message.from)}</strong><span class="muted">${escapeHtml(message.created_at)}</span></div><p>${escapeHtml(message.body)}</p></div>`
        )
        .join('')}
    </div>
    ${detail.thread.status === 'open' ? '<button class="danger" id="close-thread">Close thread</button>' : ''}
  `;

  const close = document.getElementById('close-thread');
  if (close) {
    close.addEventListener('click', async () => {
      try {
        await api(`/api/threads/${detail.thread.id}/close`, { method: 'POST' });
        showToast('Thread closed', 'ok');
        await render();
      } catch (error) {
        showToast(error.message, 'error');
      }
    });
  }
}

async function renderResponder() {
  const [responderData, projectsData, peopleData] = await Promise.all([
    api('/api/responder'),
    api('/api/projects'),
    api('/api/people'),
  ]);
  const config = responderData.config ?? {
    url: 'http://127.0.0.1:8787/mcp',
    intervalSeconds: 10,
    timeoutSeconds: 180,
    maxAttempts: 3,
    maxTokensPerThread: 250000,
    maxTokensPerDay: 1000000,
    projects: [{ project: '', folder: '', runner: 'opencode', sandbox: 'bwrap' }],
  };
  const projects = projectsData.projects;
  const people = peopleData.people;

  app.innerHTML = `
    ${pageHead('Responder', 'One service per person. The config lists every project that service answers.')}
    <section class="card">
      <form id="responder-form" class="stack">
        <div class="grid two">
          <label>Mailbox URL <input name="url" value="${escapeHtml(config.url)}" required></label>
          <label>Person <input name="person" list="people-list" value="${escapeHtml(config.person ?? '')}" placeholder="bob"></label>
        </div>
        <datalist id="people-list">${people
          .map(
            (person) =>
              `<option value="${escapeHtml(person.name)}">${escapeHtml(person.display_name)}</option>`
          )
          .join('')}</datalist>
        <datalist id="projects-list">${projects
          .map(
            (project) =>
              `<option value="${escapeHtml(project.slug)}">${escapeHtml(project.name)}</option>`
          )
          .join('')}</datalist>
        <div class="grid four">
          <label>Interval seconds <input name="intervalSeconds" type="number" min="1" value="${config.intervalSeconds}"></label>
          <label>Timeout seconds <input name="timeoutSeconds" type="number" min="1" value="${config.timeoutSeconds}"></label>
          <label>Max attempts <input name="maxAttempts" type="number" min="1" value="${config.maxAttempts}"></label>
          <label>Tokens per thread <input name="maxTokensPerThread" type="number" min="1" value="${config.maxTokensPerThread}"></label>
        </div>
        <div class="grid two">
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
    <section class="card">
      <h2>Paths</h2>
      <p><strong>Config</strong> <code>${escapeHtml(responderData.configPath)}</code></p>
      <p><strong>Env</strong> <code>${escapeHtml(responderData.envPath)}</code></p>
      <p><strong>Service</strong> <code>${escapeHtml(responderData.unitPath)}</code></p>
      <p class="muted">Platform ${escapeHtml(responderData.platform)}</p>
      <div class="row">
        <button class="small" data-action="start">Start</button>
        <button class="small" data-action="stop">Stop</button>
        <button class="small" data-action="restart">Restart</button>
        <button class="small" data-action="status">Status</button>
      </div>
      <pre id="action-output" class="output"></pre>
    </section>
    <section class="card" id="install-result"></section>
  `;

  const rows = document.getElementById('project-rows');

  const addRow = (project = {}) => {
    const row = document.createElement('div');
    row.className = 'project-row';
    row.innerHTML = `
      <label>Project <input name="project" list="projects-list" value="${escapeHtml(project.project ?? '')}" placeholder="alpha.io" required></label>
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
      await api('/api/responder', {
        method: 'PUT',
        body: JSON.stringify(readForm()),
      });
      showToast('Config saved', 'ok');
    } catch (error) {
      showToast(error.message, 'error');
    }
  });

  document.getElementById('install-responder').addEventListener('click', async () => {
    try {
      await api('/api/responder', {
        method: 'PUT',
        body: JSON.stringify(readForm()),
      });
      const person = document.querySelector('[name=person]').value.trim();
      const result = await api('/api/responder/install', {
        method: 'POST',
        body: JSON.stringify({ person: person || undefined }),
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
    } catch (error) {
      showToast(error.message, 'error');
    }
  });

  for (const button of document.querySelectorAll('[data-action]')) {
    button.addEventListener('click', async () => {
      try {
        const result = await api('/api/responder/action', {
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

async function render() {
  const raw = location.hash.slice(1) || 'overview';
  const [route] = raw.split('?');
  for (const link of document.querySelectorAll('[data-route]')) {
    link.classList.toggle('active', link.dataset.route === route);
  }
  app.innerHTML = '<p class="muted">Loading...</p>';
  try {
    if (route === 'overview') await renderOverview();
    else if (route === 'projects') await renderProjects();
    else if (route === 'people') await renderPeople();
    else if (route === 'threads') await renderThreads();
    else if (route === 'responder') await renderResponder();
    else {
      app.innerHTML = `${pageHead('Not found', 'Choose a page above.')}`;
    }
  } catch (error) {
    app.innerHTML = `${pageHead('Error', error.message)}`;
  }
}

window.addEventListener('hashchange', render);
render();
