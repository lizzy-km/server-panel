'use strict';
/* Cloudflare Pages: projects, deployments (retry, roll back, delete) and custom domains of the Cloudflare accounts behind the connected API tokens. */

const cfpQs = (s, extra = '') => `account=${encodeURIComponent(s.account)}&cf=${encodeURIComponent(s.cf)}${extra}`;
const cfpStatus = (d) => h('span', { class: 'badge ' + (d.status === 'success' ? 'ok' : d.status === 'failure' ? 'bad' : 'warn') }, d.status ? `${d.stage || 'build'}: ${d.status}` : 'unknown');
const cfpWhen = (t) => (t ? new Date(t).toLocaleString() : '');

function cfpNewProjectDialog(s, done) {
  const name = h('input', { placeholder: 'my-site', 'aria-label': 'Project name' });
  const branch = h('input', { value: 'main', 'aria-label': 'Production branch' });
  const err = h('div', { class: 'alert crit hidden', role: 'alert' });
  const useGit = h('input', { type: 'checkbox', 'aria-label': 'Build from a Git repository' });
  const gProvider = h('select', { 'aria-label': 'Git provider' }, h('option', { value: 'github' }, 'GitHub'), h('option', { value: 'gitlab' }, 'GitLab'));
  const gOwner = h('input', { placeholder: 'my-org or username', 'aria-label': 'Repository owner' });
  const gRepo = h('input', { placeholder: 'my-site', 'aria-label': 'Repository name' });
  const gBuild = h('input', { placeholder: 'npm run build', 'aria-label': 'Build command' });
  const gOut = h('input', { placeholder: 'dist', 'aria-label': 'Output folder' });
  const gRoot = h('input', { placeholder: '(repository root)', 'aria-label': 'Root folder' });
  const gitBox = h('div', { class: 'hidden' },
    h('div', { class: 'muted', style: { fontSize: '12.5px', margin: '4px 0 8px' } }, 'Cloudflare builds the site on its own servers and redeploys on every push. Its GitHub / GitLab app must already be authorised for this Cloudflare account (Cloudflare dashboard → Workers & Pages → Create → Connect to Git, once).'),
    h('div', { class: 'grid2' }, dnsField('Provider', gProvider), dnsField('Owner', gOwner)), dnsField('Repository', gRepo),
    h('div', { class: 'grid2' }, dnsField('Build command', gBuild, 'Leave empty for a site with no build step.'), dnsField('Output folder', gOut, 'Where the build puts index.html.')), dnsField('Root folder (monorepos)', gRoot));
  useGit.addEventListener('change', () => gitBox.classList.toggle('hidden', !useGit.checked));
  const go = h('button', { class: 'primary', cmd: 'panel: creates the Pages project at Cloudflare (from a Git repository, or empty so you can upload a site)' }, 'Create');
  const close = modal('New Pages project', h('div', {}, err, dnsField('Name', name, 'Lowercase letters, digits and hyphens. The site is name.pages.dev.'), dnsField('Production branch', branch),
    h('label', { class: 'row', style: { margin: '8px 0' } }, useGit, 'Build it from a Git repository'), gitBox,
    h('div', { class: 'actions' }, h('button', { onclick: () => close() }, 'Cancel'), go)));
  go.onclick = act(go, async () => {
    err.classList.add('hidden');
    const git = useGit.checked ? { provider: gProvider.value, owner: gOwner.value.trim(), repo: gRepo.value.trim(), buildCommand: gBuild.value, outputDir: gOut.value, rootDir: gRoot.value } : undefined;
    try { await api('/api/pages/projects', { method: 'POST', body: { account: s.account, cf: s.cf, name: name.value.trim(), productionBranch: branch.value.trim(), git } }); close(); toast(git ? 'Project created and connected to the repository' : 'Project created'); done(); }
    catch (e) { err.textContent = e.message; err.classList.remove('hidden'); }
  });
}

