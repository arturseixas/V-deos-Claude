// Testa as regras de segurança contra os emuladores do Firebase.
// Uso: em um terminal `npm run emulators`; em outro `npm run test:rules`.
import { initializeApp, deleteApp } from 'firebase/app';
import { getAuth, connectAuthEmulator, createUserWithEmailAndPassword } from 'firebase/auth';
import {
  initializeFirestore, connectFirestoreEmulator, doc, collection, getDoc, getDocs, setDoc, updateDoc,
  deleteDoc, writeBatch, serverTimestamp, Timestamp,
} from 'firebase/firestore';
import { getStorage, connectStorageEmulator, ref, uploadBytes, getBytes } from 'firebase/storage';
import { setLogLevel } from 'firebase/firestore';

setLogLevel('silent');

const PROJECT = 'demo-himitsu';
const run = Date.now().toString(36);
let passed = 0;
let failed = 0;

async function newUser(name) {
  const app = initializeApp({ apiKey: 'demo', projectId: PROJECT, storageBucket: `${PROJECT}.appspot.com` }, `${name}-${run}`);
  const auth = getAuth(app);
  connectAuthEmulator(auth, 'http://127.0.0.1:9099', { disableWarnings: true });
  const db = initializeFirestore(app, {});
  connectFirestoreEmulator(db, '127.0.0.1', 8080);
  const storage = getStorage(app);
  connectStorageEmulator(storage, '127.0.0.1', 9199);
  const username = `${name}${run}`.slice(0, 20);
  const cred = await createUserWithEmailAndPassword(auth, `${username}@users.himitsu.app`, 'segredo1');
  const uid = cred.user.uid;
  const batch = writeBatch(db);
  batch.set(doc(db, 'users', uid), { username, displayName: name, avatarUrl: null, statusText: '', lastActive: serverTimestamp(), createdAt: serverTimestamp() });
  batch.set(doc(db, 'usernames', username), { uid });
  await batch.commit();
  return { app, db, storage, uid, username, name };
}

async function expectOk(label, fn) {
  try {
    await fn();
    passed++;
    console.log(`  ✓ ${label}`);
  } catch (err) {
    failed++;
    console.log(`  ✗ ${label} — deveria funcionar, falhou: ${err.code || err.message}`);
  }
}

async function expectDenied(label, fn) {
  try {
    await fn();
    failed++;
    console.log(`  ✗ ${label} — deveria ser bloqueado, mas passou`);
  } catch (err) {
    const code = String(err.code || '');
    if (code.includes('permission-denied') || code.includes('unauthorized')) {
      passed++;
      console.log(`  ✓ ${label} (bloqueado)`);
    } else {
      failed++;
      console.log(`  ✗ ${label} — erro inesperado: ${code || err.message}`);
    }
  }
}

const ana = await newUser('ana');
const bia = await newUser('bia');
const eve = await newUser('eve'); // a intrusa

console.log('Contatos');
await expectDenied('Eve se coloca nos contatos da Ana sem convite', () =>
  setDoc(doc(eve.db, 'users', ana.uid, 'contacts', eve.uid), { since: serverTimestamp() }));
await expectOk('Ana convida Bia', () =>
  setDoc(doc(ana.db, 'contactRequests', `${ana.uid}_${bia.uid}`), { from: ana.uid, to: bia.uid, createdAt: serverTimestamp() }));
await expectDenied('Eve cria convite em nome da Ana', () =>
  setDoc(doc(eve.db, 'contactRequests', `${ana.uid}_${eve.uid}`), { from: ana.uid, to: eve.uid, createdAt: serverTimestamp() }));
await expectDenied('Eve lê o convite entre Ana e Bia', () => getDoc(doc(eve.db, 'contactRequests', `${ana.uid}_${bia.uid}`)));
await expectOk('Bia aceita o convite', async () => {
  const b = writeBatch(bia.db);
  b.set(doc(bia.db, 'users', bia.uid, 'contacts', ana.uid), { since: serverTimestamp() });
  b.set(doc(bia.db, 'users', ana.uid, 'contacts', bia.uid), { since: serverTimestamp() });
  b.delete(doc(bia.db, 'contactRequests', `${ana.uid}_${bia.uid}`));
  await b.commit();
});
await expectDenied('Eve lê a lista de contatos da Ana', () => getDocs(collection(eve.db, 'users', ana.uid, 'contacts')));

console.log('Perfis e nomes');
await expectDenied('Eve altera o perfil da Ana', () => updateDoc(doc(eve.db, 'users', ana.uid), { displayName: 'hackeada' }));
await expectDenied('Eve toma o nome de usuário da Ana', () => setDoc(doc(eve.db, 'usernames', ana.username), { uid: eve.uid }));
await expectDenied('Eve manda notificação falsa de "convite aceito" para a Ana', () =>
  setDoc(doc(collection(eve.db, 'users', ana.uid, 'notifications')), {
    type: 'contact_accepted', title: 'x', body: '', data: {}, read: false, from: eve.uid, createdAt: serverTimestamp(),
  }));
