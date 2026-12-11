// Camada de dados do Himitsu sobre o Firebase (Auth, Firestore e Storage).
// Toda leitura e escrita passa pelas regras de segurança em himitsu-firebase/.
import * as fb from '../vendor/firebase.js';

let app, auth, db, storage;
let me = null; // uid
const unsubscribers = [];
const userWatchers = new Map(); // uid -> unsubscribe
const users = new Map(); // uid -> dados crus
let handlers = {};

export const DURATIONS = [0, 30, 300, 3600, 86400, 604800];
const ONLINE_WINDOW = 100 * 1000;
const EMAIL_DOMAIN = 'users.himitsu.app';
const IMAGE_TYPES = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/gif': 'gif', 'image/webp': 'webp', 'image/avif': 'avif' };
const VIDEO_TYPES = { 'video/mp4': 'mp4', 'video/webm': 'webm', 'video/quicktime': 'mov', 'video/ogg': 'ogv' };

export class BackendError extends Error {}

// ---------- Inicialização ----------

export function init(config, eventHandlers) {
  handlers = eventHandlers;
  app = fb.initializeApp(config);
  auth = fb.getAuth(app);
  let cache;
  try {
    cache = fb.persistentLocalCache({ tabManager: fb.persistentMultipleTabManager() });
  } catch {
    cache = undefined;
  }
  db = fb.initializeFirestore(app, cache && !config.emulator ? { localCache: cache } : {});
  storage = fb.getStorage(app);
  if (config.emulator) {
    const host = config.emulatorHost || '127.0.0.1';
    fb.connectAuthEmulator(auth, `http://${host}:9099`, { disableWarnings: true });
    fb.connectFirestoreEmulator(db, host, 8080);
    fb.connectStorageEmulator(storage, host, 9199);
  }
  fb.onAuthStateChanged(auth, (user) => handlers.onAuth(user ? user.uid : null));
}

const ms = (ts) => (ts && typeof ts.toMillis === 'function' ? ts.toMillis() : typeof ts === 'number' ? ts : null);
const snapOpts = { serverTimestamps: 'estimate' };

function friendlyError(err) {
  const code = err && err.code ? String(err.code) : '';
  const map = {
    'auth/invalid-credential': 'Usuário ou senha incorretos.',
    'auth/wrong-password': 'Usuário ou senha incorretos.',
    'auth/user-not-found': 'Usuário ou senha incorretos.',
    'auth/invalid-email': 'Usuário ou senha incorretos.',
    'auth/email-already-in-use': 'Esse nome de usuário já está em uso.',
    'auth/weak-password': 'A senha precisa ter pelo menos 6 caracteres.',
    'auth/too-many-requests': 'Muitas tentativas. Espere um pouco e tente de novo.',
    'auth/network-request-failed': 'Sem conexão. Verifique sua internet.',
    'auth/operation-not-allowed': 'O login por e-mail/senha não está ativado no Firebase.',
    'auth/unauthorized-domain': 'Este domínio não está autorizado no Firebase (Authentication → Configurações → Domínios autorizados).',
    'permission-denied': 'Você não tem permissão para isso.',
    'storage/unauthorized': 'Envio de arquivo não autorizado.',
    'storage/unknown': 'O Storage do Firebase não está disponível. Ative-o no console (requer o plano Blaze).',
    'storage/no-default-bucket': 'O Storage do Firebase não está configurado (falta o storageBucket em js/config.js).',
    'storage/bucket-not-found': 'O Storage do Firebase não está ativado neste projeto.',
    'storage/project-not-found': 'O Storage do Firebase não está ativado neste projeto.',
    'storage/quota-exceeded': 'A cota de armazenamento do Firebase acabou.',
    unavailable: 'Sem conexão com o servidor. Tentando de novo…',
  };
  return new BackendError(map[code] || err.message || 'Algo deu errado. Tente de novo.');
}

async function wrap(promise) {
  try {
    return await promise;
  } catch (err) {
    if (err instanceof BackendError) throw err;
    console.warn(err);
    throw friendlyError(err);
  }
}

// ---------- Contas ----------

