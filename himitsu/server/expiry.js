'use strict';

const db = require('./db');
const model = require('./model');

// Varre mensagens temporárias vencidas e as apaga de vez,
// junto com fotos e vídeos anexados.
const selectExpired = db.prepare(
  'SELECT * FROM messages WHERE expires_at IS NOT NULL AND expires_at <= ? ORDER BY expires_at LIMIT 200'
);

function sweep() {
  const expired = selectExpired.all(Date.now());
  for (const row of expired) model.destroyMessage(row, 'expired');
  return expired.length;
}

function startSweeper(intervalMs = 1000) {
  sweep();
  setInterval(sweep, intervalMs).unref();
}

module.exports = { startSweeper, sweep };
