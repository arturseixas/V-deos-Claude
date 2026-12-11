'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const express = require('express');
const multer = require('multer');
const db = require('./db');
const config = require('./config');
const auth = require('./auth');
const model = require('./model');
const realtime = require('./realtime');

const router = express.Router();

// ---------- Utilidades ----------

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

const fail = (status, message) => {
  throw new HttpError(status, message);
};

const IMAGE_TYPES = {
  'image/jpeg': '.jpg',
  'image/png': '.png',
  'image/gif': '.gif',
  'image/webp': '.webp',
  'image/avif': '.avif',
};
const VIDEO_TYPES = {
  'video/mp4': '.mp4',
  'video/webm': '.webm',
  'video/quicktime': '.mov',
  'video/ogg': '.ogv',
};

function randomName(ext) {
  return crypto.randomBytes(16).toString('hex') + ext;
}

const mediaUpload = multer({
  storage: multer.diskStorage({
    destination: config.uploadsDir,
    filename: (req, file, cb) => cb(null, randomName(IMAGE_TYPES[file.mimetype] || VIDEO_TYPES[file.mimetype])),
  }),
  limits: { fileSize: config.maxUploadMb * 1024 * 1024, files: 1 },
  fileFilter: (req, file, cb) => {
    if (IMAGE_TYPES[file.mimetype] || VIDEO_TYPES[file.mimetype]) return cb(null, true);
    cb(new HttpError(415, 'Formato não suportado. Envie fotos (JPG, PNG, GIF, WebP) ou vídeos (MP4, WebM, MOV).'));
  },
});

const avatarUpload = multer({
  storage: multer.diskStorage({
    destination: config.avatarsDir,
    filename: (req, file, cb) => cb(null, randomName(IMAGE_TYPES[file.mimetype])),
  }),
  limits: { fileSize: config.maxAvatarMb * 1024 * 1024, files: 1 },
  fileFilter: (req, file, cb) => {
    if (IMAGE_TYPES[file.mimetype]) return cb(null, true);
    cb(new HttpError(415, 'A foto de perfil precisa ser JPG, PNG, GIF ou WebP.'));
  },
});

const cleanText = (value, max) =>
  String(value ?? '')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '')
    .trim()
    .slice(0, max);

const toId = (value) => {
  const id = Number(value);
  return Number.isInteger(id) && id > 0 ? id : null;
};

// Carrega a conversa e garante que o usuário é membro dela.
function loadConversation(req, res, next) {
  const id = toId(req.params.id);
  const conversation = id && model.getConversation(id);
  const membership = conversation && model.getMembership(id, req.user.id);
  if (!membership) return next(new HttpError(404, 'Conversa não encontrada.'));
  req.conversation = conversation;
  req.membership = membership;
  next();
}

function ensureCanSend(req) {
  const conv = req.conversation;
  if (conv.type === 'direct') {
    const other = model.memberIds(conv.id).find((uid) => uid !== req.user.id);
    if (!other || !model.areContacts(req.user.id, other)) {
      fail(403, 'Vocês não são mais contatos. Adicione a pessoa de novo para conversar.');
    }
  }
}

function contactsPayload(userId) {
  const contacts = db
    .prepare(
      `SELECT u.* FROM contacts c JOIN users u ON u.id = c.contact_id
       WHERE c.user_id = ? ORDER BY u.display_name COLLATE NOCASE`
    )
    .all(userId)
    .map(model.publicUser);
  const incoming = db
    .prepare(
      `SELECT r.id AS request_id, r.created_at AS requested_at, u.* FROM contact_requests r
       JOIN users u ON u.id = r.from_user WHERE r.to_user = ? ORDER BY r.created_at DESC`
    )
    .all(userId)
    .map((r) => ({ id: r.request_id, createdAt: r.requested_at, user: model.publicUser(r) }));
  const outgoing = db
    .prepare(
      `SELECT r.id AS request_id, r.created_at AS requested_at, u.* FROM contact_requests r
       JOIN users u ON u.id = r.to_user WHERE r.from_user = ? ORDER BY r.created_at DESC`
    )
    .all(userId)
    .map((r) => ({ id: r.request_id, createdAt: r.requested_at, user: model.publicUser(r) }));
  return { contacts, incoming, outgoing };
}

function pushContacts(...userIds) {
  for (const uid of userIds) realtime.emitToUser(uid, 'contacts:update', contactsPayload(uid));
}