const emailFor = (username) => `${username}@${EMAIL_DOMAIN}`;

export async function register(rawUsername, rawDisplayName, password) {
  const username = String(rawUsername || '').trim().toLowerCase().replace(/^@/, '');
  const displayName = String(rawDisplayName || '').trim().slice(0, 40) || username;
  if (!/^[a-z0-9_.]{3,20}$/.test(username)) {
    throw new BackendError('O usuário deve ter de 3 a 20 caracteres: letras minúsculas, números, ponto ou _.');
  }
  if (String(password).length < 6) throw new BackendError('A senha precisa ter pelo menos 6 caracteres.');
  const taken = await wrap(fb.getDoc(fb.doc(db, 'usernames', username)));
  if (taken.exists()) throw new BackendError('Esse nome de usuário já está em uso.');

  handlers.onRegistering?.(true);
  try {
    const cred = await wrap(fb.createUserWithEmailAndPassword(auth, emailFor(username), password));
    const uid = cred.user.uid;
    try {
      const batch = fb.writeBatch(db);
      batch.set(fb.doc(db, 'users', uid), {
        username,
        displayName,
        avatarUrl: null,
        statusText: '',
        lastActive: fb.serverTimestamp(),
        createdAt: fb.serverTimestamp(),
      });
      batch.set(fb.doc(db, 'usernames', username), { uid });
      batch.set(fb.doc(fb.collection(db, 'users', uid, 'notifications')), {
        type: 'welcome',
        title: 'Bem-vindo ao Himitsu!',
        body: 'Adicione amigos pela aba Contatos usando o nome de usuário deles.',
        data: {},
        read: false,
        from: uid,
        createdAt: fb.serverTimestamp(),
      });
      await batch.commit();
    } catch (err) {
      // Nome tomado no meio do caminho: desfaz a conta criada.
      await fb.deleteUser(cred.user).catch(() => {});
      throw err.code === 'permission-denied' ? new BackendError('Esse nome de usuário já está em uso.') : friendlyError(err);
    }
  } finally {
    handlers.onRegistering?.(false);
  }
}

export async function login(rawUsername, password) {
  const username = String(rawUsername || '').trim().toLowerCase().replace(/^@/, '');
  if (!username || !password) throw new BackendError('Preencha usuário e senha.');
  await wrap(fb.signInWithEmailAndPassword(auth, emailFor(username), password));
}

export async function logout() {
  stopAll();
  await fb.signOut(auth);
}

// Espera o documento de perfil existir (logo após o cadastro ele ainda pode estar a caminho).
export function waitForProfile(uid, timeoutMs = 15000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      unsub();
      reject(new BackendError('Não foi possível carregar seu perfil.'));
    }, timeoutMs);
    const unsub = fb.onSnapshot(
      fb.doc(db, 'users', uid),
      (snap) => {
        if (!snap.exists()) return;
        clearTimeout(timer);
        unsub();
        users.set(uid, snap.data({ serverTimestamps: 'estimate' }));
        resolve(publicUser(uid));
      },
      (err) => {
        clearTimeout(timer);
        reject(friendlyError(err));
      }
    );
  });
}

// ---------- Usuários e presença ----------

export function publicUser(uid) {
  const d = users.get(uid);
  if (!d) return { id: uid, username: '…', displayName: 'Carregando…', avatar: null, statusText: '', online: false, lastSeenAt: null };
  const lastSeenAt = ms(d.lastActive);
  return {
    id: uid,
    username: d.username,
    displayName: d.displayName,
    avatar: d.avatarUrl || null,
    statusText: d.statusText || '',
    lastSeenAt,
    online: uid === me ? true : !!lastSeenAt && Date.now() - lastSeenAt < ONLINE_WINDOW,
  };
}

function watchUser(uid) {
  if (userWatchers.has(uid)) return;
  const unsub = fb.onSnapshot(
    fb.doc(db, 'users', uid),
    (snap) => {
      if (!snap.exists()) return;
      users.set(uid, snap.data(snapOpts));
      handlers.onUser(publicUser(uid));
    },
    () => {}
  );
  userWatchers.set(uid, unsub);
}