await expectDenied('Eve lê as notificações da Ana', () => getDocs(collection(eve.db, 'users', ana.uid, 'notifications')));

console.log('Conversas');
const [a, b] = [ana.uid, bia.uid].sort();
const dm = `dm_${a}_${b}`;
const base = { type: 'direct', name: null, members: [a, b], createdBy: ana.uid, createdAt: serverTimestamp(), updatedAt: serverTimestamp(), disappearingSeconds: 0, lastMessage: null, reads: {}, unread: {}, muted: {}, typing: {} };
await expectOk('Ana abre conversa com Bia (contatos)', () => setDoc(doc(ana.db, 'conversations', dm), base));
const [e1, e2] = [ana.uid, eve.uid].sort();
await expectDenied('Eve abre conversa com Ana sem ser contato', () =>
  setDoc(doc(eve.db, 'conversations', `dm_${e1}_${e2}`), { ...base, members: [e1, e2], createdBy: eve.uid }));
await expectDenied('Eve lê a conversa da Ana com a Bia', () => getDoc(doc(eve.db, 'conversations', dm)));
await expectDenied('Eve se adiciona à conversa', () => updateDoc(doc(eve.db, 'conversations', dm), { members: [a, b, eve.uid] }));

console.log('Mensagens');
const msg = (sender, extra = {}) => ({ senderId: sender, type: 'text', text: 'oi', media: null, createdAt: serverTimestamp(), ttl: 0, deleteAt: null, ...extra });
const firstRef = doc(collection(ana.db, 'conversations', dm, 'messages'));
await expectOk('Ana manda mensagem', () => setDoc(firstRef, msg(ana.uid)));
await expectOk('Bia lê as mensagens', () => getDocs(collection(bia.db, 'conversations', dm, 'messages')));
await expectDenied('Eve lê as mensagens', () => getDocs(collection(eve.db, 'conversations', dm, 'messages')));
await expectDenied('Eve manda mensagem na conversa', () => setDoc(doc(collection(eve.db, 'conversations', dm, 'messages')), msg(eve.uid)));
await expectDenied('Bia manda mensagem fingindo ser a Ana', () => setDoc(doc(collection(bia.db, 'conversations', dm, 'messages')), msg(ana.uid)));
await expectDenied('Bia apaga mensagem da Ana', () => deleteDoc(doc(bia.db, 'conversations', dm, 'messages', firstRef.id)));
await expectDenied('Bia edita mensagem da Ana', () => updateDoc(doc(bia.db, 'conversations', dm, 'messages', firstRef.id), { text: 'editada' }));

console.log('Mensagens temporárias');
await expectOk('Ana ativa temporárias (30 s)', () => updateDoc(doc(ana.db, 'conversations', dm), { disappearingSeconds: 30 }));
await expectDenied('Bia tenta mandar mensagem permanente com temporárias ativas', () =>
  setDoc(doc(collection(bia.db, 'conversations', dm, 'messages')), msg(bia.uid)));
const tempRef = doc(collection(bia.db, 'conversations', dm, 'messages'));
await expectOk('Bia manda mensagem temporária', () =>
  setDoc(tempRef, msg(bia.uid, { ttl: 30, deleteAt: Timestamp.fromMillis(Date.now() + 30000) })));
await expectDenied('Ana apaga a temporária da Bia antes do tempo', () => deleteDoc(doc(ana.db, 'conversations', dm, 'messages', tempRef.id)));

console.log('Arquivos (Storage)');
const png = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
const path = `media/${dm}/${ana.uid}/teste.png`;
await expectOk('Ana envia foto na conversa', () => uploadBytes(ref(ana.storage, path), png, { contentType: 'image/png' }));
await expectOk('Bia baixa a foto', () => getBytes(ref(bia.storage, path)));
await expectDenied('Eve baixa a foto', () => getBytes(ref(eve.storage, path)));
await expectDenied('Eve envia arquivo na conversa', () =>
  uploadBytes(ref(eve.storage, `media/${dm}/${eve.uid}/x.png`), png, { contentType: 'image/png' }));
await expectDenied('Ana envia SVG (pode conter script)', () =>
  uploadBytes(ref(ana.storage, `media/${dm}/${ana.uid}/x.svg`), new TextEncoder().encode('<svg/>'), { contentType: 'image/svg+xml' }));
await expectDenied('Bia envia arquivo no espaço da Ana', () =>
  uploadBytes(ref(bia.storage, `media/${dm}/${ana.uid}/y.png`), png, { contentType: 'image/png' }));

console.log('Expiração (espera 31 s)…');
await new Promise((r) => setTimeout(r, 31000));
await expectOk('Ana apaga a temporária vencida da Bia', () => deleteDoc(doc(ana.db, 'conversations', dm, 'messages', tempRef.id)));

await Promise.all([ana, bia, eve].map((u) => deleteApp(u.app)));
console.log(`\n${passed} passaram, ${failed} falharam`);
process.exit(failed ? 1 : 0);