/** Upload a built site (a folder, or several files) as a new deployment. Files go to the panel one at a time, then the panel sends them to Cloudflare. */
function cfpUploadDialog(s, project, done) {
  const folder = h('input', { type: 'file', webkitdirectory: true, multiple: true, 'aria-label': 'Site folder' });
  const files = h('input', { type: 'file', multiple: true, 'aria-label': 'Site files' });
  const branch = h('input', { value: project.productionBranch || 'main', 'aria-label': 'Branch' });
  const info = h('div', { class: 'muted', style: { fontSize: '12.5px', margin: '8px 0' } }, 'Choose the folder that holds index.html (for example dist, build or out).');
  const err = h('div', { class: 'alert crit hidden', role: 'alert' });
  const go = h('button', { class: 'primary', disabled: true, cmd: 'panel: sends the files to Cloudflare Pages as a new deployment. The branch decides production (the production branch) or a preview' }, 'Upload and deploy');
  let picked = [];
  const pick = (list) => {
    const arr = [...list];
    const top = arr.length && arr.every((f) => (f.webkitRelativePath || '').includes('/')) ? arr[0].webkitRelativePath.split('/')[0] : '';
    // a chosen folder arrives as "dist/index.html": drop the folder's own name so index.html sits at the site root
    picked = arr.map((f) => ({ f, path: top ? f.webkitRelativePath.slice(top.length + 1) : f.name })).filter((x) => x.path && !/(^|\/)(\.git|node_modules|\.DS_Store)(\/|$)/.test(x.path));
    const bytes = picked.reduce((n, x) => n + x.f.size, 0);
    info.textContent = picked.length ? `${picked.length} file${picked.length === 1 ? '' : 's'}, ${(bytes / 1048576).toFixed(1)} MB${picked.some((x) => x.path === 'index.html') ? '' : '. There is no index.html at the top of this selection.'}` : 'Nothing selected';
    go.disabled = !picked.length;
  };
  folder.addEventListener('change', () => { files.value = ''; pick(folder.files); });
  files.addEventListener('change', () => { folder.value = ''; pick(files.files); });
  const close = modal(`${project.name}: upload a site`, h('div', {}, err,
    dnsField('Site folder', folder, 'Pick the built site folder. A _headers or _redirects file in it is used as the site settings.'), dnsField('…or individual files', files),
    dnsField('Branch', branch, `Deploys to production when it is ${project.productionBranch || 'the production branch'}, otherwise to a preview.`), info,
    h('div', { class: 'actions' }, h('button', { onclick: () => close() }, 'Cancel'), go)));
  go.onclick = act(go, async () => {
    err.classList.add('hidden');
    let id = null;
    try {
      id = (await api('/api/pages/upload/start', { method: 'POST', body: {} })).id;
      let n = 0;
      for (const x of picked) {
        info.textContent = `Sending ${++n} of ${picked.length}: ${x.path}`;
        await api(`/api/pages/upload/file?id=${id}&path=${encodeURIComponent(x.path)}`, { method: 'POST', raw: x.f });
      }
      info.textContent = 'Uploading to Cloudflare…';
      const r = await api('/api/pages/upload/publish', { method: 'POST', body: { id, account: s.account, cf: s.cf, project: project.name, branch: branch.value.trim() } });
      id = null; close(); toast(`Deployed ${r.files} file${r.files === 1 ? '' : 's'} (${r.uploaded} new)`); done();
    } catch (e) {
      if (id) api(`/api/pages/upload?id=${id}`, { method: 'DELETE' }).catch(() => {});
      err.textContent = e.message; err.classList.remove('hidden'); info.textContent = '';
    }
  });
}

