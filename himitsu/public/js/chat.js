// Tela da conversa: cabeçalho, lista de mensagens, anexos e composer.
import {
  h,
  icon,
  avatar,
  brandMark,
  formatTime,
  formatDay,
  sameDay,
  lastSeen,
  linkify,
  shortRemaining,
  durationShort,
  durationLabel,
  formatBytes,
} from './util.js';
import {
  state,
  setConversation,
  convTitle,
  otherMember,
  userById,
  typingUsers,
  isReadByOthers,
  isContact,
} from './store.js';
import { get, post, del, upload } from './api.js';
import * as notify from './notify.js';
import { renderSidebar, setTab } from './sidebar.js';
import { conversationInfoModal, disappearingModal, confirmDialog, lightbox } from './modals.js';

const IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/gif', 'image/webp', 'image/avif'];
const VIDEO_TYPES = ['video/mp4', 'video/webm', 'video/quicktime', 'video/ogg'];
const MAX_MB = 100;
const GROUP_WINDOW = 5 * 60 * 1000;

let chatEl = null;
let view = null;

export function mountChat(el) {
  chatEl = el;
  renderEmpty();
  startTicker();
}

function renderEmpty() {
  view = null;
  chatEl.replaceChildren(
    h(
      'div',
      { class: 'empty chat-empty' },
      brandMark('brand-mark'),
      h('h3', {}, 'Seus segredos, só entre amigos'),
      h('p', {}, 'Escolha uma conversa ao lado ou adicione alguém pelo @usuário. Ative as mensagens temporárias no ⏳ para que elas sumam sozinhas.')
    )
  );
}

// ---------- Abrir / fechar ----------

export async function startDirect(userId) {
  try {
    const data = await post('/conversations/direct', { userId });
    openConversation(data.conversation.id, data.conversation);
  } catch (err) {
    notify.errorToast(err);
  }
}

export async function openConversation(id, convData) {
  if (convData) setConversation(convData);
  const conv = state.conversations.get(id);
  if (!conv) return;
  if (state.tab !== 'chats') setTab('chats');
  state.activeId = id;
  document.body.classList.add('chat-open');
  buildView(conv);
  renderSidebar();

  let store = state.messages.get(id);
  if (!store) {
    view.messagesEl.replaceChildren(h('div', { class: 'day-sep' }, 'Carregando…'));
    try {
      const data = await get(`/conversations/${id}/messages?limit=50`);
      store = { list: data.messages, hasMore: data.hasMore };
      state.messages.set(id, store);
    } catch (err) {
      notify.errorToast(err);
      return;
    }
    if (state.activeId !== id) return;
  }
  renderMessages(true);
  markRead();
  if (window.matchMedia('(min-width: 781px)').matches) view.textarea?.focus();
}

export function closeConversation() {
  stopTyping();
  state.activeId = null;
  document.body.classList.remove('chat-open');
  clearTray();
  renderEmpty();
  renderSidebar();
}

// ---------- Construção da tela ----------

function buildView(conv) {
  stopTyping();
  clearTray();
  view = {
    convId: conv.id,
    stick: true,
    tray: [],
    sending: false,
    header: h('header', { class: 'chat-head' }),
    messagesEl: h('div', { class: 'messages', role: 'log', 'aria-live': 'polite' }),
    typingEl: h('div', { class: 'typing-row' }),
    trayEl: h('div', { class: 'tray hidden' }),
    composerSlot: h('div', {}),
    dropHint: h('div', { class: 'drop-hint hidden' }, 'Solte para enviar fotos e vídeos'),
  };
  view.messagesEl.addEventListener('scroll', () => {
    const el = view.messagesEl;
    view.stick = el.scrollHeight - el.scrollTop - el.clientHeight < 140;
  });

  chatEl.replaceChildren(view.header, view.messagesEl, view.typingEl, view.trayEl, view.composerSlot, view.dropHint);
  setupDragAndDrop();
  refreshChatHeader();
  refreshComposer();
  refreshTyping();
}

