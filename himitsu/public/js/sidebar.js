// Barra lateral: cabeçalho, busca, abas (Conversas / Contatos) e o
// painel de notificações.
import { h, icon, avatar, brandMark, formatListTime, timeAgo, debounce } from './util.js';
import {
  state,
  sortedConversations,
  convTitle,
  otherMember,
  messagePreview,
  typingUsers,
  totalUnread,
} from './store.js';
import { get, post, del } from './api.js';
import * as notify from './notify.js';
import { openConversation, startDirect } from './chat.js';
import { profileModal, newGroupModal } from './modals.js';

const els = {};
let searchResults = [];
let searchSeq = 0;

export function renderShell(root, { onLogout }) {
  els.meBtn = h('button', { class: 'me-btn', type: 'button', 'aria-label': 'Perfil e configurações', onclick: () => profileModal(onLogout) });
  els.bellBadge = h('span', { class: 'badge hidden' });
  els.bell = h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Notificações', title: 'Notificações', onclick: toggleNotifications }, icon('bell'), els.bellBadge);
  els.search = h('input', { class: 'input', type: 'search', placeholder: 'Buscar conversas', 'aria-label': 'Buscar' });
  els.search.addEventListener('input', () => {
    state.filter = els.search.value.trim();
    if (state.tab === 'contacts') searchUsers();
    renderList();
  });

  els.chatsBadge = h('span', { class: 'badge hidden' });
  els.contactsBadge = h('span', { class: 'badge hidden' });
  els.tabChats = h('button', { class: 'tab on', type: 'button', onclick: () => setTab('chats') }, icon('message', 'sm'), 'Conversas', els.chatsBadge);
  els.tabContacts = h('button', { class: 'tab', type: 'button', onclick: () => setTab('contacts') }, icon('users', 'sm'), 'Contatos', els.contactsBadge);
  els.list = h('div', { class: 'side-body' });

  els.sidebar = h(
    'aside',
    { class: 'sidebar' },
    h(
      'header',
      { class: 'side-head' },
      els.meBtn,
      h('div', { class: 'brand' }, brandMark(), 'himitsu'),
      els.bell,
      h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Novo grupo', title: 'Novo grupo', onclick: newGroupModal }, icon('users')),
      h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Adicionar amigo', title: 'Adicionar amigo', onclick: () => (setTab('contacts'), els.search.focus()) }, icon('userPlus'))
    ),
    h('div', { class: 'side-search' }, icon('search', 'sm'), els.search),
    h('nav', { class: 'tabs' }, els.tabChats, els.tabContacts),
    els.list
  );

  els.chat = h('main', { class: 'chat' });
  root.replaceChildren(h('div', { class: 'shell' }, els.sidebar, els.chat));
  renderSidebar();
  return els.chat;
}

export function setTab(tab) {
  if (state.tab !== tab) {
    // Cada aba tem sua própria busca.
    els.search.value = '';
    state.filter = '';
    searchResults = [];
  }
  state.tab = tab;
  els.tabChats.classList.toggle('on', tab === 'chats');
  els.tabContacts.classList.toggle('on', tab === 'contacts');
  els.search.placeholder = tab === 'chats' ? 'Buscar conversas' : 'Buscar contatos ou adicionar por @usuário';
  if (tab === 'contacts') searchUsers();
  renderList();
}

export function renderSidebar() {
  if (!els.sidebar) return;
  const me = state.me;
  els.meBtn.replaceChildren(avatar({ name: me.displayName, src: me.avatar, seed: me.id, size: 's' }));
  setBadge(els.bellBadge, state.notificationsUnread);
  setBadge(els.chatsBadge, totalUnread());
  setBadge(els.contactsBadge, state.contacts.incoming.length);
  notify.setTitleCount(totalUnread() + state.notificationsUnread);
  renderList();
  if (els.panel) renderNotificationList();
}

