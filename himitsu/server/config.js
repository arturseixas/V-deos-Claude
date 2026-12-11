'use strict';

const path = require('path');

const dataDir = path.resolve(process.env.DATA_DIR || path.join(__dirname, '..', 'data'));

module.exports = {
  port: Number(process.env.PORT) || 3000,
  host: process.env.HOST || '0.0.0.0',
  dataDir,
  uploadsDir: path.join(dataDir, 'uploads'),
  avatarsDir: path.join(dataDir, 'avatars'),
  // Defina COOKIE_SECURE=1 quando o app estiver atrás de HTTPS.
  cookieSecure: process.env.COOKIE_SECURE === '1',
  sessionDays: 30,
  maxUploadMb: Number(process.env.MAX_UPLOAD_MB) || 100,
  maxAvatarMb: 5,
  // Opções de mensagens temporárias, em segundos (0 = desativado).
  disappearingOptions: [0, 30, 300, 3600, 86400, 604800],
};
