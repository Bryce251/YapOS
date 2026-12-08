import { h } from '../dom.js';
import { icon } from '../icons.js';
import { avatar, badge, button, emptyState, linkButton, loadingRegion, pageHeader, setBusy, skeleton } from '../ui.js';
import { ADD_BOT_URL } from '../links.js';
import { mountAsync } from './common.js';
import { serverPath } from '../router.js';
import { formatCompact, levelLabel } from '../format.js';
import { state } from '../state.js';
import { isPending } from '../api.js';

const SERVERS_TTL = 60000;

export function readServers(data) {
  const list = Array.isArray(data) ? data : Array.isArray(data?.servers) ? data.servers : [];
  return list.filter((s) => s && s.id).map((s) => ({
    id: String(s.id),
    name: String(s.name ?? 'Unnamed server'),
    icon_url: s.icon_url ?? '',
    member_count: s.member_count ?? null,
    level: s.level ?? '',
  })).sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
}

function skeletonGrid() {
  return loadingRegion('Loading your servers', h('ul', { class: 'server-grid' }, ...Array.from({ length: 6 }, () => h('li', { class: 'server-card is-skeleton' },
    skeleton('skeleton-avatar-lg'),
    h('div', { class: 'server-card-text' }, skeleton('skeleton-text skeleton-w-60'), skeleton('skeleton-text skeleton-w-40'))))));
}

function serverCard(s) {
  return h('li', null, h('a', { href: serverPath(s.id), class: 'server-card', dataset: { link: '' } },
    avatar({ name: s.name, url: s.icon_url, id: s.id, size: 'lg', shape: 'square' }),
    h('div', { class: 'server-card-text' },
      h('span', { class: 'server-card-name', text: s.name }),
      h('span', { class: 'server-card-meta' },
        icon('users', { size: 14 }),
        h('span', { text: s.member_count === null ? 'Members unknown' : `${formatCompact(s.member_count)} members` }))),
    h('div', { class: 'server-card-end' },
      badge(levelLabel(s.level), s.level === 'owner' ? 'accent' : 'neutral'),
      icon('chevron-right', { size: 16, className: 'server-card-arrow' }))));
}

const addBotButton = (size = 'md', variant = 'primary') => linkButton({ label: 'Add YapOS to a server', href: ADD_BOT_URL, icon: 'plus', variant, size, external: true });

export function renderServers(ctx) {
  const { api, main } = ctx;
  ctx.setChrome({ variant: 'plain', crumbs: [{ label: 'Servers' }] });
  const body = h('div', { class: 'page-body' });
  const refresh = button({ label: 'Refresh', icon: 'refresh', size: 'sm' });
  main.replaceChildren(h('div', { class: 'page page-narrow' },
    pageHeader({ title: 'Your servers', description: 'Servers where you are an admin or the owner and YapOS is installed.', actions: [addBotButton('sm', 'secondary'), refresh] }),
    body));
  let force = false;
  let bg = null;
  const show = (servers) => {
    if (!servers.length) {
      body.replaceChildren(emptyState({
        icon: 'server',
        title: 'No servers to manage yet',
        body: "You'll see servers here where YapOS is installed and you are an admin or the owner. Add YapOS to a server, then refresh.",
        action: addBotButton(),
      }));
      return;
    }
    body.replaceChildren(h('ul', { class: 'server-grid' }, ...servers.map(serverCard)));
  };
  const stopBackground = () => {
    bg?.abort();
    bg = null;
    setBusy(refresh, false);
  };
  const background = (job) => {
    stopBackground();
    const ctrl = new AbortController();
    bg = ctrl;
    ctx.signal?.addEventListener('abort', () => ctrl.abort(), { once: true });
    setBusy(refresh, true, 'Updating…');
    api.job(job, { signal: ctrl.signal })
      .then((list) => {
        if (ctrl.signal.aborted || !body.isConnected) return;
        state.servers = readServers(list);
        state.serversAt = Date.now();
        show(state.servers);
      })
      .catch(() => {})
      .finally(() => {
        if (bg !== ctrl) return;
        bg = null;
        setBusy(refresh, false);
      });
  };
  const reload = mountAsync(body, {
    signal: ctx.signal,
    skeleton: skeletonGrid,
    pendingText: {
      label: 'Checking your servers…',
      hint: 'YapOS is checking which servers you manage.',
      slowLabel: 'Still checking your servers…',
      slowHint: "YapOS is in a lot of servers, so the first check can take a little while. After that this page opens instantly. If it never finishes, YapOS may be offline.",
    },
    load: async ({ onPending, signal }) => {
      stopBackground();
      if (!force && state.servers && Date.now() - state.serversAt < SERVERS_TTL) return { servers: state.servers };
      const fresh = force;
      force = false;
      const data = await api.get(fresh ? '/api/servers?fresh=1' : '/api/servers', { signal });
      if (isPending(data)) {
        onPending(data.job);
        const list = await api.job(data.job, { signal });
        state.servers = readServers(list);
        state.serversAt = Date.now();
        return { servers: state.servers };
      }
      const servers = readServers(data);
      if (!data?.job) {
        state.servers = servers;
        state.serversAt = Date.now();
      }
      return { servers, job: data?.job ?? null };
    },
    render: ({ servers, job }) => {
      show(servers);
      if (job) background(job);
    },
  });
  refresh.addEventListener('click', () => {
    force = true;
    reload();
  });
}