function setBadge(el, n) {
  el.textContent = n > 99 ? '99+' : String(n);
  el.classList.toggle('hidden', !n);
}

function renderList() {
  const scroll = els.list.scrollTop;
  els.list.replaceChildren(...(state.tab === 'chats' ? chatList() : contactsList()));
  els.list.scrollTop = scroll;
}

// ---------- Conversas ----------

function chatList() {
  const q = state.filter.toLowerCase();
  const convs = sortedConversations().filter((c) => !q || convTitle(c).toLowerCase().includes(q));
  if (convs.length === 0) {
    return [
      h(
        'div',
        { class: 'empty' },
        h('div', { class: 'big-icon' }, icon('message')),
        h('h3', {}, q ? 'Nada encontrado' : 'Nenhuma conversa ainda'),
        h('p', {}, q ? 'Tente outro nome.' : 'Adicione amigos e comece a conversar.'),
        q ? null : h('button', { class: 'btn primary sm', type: 'button', onclick: () => setTab('contacts') }, icon('userPlus', 'sm'), 'Adicionar amigos')
      ),
    ];
  }
  return convs.map(conversationItem);
}

export function conversationItem(conv) {
  const isGroup = conv.type === 'group';
  const other = isGroup ? null : otherMember(conv);
  const typing = typingUsers(conv.id);
  let sub;
  if (typing.length) {
    sub = h('span', { class: 'li-sub typing' }, isGroup ? `${typing[0].displayName.split(' ')[0]} está digitando…` : 'digitando…');
  } else {
    sub = h('span', { class: 'li-sub' }, messagePreview(conv.lastMessage, conv) || (isGroup ? 'Grupo criado' : 'Diga oi 👋'));
  }
  const flags = h(
    'span',
    { class: 'li-flags' },
    conv.disappearingSeconds ? h('span', { class: 'temp', title: 'Mensagens temporárias ativas' }, icon('hourglass', 'xs')) : null,
    conv.muted ? h('span', { title: 'Silenciada' }, icon('bellOff', 'xs')) : null
  );
  return h(
    'button',
    {
      class: `list-item${conv.id === state.activeId ? ' active' : ''}`,
      type: 'button',
      onclick: () => openConversation(conv.id),
    },
    isGroup
      ? avatar({ name: conv.name, seed: `g${conv.id}`, group: true })
      : avatar({ name: other.displayName, src: other.avatar, seed: other.id, online: other.online }),
    h(
      'div',
      { class: 'li-main' },
      h(
        'div',
        { class: 'li-top' },
        h('span', { class: 'li-name' }, convTitle(conv)),
        h('span', { class: `li-time${conv.unread && !conv.muted ? ' unread' : ''}` }, formatListTime(conv.updatedAt))
      ),
      h('div', { class: 'li-bottom' }, sub, flags, conv.unread ? h('span', { class: 'badge' }, conv.unread > 99 ? '99+' : conv.unread) : null)
    )
  );
}

// ---------- Contatos ----------

const searchUsers = debounce(async () => {
  const q = state.filter.replace(/^@/, '');
  const seq = ++searchSeq;
  if (state.tab !== 'contacts' || q.length < 2) {
    searchResults = [];
    return renderList();
  }
  try {
    const data = await get(`/users/search?q=${encodeURIComponent(q)}`);
    if (seq !== searchSeq) return;
    searchResults = data.users.filter((u) => u.relation !== 'contact');
    renderList();
  } catch (err) {
    notify.errorToast(err);
  }
}, 250);

function userRow(user, sub, actions, onclick) {
  const props = { class: 'list-item' };
  if (onclick) {
    props.role = 'button';
    props.tabindex = '0';
    props.onclick = onclick;
    props.onkeydown = (e) => (e.key === 'Enter' || e.key === ' ') && (e.preventDefault(), onclick());
  }
  return h(
    'div',
    props,
    avatar({ name: user.displayName, src: user.avatar, seed: user.id, online: user.online }),
    h('div', { class: 'li-main' }, h('div', { class: 'li-name' }, user.displayName), h('div', { class: 'li-sub' }, sub)),
    actions ? h('div', { class: 'li-actions' }, actions) : null
  );
}