function watchUsers(uids) {
  uids.forEach(watchUser);
}

let heartbeatTimer = null;
function heartbeat() {
  if (!me || document.visibilityState !== 'visible') return;
  fb.updateDoc(fb.doc(db, 'users', me), { lastActive: fb.serverTimestamp() }).catch(() => {});
}

// Reavalia quem está online (a janela de tempo passa mesmo sem novos eventos).
let presenceTimer = null;
function recheckPresence() {
  for (const uid of users.keys()) {
    if (uid === me) continue;
    handlers.onUser(publicUser(uid));
  }
}

// ---------- Início da sessão ----------

let conversationsInitialized = false;
let pushContactsFn = () => {};

// Reenvia contatos e convites (ex.: quando chega o perfil de alguém).
export function refreshContacts() {
  pushContactsFn();
}

const conversationRaw = new Map();

export function start(uid) {
  stopAll();
  me = uid;
  watchUser(uid);

  heartbeat();
  heartbeatTimer = setInterval(heartbeat, 45000);
  document.addEventListener('visibilitychange', heartbeat);
  presenceTimer = setInterval(recheckPresence, 30000);

  // Contatos e convites
  let contacts = [];
  let incoming = [];
  let outgoing = [];
  const pushContacts = () =>
    handlers.onContacts({
      contacts: contacts.map(publicUser),
      incoming: incoming.map((r) => ({ id: r.id, createdAt: r.createdAt, user: publicUser(r.from) })),
      outgoing: outgoing.map((r) => ({ id: r.id, createdAt: r.createdAt, user: publicUser(r.to) })),
    });
  pushContactsFn = pushContacts;

  unsubscribers.push(
    fb.onSnapshot(fb.collection(db, 'users', uid, 'contacts'), (snap) => {
      contacts = snap.docs.map((d) => d.id);
      watchUsers(contacts);
      pushContacts();
    }, (err) => handlers.onError?.(friendlyError(err)))
  );
  const reqMap = (snap) => snap.docs.map((d) => ({ id: d.id, ...d.data(), createdAt: ms(d.data(snapOpts).createdAt) || Date.now() }));
  unsubscribers.push(
    fb.onSnapshot(fb.query(fb.collection(db, 'contactRequests'), fb.where('to', '==', uid)), (snap) => {
      incoming = reqMap(snap);
      watchUsers(incoming.map((r) => r.from));
      pushContacts();
    }, (err) => handlers.onError?.(friendlyError(err)))
  );
  unsubscribers.push(
    fb.onSnapshot(fb.query(fb.collection(db, 'contactRequests'), fb.where('from', '==', uid)), (snap) => {
      outgoing = reqMap(snap);
      watchUsers(outgoing.map((r) => r.to));
      pushContacts();
    }, (err) => handlers.onError?.(friendlyError(err)))
  );

  // Conversas
  conversationsInitialized = false;
  conversationRaw.clear();
  unsubscribers.push(
    fb.onSnapshot(
      fb.query(fb.collection(db, 'conversations'), fb.where('members', 'array-contains', uid)),
      (snap) => {
        const changes = [];
        for (const change of snap.docChanges()) {
          const id = change.doc.id;
          if (change.type === 'removed') {
            conversationRaw.delete(id);
            changes.push({ type: 'removed', id });
            continue;
          }
          const prev = conversationRaw.get(id);
          const data = change.doc.data(snapOpts);
          conversationRaw.set(id, data);
          watchUsers(data.members || []);
          changes.push({ type: change.type, id, prev: prev ? normalizeConversation(id, prev) : null, conversation: normalizeConversation(id, data) });
        }
        handlers.onConversations(changes, !conversationsInitialized);
        if (!conversationsInitialized) {
          conversationsInitialized = true;
          sweepExpiredEverywhere();
        }
      },
      (err) => handlers.onError?.(friendlyError(err))
    )
  );

  // Notificações persistentes
  let notificationsInitialized = false;
  unsubscribers.push(
    fb.onSnapshot(
      fb.query(fb.collection(db, 'users', uid, 'notifications'), fb.orderBy('createdAt', 'desc'), fb.limit(50)),
      (snap) => {
        const list = snap.docs.map((d) => {
          const data = d.data(snapOpts);
          return { id: d.id, type: data.type, title: data.title, body: data.body, data: data.data || {}, read: !!data.read, createdAt: ms(data.createdAt) || Date.now() };
        });
        const fresh = notificationsInitialized
          ? snap.docChanges().filter((c) => c.type === 'added' && !c.doc.metadata.hasPendingWrites).map((c) => list.find((n) => n.id === c.doc.id)).filter(Boolean)
          : [];
        notificationsInitialized = true;
        handlers.onNotifications(list, fresh);
      },
      (err) => handlers.onError?.(friendlyError(err))
    )
  );
}

