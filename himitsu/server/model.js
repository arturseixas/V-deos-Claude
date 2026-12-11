'use strict';

const fs = require('fs');
const path = require('path');
const db = require('./db');
const config = require('./config');
const realtime = require('./realtime');

// ---------- Usuários ----------

function publicUser(row) {
  if (!row) return null;
  return {
    id: row.id,
    username: row.username,
    displayName: row.display_name,
    avatar: row.avatar ? `/avatars/${row.avatar}` : null,
    statusText: row.status_text || '',
    online: realtime.isOnline(row.id),
    lastSeenAt: row.last_seen_at || null,
  };
}

function selfUser(row) {
  return { ...publicUser(row), createdAt: row.created_at };
}

const stmt = {
  userById: db.prepare('SELECT * FROM users WHERE id = ?'),
  contactIds: db.prepare('SELECT contact_id FROM contacts WHERE user_id = ?'),
  areContacts: db.prepare('SELECT 1 FROM contacts WHERE user_id = ? AND contact_id = ?'),
  memberIds: db.prepare('SELECT user_id FROM conversation_members WHERE conversation_id = ?'),
  member: db.prepare('SELECT * FROM conversation_members WHERE conversation_id = ? AND user_id = ?'),
  conversation: db.prepare('SELECT * FROM conversations WHERE id = ?'),
  membersWithUsers: db.prepare(
    `SELECT u.*, m.last_read_message_id FROM conversation_members m
     JOIN users u ON u.id = m.user_id WHERE m.conversation_id = ? ORDER BY m.joined_at`
  ),
  lastMessage: db.prepare(
    `SELECT m.*, md.mime, md.size, md.original_name FROM messages m
     LEFT JOIN media md ON md.id = m.media_id
     WHERE m.conversation_id = ? ORDER BY m.id DESC LIMIT 1`
  ),
  unread: db.prepare(
    `SELECT COUNT(*) AS n FROM messages
     WHERE conversation_id = ? AND id > ? AND type != 'system' AND (sender_id IS NULL OR sender_id != ?)`
  ),
  messageById: db.prepare(
    `SELECT m.*, md.mime, md.size, md.original_name FROM messages m
     LEFT JOIN media md ON md.id = m.media_id WHERE m.id = ?`
  ),
  insertMessage: db.prepare(
    `INSERT INTO messages (conversation_id, sender_id, type, body, media_id, created_at, expires_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  ),
  insertNotification: db.prepare(
    `INSERT INTO notifications (user_id, type, title, body, data, created_at) VALUES (?, ?, ?, ?, ?, ?)`
  ),
  notificationById: db.prepare('SELECT * FROM notifications WHERE id = ?'),
  mediaById: db.prepare('SELECT * FROM media WHERE id = ?'),
  deleteMessage: db.prepare('DELETE FROM messages WHERE id = ?'),
  deleteMedia: db.prepare('DELETE FROM media WHERE id = ?'),
};

function getUser(id) {
  return stmt.userById.get(id);
}

function contactIds(userId) {
  return stmt.contactIds.all(userId).map((r) => r.contact_id);
}

function areContacts(a, b) {
  return !!stmt.areContacts.get(a, b);
}

// ---------- Conversas ----------

function memberIds(conversationId) {
  return stmt.memberIds.all(conversationId).map((r) => r.user_id);
}

function getMembership(conversationId, userId) {
  return stmt.member.get(conversationId, userId);
}

function getConversation(id) {
  return stmt.conversation.get(id);
}

function serializeMessage(row) {
  if (!row) return null;
  return {
    id: row.id,
    conversationId: row.conversation_id,
    senderId: row.sender_id,
    type: row.type,
    body: row.body,
    media: row.media_id
      ? { url: `/media/${row.media_id}`, mime: row.mime, size: row.size, name: row.original_name }
      : null,
    createdAt: row.created_at,
    expiresAt: row.expires_at,
  };
}

function getMessage(id) {
  return serializeMessage(stmt.messageById.get(id));
}

function serializeConversation(conversationId, forUserId) {
  const conv = getConversation(conversationId);
  if (!conv) return null;
  const membership = getMembership(conversationId, forUserId);
  if (!membership) return null;
  const memberRows = stmt.membersWithUsers.all(conversationId);
  const lastMessage = serializeMessage(stmt.lastMessage.get(conversationId));
  const reads = {};
  for (const r of memberRows) reads[r.id] = r.last_read_message_id;
  return {
    id: conv.id,
    type: conv.type,
    name: conv.name,
    createdBy: conv.created_by,
    createdAt: conv.created_at,
    disappearingSeconds: conv.disappearing_seconds,
    members: memberRows.map(publicUser),
    reads,
    muted: !!membership.muted,
    unread: stmt.unread.get(conversationId, membership.last_read_message_id, forUserId).n,
    lastMessage,
    updatedAt: lastMessage ? lastMessage.createdAt : conv.created_at,
  };
}

function broadcastConversation(conversationId) {
  for (const uid of memberIds(conversationId)) {
    realtime.emitToUser(uid, 'conversation:update', serializeConversation(conversationId, uid));
  }
}

// ---------- Mensagens ----------

function createMessage({ conversationId, senderId, type, body = '', mediaId = null }) {
  const conv = getConversation(conversationId);
  const now = Date.now();
  const expiresAt =
    type !== 'system' && conv.disappearing_seconds > 0 ? now + conv.disappearing_seconds * 1000 : null;
  const info = stmt.insertMessage.run(conversationId, senderId, type, body, mediaId, now, expiresAt);
  const message = getMessage(info.lastInsertRowid);
  if (senderId) {
    // Quem envia já leu a própria mensagem.
    db.prepare(
      `UPDATE conversation_members SET last_read_message_id = ?
       WHERE conversation_id = ? AND user_id = ? AND last_read_message_id < ?`
    ).run(message.id, conversationId, senderId, message.id);
  }
  realtime.emitToUsers(memberIds(conversationId), 'message:new', message);
  return message;
}

function systemMessage(conversationId, body) {
  return createMessage({ conversationId, senderId: null, type: 'system', body });
}

function removeMediaFile(mediaId) {
  if (!mediaId) return;
  const media = stmt.mediaById.get(mediaId);
  if (!media) return;
  fs.rm(path.join(config.uploadsDir, media.file_name), { force: true }, () => {});
  stmt.deleteMedia.run(mediaId);
}

// Apaga a mensagem (e o arquivo de mídia, se houver) e avisa os membros.
function destroyMessage(messageRow, reason) {
  stmt.deleteMessage.run(messageRow.id);
  removeMediaFile(messageRow.media_id);
  realtime.emitToUsers(memberIds(messageRow.conversation_id), 'message:deleted', {
    id: messageRow.id,
    conversationId: messageRow.conversation_id,
    reason,
  });
}

// ---------- Notificações ----------

function serializeNotification(row) {
  return {
    id: row.id,
    type: row.type,
    title: row.title,
    body: row.body,
    data: JSON.parse(row.data || '{}'),
    read: !!row.read,
    createdAt: row.created_at,
  };
}

function notify(userId, type, title, body = '', data = {}) {
  const info = stmt.insertNotification.run(userId, type, title, body, JSON.stringify(data), Date.now());
  const notification = serializeNotification(stmt.notificationById.get(info.lastInsertRowid));
  realtime.emitToUser(userId, 'notification:new', notification);
  return notification;
}

function formatDuration(seconds) {
  if (!seconds) return 'desativado';
  if (seconds < 60) return `${seconds} segundos`;
  if (seconds < 3600) return `${Math.round(seconds / 60)} minutos`;
  if (seconds < 86400) return seconds === 3600 ? '1 hora' : `${Math.round(seconds / 3600)} horas`;
  if (seconds < 604800) return seconds === 86400 ? '24 horas' : `${Math.round(seconds / 86400)} dias`;
  return '7 dias';
}

module.exports = {
  publicUser,
  selfUser,
  getUser,
  contactIds,
  areContacts,
  memberIds,
  getMembership,
  getConversation,
  serializeMessage,
  getMessage,
  serializeConversation,
  broadcastConversation,
  createMessage,
  systemMessage,
  destroyMessage,
  serializeNotification,
  notify,
  formatDuration,
};