// ---------- Autenticação ----------

router.post('/auth/register', (req, res) => {
  const username = cleanText(req.body.username, 20).toLowerCase();
  const displayName = cleanText(req.body.displayName, 40) || username;
  const password = String(req.body.password || '');
  if (!/^[a-z0-9_.]{3,20}$/.test(username)) {
    fail(400, 'O usuário deve ter de 3 a 20 caracteres: letras, números, ponto ou _.');
  }
  if (password.length < 6) fail(400, 'A senha precisa ter pelo menos 6 caracteres.');
  if (db.prepare('SELECT 1 FROM users WHERE username = ?').get(username)) {
    fail(409, 'Esse nome de usuário já está em uso.');
  }
  const info = db
    .prepare('INSERT INTO users (username, display_name, password_hash, created_at) VALUES (?, ?, ?, ?)')
    .run(username, displayName, auth.hashPassword(password), Date.now());
  const userId = info.lastInsertRowid;
  model.notify(
    userId,
    'welcome',
    'Bem-vindo ao Himitsu!',
    'Adicione amigos pela aba Contatos usando o nome de usuário deles.',
    {}
  );
  auth.setSessionCookie(res, auth.createSession(userId));
  res.status(201).json({ user: model.selfUser(model.getUser(userId)) });
});

router.post('/auth/login', (req, res) => {
  const username = cleanText(req.body.username, 40).toLowerCase();
  const password = String(req.body.password || '');
  const user = db.prepare('SELECT * FROM users WHERE username = ?').get(username);
  if (!user || !auth.verifyPassword(password, user.password_hash)) {
    fail(401, 'Usuário ou senha incorretos.');
  }
  auth.setSessionCookie(res, auth.createSession(user.id));
  res.json({ user: model.selfUser(user) });
});

// Sessão atual sem erro 401 (usado ao abrir o app).
router.get('/auth/session', (req, res) => {
  const user = auth.userFromCookieHeader(req.headers.cookie);
  res.json({ user: user ? model.selfUser(user) : null, disappearingOptions: config.disappearingOptions });
});

router.post('/auth/logout', (req, res) => {
  auth.clearSession(req, res);
  res.json({ ok: true });
});

router.use(auth.requireAuth);

// ---------- Perfil ----------

router.get('/me', (req, res) => {
  res.json({ user: model.selfUser(req.user), disappearingOptions: config.disappearingOptions });
});

router.patch('/me', (req, res) => {
  const displayName = req.body.displayName !== undefined ? cleanText(req.body.displayName, 40) : req.user.display_name;
  const statusText = req.body.statusText !== undefined ? cleanText(req.body.statusText, 120) : req.user.status_text;
  if (!displayName) fail(400, 'O nome de exibição não pode ficar vazio.');
  db.prepare('UPDATE users SET display_name = ?, status_text = ? WHERE id = ?').run(displayName, statusText, req.user.id);
  const user = model.getUser(req.user.id);
  broadcastProfile(user);
  res.json({ user: model.selfUser(user) });
});

router.post('/me/avatar', avatarUpload.single('avatar'), (req, res) => {
  if (!req.file) fail(400, 'Nenhuma imagem enviada.');
  const old = req.user.avatar;
  db.prepare('UPDATE users SET avatar = ? WHERE id = ?').run(req.file.filename, req.user.id);
  if (old) fs.rm(path.join(config.avatarsDir, old), { force: true }, () => {});
  const user = model.getUser(req.user.id);
  broadcastProfile(user);
  res.json({ user: model.selfUser(user) });
});

// Avisa contatos e colegas de conversa sobre mudanças de perfil.
function broadcastProfile(user) {
  const peers = new Set(model.contactIds(user.id));
  const rows = db
    .prepare(
      `SELECT DISTINCT m2.user_id FROM conversation_members m1
       JOIN conversation_members m2 ON m2.conversation_id = m1.conversation_id
       WHERE m1.user_id = ?`
    )
    .all(user.id);
  for (const r of rows) peers.add(r.user_id);
  peers.add(user.id);
  realtime.emitToUsers([...peers], 'user:update', model.publicUser(user));
}

// ---------- Contatos ----------