function stopAll() {
  while (unsubscribers.length) unsubscribers.pop()();
  for (const unsub of userWatchers.values()) unsub();
  userWatchers.clear();
  users.clear();
  stopMessages();
  clearInterval(heartbeatTimer);
  clearInterval(presenceTimer);
  document.removeEventListener('visibilitychange', heartbeat);
  me = null;
}

export function getUser(uid) {
  watchUser(uid);
  return publicUser(uid);
}

export function myId() {
  return me;
}

// ---------- Perfil ----------

export async function updateProfile({ displayName, statusText }) {
  const name = String(displayName || '').trim().slice(0, 40);
  if (!name) throw new BackendError('O nome de exibição não pode ficar vazio.');
  await wrap(fb.updateDoc(fb.doc(db, 'users', me), { displayName: name, statusText: String(statusText || '').trim().slice(0, 120) }));
}

export async function uploadAvatar(file) {
  if (!['image/jpeg', 'image/png', 'image/gif', 'image/webp'].includes(file.type)) {
    throw new BackendError('A foto de perfil precisa ser JPG, PNG, GIF ou WebP.');
  }
  if (file.size > 5 * 1024 * 1024) throw new BackendError('Foto de perfil grande demais (máximo 5 MB).');
  const path = `avatars/${me}/${crypto.randomUUID()}.${IMAGE_TYPES[file.type]}`;
  const objectRef = fb.ref(storage, path);
  await wrap(uploadTask(objectRef, file));
  const url = await wrap(fb.getDownloadURL(objectRef));
  const old = users.get(me)?.avatarUrl;
  await wrap(fb.updateDoc(fb.doc(db, 'users', me), { avatarUrl: url }));
  if (old) fb.deleteObject(fb.ref(storage, old)).catch(() => {});
}

function uploadTask(objectRef, file, onProgress) {
  return new Promise((resolve, reject) => {
    const task = fb.uploadBytesResumable(objectRef, file, { contentType: file.type });
    task.on(
      'state_changed',
      (s) => onProgress && s.totalBytes && onProgress(s.bytesTransferred / s.totalBytes),
      reject,
      () => resolve(task.snapshot)
    );
  });
}

// ---------- Contatos ----------

export async function searchUsers(rawQuery) {
  const q = String(rawQuery || '').trim().toLowerCase().replace(/^@/, '');
  if (q.length < 2) return [];
  const snap = await wrap(
    fb.getDocs(fb.query(fb.collection(db, 'users'), fb.where('username', '>=', q), fb.where('username', '<=', `${q}`), fb.limit(15)))
  );
  const out = [];
  for (const d of snap.docs) {
    if (d.id === me) continue;
    users.set(d.id, d.data(snapOpts));
    out.push(publicUser(d.id));
  }
  return out;
}

export async function sendContactRequest(uid, incomingRequests = []) {
  const reverse = incomingRequests.find((r) => r.user.id === uid);
  if (reverse) {
    await acceptContactRequest(reverse.id);
    return 'accepted';
  }
  const mine = users.get(me);
  const batch = fb.writeBatch(db);
  batch.set(fb.doc(db, 'contactRequests', `${me}_${uid}`), { from: me, to: uid, createdAt: fb.serverTimestamp() });
  batch.set(fb.doc(fb.collection(db, 'users', uid, 'notifications')), {
    type: 'contact_request',
    title: `${mine.displayName} quer ser seu contato`,
    body: `@${mine.username} enviou um convite de amizade.`,
    data: { userId: me },
    read: false,
    from: me,
    createdAt: fb.serverTimestamp(),
  });
  await wrap(batch.commit());
  return 'pending';
}