function cfpDeploymentsDialog(s, project) {
  const box = h('div', {});
  const load = async () => {
    const d = (await api(`/api/pages/deployments?${cfpQs(s, `&project=${encodeURIComponent(project.name)}`)}`)).deployments.slice().sort((a, b) => String(b.created).localeCompare(String(a.created)));
    const body = (path, method, extra) => api(path, { method, body: { account: s.account, cf: s.cf, project: project.name, ...extra } });
    box.replaceChildren(d.length ? dataTable({
      columns: [
        { key: 'created', label: 'When', phone: 'title', render: (x) => h('span', {}, cfpWhen(x.created)) },
        { key: 'env', label: 'Environment', render: (x) => h('span', { class: 'badge' }, x.env) },
        { key: 'branch', label: 'Branch', render: (x) => h('span', {}, x.branch, x.commit ? h('span', { class: 'muted' }, ` @ ${x.commit}`) : null) },
        { key: 'status', label: 'State', render: cfpStatus },
      ], rows: d,
      rowActions: (x) => h('span', { class: 'row', style: { justifyContent: 'flex-end', flexWrap: 'nowrap' } },
        x.url ? h('a', { class: 'btn sm', href: x.url, target: '_blank', rel: 'noopener noreferrer' }, 'Open ↗') : null,
        actionMenu([
          { label: 'Retry', cmd: 'panel: asks Cloudflare to build this deployment again', onclick: async () => { try { await body('/api/pages/retry', 'POST', { id: x.id }); toast('Retry started'); load(); } catch (e) { fail(e); } } },
          x.env === 'production' && x.status === 'success' ? { label: 'Roll production back to this', cmd: 'panel: makes this deployment the live production site', onclick: async () => { if (!(await confirmDialog('Roll back', `Make the deployment from ${cfpWhen(x.created)} the live site of ${project.name}?`, 'Roll back', false))) return; try { await body('/api/pages/rollback', 'POST', { id: x.id }); toast('Rolled back'); load(); } catch (e) { fail(e); } } } : null,
          { label: 'Delete', cls: 'danger', cmd: 'panel: deletes this deployment at Cloudflare', onclick: async () => { if (!(await confirmDialog('Delete deployment', 'Delete this deployment? The live production deployment cannot be deleted.', 'Delete'))) return; try { await api(`/api/pages/deployments?${cfpQs(s, `&project=${encodeURIComponent(project.name)}&id=${encodeURIComponent(x.id)}`)}`, { method: 'DELETE' }); toast('Deleted'); load(); } catch (e) { fail(e); } } },
        ])),
    }) : h('div', { class: 'empty' }, 'No deployments yet'));
  };
  const close = modal(`${project.name}: deployments`, h('div', {}, box, h('div', { class: 'actions' }, h('button', { class: 'primary', onclick: () => close() }, 'Close'))), { wide: true });
  load().catch((e) => box.replaceChildren(h('div', { class: 'alert crit' }, e.message)));
}

function cfpDomainsDialog(s, project, done) {
  const box = h('div', {});
  const input = h('input', { placeholder: 'www.example.com', 'aria-label': 'Custom domain' });
  const add = h('button', { class: 'primary', cmd: 'panel: adds the custom domain to this project at Cloudflare. If the domain is on Cloudflare DNS, the CNAME is the one to name.pages.dev' }, 'Add domain');
  const load = async () => {
    const d = (await api(`/api/pages/domains?${cfpQs(s, `&project=${encodeURIComponent(project.name)}`)}`)).domains;
    box.replaceChildren(d.length ? h('div', { class: 'items' }, d.map((x) => h('div', { class: 'item' }, h('span', { style: { overflowWrap: 'anywhere' } }, x.name), h('span', { class: 'badge ' + (x.status === 'active' ? 'ok' : 'warn') }, x.status),
      x.error ? h('span', { class: 'muted', style: { fontSize: '12px' } }, x.error) : null,
      h('button', { class: 'sm danger', onclick: async () => { if (!(await confirmDialog('Remove domain', `Stop serving ${x.name} from ${project.name}?`, 'Remove'))) return; try { await api(`/api/pages/domains?${cfpQs(s, `&project=${encodeURIComponent(project.name)}&domain=${encodeURIComponent(x.name)}`)}`, { method: 'DELETE' }); load(); done(); } catch (e) { fail(e); } } }, 'Remove')))) : h('div', { class: 'empty' }, 'No custom domains'));
  };
  add.onclick = act(add, async () => { await api('/api/pages/domains', { method: 'POST', body: { account: s.account, cf: s.cf, project: project.name, domain: input.value.trim() } }); input.value = ''; toast('Domain added. Point its DNS CNAME to ' + project.subdomain); load(); done(); });
  const close = modal(`${project.name}: custom domains`, h('div', {}, box, h('div', { class: 'row', style: { margin: '12px 0' } }, input, add), h('div', { class: 'actions' }, h('button', { onclick: () => close() }, 'Close'))));
  load().catch((e) => box.replaceChildren(h('div', { class: 'alert crit' }, e.message)));
}