export function refreshChatHeader() {
  if (!view) return;
  const conv = state.conversations.get(view.convId);
  if (!conv) return;
  const isGroup = conv.type === 'group';
  const other = isGroup ? null : otherMember(conv);
  const typing = typingUsers(conv.id);

  let statusText;
  let online = false;
  if (typing.length) {
    statusText = isGroup ? `${typing.map((u) => u.displayName.split(' ')[0]).join(', ')} digitando…` : 'digitando…';
    online = true;
  } else if (isGroup) {
    statusText = conv.members.map((m) => (m.id === state.me.id ? 'você' : m.displayName.split(' ')[0])).join(', ');
  } else {
    statusText = lastSeen(other);
    online = other.online;
  }

  const timer = conv.disappearingSeconds
    ? h(
        'button',
        { class: 'timer-pill', type: 'button', title: `Mensagens temporárias: ${durationLabel(conv.disappearingSeconds)}`, onclick: () => disappearingModal(conv) },
        icon('hourglass', 'sm'),
        h('span', { class: 'label' }, durationShort(conv.disappearingSeconds))
      )
    : h('button', { class: 'icon-btn', type: 'button', title: 'Mensagens temporárias', 'aria-label': 'Mensagens temporárias', onclick: () => disappearingModal(conv) }, icon('hourglass'));

  view.header.replaceChildren(
    ...[
    h('button', { class: 'icon-btn back', type: 'button', 'aria-label': 'Voltar', onclick: closeConversation }, icon('back')),
    h(
      'button',
      { class: 'chat-title', type: 'button', onclick: () => conversationInfoModal(conv) },
      isGroup
        ? avatar({ name: conv.name, seed: `g${conv.id}`, group: true })
        : avatar({ name: other.displayName, src: other.avatar, seed: other.id, online: other.online }),
      h(
        'div',
        { class: 'names' },
        h('div', { class: 'name' }, convTitle(conv)),
        h('div', { class: `status${online ? ' online' : ''}` }, statusText)
      )
    ),
    timer,
    conv.muted ? h('span', { class: 'icon-btn', title: 'Conversa silenciada' }, icon('bellOff', 'sm')) : null,
    h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Dados da conversa', title: 'Dados da conversa', onclick: () => conversationInfoModal(conv) }, icon('info')),
    ].filter(Boolean)
  );
}

export function refreshComposer() {
  if (!view) return;
  const conv = state.conversations.get(view.convId);
  const other = conv.type === 'direct' ? otherMember(conv) : null;
  const blocked = other && !isContact(other.id);
  const wasBlocked = view.blocked;
  if (view.composerSlot.firstChild && wasBlocked === blocked) return;
  view.blocked = blocked;

  if (blocked) {
    view.textarea = null;
    view.composerSlot.replaceChildren(
      h(
        'div',
        { class: 'composer-blocked' },
        h('p', {}, `Você e ${other.displayName} não são mais contatos. Para conversar de novo, envie um convite.`),
        h(
          'button',
          {
            class: 'btn primary sm',
            type: 'button',
            onclick: async (e) => {
              e.currentTarget.disabled = true;
              try {
                const data = await post('/contacts/requests', { userId: other.id });
                notify.toast({ title: data.status === 'accepted' ? 'Contato restaurado' : 'Convite enviado', user: other, timeout: 3000 });
              } catch (err) {
                notify.errorToast(err);
              }
            },
          },
          icon('userPlus', 'sm'),
          'Enviar convite'
        )
      )
    );
    return;
  }

  const fileInput = h('input', { type: 'file', accept: [...IMAGE_TYPES, ...VIDEO_TYPES].join(','), multiple: true, class: 'hidden' });
  fileInput.addEventListener('change', () => {
    addFiles([...fileInput.files]);
    fileInput.value = '';
  });
  const textarea = h('textarea', { rows: 1, placeholder: 'Escreva uma mensagem', 'aria-label': 'Mensagem', maxlength: '4000' });
  const sendBtn = h('button', { class: 'send-btn', type: 'submit', 'aria-label': 'Enviar', disabled: true }, icon('send'));

  const autosize = () => {
    textarea.style.height = 'auto';
    textarea.style.height = `${Math.min(textarea.scrollHeight, 160)}px`;
    sendBtn.disabled = !textarea.value.trim() && view.tray.length === 0;
  };
  textarea.addEventListener('input', () => {
    autosize();
    if (textarea.value.trim()) emitTyping();
    else stopTyping();
  });
  textarea.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      send();
    }
  });
  textarea.addEventListener('paste', (e) => {
    const files = [...(e.clipboardData?.files || [])];
    if (files.length) {
      e.preventDefault();
      addFiles(files);
    }
  });

  view.textarea = textarea;
  view.sendBtn = sendBtn;
  view.autosize = autosize;
  view.composerSlot.replaceChildren(
    h(
      'form',
      {
        class: 'composer',
        onsubmit: (e) => {
          e.preventDefault();
          send();
        },
      },
      h(
        'div',
        { class: 'box' },
        h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Anexar foto ou vídeo', title: 'Fotos e vídeos', onclick: () => fileInput.click() }, icon('clip')),
        textarea,
        fileInput
      ),
      sendBtn
    )
  );
}