export async function acceptContactRequest(requestId) {
  const [from, to] = requestId.split('_');
  if (to !== me) throw new BackendError('Convite inválido.');
  const mine = users.get(me);
  const batch = fb.writeBatch(db);
  batch.set(fb.doc(db, 'users', me, 'contacts', from), { since: fb.serverTimestamp() });
  batch.set(fb.doc(db, 'users', from, 'contacts', me), { since: fb.serverTimestamp() });
  batch.delete(fb.doc(db, 'contactRequests', requestId));
  batch.set(fb.doc(fb.collection(db, 'users', from, 'notifications')), {
    type: 'contact_accepted',
    title: `${mine.displayName} aceitou seu convite`,
    body: 'Agora vocês podem conversar.',
    data: { userId: me },
    read: false,
    from: me,
    createdAt: fb.serverTimestamp(),
  });
  await wrap(batch.commit());
  // Se eu também tinha convidado a pessoa, apaga o convite repetido.
  fb.deleteDoc(fb.doc(db, 'contactRequests', `${me}_${from}`)).catch(() => {});
}

export async function deleteContactRequest(requestId) {
  await wrap(fb.deleteDoc(fb.doc(db, 'contactRequests', requestId)));
}

export async function removeContact(uid) {
  const batch = fb.writeBatch(db);
  batch.delete(fb.doc(db, 'users', me, 'contacts', uid));
  batch.delete(fb.doc(db, 'users', uid, 'contacts', me));
  await wrap(batch.commit());
}

// ---------- Conversas ----------

function normalizeConversation(id, d) {
  const reads = {};
  for (const [uid, ts] of Object.entries(d.reads || {})) reads[uid] = ms(ts) || 0;
  const lm = d.lastMessage;
  const lastMessage = lm
    ? {
        id: lm.id,
        conversationId: id,
        senderId: lm.senderId,
        type: lm.type,
        body: lm.text || '',
        media: null,
        createdAt: ms(lm.createdAt) || Date.now(),
        expiresAt: lm.ttl ? (ms(lm.createdAt) || Date.now()) + lm.ttl * 1000 : null,
      }
    : null;
  const typing = {};
  for (const [uid, ts] of Object.entries(d.typing || {})) if (uid !== me) typing[uid] = ms(ts) || Date.now();
  return {
    id,
    type: d.type,
    name: d.name || null,
    createdBy: d.createdBy,
    createdAt: ms(d.createdAt) || Date.now(),
    disappearingSeconds: d.disappearingSeconds || 0,
    members: (d.members || []).map(publicUser),
    memberIds: d.members || [],
    reads,
    muted: !!(d.muted && d.muted[me]),
    unread: (d.unread && d.unread[me]) || 0,
    lastMessage,
    typing,
    updatedAt: ms(d.updatedAt) || Date.now(),
  };
}

export function refreshConversation(id) {
  const raw = conversationRaw.get(id);
  return raw ? normalizeConversation(id, raw) : null;
}

const convRef = (id) => fb.doc(db, 'conversations', id);

export async function openDirect(uid) {
  const members = [me, uid].sort();
  const id = `dm_${members[0]}_${members[1]}`;
  const snap = await wrap(fb.getDoc(convRef(id)));
  if (!snap.exists()) {
    await wrap(
      fb.setDoc(convRef(id), {
        type: 'direct',
        name: null,
        members,
        createdBy: me,
        createdAt: fb.serverTimestamp(),
        updatedAt: fb.serverTimestamp(),
        disappearingSeconds: 0,
        lastMessage: null,
        reads: {},
        unread: {},
        muted: {},
        typing: {},
      })
    );
  }
  return id;
}

function systemMessageWrites(batch, id, text) {
  const msgRef = fb.doc(fb.collection(db, 'conversations', id, 'messages'));
  batch.set(msgRef, { senderId: me, type: 'system', text, media: null, createdAt: fb.serverTimestamp(), ttl: 0, deleteAt: null });
  return { msgRef, lastMessage: { id: msgRef.id, senderId: me, type: 'system', text, ttl: 0, createdAt: fb.serverTimestamp() } };
}