const act = (label, cls, fn, iconName) =>
  h(
    'button',
    {
      class: `btn sm ${cls}`,
      type: 'button',
      onclick: async (e) => {
        e.stopPropagation();
        const btn = e.currentTarget;
        btn.disabled = true;
        try {
          await fn();
        } catch (err) {
          notify.errorToast(err);
        } finally {
          btn.disabled = false;
        }
      },
    },
    iconName ? icon(iconName, 'xs') : null,
    label
  );

function contactsList() {
  const out = [];
  const q = state.filter.toLowerCase().replace(/^@/, '');
  const { contacts, incoming, outgoing } = state.contacts;

  // A relação é recalculada com o estado atual, já que convites mudam em tempo real.
  const liveResults = searchResults
    .filter((u) => !contacts.some((c) => c.id === u.id))
    .map((u) => ({
      ...u,
      relation: outgoing.some((r) => r.user.id === u.id) ? 'outgoing' : incoming.some((r) => r.user.id === u.id) ? 'incoming' : 'none',
    }));
  if (q.length >= 2 && liveResults.length) {
    out.push(h('div', { class: 'section-title' }, 'Adicionar amigos'));
    for (const u of liveResults) {
      let action;
      if (u.relation === 'outgoing') action = h('span', { class: 'chip' }, 'Convite enviado');
      else if (u.relation === 'incoming') {
        const req = incoming.find((r) => r.user.id === u.id);
        action = req ? act('Aceitar', 'primary', () => post(`/contacts/requests/${req.id}/accept`), 'check') : null;
      } else action = act('Adicionar', 'primary', () => sendRequest(u), 'userPlus');
      out.push(userRow(u, `@${u.username}`, action));
    }
  } else if (q.length >= 2 && !contacts.some((c) => matches(c, q))) {
    out.push(h('div', { class: 'empty' }, h('p', {}, `Ninguém encontrado com “${state.filter}”.`)));
  }

  if (incoming.length) {
    out.push(h('div', { class: 'section-title' }, `Convites recebidos · ${incoming.length}`));
    for (const r of incoming) {
      out.push(
        userRow(r.user, `@${r.user.username} · ${timeAgo(r.createdAt)}`, [
          act('', 'ghost', () => del(`/contacts/requests/${r.id}`), 'x'),
          act('Aceitar', 'primary', () => post(`/contacts/requests/${r.id}/accept`), 'check'),
        ])
      );
    }
  }

  if (outgoing.length) {
    out.push(h('div', { class: 'section-title' }, 'Convites enviados'));
    for (const r of outgoing) {
      out.push(userRow(r.user, `@${r.user.username} · aguardando`, act('Cancelar', 'ghost', () => del(`/contacts/requests/${r.id}`))));
    }
  }

  const visible = contacts.filter((c) => !q || matches(c, q));
  const online = visible.filter((c) => c.online);
  const offline = visible.filter((c) => !c.online);
  if (online.length) {
    out.push(h('div', { class: 'section-title' }, `Online · ${online.length}`));
    online.forEach((c) => out.push(contactRow(c)));
  }
  if (offline.length) {
    out.push(h('div', { class: 'section-title' }, `Contatos · ${offline.length}`));
    offline.forEach((c) => out.push(contactRow(c)));
  }

  if (!contacts.length && !incoming.length && !outgoing.length && q.length < 2) {
    out.push(
      h(
        'div',
        { class: 'empty' },
        h('div', { class: 'big-icon' }, icon('userPlus')),
        h('h3', {}, 'Chame seus amigos'),
        h('p', {}, 'Digite o @usuário de alguém na busca acima para enviar um convite.'),
        h('p', { class: 'hint' }, `Seu usuário é @${state.me.username}`)
      )
    );
  }
  return out;
}