// ---------- Renderização de mensagens ----------

function isContinuation(prev, msg) {
  return (
    prev &&
    prev.type !== 'system' &&
    msg.type !== 'system' &&
    prev.senderId === msg.senderId &&
    msg.createdAt - prev.createdAt < GROUP_WINDOW &&
    sameDay(prev.createdAt, msg.createdAt)
  );
}

function renderMessages(scrollToBottom = false) {
  if (!view) return;
  const conv = state.conversations.get(view.convId);
  const store = state.messages.get(view.convId);
  if (!store) return;
  const el = view.messagesEl;
  const prevHeight = el.scrollHeight;
  const prevTop = el.scrollTop;

  const nodes = [];
  if (store.hasMore) {
    nodes.push(h('button', { class: 'btn sm ghost load-more', type: 'button', onclick: loadOlder }, 'Carregar mensagens anteriores'));
  }
  if (!store.hasMore && conv.disappearingSeconds === 0 && store.list.length === 0) {
    nodes.push(
      h('div', { class: 'sys-msg' }, conv.type === 'group' ? 'Este é o começo do grupo.' : `Este é o começo da sua conversa com ${convTitle(conv)}.`)
    );
  }
  let prev = null;
  for (const msg of store.list) {
    if (!prev || !sameDay(prev.createdAt, msg.createdAt)) nodes.push(h('div', { class: 'day-sep' }, formatDay(msg.createdAt)));
    nodes.push(buildMessage(msg, prev, conv));
    prev = msg;
  }
  el.replaceChildren(...nodes);
  if (scrollToBottom) {
    el.scrollTop = el.scrollHeight;
    view.stick = true;
  } else {
    el.scrollTop = el.scrollHeight - prevHeight + prevTop;
  }
}

async function loadOlder(e) {
  const btn = e.currentTarget;
  btn.disabled = true;
  const convId = view.convId;
  const store = state.messages.get(convId);
  try {
    const data = await get(`/conversations/${convId}/messages?limit=50&before=${store.list[0]?.id || ''}`);
    store.list = [...data.messages, ...store.list];
    store.hasMore = data.hasMore;
    if (view && view.convId === convId) renderMessages(false);
  } catch (err) {
    btn.disabled = false;
    notify.errorToast(err);
  }
}

function buildMessage(msg, prev, conv) {
  if (msg.type === 'system') {
    const temp = /temporárias/.test(msg.body);
    return h('div', { class: `sys-msg${temp ? ' temp' : ''}`, dataset: { id: msg.id } }, temp ? '⏳ ' : '', msg.body);
  }
  const mine = msg.senderId === state.me.id;
  const cont = isContinuation(prev, msg);
  const isGroup = conv.type === 'group';
  const sender = userById(msg.senderId);
  const classes = ['msg', mine ? 'mine' : 'theirs', cont ? 'cont' : '', msg.expiresAt ? 'temp' : ''];

  const bubble = h('div', { class: `bubble${msg.media ? ' has-media' : ''}` });
  if (isGroup && !mine && !cont) {
    const colorIdx = ['#f2594b', '#7a6cf0', '#20b486', '#f0913c', '#3a8ef0', '#d6457a'][(sender?.id || 0) % 6];
    const name = h('div', { class: 'sender' }, sender?.displayName || 'Ex-participante');
    name.style.color = colorIdx;
    bubble.append(name);
  }
  if (msg.media) bubble.append(buildMedia(msg));
  if (msg.body) bubble.append(h('div', { class: 'text' }, linkify(msg.body)));

  const meta = h('div', { class: 'meta' });
  if (msg.expiresAt) {
    meta.append(h('span', { class: 'countdown', dataset: { expires: msg.expiresAt }, title: 'Esta mensagem vai sumir' }, icon('hourglass', 'xs'), shortRemaining(msg.expiresAt - Date.now())));
  }
  meta.append(h('span', {}, formatTime(msg.createdAt)));
  if (mine) {
    const read = isReadByOthers(conv, msg.id);
    meta.append(h('span', { class: `tick${read ? ' read' : ''}`, title: read ? 'Vista' : 'Enviada' }, icon(read ? 'checks' : 'check', 'xs')));
  }
  bubble.append(meta);

  const avatarSlot =
    isGroup && !mine
      ? h('div', { class: 'avatar-slot' }, cont ? null : avatar({ name: sender?.displayName || '?', src: sender?.avatar, seed: msg.senderId, size: 'xs' }))
      : null;

  const actions = mine
    ? h(
        'div',
        { class: 'msg-actions' },
        h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Apagar mensagem', title: 'Apagar para todos', onclick: () => deleteMessage(msg) }, icon('trash', 'sm'))
      )
    : null;

  if (actions) {
    // No celular (sem hover), tocar na bolha mostra as ações.
    bubble.addEventListener('click', (e) => {
      if (e.target.closest('a, video, img')) return;
      e.currentTarget.parentElement.classList.toggle('show-actions');
    });
  }
  return h('div', { class: classes.filter(Boolean).join(' '), dataset: { id: msg.id } }, avatarSlot, bubble, actions);
}

