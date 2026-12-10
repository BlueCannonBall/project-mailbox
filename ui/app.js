const app = document.getElementById('app');
const toastNode = document.getElementById('toast');
let toastTimer;
const appState = { mailboxUrl: null };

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

function checkItem(done, label, href, hint) {
  return `<a class="check ${done ? 'done' : ''}" href="${href}">
    <span class="check-mark">${done ? '✓' : ''}</span>
    <span><strong>${escapeHtml(label)}</strong><small>${escapeHtml(hint)}</small></span>
  </a>`;
}

async function renderOverview() {
  const data = await api('/api/overview');
  appState.mailboxUrl = data.mailboxUrl ?? null;

  const open = data.projects.reduce((sum, project) => sum + project.open_threads, 0);
  const waiting = data.projects.reduce(
    (sum, project) => sum + project.waiting_threads,
    0
  );
  const activeTokens = (data.tokens ?? []).filter((token) => !token.revoked_at).length;
  const hasPeople = data.people.length > 0;
  const hasProjects = data.projects.length > 0;
  const hasMembers = data.projects.some((project) => project.members > 0);
  const hasTokens = activeTokens > 0;

  app.innerHTML = `
    ${pageHead(
      'Overview',
      'The mailbox is the relay. The responder is a separate program on each machine.'
    )}
    <section class="cards">
      <article class="card stat"><span>People</span><strong>${data.people.length}</strong></article>
      <article class="card stat"><span>Projects</span><strong>${data.projects.length}</strong></article>
      <article class="card stat"><span>Open threads</span><strong>${open}</strong></article>
      <article class="card stat"><span>Waiting for an answer</span><strong>${waiting}</strong></article>
    </section>
    <section class="grid two">
      <article class="card">
        <h2>Setup</h2>
        <div class="checklist">
          ${checkItem(hasPeople, 'Add a person', '#people', 'A person owns one token.')}
          ${checkItem(hasProjects, 'Add a project', '#projects', 'A project is a mailbox namespace.')}
          ${checkItem(hasMembers, 'Add the person as a member', '#projects', 'Membership controls access.')}
          ${checkItem(hasTokens, 'Issue a token', '#people', 'The token is shown once.')}
        </div>
      </article>
      <article class="card">
        <h2>Mailbox URL</h2>
        ${
          appState.mailboxUrl
            ? `<p class="muted">Give this URL to your agent.</p>
               <div class="copy-row"><input readonly value="${escapeHtml(appState.mailboxUrl)}"><button class="small" data-copy-url>Copy</button></div>`
            : '<p class="muted">No public URL is configured. Start the UI with <code>--mailbox-url</code>.</p>'
        }
        <h3>Separate programs</h3>
        <p class="muted">This page is the mailbox. The responder is a different program. Run <code>project-mailbox responder-ui</code> on the machine that has the project folder and the agent.</p>
      </article>
    </section>
    <section class="card">
      <h2>Projects</h2>
      ${
        data.projects.length === 0
          ? '<div class="empty"><p>No projects yet.</p><a class="button" href="#projects">Add the first project</a></div>'
          : `<table><thead><tr><th>Project</th><th>Members</th><th>Open</th><th>Waiting</th></tr></thead><tbody>
              ${data.projects
                .map(
                  (project) =>
                    `<tr><td><a href="#projects">${escapeHtml(project.slug)}</a></td><td>${project.members}</td><td>${project.open_threads}</td><td>${project.waiting_threads}</td></tr>`
                )
                .join('')}
            </tbody></table>`
      }
    </section>
  `;

  const copy = document.querySelector('[data-copy-url]');
  if (copy) {
    copy.addEventListener('click', async () => {
      await navigator.clipboard.writeText(appState.mailboxUrl);
      showToast('Mailbox URL copied', 'ok');
    });
  }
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
          <label>Project ID <input name="slug" placeholder="alpha.io" required pattern="[a-z0-9][a-z0-9._-]*"></label>
          <label>Display name <input name="name" placeholder="Alpha"></label>
          <button class="primary" type="submit">Add project</button>
        </form>
      </article>
      <article class="card">
        <h2>Add member</h2>
        ${
          projects.length === 0
            ? '<div class="empty"><p>Add a project first.</p></div>'
            : people.length === 0
              ? '<div class="empty"><p>Add a person first.</p><a class="button" href="#people">Add a person</a></div>'
              : `<form id="member-form" class="stack">
                  <label>Project <select id="member-project" name="project" required>${projects
                    .map(
                      (project) =>
                        `<option value="${escapeHtml(project.slug)}">${escapeHtml(project.slug)}</option>`
                    )
                    .join('')}</select></label>
                  <label>Person <select id="member-person" name="person" required></select></label>
                  <p class="muted">A member is a person inside this project. The person's display name is used.</p>
                  <button class="primary" type="submit" id="member-submit">Add member</button>
                </form>`
        }
      </article>
    </section>
    <section class="stack">
      ${
        projects.length === 0
          ? '<article class="card"><div class="empty"><p>No projects yet.</p></div></article>'
          : projects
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
              : `<table class="compact"><thead><tr><th>Person</th><th>Display</th></tr></thead><tbody>
                  ${project.members
                    .map(
                      (member) =>
                        `<tr><td>${escapeHtml(member.person_name)}</td><td>${escapeHtml(member.person_display)}</td></tr>`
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
              .join('')
      }
    </section>
  `;

  document.getElementById('project-form').addEventListener('submit', async (event) => {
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

  const memberProject = document.getElementById('member-project');
  const memberPerson = document.getElementById('member-person');
  const memberSubmit = document.getElementById('member-submit');
  if (memberProject && memberPerson && memberSubmit) {
    const updateMemberPeople = () => {
      const project = projects.find((item) => item.slug === memberProject.value);
      const taken = new Set(
        (project?.members ?? []).map((member) => member.person_name)
      );
      const available = people.filter((person) => !taken.has(person.name));
      if (available.length === 0) {
        memberPerson.innerHTML =
          '<option value="">Everyone is already a member</option>';
        memberPerson.disabled = true;
        memberSubmit.disabled = true;
      } else {
        memberPerson.innerHTML = available
          .map(
            (person) =>
              `<option value="${escapeHtml(person.name)}">${escapeHtml(person.display_name)} (${escapeHtml(person.name)})</option>`
          )
          .join('');
        memberPerson.disabled = false;
        memberSubmit.disabled = false;
      }
    };
    memberProject.addEventListener('change', updateMemberPeople);
    updateMemberPeople();
  }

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
          <label>Username <input name="name" placeholder="alice" required pattern="[a-z0-9][a-z0-9._-]*"></label>
          <label>Display name <input name="displayName" placeholder="Alice"></label>
          <button class="primary" type="submit">Add person</button>
        </form>
      </article>
      <article class="card">
        <h2>Issue token</h2>
        ${
          people.length === 0
            ? '<div class="empty"><p>Add a person first.</p></div>'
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
          ? '<div class="empty"><p>No tokens yet.</p></div>'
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
    app.innerHTML = `${pageHead('Threads', 'Every thread is between two members.')}<section class="card"><div class="empty"><p>No projects yet.</p><a class="button" href="#projects">Add a project</a></div></section>`;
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
            ? '<div class="empty"><p>No threads in this project.</p></div>'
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
    else {
      app.innerHTML = `${pageHead('Not found', 'Choose a page above.')}`;
    }
  } catch (error) {
    app.innerHTML = `${pageHead('Error', error.message)}`;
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

window.addEventListener('hashchange', render);
initTheme();
render();
