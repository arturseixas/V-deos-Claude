// Ponto de entrada do site: configura o Firebase, autentica e liga os
// eventos em tempo real à interface.
import { firebaseConfig } from './config.js';
import * as backend from './backend.js';
import { state, upsertUser, totalUnread } from './store.js';
import { renderAuth } from './auth-view.js';
import { renderShell, renderSidebar, handleNotificationAction } from './sidebar.js';
import * as chat from './chat.js';
import * as notify from './notify.js';
import { h, brandMark } from './util.js';

const root = document.getElementById('app');
let authSeq = 0;
let started = false;

// Para desenvolvimento local: http://localhost:PORTA/?emulator usa os emuladores do Firebase.
function resolveConfig() {
  const local = ['localhost', '127.0.0.1'].includes(location.hostname);
  if (local && new URLSearchParams(location.search).has('emulator')) {
    return {
      apiKey: 'demo-key',
      authDomain: 'localhost',
      projectId: 'demo-himitsu',
      storageBucket: 'demo-himitsu.appspot.com',
      appId: 'demo',
      emulator: true,
    };
  }
  return firebaseConfig;
}

function boot() {
  const config = resolveConfig();
  if (!config.apiKey || !config.projectId) return showSetup();
  try {
    backend.init(config, {
      onAuth,
      onRegistering: (value) => (state.registering = value),
      onUser,
      onContacts,
      onConversations: chat.onConversationChanges,
      onNotifications,
      onError,
    });
  } catch (err) {
    console.error(err);
    showSetup('A configuração do Firebase em js/config.js parece inválida.');
  }
}

// ---------- Autenticação ----------

async function onAuth(uid) {
  const seq = ++authSeq;
  if (!uid) {
    stopApp();
    // Durante o cadastro, a tela de entrada continua mostrando o erro, se houver.
    if (!state.registering || !root.querySelector('.auth')) showAuth();
    return;
  }
  if (!root.querySelector('.shell') && !state.registering) showLoading();
  try {
    const me = await backend.waitForProfile(uid);
    if (seq !== authSeq) return;
    startApp(me);
  } catch (err) {
    if (seq !== authSeq) return;
    notify.errorToast(err);
    await backend.logout().catch(() => {});
  }
}

function showAuth() {
  renderAuth(root);
}

function showLoading() {
  root.replaceChildren(h('div', { class: 'auth' }, h('div', { class: 'empty' }, brandMark('brand-mark-sm'), h('p', {}, 'Carregando…'))));
}

function showSetup(extra) {
  root.replaceChildren(
    h(
      'div',
      { class: 'auth' },
      h(
        'div',
        { class: 'auth-card setup' },
        h('div', { class: 'brand' }, brandMark(), 'himitsu'),
        h('p', { class: 'auth-tagline' }, 'Falta só conectar o Firebase.'),
        extra ? h('p', { class: 'error-text' }, extra) : null,
        h(
          'ol',
          {},
          h('li', {}, 'Crie um projeto em console.firebase.google.com e adicione um App da Web.'),
          h('li', {}, 'Ative Authentication → E-mail/senha, o Firestore e o Storage.'),
          h('li', {}, 'Publique as regras de himitsu-firebase/ (firestore.rules e storage.rules).'),
          h('li', {}, 'Cole a configuração do app em docs/js/config.js.')
        ),
        h('p', { class: 'hint' }, 'O passo a passo completo está no README do repositório.')
      )
    )
  );
}

function startApp(me) {
  state.me = me;
  upsertUser(me);
  if (!started) {
    started = true;
    const chatEl = renderShell(root, { onLogout: () => backend.logout() });
    chat.mountChat(chatEl);
    backend.start(me.id);
    notify.initNotifications((data) => {
      if (data.conversationId) chat.openConversation(String(data.conversationId));
    });
    maybeAskForNotifications();
    const target = new URLSearchParams(location.search).get('c');
    if (target) {
      chat.openConversation(target);
      const url = new URL(location.href);
      url.searchParams.delete('c');
      history.replaceState(null, '', url.href);
    }
  }
}

function stopApp() {
  started = false;
  state.me = null;
  state.activeId = null;
  state.conversations.clear();
  state.messages.clear();
  state.users.clear();
  state.contacts = { contacts: [], incoming: [], outgoing: [] };
  state.notifications = [];
  state.notificationsUnread = 0;
  state.tab = 'chats';
  state.filter = '';
  document.body.classList.remove('chat-open');
  notify.setTitleCount(0);
}

// ---------- Eventos do Firebase ----------

// Muitos perfis chegam juntos no início: agrupa as atualizações da tela.
let renderQueued = false;
function scheduleRender() {
  if (renderQueued) return;
  renderQueued = true;
  requestAnimationFrame(() => {
    renderQueued = false;
    if (!started) return;
    chat.onUserChanged();
    renderSidebar();
  });
}

function onUser(user) {
  if (!state.me) return;
  upsertUser(user);
  if (user.id === state.me.id) Object.assign(state.me, user);
  backend.refreshContacts();
  scheduleRender();
}

function onContacts(payload) {
  if (!started) return;
  const before = new Set(state.contacts.incoming.map((r) => r.id));
  const hadIncoming = state.contactsLoaded;
  state.contacts = payload;
  state.contactsLoaded = true;
  payload.contacts.forEach(upsertUser);
  chat.onContactsChanged();
  scheduleRender();
  if (hadIncoming && payload.incoming.some((r) => !before.has(r.id))) notify.playChime();
}

function onNotifications(list, fresh) {
  if (!started) return;
  state.notifications = list;
  state.notificationsUnread = list.filter((n) => !n.read).length;
  scheduleRender();
  for (const n of fresh) {
    if (n.type === 'welcome') continue;
    if (n.type !== 'contact_request') notify.playChime(); // convites já tocam em onContacts
    if (document.visibilityState === 'visible') {
      notify.toast({ title: n.title, body: n.body, iconName: n.type === 'group_added' ? 'users' : 'userPlus', onClick: () => handleNotificationAction(n) });
    }
    if (!notify.pageIsActive()) notify.showDesktop({ title: n.title, body: n.body, tag: `n-${n.id}`, data: n.data });
  }
}

let lastErrorAt = 0;
function onError(err) {
  if (Date.now() - lastErrorAt < 5000) return;
  lastErrorAt = Date.now();
  notify.errorToast(err);
}

// Pede permissão de notificações uma vez, com um toast explicativo.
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

// Ao voltar para a aba, marca como lida a conversa aberta.
const onActive = () => {
  if (notify.pageIsActive()) chat.markRead();
  notify.setTitleCount(totalUnread() + state.notificationsUnread);
};
document.addEventListener('visibilitychange', onActive);
window.addEventListener('focus', onActive);

boot();