function pageCfPages() {
  const root = h('div', {}); const head = h('div', {}); const body = h('div', {});
  root.append(head, body);
  async function load() {
    const a = await api('/api/pages/accounts');
    const targets = a.accounts.flatMap((x) => x.cf.map((c) => ({ account: x.account.id, cf: c.id, label: a.accounts.length > 1 ? `${c.name} (${x.account.name})` : c.name })));
    if (!a.accounts.length) { head.replaceChildren(pageHeader('Cloudflare Pages', 'Sites hosted on Cloudflare Pages')); body.replaceChildren(h('div', { class: 'card' }, h('div', { class: 'empty' }, 'Connect Cloudflare on the DNS & Email page first. The API token also needs “Account · Cloudflare Pages · Edit”.'))); return; }
    const errors = a.accounts.filter((x) => x.error);
    let want = ''; try { want = sessionStorage.getItem('cfpages.acc') || ''; } catch { /* ignore */ }
    const sel = h('select', { 'aria-label': 'Cloudflare account' }, targets.map((t, i) => h('option', { value: String(i), selected: `${t.account}/${t.cf}` === want }, t.label)));
    const list = h('div', {});
    const draw = async () => {
      const s = targets[Number(sel.value)];
      if (!s) { list.replaceChildren(h('div', { class: 'empty' }, errors.length ? errors[0].error : 'No Cloudflare account is reachable with these tokens')); return; }
      try { sessionStorage.setItem('cfpages.acc', `${s.account}/${s.cf}`); } catch { /* ignore */ }
      list.replaceChildren(h('div', { class: 'muted' }, 'Loading…'));
      const projects = (await api(`/api/pages/projects?${cfpQs(s)}`)).projects;
      const reload = () => draw().catch(fail);
      list.replaceChildren(projects.length ? dataTable({
        columns: [
          { key: 'name', label: 'Project', phone: 'title', render: (p) => h('span', {}, h('b', {}, p.name), p.git ? h('div', { class: 'muted', style: { fontSize: '12px' } }, p.git) : h('div', { class: 'muted', style: { fontSize: '12px' } }, 'direct upload')) },
          { key: 'subdomain', label: 'Address', render: (p) => h('a', { href: `https://${p.subdomain}`, target: '_blank', rel: 'noopener noreferrer' }, p.subdomain) },
          { key: 'domains', label: 'Domains', phone: 'hide', render: (p) => h('span', {}, p.domains.filter((d) => d !== p.subdomain).join(', ') || '-') },
          { key: 'latest', label: 'Latest build', render: (p) => (p.latest ? cfpStatus(p.latest) : h('span', { class: 'muted' }, 'none')) },
        ], rows: projects,
        rowActions: (p) => h('span', { class: 'row', style: { justifyContent: 'flex-end', flexWrap: 'nowrap' } },
          h('button', { class: 'sm', onclick: () => cfpDeploymentsDialog(s, p) }, 'Deployments'),
          h('button', { class: 'sm', onclick: () => cfpDomainsDialog(s, p, reload) }, 'Domains'),
          actionMenu([
            { label: 'Upload a site', cmd: 'panel: sends a folder of files to Cloudflare Pages as a new deployment', onclick: () => cfpUploadDialog(s, p, reload) },
            p.git ? { label: 'Build now', cmd: 'panel: starts a new build from the connected Git repository', onclick: async () => { try { await api('/api/pages/deploy', { method: 'POST', body: { account: s.account, cf: s.cf, project: p.name } }); toast('Build started'); reload(); } catch (e) { fail(e); } } } : null,
            { label: 'Delete project', cls: 'danger', cmd: 'panel: deletes the project and all its deployments at Cloudflare', onclick: async () => {
              if (!(await confirmDialog('Delete project', `Delete ${p.name} and all of its deployments at Cloudflare? Its custom domains stop working.`, 'Delete'))) return;
              try { await api(`/api/pages/projects?${cfpQs(s, `&project=${encodeURIComponent(p.name)}&confirm=${encodeURIComponent(p.name)}`)}`, { method: 'DELETE' }); toast('Project deleted'); reload(); } catch (e) { fail(e); } } },
          ])),
      }) : h('div', { class: 'empty' }, 'No Pages projects in this account yet. Create one, then connect a Git repository in Cloudflare or deploy with wrangler.'));
    };
    const create = h('button', { class: 'primary', onclick: () => cfpNewProjectDialog(targets[Number(sel.value)], () => draw().catch(fail)) }, 'New project');
    const refresh = h('button', { cmd: 'panel: asks Cloudflare for the project list again' }, 'Refresh');
    refresh.onclick = act(refresh, async () => { await draw(); });
    sel.addEventListener('change', () => draw().catch(fail));
    head.replaceChildren(pageHeader('Cloudflare Pages', 'Projects, deployments and custom domains', sel, refresh, create));
    body.replaceChildren(...errors.map((x) => h('div', { class: 'alert warn' }, `${x.account.name}: ${x.error}`)), list);
    await draw();
  }
  load().catch(fail);
  return root;
}
