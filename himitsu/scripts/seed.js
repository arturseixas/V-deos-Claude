'use strict';

// Cria usuários e conversas de exemplo para experimentar o Himitsu.
// Uso: npm run seed   (senha de todos: himitsu123)

const db = require('../server/db');
const auth = require('../server/auth');
const model = require('../server/model');

const PASSWORD = 'himitsu123';
const people = [
  ['ana', 'Ana Souza', 'café, código e vôlei ☕'],
  ['bruno', 'Bruno Lima', 'sempre atrasado 5 min'],
  ['carla', 'Carla Mendes', 'fotografando tudo 📷'],
  ['diego', 'Diego Rocha', ''],
];

const now = Date.now();
const ids = {};

for (const [username, displayName, status] of people) {
  const existing = db.prepare('SELECT id FROM users WHERE username = ?').get(username);
  if (existing) {
    ids[username] = existing.id;
    continue;
  }
  const info = db
    .prepare('INSERT INTO users (username, display_name, password_hash, status_text, created_at) VALUES (?, ?, ?, ?, ?)')
    .run(username, displayName, auth.hashPassword(PASSWORD), status, now);
  ids[username] = info.lastInsertRowid;
}

const befriend = (a, b) => {
  const ins = db.prepare('INSERT OR IGNORE INTO contacts (user_id, contact_id, created_at) VALUES (?, ?, ?)');
  ins.run(ids[a], ids[b], now);
  ins.run(ids[b], ids[a], now);
};
befriend('ana', 'bruno');
befriend('ana', 'carla');
befriend('bruno', 'carla');

// Diego convida a Ana (aparece como convite pendente).
const invite = db
  .prepare('INSERT OR IGNORE INTO contact_requests (from_user, to_user, created_at) VALUES (?, ?, ?)')
  .run(ids.diego, ids.ana, now);
if (invite.changes) model.notify(ids.ana, 'contact_request', 'Diego Rocha quer ser seu contato', '@diego enviou um convite de amizade.', { userId: ids.diego });

function conversation(type, members, name = null) {
  const key = type === 'direct' ? members.map((u) => ids[u]).sort((a, b) => a - b).join(':') : null;
  const found = key
    ? db.prepare('SELECT id FROM conversations WHERE direct_key = ?').get(key)
    : db.prepare("SELECT id FROM conversations WHERE type = 'group' AND name = ?").get(name);
  if (found) return found.id;
  const info = db
    .prepare('INSERT INTO conversations (type, name, direct_key, created_by, created_at) VALUES (?, ?, ?, ?, ?)')
    .run(type, name, key, ids[members[0]], now - 3600000);
  const ins = db.prepare('INSERT INTO conversation_members (conversation_id, user_id, joined_at) VALUES (?, ?, ?)');
  for (const u of members) ins.run(info.lastInsertRowid, ids[u], now - 3600000);
  return info.lastInsertRowid;
}

const say = (conversationId, from, body) => model.createMessage({ conversationId, senderId: ids[from], type: 'text', body });

const direct = conversation('direct', ['ana', 'bruno']);
if (!db.prepare('SELECT 1 FROM messages WHERE conversation_id = ?').get(direct)) {
  say(direct, 'bruno', 'E aí, Ana! Viu o jogo ontem?');
  say(direct, 'ana', 'Vi! Que virada 😱');
  say(direct, 'bruno', 'Bora marcar de assistir o próximo juntos?');
}

const group = conversation('group', ['ana', 'bruno', 'carla'], 'Turma do vôlei 🏐');
if (!db.prepare('SELECT 1 FROM messages WHERE conversation_id = ?').get(group)) {
  model.systemMessage(group, 'Ana Souza criou o grupo “Turma do vôlei 🏐”');
  say(group, 'ana', 'Jogo sábado às 9h? 🏐');
  say(group, 'carla', 'Tô dentro! Levo a câmera');
  say(group, 'bruno', 'Levo a bola 😎');
}

console.log('Pronto! Entre com ana, bruno, carla ou diego — senha:', PASSWORD);