router.get('/users/search', (req, res) => {
  const q = cleanText(req.query.q, 40).toLowerCase();
  if (q.length < 2) return res.json({ users: [] });
  const like = `%${q.replace(/[%_\\]/g, '\\$&')}%`;
  const rows = db
    .prepare(
      `SELECT * FROM users WHERE id != ? AND (username LIKE ? ESCAPE '\\' OR display_name LIKE ? ESCAPE '\\')
       ORDER BY (username = ?) DESC, username LIMIT 20`
    )
    .all(req.user.id, like, like, q);
  const contactSet = new Set(model.contactIds(req.user.id));
  const outgoing = new Set(
    db.prepare('SELECT to_user FROM contact_requests WHERE from_user = ?').all(req.user.id).map((r) => r.to_user)
  );
  const incoming = new Set(
    db.prepare('SELECT from_user FROM contact_requests WHERE to_user = ?').all(req.user.id).map((r) => r.from_user)
  );
  res.json({
    users: rows.map((u) => ({
      ...model.publicUser(u),
      relation: contactSet.has(u.id) ? 'contact' : outgoing.has(u.id) ? 'outgoing' : incoming.has(u.id) ? 'incoming' : 'none',
    })),
  });
});

router.get('/contacts', (req, res) => {
  res.json(contactsPayload(req.user.id));
});

function acceptRequest(request) {
  const now = Date.now();
  db.transaction(() => {
    db.prepare('DELETE FROM contact_requests WHERE id = ?').run(request.id);
    db.prepare(
      'DELETE FROM contact_requests WHERE from_user = ? AND to_user = ?'
    ).run(request.to_user, request.from_user);
    const ins = db.prepare('INSERT OR IGNORE INTO contacts (user_id, contact_id, created_at) VALUES (?, ?, ?)');
    ins.run(request.from_user, request.to_user, now);
    ins.run(request.to_user, request.from_user, now);
  })();
  const accepter = model.getUser(request.to_user);
  model.notify(
    request.from_user,
    'contact_accepted',
    `${accepter.display_name} aceitou seu convite`,
    'Agora vocês podem conversar.',
    { userId: accepter.id }
  );
  pushContacts(request.from_user, request.to_user);
}

router.post('/contacts/requests', (req, res) => {
  let target = null;
  if (req.body.userId) target = model.getUser(toId(req.body.userId));
  else if (req.body.username) {
    target = db.prepare('SELECT * FROM users WHERE username = ?').get(cleanText(req.body.username, 40).toLowerCase());
  }
  if (!target) fail(404, 'Usuário não encontrado.');
  if (target.id === req.user.id) fail(400, 'Você não pode adicionar a si mesmo.');
  if (model.areContacts(req.user.id, target.id)) fail(409, 'Vocês já são contatos.');

  const reverse = db
    .prepare('SELECT * FROM contact_requests WHERE from_user = ? AND to_user = ?')
    .get(target.id, req.user.id);
  if (reverse) {
    // A outra pessoa já tinha convidado: vira amizade na hora.
    acceptRequest(reverse);
    return res.json({ status: 'accepted' });
  }

  const info = db
    .prepare('INSERT OR IGNORE INTO contact_requests (from_user, to_user, created_at) VALUES (?, ?, ?)')
    .run(req.user.id, target.id, Date.now());
  if (info.changes) {
    model.notify(
      target.id,
      'contact_request',
      `${req.user.display_name} quer ser seu contato`,
      `@${req.user.username} enviou um convite de amizade.`,
      { requestId: info.lastInsertRowid, userId: req.user.id }
    );
  }
  pushContacts(req.user.id, target.id);
  res.status(201).json({ status: 'pending' });
});

router.post('/contacts/requests/:id/accept', (req, res) => {
  const request = db.prepare('SELECT * FROM contact_requests WHERE id = ? AND to_user = ?').get(toId(req.params.id), req.user.id);
  if (!request) fail(404, 'Convite não encontrado.');
  acceptRequest(request);
  res.json({ ok: true });
});

// Recusar (quem recebeu) ou cancelar (quem enviou).
router.delete('/contacts/requests/:id', (req, res) => {
  const request = db
    .prepare('SELECT * FROM contact_requests WHERE id = ? AND (to_user = ? OR from_user = ?)')
    .get(toId(req.params.id), req.user.id, req.user.id);
  if (!request) fail(404, 'Convite não encontrado.');
  db.prepare('DELETE FROM contact_requests WHERE id = ?').run(request.id);
  pushContacts(request.from_user, request.to_user);
  res.json({ ok: true });
});