export async function createGroup(rawName, memberIds) {
  const name = String(rawName || '').trim().slice(0, 50);
  if (!name) throw new BackendError('Dê um nome ao grupo.');
  const others = [...new Set(memberIds)].filter((id) => id !== me);
  if (others.length === 0) throw new BackendError('Escolha pelo menos um contato para o grupo.');
  const mine = users.get(me);
  const ref = fb.doc(fb.collection(db, 'conversations'));
  const batch = fb.writeBatch(db);
  const { lastMessage } = systemMessageWrites(batch, ref.id, `${mine.displayName} criou o grupo “${name}”`);
  batch.set(ref, {
    type: 'group',
    name,
    members: [me, ...others],
    createdBy: me,
    createdAt: fb.serverTimestamp(),
    updatedAt: fb.serverTimestamp(),
    disappearingSeconds: 0,
    lastMessage,
    reads: {},
    unread: {},
    muted: {},
    typing: {},
  });
  for (const uid of others) batch.set(fb.doc(fb.collection(db, 'users', uid, 'notifications')), groupNotification(name, ref.id));
  await wrap(batch.commit());
  return ref.id;
}

function groupNotification(name, conversationId) {
  const mine = users.get(me);
  return {
    type: 'group_added',
    title: `Você entrou em “${name}”`,
    body: `${mine.displayName} adicionou você ao grupo.`,
    data: { conversationId },
    read: false,
    from: me,
    createdAt: fb.serverTimestamp(),
  };
}

export async function addMembers(conv, uids) {
  const current = conv.memberIds;
  const toAdd = [...new Set(uids)].filter((id) => !current.includes(id));
  if (toAdd.length === 0) throw new BackendError('Escolha contatos que ainda não estão no grupo.');
  const mine = users.get(me);
  const names = toAdd.map((id) => publicUser(id).displayName).join(', ');
  const batch = fb.writeBatch(db);
  const { lastMessage } = systemMessageWrites(batch, conv.id, `${mine.displayName} adicionou ${names}`);
  batch.update(convRef(conv.id), { members: [...current, ...toAdd], lastMessage, updatedAt: fb.serverTimestamp() });
  for (const uid of toAdd) batch.set(fb.doc(fb.collection(db, 'users', uid, 'notifications')), groupNotification(conv.name, conv.id));
  await wrap(batch.commit());
}

export async function leaveGroup(conv) {
  const mine = users.get(me);
  const batch = fb.writeBatch(db);
  const { lastMessage } = systemMessageWrites(batch, conv.id, `${mine.displayName} saiu do grupo`);
  batch.update(convRef(conv.id), { lastMessage, updatedAt: fb.serverTimestamp() });
  await wrap(batch.commit());
  await wrap(fb.updateDoc(convRef(conv.id), { members: conv.memberIds.filter((id) => id !== me) }));
}

export async function renameGroup(conv, rawName) {
  const name = String(rawName || '').trim().slice(0, 50);
  if (!name) throw new BackendError('O nome do grupo não pode ficar vazio.');
  if (name === conv.name) return;
  const mine = users.get(me);
  const batch = fb.writeBatch(db);
  const { lastMessage } = systemMessageWrites(batch, conv.id, `${mine.displayName} renomeou o grupo para “${name}”`);
  batch.update(convRef(conv.id), { name, lastMessage, updatedAt: fb.serverTimestamp() });
  await wrap(batch.commit());
}

function durationText(seconds) {
  return { 30: '30 segundos', 300: '5 minutos', 3600: '1 hora', 86400: '24 horas', 604800: '7 dias' }[seconds] || `${seconds} segundos`;
}