function buildMedia(msg) {
  const keepBottom = () => {
    if (view && view.stick) view.messagesEl.scrollTop = view.messagesEl.scrollHeight;
  };
  if (msg.type === 'image') {
    const img = h('img', { src: msg.media.url, alt: msg.body || 'Foto', loading: 'lazy', decoding: 'async' });
    img.addEventListener('load', keepBottom, { once: true });
    img.addEventListener('click', () => lightbox(msg.media.url, msg.body));
    return h('div', { class: 'media-wrap' }, img);
  }
  const video = h('video', { src: msg.media.url, controls: true, preload: 'metadata', playsInline: true });
  video.addEventListener('loadedmetadata', keepBottom, { once: true });
  return h('div', { class: 'media-wrap', title: msg.media.size ? formatBytes(msg.media.size) : '' }, video);
}

async function deleteMessage(msg) {
  const ok = await confirmDialog({
    title: 'Apagar mensagem?',
    message: 'Ela será apagada para todos na conversa, incluindo fotos e vídeos.',
    confirmLabel: 'Apagar',
    danger: true,
  });
  if (!ok) return;
  try {
    await del(`/messages/${msg.id}`);
  } catch (err) {
    notify.errorToast(err);
  }
}

function refreshTicks() {
  if (!view) return;
  const conv = state.conversations.get(view.convId);
  for (const el of view.messagesEl.querySelectorAll('.msg.mine')) {
    const tick = el.querySelector('.tick');
    if (!tick || tick.classList.contains('read')) continue;
    if (isReadByOthers(conv, Number(el.dataset.id))) {
      tick.classList.add('read');
      tick.title = 'Vista';
      tick.replaceChildren(icon('checks', 'xs'));
    }
  }
}

// ---------- Eventos em tempo real ----------

export function onNewMessage(msg) {
  const conv = state.conversations.get(msg.conversationId);
  if (!conv) return; // conversa nova: chega completa em conversation:update
  const store = state.messages.get(msg.conversationId);
  if (store && !store.list.some((m) => m.id === msg.id)) store.list.push(msg);

  const mine = msg.senderId === state.me.id;
  conv.lastMessage = msg;
  conv.updatedAt = msg.createdAt;
  if (mine) conv.reads[state.me.id] = msg.id;

  const isActive = view && view.convId === msg.conversationId;
  const visible = isActive && notify.pageIsActive();
  if (!mine && msg.type !== 'system') {
    if (visible) markRead();
    else conv.unread += 1;
  }
  if (isActive && store) appendMessage(msg, conv, store);

  // Para quem digitou, a mensagem encerra o "digitando…".
  clearTypingFor(msg.conversationId, msg.senderId);

  if (!mine && msg.type !== 'system' && !conv.muted && !visible) alertNewMessage(msg, conv);
  renderSidebar();
}