router.delete('/contacts/:userId', (req, res) => {
  const other = toId(req.params.userId);
  db.prepare('DELETE FROM contacts WHERE (user_id = ? AND contact_id = ?) OR (user_id = ? AND contact_id = ?)').run(
    req.user.id,
    other,
    other,
    req.user.id
  );
  pushContacts(req.user.id, other);
  res.json({ ok: true });
});

// ---------- Conversas ----------

router.get('/conversations', (req, res) => {
  const ids = db.prepare('SELECT conversation_id FROM conversation_members WHERE user_id = ?').all(req.user.id);
  const conversations = ids
    .map((r) => model.serializeConversation(r.conversation_id, req.user.id))
    .filter(Boolean)
    .sort((a, b) => b.updatedAt - a.updatedAt);
  res.json({ conversations });
});

router.post('/conversations/direct', (req, res) => {
  const other = model.getUser(toId(req.body.userId));
  if (!other) fail(404, 'Usuário não encontrado.');
  if (!model.areContacts(req.user.id, other.id)) fail(403, 'Adicione essa pessoa aos contatos para conversar.');
  const key = [req.user.id, other.id].sort((a, b) => a - b).join(':');
  let conv = db.prepare('SELECT * FROM conversations WHERE direct_key = ?').get(key);
  if (!conv) {
    const now = Date.now();
    db.transaction(() => {
      const info = db
        .prepare('INSERT INTO conversations (type, direct_key, created_by, created_at) VALUES (?, ?, ?, ?)')
        .run('direct', key, req.user.id, now);
      const ins = db.prepare('INSERT INTO conversation_members (conversation_id, user_id, joined_at) VALUES (?, ?, ?)');
      ins.run(info.lastInsertRowid, req.user.id, now);
      ins.run(info.lastInsertRowid, other.id, now);
      conv = { id: info.lastInsertRowid };
    })();
    model.broadcastConversation(conv.id);
  }
  res.json({ conversation: model.serializeConversation(conv.id, req.user.id) });
});

router.post('/conversations/group', (req, res) => {
  const name = cleanText(req.body.name, 50);
  if (!name) fail(400, 'Dê um nome ao grupo.');
  const contactSet = new Set(model.contactIds(req.user.id));
  const members = [...new Set((req.body.memberIds || []).map(toId))].filter((id) => id && contactSet.has(id));
  if (members.length === 0) fail(400, 'Escolha pelo menos um contato para o grupo.');
  const now = Date.now();
  let convId;
  db.transaction(() => {
    const info = db
      .prepare('INSERT INTO conversations (type, name, created_by, created_at) VALUES (?, ?, ?, ?)')
      .run('group', name, req.user.id, now);
    convId = info.lastInsertRowid;
    const ins = db.prepare('INSERT INTO conversation_members (conversation_id, user_id, joined_at) VALUES (?, ?, ?)');
    ins.run(convId, req.user.id, now);
    for (const id of members) ins.run(convId, id, now);
  })();
  model.systemMessage(convId, `${req.user.display_name} criou o grupo “${name}”`);
  model.broadcastConversation(convId);
  for (const id of members) {
    model.notify(id, 'group_added', `Você entrou em “${name}”`, `${req.user.display_name} adicionou você ao grupo.`, {
      conversationId: convId,
    });
  }
  res.status(201).json({ conversation: model.serializeConversation(convId, req.user.id) });
});