export async function setDisappearing(conv, seconds) {
  if (!DURATIONS.includes(seconds)) throw new BackendError('Tempo inválido.');
  if (seconds === conv.disappearingSeconds) return;
  const mine = users.get(me);
  const text = seconds
    ? `${mine.displayName} ativou mensagens temporárias: novas mensagens somem após ${durationText(seconds)}`
    : `${mine.displayName} desativou as mensagens temporárias`;
  const batch = fb.writeBatch(db);
  const { lastMessage } = systemMessageWrites(batch, conv.id, text);
  batch.update(convRef(conv.id), { disappearingSeconds: seconds, lastMessage, updatedAt: fb.serverTimestamp() });
  await wrap(batch.commit());
}

export async function setMuted(conv, muted) {
  await wrap(fb.updateDoc(convRef(conv.id), { [`muted.${me}`]: !!muted }));
}

export function markRead(conv) {
  return fb.updateDoc(convRef(conv.id), { [`reads.${me}`]: fb.serverTimestamp(), [`unread.${me}`]: 0 }).catch(() => {});
}

export function setTyping(conv, typing) {
  return fb.updateDoc(convRef(conv.id), { [`typing.${me}`]: typing ? fb.serverTimestamp() : fb.deleteField() }).catch(() => {});
}

// ---------- Mensagens ----------

function normalizeMessage(id, conversationId, d, pending) {
  const createdAt = ms(d.createdAt) || Date.now();
  return {
    id,
    conversationId,
    senderId: d.senderId,
    type: d.type,
    body: d.text || '',
    media: d.media ? { url: d.media.url, path: d.media.path, mime: d.media.mime, size: d.media.size, name: d.media.name } : null,
    createdAt,
    expiresAt: d.ttl ? createdAt + d.ttl * 1000 : null,
    ttl: d.ttl || 0,
    pending: !!pending,
  };
}

let messagesUnsub = null;

// Assina as últimas `count` mensagens de uma conversa.
export function watchMessages(conversationId, count, onChange) {
  stopMessages();
  let first = true;
  messagesUnsub = fb.onSnapshot(
    fb.query(fb.collection(db, 'conversations', conversationId, 'messages'), fb.orderBy('createdAt'), fb.limitToLast(count)),
    { includeMetadataChanges: false },
    (snap) => {
      const list = snap.docs.map((d) => normalizeMessage(d.id, conversationId, d.data(snapOpts), d.metadata.hasPendingWrites));
      const changes = first
        ? []
        : snap.docChanges().map((c) => ({
            type: c.type,
            message: normalizeMessage(c.doc.id, conversationId, c.doc.data(snapOpts), c.doc.metadata.hasPendingWrites),
          }));
      onChange({ list, hasMore: snap.size >= count, initial: first, changes });
      first = false;
    },
    (err) => handlers.onError?.(friendlyError(err))
  );
}

export function stopMessages() {
  if (messagesUnsub) messagesUnsub();
  messagesUnsub = null;
}

function messagePayload(conv, type, text, media) {
  const ttl = conv.disappearingSeconds || 0;
  return {
    senderId: me,
    type,
    text,
    media,
    createdAt: fb.serverTimestamp(),
    ttl,
    deleteAt: ttl ? fb.Timestamp.fromMillis(Date.now() + ttl * 1000) : null,
  };
}

async function commitMessage(conv, payload) {
  const msgRef = fb.doc(fb.collection(db, 'conversations', conv.id, 'messages'));
  const batch = fb.writeBatch(db);
  batch.set(msgRef, payload);
  const update = {
    lastMessage: { id: msgRef.id, senderId: me, type: payload.type, text: payload.text, ttl: payload.ttl, createdAt: fb.serverTimestamp() },
    updatedAt: fb.serverTimestamp(),
    [`reads.${me}`]: fb.serverTimestamp(),
    [`typing.${me}`]: fb.deleteField(),
  };
  for (const uid of conv.memberIds) if (uid !== me) update[`unread.${uid}`] = fb.increment(1);
  batch.update(convRef(conv.id), update);
  await wrap(batch.commit());
  return msgRef.id;
}

export async function sendText(conv, rawText) {
  const text = String(rawText || '').trim().slice(0, 4000);
  if (!text) throw new BackendError('A mensagem está vazia.');
  return commitMessage(conv, messagePayload(conv, 'text', text, null));
}

