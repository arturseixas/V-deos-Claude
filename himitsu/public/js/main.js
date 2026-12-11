// Ponto de entrada: autentica, carrega dados, conecta o tempo real.
import { get, post, setUnauthorizedHandler } from './api.js';
import { state, setConversation, upsertUser } from './store.js';
import { renderAuth } from './auth-view.js';
import { renderShell, renderSidebar, handleNotificationAction } from './sidebar.js';
import * as chat from './chat.js';
import * as notify from './notify.js';

const root = document.getElementById('app');

async function boot() {
  setUnauthorizedHandler(() => logout(false));
  try {
    const data = await get('/auth/session');
    if (data.user) await startApp(data.user, data.disappearingOptions);
    else showAuth();
  } catch {
    showAuth();
  }
}

function showAuth() {
  renderAuth(root, (user) => startApp(user));
}

async function startApp(user, disappearingOptions) {
  state.me = user;
  upsertUser(user);
  if (disappearingOptions) state.disappearingOptions = disappearingOptions;

  const [convs, contacts, notifs] = await Promise.all([get('/conversations'), get('/contacts'), get('/notifications')]);
  state.conversations.clear();
  convs.conversations.forEach(setConversation);
  state.contacts = contacts;
  contacts.contacts.forEach(upsertUser);
  state.notifications = notifs.notifications;
  state.notificationsUnread = notifs.unread;

  const chatEl = renderShell(root, { onLogout: () => logout(true) });
  chat.mountChat(chatEl);
  connectSocket();

  await notify.initNotifications((data) => {
    if (data.conversationId) chat.openConversation(Number(data.conversationId));
  });
  maybeAskForNotifications();

  const params = new URLSearchParams(location.search);
  const target = Number(params.get('c'));
  if (target && state.conversations.has(target)) chat.openConversation(target);
  if (params.has('c')) history.replaceState(null, '', '/');
}

// Pede permissão de notificações uma vez, com um toast explicativo
// (navegadores exigem um gesto do usuário para o pedido).
function maybeAskForNotifications() {
  if (notify.desktopPermission() !== 'default' || localStorage.getItem('himitsu:asked-notify')) return;
  setTimeout(() => {
    notify.toast({
      title: 'Ativar notificações?',
      body: 'Toque aqui para ser avisado de novas mensagens.',
      iconName: 'bell',
      timeout: 12000,
      onClick: async () => {
        localStorage.setItem('himitsu:asked-notify', '1');
        const result = await notify.requestDesktopPermission();
        if (result === 'granted') {
          notify.saveSettings({ desktop: true });
          notify.toast({ title: 'Notificações ativadas', body: 'Você será avisado mesmo com o Himitsu em segundo plano.', iconName: 'check', timeout: 3000 });
        }
      },
    });
  }, 1500);
}

function connectSocket() {
  if (state.socket) state.socket.disconnect();
  // eslint-disable-next-line no-undef
  const socket = io({ withCredentials: true });
  state.socket = socket;
  let connectedOnce = false;

  socket.on('connect', async () => {
    if (!connectedOnce) {
      connectedOnce = true;
      return;
    }
    // Reconectou: busca o que pode ter perdido.
    try {
      const [convs, contacts, notifs] = await Promise.all([get('/conversations'), get('/contacts'), get('/notifications')]);
      state.conversations.clear();
      convs.conversations.forEach(setConversation);
      state.contacts = contacts;
      state.notifications = notifs.notifications;
      state.notificationsUnread = notifs.unread;
      chat.invalidateMessageCache();
      await chat.resyncActive();
      chat.onContactsChanged();
      renderSidebar();
    } catch {
      /* tenta de novo na próxima reconexão */
    }
  });

  socket.on('connect_error', (err) => {
    if (err.message === 'unauthorized') logout(false);
  });

  socket.on('message:new', chat.onNewMessage);
  socket.on('message:deleted', chat.onMessageDeleted);
  socket.on('conversation:update', chat.onConversationUpdate);
  socket.on('conversation:removed', chat.onConversationRemoved);
  socket.on('conversation:read', chat.onConversationRead);
  socket.on('typing', chat.onTyping);

  socket.on('presence', ({ userId, online, lastSeenAt }) => {
    upsertUser({ id: userId, online, lastSeenAt });
    chat.onUserChanged();
    renderSidebar();
  });

  socket.on('user:update', (user) => {
    upsertUser(user);
    chat.onUserChanged();
    renderSidebar();
  });

  socket.on('contacts:update', (payload) => {
    const before = new Set(state.contacts.incoming.map((r) => r.id));
    state.contacts = payload;
    payload.contacts.forEach(upsertUser);
    chat.onContactsChanged();
    renderSidebar();
    if (payload.incoming.some((r) => !before.has(r.id))) notify.playChime();
  });

  socket.on('notification:new', (n) => {
    state.notifications.unshift(n);
    state.notifications = state.notifications.slice(0, 50);
    state.notificationsUnread += 1;
    renderSidebar();
    if (n.type === 'contact_request' || n.type === 'contact_accepted' || n.type === 'group_added') {
      if (n.type !== 'contact_request') notify.playChime(); // convites já tocam em contacts:update
      if (document.visibilityState === 'visible') {
        notify.toast({ title: n.title, body: n.body, iconName: n.type === 'group_added' ? 'users' : 'userPlus', onClick: () => handleNotificationAction(n) });
      }
      if (!notify.pageIsActive()) notify.showDesktop({ title: n.title, body: n.body, tag: `n-${n.id}`, data: n.data });
    }
  });
}

async function logout(callServer) {
  if (callServer) await post('/auth/logout').catch(() => {});
  if (state.socket) state.socket.disconnect();
  state.socket = null;
  state.me = null;
  state.activeId = null;
  state.conversations.clear();
  state.messages.clear();
  state.users.clear();
  document.body.classList.remove('chat-open');
  notify.setTitleCount(0);
  showAuth();
}

// Ao voltar para a aba, marca como lida a conversa aberta.
const onActive = () => {
  if (notify.pageIsActive()) chat.markRead();
};
document.addEventListener('visibilitychange', onActive);
window.addEventListener('focus', onActive);

boot();