function alertNewMessage(msg, conv) {
  const sender = userById(msg.senderId);
  const title = conv.type === 'group' ? `${sender?.displayName || 'Alguém'} em ${conv.name}` : sender?.displayName || 'Nova mensagem';
  let body = 'Nova mensagem';
  if (notify.settings.previews) {
    body = msg.expiresAt ? '⏳ Mensagem temporária' : msg.type === 'image' ? `📷 ${msg.body || 'Foto'}` : msg.type === 'video' ? `🎬 ${msg.body || 'Vídeo'}` : msg.body;
  }
  notify.playChime();
  if (document.visibilityState === 'visible' && !(view && view.convId === conv.id)) {
    notify.toast({ title, body, user: sender, onClick: () => openConversation(conv.id) });
  }
  if (!notify.pageIsActive()) {
    notify.showDesktop({ title, body, tag: `conv-${conv.id}`, data: { conversationId: conv.id }, iconUrl: sender?.avatar });
  }
}

function appendMessage(msg, conv, store) {
  if (view.messagesEl.querySelector(`[data-id="${msg.id}"]`)) return;
  const idx = store.list.findIndex((m) => m.id === msg.id);
  const prev = idx > 0 ? store.list[idx - 1] : null;
  const intro = view.messagesEl.querySelector('.sys-msg:not([data-id])');
  if (intro) intro.remove();
  if (!prev || !sameDay(prev.createdAt, msg.createdAt)) view.messagesEl.append(h('div', { class: 'day-sep' }, formatDay(msg.createdAt)));
  view.messagesEl.append(buildMessage(msg, prev, conv));
  if (view.stick || msg.senderId === state.me.id) {
    view.messagesEl.scrollTop = view.messagesEl.scrollHeight;
    view.stick = true;
  }
}

export function onMessageDeleted({ id, conversationId }) {
  const conv = state.conversations.get(conversationId);
  const store = state.messages.get(conversationId);
  let removed = null;
  if (store) {
    const idx = store.list.findIndex((m) => m.id === id);
    if (idx >= 0) [removed] = store.list.splice(idx, 1);
  }
  if (conv) {
    const myRead = conv.reads[state.me.id] || 0;
    const wasUnread = removed
      ? removed.senderId !== state.me.id && removed.type !== 'system' && id > myRead
      : !store && id > myRead;
    if (wasUnread && conv.unread > 0) conv.unread -= 1;
    if (conv.lastMessage && conv.lastMessage.id === id) {
      if (store) {
        conv.lastMessage = store.list[store.list.length - 1] || null;
      } else {
        conv.lastMessage = null;
        refreshConversations();
      }
    }
  }
  if (view && view.convId === conversationId) removeMessageElement(id);
  renderSidebar();
}

function removeMessageElement(id) {
  const el = view.messagesEl.querySelector(`[data-id="${id}"]`);
  if (!el) return;
  el.classList.add('vanish');
  setTimeout(() => {
    const prevSib = el.previousElementSibling;
    const nextSib = el.nextElementSibling;
    el.remove();
    if (prevSib && prevSib.classList.contains('day-sep') && (!nextSib || nextSib.classList.contains('day-sep'))) prevSib.remove();
  }, 450);
}

async function refreshConversations() {
  try {
    const data = await get('/conversations');
    for (const c of data.conversations) setConversation(c);
    renderSidebar();
  } catch {
    /* ignora: tentaremos de novo no próximo evento */
  }
}

export function onConversationRead({ conversationId, userId, messageId }) {
  const conv = state.conversations.get(conversationId);
  if (!conv) return;
  conv.reads[userId] = Math.max(conv.reads[userId] || 0, messageId);
  if (userId === state.me.id) {
    // Lida em outro dispositivo.
    const store = state.messages.get(conversationId);
    if (!store || (store.list[store.list.length - 1]?.id || 0) <= messageId) conv.unread = 0;
    renderSidebar();
  }
  if (view && view.convId === conversationId) refreshTicks();
}

export function onConversationUpdate(conv) {
  if (!conv) return;
  const old = state.conversations.get(conv.id);
  // Se a conversa está aberta e visível, o servidor pode ainda não saber da leitura.
  if (view && view.convId === conv.id && notify.pageIsActive()) conv.unread = 0;
  setConversation(conv);
  if (view && view.convId === conv.id) {
    refreshChatHeader();
    refreshComposer();
    if (old && old.disappearingSeconds !== conv.disappearingSeconds) refreshTicks();
  }
  renderSidebar();
}