router.patch('/conversations/:id', loadConversation, (req, res) => {
  const conv = req.conversation;
  const me = req.user;

  if (req.body.muted !== undefined) {
    db.prepare('UPDATE conversation_members SET muted = ? WHERE conversation_id = ? AND user_id = ?').run(
      req.body.muted ? 1 : 0,
      conv.id,
      me.id
    );
    realtime.emitToUser(me.id, 'conversation:update', model.serializeConversation(conv.id, me.id));
  }

  if (req.body.name !== undefined && conv.type === 'group') {
    const name = cleanText(req.body.name, 50);
    if (!name) fail(400, 'O nome do grupo não pode ficar vazio.');
    if (name !== conv.name) {
      db.prepare('UPDATE conversations SET name = ? WHERE id = ?').run(name, conv.id);
      model.systemMessage(conv.id, `${me.display_name} renomeou o grupo para “${name}”`);
      model.broadcastConversation(conv.id);
    }
  }

  if (req.body.disappearingSeconds !== undefined) {
    const seconds = Number(req.body.disappearingSeconds);
    if (!config.disappearingOptions.includes(seconds)) fail(400, 'Tempo inválido para mensagens temporárias.');
    if (seconds !== conv.disappearing_seconds) {
      db.prepare('UPDATE conversations SET disappearing_seconds = ? WHERE id = ?').run(seconds, conv.id);
      model.systemMessage(
        conv.id,
        seconds
          ? `${me.display_name} ativou mensagens temporárias: novas mensagens somem após ${model.formatDuration(seconds)}`
          : `${me.display_name} desativou as mensagens temporárias`
      );
      model.broadcastConversation(conv.id);
    }
  }

  res.json({ conversation: model.serializeConversation(conv.id, me.id) });
});

router.post('/conversations/:id/members', loadConversation, (req, res) => {
  const conv = req.conversation;
  if (conv.type !== 'group') fail(400, 'Só é possível adicionar pessoas em grupos.');
  const contactSet = new Set(model.contactIds(req.user.id));
  const current = new Set(model.memberIds(conv.id));
  const toAdd = [...new Set((req.body.userIds || []).map(toId))].filter(
    (id) => id && contactSet.has(id) && !current.has(id)
  );
  if (toAdd.length === 0) fail(400, 'Escolha contatos que ainda não estão no grupo.');
  const now = Date.now();
  // Quem entra agora não vê o histórico anterior como não lido.
  const lastId = db.prepare('SELECT COALESCE(MAX(id), 0) AS id FROM messages WHERE conversation_id = ?').get(conv.id).id;
  const ins = db.prepare(
    'INSERT INTO conversation_members (conversation_id, user_id, joined_at, last_read_message_id) VALUES (?, ?, ?, ?)'
  );
  db.transaction(() => toAdd.forEach((id) => ins.run(conv.id, id, now, lastId)))();
  const names = toAdd.map((id) => model.getUser(id).display_name).join(', ');
  model.systemMessage(conv.id, `${req.user.display_name} adicionou ${names}`);
  model.broadcastConversation(conv.id);
  for (const id of toAdd) {
    model.notify(id, 'group_added', `Você entrou em “${conv.name}”`, `${req.user.display_name} adicionou você ao grupo.`, {
      conversationId: conv.id,
    });
  }
  res.json({ conversation: model.serializeConversation(conv.id, req.user.id) });
});

router.delete('/conversations/:id/members/me', loadConversation, (req, res) => {
  const conv = req.conversation;
  if (conv.type !== 'group') fail(400, 'Conversas individuais não podem ser abandonadas.');
  db.prepare('DELETE FROM conversation_members WHERE conversation_id = ? AND user_id = ?').run(conv.id, req.user.id);
  realtime.emitToUser(req.user.id, 'conversation:removed', { id: conv.id });
  if (model.memberIds(conv.id).length === 0) {
    const files = db.prepare('SELECT file_name FROM media WHERE conversation_id = ?').all(conv.id);
    db.prepare('DELETE FROM conversations WHERE id = ?').run(conv.id);
    for (const f of files) fs.rm(path.join(config.uploadsDir, f.file_name), { force: true }, () => {});
  } else {
    model.systemMessage(conv.id, `${req.user.display_name} saiu do grupo`);
    model.broadcastConversation(conv.id);
  }
  res.json({ ok: true });
});

router.get('/conversations/:id/messages', loadConversation, (req, res) => {
  const limit = Math.min(Number(req.query.limit) || 50, 100);
  const before = toId(req.query.before) || Number.MAX_SAFE_INTEGER;
  const rows = db
    .prepare(
      `SELECT m.*, md.mime, md.size, md.original_name FROM messages m
       LEFT JOIN media md ON md.id = m.media_id
       WHERE m.conversation_id = ? AND m.id < ? AND (m.expires_at IS NULL OR m.expires_at > ?)
       ORDER BY m.id DESC LIMIT ?`
    )
    .all(req.conversation.id, before, Date.now(), limit + 1);
  const hasMore = rows.length > limit;
  res.json({ messages: rows.slice(0, limit).reverse().map(model.serializeMessage), hasMore });
});

