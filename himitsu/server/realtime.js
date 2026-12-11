'use strict';

// Mantém a instância do Socket.IO e a contagem de conexões por usuário,
// para que rotas HTTP e o varredor de mensagens possam emitir eventos.

let io = null;
const connections = new Map(); // userId -> número de sockets abertos

function setIo(instance) {
  io = instance;
}

function room(userId) {
  return `user:${userId}`;
}

function emitToUser(userId, event, payload) {
  if (io) io.to(room(userId)).emit(event, payload);
}

function emitToUsers(userIds, event, payload) {
  if (!io || userIds.length === 0) return;
  io.to(userIds.map(room)).emit(event, payload);
}

function addConnection(userId) {
  const count = (connections.get(userId) || 0) + 1;
  connections.set(userId, count);
  return count === 1; // true quando o usuário acabou de ficar online
}

function removeConnection(userId) {
  const count = (connections.get(userId) || 1) - 1;
  if (count <= 0) {
    connections.delete(userId);
    return true; // true quando o usuário acabou de ficar offline
  }
  connections.set(userId, count);
  return false;
}

function isOnline(userId) {
  return connections.has(userId);
}

module.exports = { setIo, room, emitToUser, emitToUsers, addConnection, removeConnection, isOnline };