export function onConversationRemoved({ id }) {
  state.conversations.delete(id);
  state.messages.delete(id);
  if (view && view.convId === id) closeConversation();
  else renderSidebar();
}

export function onContactsChanged() {
  if (view) {
    refreshComposer();
    refreshChatHeader();
  }
}

export function onUserChanged() {
  if (view) refreshChatHeader();
}

// Recarrega a conversa aberta após reconexão (pode ter perdido eventos).
export async function resyncActive() {
  if (!view) return;
  const convId = view.convId;
  try {
    const data = await get(`/conversations/${convId}/messages?limit=50`);
    state.messages.set(convId, { list: data.messages, hasMore: data.hasMore });
    if (view && view.convId === convId) {
      renderMessages(true);
      markRead();
    }
  } catch {
    /* ignora */
  }
}

export function invalidateMessageCache() {
  for (const id of [...state.messages.keys()]) if (!view || id !== view.convId) state.messages.delete(id);
}

// ---------- Leitura ----------

export function markRead() {
  if (!view) return;
  const conv = state.conversations.get(view.convId);
  const store = state.messages.get(view.convId);
  if (!conv || !store || !notify.pageIsActive()) return;
  const last = store.list[store.list.length - 1];
  const myRead = conv.reads[state.me.id] || 0;
  if (!last || (last.id <= myRead && conv.unread === 0)) return;
  conv.unread = 0;
  conv.reads[state.me.id] = Math.max(myRead, last.id);
  post(`/conversations/${conv.id}/read`, { messageId: last.id }).catch(() => {});
  renderSidebar();
}

// ---------- Digitando ----------

let typingSent = 0;
let typingStopTimer = null;

function emitTyping() {
  if (!view || !state.socket) return;
  const now = Date.now();
  if (now - typingSent > 2500) {
    typingSent = now;
    state.socket.emit('typing', { conversationId: view.convId, typing: true });
  }
  clearTimeout(typingStopTimer);
  typingStopTimer = setTimeout(stopTyping, 3000);
}

function stopTyping() {
  clearTimeout(typingStopTimer);
  if (typingSent && view && state.socket) state.socket.emit('typing', { conversationId: view.convId, typing: false });
  typingSent = 0;
}

export function onTyping({ conversationId, userId, typing }) {
  let map = state.typing.get(conversationId);
  if (!map) state.typing.set(conversationId, (map = new Map()));
  clearTimeout(map.get(userId));
  if (typing) map.set(userId, setTimeout(() => clearTypingFor(conversationId, userId), 6000));
  else map.delete(userId);
  refreshTypingEverywhere(conversationId);
}

function clearTypingFor(conversationId, userId) {
  const map = state.typing.get(conversationId);
  if (!map || !map.has(userId)) return;
  clearTimeout(map.get(userId));
  map.delete(userId);
  refreshTypingEverywhere(conversationId);
}

function refreshTypingEverywhere(conversationId) {
  if (view && view.convId === conversationId) {
    refreshTyping();
    refreshChatHeader();
  }
  renderSidebar();
}

function refreshTyping() {
  if (!view) return;
  const users = typingUsers(view.convId);
  if (!users.length) return view.typingEl.replaceChildren();
  const names = users.map((u) => u.displayName.split(' ')[0]);
  const text = names.length === 1 ? `${names[0]} está digitando` : `${names.join(', ')} estão digitando`;
  view.typingEl.replaceChildren(h('span', { class: 'dots' }, h('span'), h('span'), h('span')), text);
}

// ---------- Anexos ----------

function addFiles(files) {
  if (!view || view.blocked) return;
  for (const file of files) {
    const kind = IMAGE_TYPES.includes(file.type) ? 'image' : VIDEO_TYPES.includes(file.type) ? 'video' : null;
    if (!kind) {
      notify.toast({ title: 'Formato não suportado', body: `${file.name}: envie fotos (JPG, PNG, GIF, WebP) ou vídeos (MP4, WebM, MOV).`, error: true, iconName: 'info' });
      continue;
    }
    if (file.size > MAX_MB * 1024 * 1024) {
      notify.toast({ title: 'Arquivo grande demais', body: `${file.name} passa de ${MAX_MB} MB.`, error: true, iconName: 'info' });
      continue;
    }
    view.tray.push({ file, kind, url: URL.createObjectURL(file) });
  }
  renderTray();
  view.textarea?.focus();
}

