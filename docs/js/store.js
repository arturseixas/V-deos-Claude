// Estado central do app no navegador.

export const state = {
  me: null,
  disappearingOptions: [0, 30, 300, 3600, 86400, 604800],
  conversations: new Map(), // id -> conversa
  messages: new Map(), // conversationId -> { list, hasMore } (só a conversa aberta)
  users: new Map(), // id -> usuário público (cache)
  contacts: { contacts: [], incoming: [], outgoing: [] },
  notifications: [],
  notificationsUnread: 0,
  activeId: null,
  tab: 'chats',
  filter: '',
  typing: new Map(), // conversationId -> Map(userId -> timeout)
  registering: false,
};

export function upsertUser(user) {
  if (!user) return null;
  const prev = state.users.get(user.id) || {};
  const merged = { ...prev, ...user };
  state.users.set(user.id, merged);
  if (state.me && user.id === state.me.id) Object.assign(state.me, user);
  for (const conv of state.conversations.values()) {
    const idx = conv.members.findIndex((m) => m.id === user.id);
    if (idx >= 0) conv.members[idx] = { ...conv.members[idx], ...user };
  }
  for (const list of [state.contacts.contacts]) {
    const idx = list.findIndex((m) => m.id === user.id);
    if (idx >= 0) list[idx] = { ...list[idx], ...user };
  }
  return merged;
}

export function setConversation(conv) {
  if (!conv) return;
  conv.members.forEach((m) => state.users.set(m.id, { ...(state.users.get(m.id) || {}), ...m }));
  state.conversations.set(conv.id, conv);
}

export function userById(id) {
  return state.users.get(id) || null;
}

export function otherMember(conv) {
  return conv.members.find((m) => m.id !== state.me.id) || conv.members[0];
}

export function convTitle(conv) {
  if (conv.type === 'group') return conv.name;
  const other = otherMember(conv);
  return other ? other.displayName : 'Conversa';
}

export function sortedConversations() {
  return [...state.conversations.values()].sort((a, b) => b.updatedAt - a.updatedAt);
}

export function totalUnread() {
  let n = 0;
  for (const conv of state.conversations.values()) if (!conv.muted) n += conv.unread;
  return n;
}

export function isContact(userId) {
  return state.contacts.contacts.some((c) => c.id === userId);
}

export function typingUsers(conversationId) {
  const map = state.typing.get(conversationId);
  return map ? [...map.keys()].map(userById).filter(Boolean) : [];
}

// Lê o "visto" para mensagens minhas: lida quando todos os outros já leram.
export function isReadByOthers(conv, message) {
  if (message.pending) return false;
  const others = conv.members.filter((m) => m.id !== state.me.id);
  if (others.length === 0) return false;
  return others.every((m) => (conv.reads[m.id] || 0) >= message.createdAt);
}

export function messagePreview(msg, conv) {
  if (!msg) return '';
  if (msg.type === 'system') return msg.body;
  const prefix = msg.senderId === state.me.id ? 'Você: ' : conv.type === 'group' ? `${userById(msg.senderId)?.displayName?.split(' ')[0] || '?'}: ` : '';
  if (msg.expiresAt) return `${prefix}⏳ Mensagem temporária`;
  if (msg.type === 'image') return `${prefix}📷 ${msg.body || 'Foto'}`;
  if (msg.type === 'video') return `${prefix}🎬 ${msg.body || 'Vídeo'}`;
  return prefix + msg.body;
}