router.post('/conversations/:id/messages', loadConversation, (req, res) => {
  ensureCanSend(req);
  const body = cleanText(req.body.body, 4000);
  if (!body) fail(400, 'A mensagem está vazia.');
  const message = model.createMessage({ conversationId: req.conversation.id, senderId: req.user.id, type: 'text', body });
  res.status(201).json({ message });
});

router.post(
  '/conversations/:id/media',
  loadConversation,
  (req, res, next) => {
    try {
      ensureCanSend(req);
      next();
    } catch (err) {
      next(err);
    }
  },
  mediaUpload.single('file'),
  (req, res) => {
    if (!req.file) fail(400, 'Nenhum arquivo enviado.');
    const type = IMAGE_TYPES[req.file.mimetype] ? 'image' : 'video';
    const mediaId = crypto.randomUUID();
    db.prepare(
      `INSERT INTO media (id, owner_id, conversation_id, file_name, original_name, mime, size, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      mediaId,
      req.user.id,
      req.conversation.id,
      req.file.filename,
      cleanText(req.file.originalname, 200),
      req.file.mimetype,
      req.file.size,
      Date.now()
    );
    const message = model.createMessage({
      conversationId: req.conversation.id,
      senderId: req.user.id,
      type,
      body: cleanText(req.body.caption, 1000),
      mediaId,
    });
    res.status(201).json({ message });
  }
);

router.post('/conversations/:id/read', loadConversation, (req, res) => {
  const messageId = toId(req.body.messageId);
  if (messageId && messageId > req.membership.last_read_message_id) {
    db.prepare('UPDATE conversation_members SET last_read_message_id = ? WHERE conversation_id = ? AND user_id = ?').run(
      messageId,
      req.conversation.id,
      req.user.id
    );
    realtime.emitToUsers(model.memberIds(req.conversation.id), 'conversation:read', {
      conversationId: req.conversation.id,
      userId: req.user.id,
      messageId,
    });
  }
  res.json({ ok: true });
});

router.delete('/messages/:id', (req, res) => {
  const row = db.prepare('SELECT * FROM messages WHERE id = ?').get(toId(req.params.id));
  if (!row || !model.getMembership(row.conversation_id, req.user.id)) fail(404, 'Mensagem não encontrada.');
  if (row.sender_id !== req.user.id) fail(403, 'Você só pode apagar suas próprias mensagens.');
  model.destroyMessage(row, 'deleted');
  res.json({ ok: true });
});

// ---------- Notificações ----------

router.get('/notifications', (req, res) => {
  const rows = db
    .prepare('SELECT * FROM notifications WHERE user_id = ? ORDER BY id DESC LIMIT 50')
    .all(req.user.id);
  const unread = db.prepare('SELECT COUNT(*) AS n FROM notifications WHERE user_id = ? AND read = 0').get(req.user.id).n;
  res.json({ notifications: rows.map(model.serializeNotification), unread });
});

router.post('/notifications/read-all', (req, res) => {
  db.prepare('UPDATE notifications SET read = 1 WHERE user_id = ?').run(req.user.id);
  res.json({ ok: true });
});

router.post('/notifications/:id/read', (req, res) => {
  db.prepare('UPDATE notifications SET read = 1 WHERE id = ? AND user_id = ?').run(toId(req.params.id), req.user.id);
  res.json({ ok: true });
});

router.delete('/notifications', (req, res) => {
  db.prepare('DELETE FROM notifications WHERE user_id = ?').run(req.user.id);
  res.json({ ok: true });
});

// ---------- Erros ----------

router.use((err, req, res, next) => {
  // Se o upload passou mas a requisição falhou depois, remove o arquivo órfão.
  if (req.file && !res.headersSent) fs.rm(req.file.path, { force: true }, () => {});
  if (err instanceof multer.MulterError) {
    const message =
      err.code === 'LIMIT_FILE_SIZE'
        ? `Arquivo grande demais (máximo ${req.path.includes('avatar') ? config.maxAvatarMb : config.maxUploadMb} MB).`
        : 'Não foi possível processar o upload.';
    return res.status(413).json({ error: message });
  }
  if (err instanceof HttpError) return res.status(err.status).json({ error: err.message });
  if (err.type === 'entity.parse.failed') return res.status(400).json({ error: 'JSON inválido.' });
  console.error(err);
  res.status(500).json({ error: 'Erro interno no servidor.' });
});

module.exports = router;