function renderTray() {
  if (!view) return;
  view.trayEl.classList.toggle('hidden', view.tray.length === 0);
  view.trayEl.replaceChildren(
    ...view.tray.map((item, i) => {
      item.bar = h('div');
      return h(
        'div',
        { class: 'tray-item' },
        item.kind === 'image' ? h('img', { src: item.url, alt: item.file.name }) : h('video', { src: item.url, muted: true, preload: 'metadata' }),
        h('span', { class: 'kind' }, icon(item.kind === 'image' ? 'image' : 'video', 'xs')),
        view.sending
          ? null
          : h(
              'button',
              {
                class: 'remove',
                type: 'button',
                'aria-label': 'Remover anexo',
                onclick: () => {
                  URL.revokeObjectURL(item.url);
                  view.tray.splice(i, 1);
                  renderTray();
                },
              },
              icon('x', 'xs')
            ),
        h('div', { class: 'progress' }, item.bar)
      );
    })
  );
  if (view.textarea) {
    view.textarea.placeholder = view.tray.length ? 'Adicione uma legenda (opcional)' : 'Escreva uma mensagem';
    view.autosize();
  }
}

function clearTray() {
  if (!view) return;
  for (const item of view.tray) URL.revokeObjectURL(item.url);
  view.tray = [];
}

// ---------- Envio ----------

async function send() {
  if (!view || view.sending || !view.textarea) return;
  const convId = view.convId;
  const text = view.textarea.value.trim();
  if (!text && view.tray.length === 0) return;
  view.sending = true;
  view.sendBtn.disabled = true;
  stopTyping();

  try {
    if (view.tray.length) {
      renderTray();
      const items = [...view.tray];
      for (let i = 0; i < items.length; i++) {
        const item = items[i];
        await upload(`/conversations/${convId}/media`, { file: item.file, caption: i === 0 ? text : '' }, (p) => {
          item.bar.style.width = `${Math.round(p * 100)}%`;
        });
        URL.revokeObjectURL(item.url);
        if (view && view.convId === convId) {
          view.tray = view.tray.filter((t) => t !== item);
        }
      }
    } else {
      view.textarea.value = '';
      view.autosize();
      await post(`/conversations/${convId}/messages`, { body: text });
    }
    // Só limpa se a pessoa não começou a escrever outra coisa enquanto enviava.
    if (view && view.convId === convId && view.textarea.value.trim() === text) {
      view.textarea.value = '';
    }
  } catch (err) {
    if (view && view.convId === convId && !view.textarea.value && !view.tray.length) view.textarea.value = text;
    notify.errorToast(err);
  } finally {
    if (view && view.convId === convId) {
      view.sending = false;
      renderTray();
      view.autosize();
      view.textarea?.focus();
    }
  }
}

// ---------- Arrastar e soltar ----------

function setupDragAndDrop() {
  let depth = 0;
  const hasFiles = (e) => [...(e.dataTransfer?.types || [])].includes('Files');
  chatEl.ondragenter = (e) => {
    if (!hasFiles(e) || view?.blocked) return;
    e.preventDefault();
    depth++;
    view.dropHint.classList.remove('hidden');
  };
  chatEl.ondragover = (e) => {
    if (hasFiles(e)) e.preventDefault();
  };
  chatEl.ondragleave = () => {
    depth = Math.max(0, depth - 1);
    if (!depth && view) view.dropHint.classList.add('hidden');
  };
  chatEl.ondrop = (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    depth = 0;
    view?.dropHint.classList.add('hidden');
    addFiles([...e.dataTransfer.files]);
  };
}

// ---------- Contagem regressiva das mensagens temporárias ----------

function startTicker() {
  setInterval(() => {
    const now = Date.now();
    for (const el of document.querySelectorAll('.countdown[data-expires]')) {
      const remaining = Number(el.dataset.expires) - now;
      const label = el.lastChild;
      if (remaining <= 0) {
        const msgEl = el.closest('.msg');
        const id = Number(msgEl?.dataset.id);
        el.removeAttribute('data-expires');
        if (id && view) onMessageDeleted({ id, conversationId: view.convId, reason: 'expired' });
      } else if (label) {
        label.textContent = shortRemaining(remaining);
      }
    }
  }, 1000);
}