function matches(user, q) {
  return user.displayName.toLowerCase().includes(q) || user.username.toLowerCase().includes(q);
}

function contactRow(c) {
  return userRow(c, c.statusText || `@${c.username}`, act('', 'ghost', () => startDirect(c.id), 'message'), () => startDirect(c.id));
}

async function sendRequest(user) {
  const data = await post('/contacts/requests', { userId: user.id });
  notify.toast({
    title: data.status === 'accepted' ? `Você e ${user.displayName} agora são contatos` : 'Convite enviado',
    body: data.status === 'accepted' ? 'Já dá para conversar.' : `Avisaremos quando ${user.displayName} aceitar.`,
    user,
    timeout: 3500,
  });
  renderList();
}

// ---------- Painel de notificações ----------

const NOTIF_ICONS = { contact_request: 'userPlus', contact_accepted: 'check', group_added: 'users', welcome: 'bell' };

function toggleNotifications() {
  if (els.panel) return closeNotifications();
  els.notifList = h('div', { class: 'notif-list' });
  els.panel = h(
    'section',
    { class: 'notif-panel', 'aria-label': 'Notificações' },
    h(
      'div',
      { class: 'notif-head' },
      h('h3', {}, 'Notificações'),
      h(
        'button',
        {
          class: 'btn sm ghost',
          type: 'button',
          onclick: async () => {
            await del('/notifications').catch(notify.errorToast);
            state.notifications = [];
            state.notificationsUnread = 0;
            renderSidebar();
          },
        },
        'Limpar'
      ),
      h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Fechar', onclick: closeNotifications }, icon('x'))
    ),
    els.notifList
  );
  document.body.append(els.panel);
  renderNotificationList();
  setTimeout(() => document.addEventListener('mousedown', outsideClose), 0);
  if (state.notificationsUnread) {
    post('/notifications/read-all').catch(() => {});
    state.notificationsUnread = 0;
    setBadge(els.bellBadge, 0);
    notify.setTitleCount(totalUnread());
  }
}

function outsideClose(e) {
  if (els.panel && !els.panel.contains(e.target) && !els.bell.contains(e.target)) closeNotifications();
}

function closeNotifications() {
  if (!els.panel) return;
  els.panel.remove();
  els.panel = null;
  document.removeEventListener('mousedown', outsideClose);
  state.notifications.forEach((n) => (n.read = true));
}

function renderNotificationList() {
  if (!els.notifList) return;
  if (!state.notifications.length) {
    els.notifList.replaceChildren(h('div', { class: 'empty' }, h('div', { class: 'big-icon' }, icon('bell')), h('p', {}, 'Tudo em dia por aqui.')));
    return;
  }
  els.notifList.replaceChildren(
    ...state.notifications.map((n) =>
      h(
        'button',
        { class: `notif${n.read ? '' : ' unread'}`, type: 'button', onclick: () => (closeNotifications(), handleNotificationAction(n)) },
        h('span', { class: 'n-icon' }, icon(NOTIF_ICONS[n.type] || 'bell', 'sm')),
        h('div', {}, h('div', { class: 'n-title' }, n.title), n.body ? h('div', { class: 'n-body' }, n.body) : null, h('div', { class: 'n-time' }, timeAgo(n.createdAt)))
      )
    )
  );
}

export function handleNotificationAction(n) {
  const data = n.data || {};
  if (data.conversationId && state.conversations.has(data.conversationId)) return openConversation(data.conversationId);
  if (n.type === 'contact_accepted' && data.userId) return startDirect(data.userId);
  if (n.type === 'contact_request' || n.type === 'welcome') {
    setTab('contacts');
    document.body.classList.remove('chat-open');
  }
}
