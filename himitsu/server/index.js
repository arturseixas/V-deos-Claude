'use strict';

const http = require('http');
const path = require('path');
const express = require('express');
const { Server } = require('socket.io');

const config = require('./config');
const db = require('./db');
const auth = require('./auth');
const model = require('./model');
const realtime = require('./realtime');
const api = require('./api');
const { startSweeper } = require('./expiry');

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 'loopback');

app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'same-origin');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'self'; img-src 'self' blob: data:; media-src 'self' blob:; " +
      "style-src 'self'; font-src 'self'; connect-src 'self' ws: wss:; " +
      "object-src 'none'; base-uri 'none'; frame-ancestors 'none'"
  );
  next();
});

app.use(express.json({ limit: '64kb' }));
app.use('/api', api);

// Mídia das conversas: só membros da conversa conseguem abrir.
app.get('/media/:id', auth.requireAuth, (req, res) => {
  const media = db.prepare('SELECT * FROM media WHERE id = ?').get(req.params.id);
  if (!media || !model.getMembership(media.conversation_id, req.user.id)) {
    return res.status(404).json({ error: 'Arquivo não encontrado.' });
  }
  res.setHeader('Content-Type', media.mime);
  res.setHeader('Cache-Control', 'private, max-age=3600');
  res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
  res.sendFile(path.join(config.uploadsDir, media.file_name), { headers: { 'Content-Type': media.mime } });
});

// Fotos de perfil: nomes aleatórios, visíveis para quem está logado.
app.use(
  '/avatars',
  auth.requireAuth,
  express.static(config.avatarsDir, { maxAge: '30d', immutable: true, fallthrough: false })
);

app.use('/vendor/font', express.static(path.join(__dirname, '..', 'node_modules', '@fontsource-variable', 'plus-jakarta-sans'), { maxAge: '30d' }));
app.use(express.static(path.join(__dirname, '..', 'public'), { maxAge: 0 }));

const server = http.createServer(app);
const io = new Server(server, { maxHttpBufferSize: 1e5 });
realtime.setIo(io);

io.use((socket, next) => {
  const user = auth.userFromCookieHeader(socket.handshake.headers.cookie);
  if (!user) return next(new Error('unauthorized'));
  socket.data.userId = user.id;
  next();
});

const touchLastSeen = db.prepare('UPDATE users SET last_seen_at = ? WHERE id = ?');

function broadcastPresence(userId) {
  const user = model.getUser(userId);
  if (!user) return;
  const payload = { userId, online: realtime.isOnline(userId), lastSeenAt: user.last_seen_at };
  realtime.emitToUsers(model.contactIds(userId), 'presence', payload);
}

io.on('connection', (socket) => {
  const userId = socket.data.userId;
  socket.join(realtime.room(userId));
  if (realtime.addConnection(userId)) broadcastPresence(userId);

  // Indicador de "digitando…", repassado só para os outros membros.
  socket.on('typing', (payload) => {
    const conversationId = Number(payload && payload.conversationId);
    if (!conversationId || !model.getMembership(conversationId, userId)) return;
    const others = model.memberIds(conversationId).filter((id) => id !== userId);
    realtime.emitToUsers(others, 'typing', { conversationId, userId, typing: !!payload.typing });
  });

  socket.on('disconnect', () => {
    if (realtime.removeConnection(userId)) {
      touchLastSeen.run(Date.now(), userId);
      broadcastPresence(userId);
    }
  });
});

startSweeper();

server.listen(config.port, config.host, () => {
  console.log(`Himitsu rodando em http://localhost:${config.port}`);
});