export async function sendMedia(conv, file, caption, onProgress) {
  const ext = IMAGE_TYPES[file.type] || VIDEO_TYPES[file.type];
  if (!ext) throw new BackendError('Formato não suportado. Envie fotos (JPG, PNG, GIF, WebP) ou vídeos (MP4, WebM, MOV).');
  const path = `media/${conv.id}/${me}/${crypto.randomUUID()}.${ext}`;
  const objectRef = fb.ref(storage, path);
  await wrap(uploadTask(objectRef, file, onProgress));
  const url = await wrap(fb.getDownloadURL(objectRef));
  const media = { url, path, mime: file.type, size: file.size, name: String(file.name || '').slice(0, 200) };
  const type = IMAGE_TYPES[file.type] ? 'image' : 'video';
  try {
    return await commitMessage(conv, messagePayload(conv, type, String(caption || '').trim().slice(0, 1000), media));
  } catch (err) {
    fb.deleteObject(objectRef).catch(() => {});
    throw err;
  }
}

// Apaga a mensagem (e o arquivo) e corrige a prévia da conversa se preciso.
export async function deleteMessage(conv, message) {
  await wrap(fb.deleteDoc(fb.doc(db, 'conversations', conv.id, 'messages', message.id)));
  if (message.media && message.media.path) fb.deleteObject(fb.ref(storage, message.media.path)).catch(() => {});
  await fixLastMessage(conv.id, message.id);
}

async function fixLastMessage(conversationId, deletedId) {
  const raw = conversationRaw.get(conversationId);
  if (!raw || !raw.lastMessage || raw.lastMessage.id !== deletedId) return;
  try {
    const snap = await fb.getDocs(
      fb.query(fb.collection(db, 'conversations', conversationId, 'messages'), fb.orderBy('createdAt', 'desc'), fb.limit(1))
    );
    const d = snap.docs[0];
    const lastMessage = d
      ? { id: d.id, senderId: d.data().senderId, type: d.data().type, text: d.data().text || '', ttl: d.data().ttl || 0, createdAt: d.data().createdAt }
      : null;
    await fb.updateDoc(convRef(conversationId), { lastMessage });
  } catch {
    /* outro membro pode ter corrigido antes */
  }
}

// Mensagem temporária vencida: qualquer membro pode apagar.
const deleting = new Set();
export async function deleteExpired(conversationId, message) {
  if (deleting.has(message.id)) return;
  deleting.add(message.id);
  try {
    await fb.deleteDoc(fb.doc(db, 'conversations', conversationId, 'messages', message.id));
    if (message.media && message.media.path) await fb.deleteObject(fb.ref(storage, message.media.path)).catch(() => {});
    await fixLastMessage(conversationId, message.id);
  } catch {
    // Relógio local adiantado em relação ao servidor: tenta de novo daqui a pouco.
    setTimeout(() => deleting.delete(message.id), 15000);
    return;
  }
  deleting.delete(message.id);
}

// Ao abrir o app, apaga as temporárias que venceram enquanto ninguém olhava.
async function sweepExpiredEverywhere() {
  for (const id of conversationRaw.keys()) {
    try {
      const snap = await fb.getDocs(
        fb.query(fb.collection(db, 'conversations', id, 'messages'), fb.where('deleteAt', '<=', fb.Timestamp.now()), fb.limit(100))
      );
      for (const d of snap.docs) {
        const m = normalizeMessage(d.id, id, d.data());
        if (m.expiresAt && m.expiresAt <= Date.now()) await deleteExpired(id, m);
      }
    } catch {
      /* sem permissão ou offline: tenta na próxima vez */
    }
  }
}

// ---------- Notificações ----------

export async function markAllNotificationsRead(list) {
  const unread = list.filter((n) => !n.read);
  if (!unread.length) return;
  const batch = fb.writeBatch(db);
  for (const n of unread) batch.update(fb.doc(db, 'users', me, 'notifications', n.id), { read: true });
  await batch.commit().catch(() => {});
}

export async function clearNotifications(list) {
  const batch = fb.writeBatch(db);
  for (const n of list) batch.delete(fb.doc(db, 'users', me, 'notifications', n.id));
  await wrap(batch.commit());
}
