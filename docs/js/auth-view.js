// Tela de entrar / criar conta.
import { h, icon, brandMark } from './util.js';
import * as backend from './backend.js';

export function renderAuth(root, onSuccess) {
  let mode = 'login';
  const error = h('div', { class: 'error-text', role: 'alert' });
  const username = h('input', { class: 'input', id: 'au-user', autocomplete: 'username', autocapitalize: 'none', spellcheck: 'false', required: true, maxlength: '20' });
  const displayName = h('input', { class: 'input', id: 'au-name', autocomplete: 'nickname', maxlength: '40' });
  const password = h('input', { class: 'input', id: 'au-pass', type: 'password', autocomplete: 'current-password', required: true, minlength: '6' });
  const submit = h('button', { class: 'btn primary', type: 'submit' }, 'Entrar');

  const nameField = h('div', { class: 'field hidden' }, h('label', { for: 'au-name' }, 'Como seus amigos te chamam'), displayName);
  const userHint = h('div', { class: 'hint hidden' }, 'Letras minúsculas, números, ponto ou _. É assim que te encontram.');

  const segLogin = h('button', { type: 'button', class: 'on' }, 'Entrar');
  const segRegister = h('button', { type: 'button' }, 'Criar conta');

  function setMode(next) {
    mode = next;
    segLogin.classList.toggle('on', mode === 'login');
    segRegister.classList.toggle('on', mode === 'register');
    nameField.classList.toggle('hidden', mode === 'login');
    userHint.classList.toggle('hidden', mode === 'login');
    password.autocomplete = mode === 'login' ? 'current-password' : 'new-password';
    submit.textContent = mode === 'login' ? 'Entrar' : 'Criar minha conta';
    error.textContent = '';
  }
  segLogin.addEventListener('click', () => setMode('login'));
  segRegister.addEventListener('click', () => setMode('register'));

  const form = h(
    'form',
    {
      onsubmit: async (e) => {
        e.preventDefault();
        error.textContent = '';
        submit.disabled = true;
        submit.textContent = mode === 'login' ? 'Entrando…' : 'Criando conta…';
        try {
          if (mode === 'register') await backend.register(username.value, displayName.value, password.value);
          else await backend.login(username.value, password.value);
          if (onSuccess) onSuccess();
        } catch (err) {
          error.textContent = err.message;
        } finally {
          submit.disabled = false;
          if (submit.isConnected) submit.textContent = mode === 'login' ? 'Entrar' : 'Criar minha conta';
        }
      },
    },
    h('div', { class: 'field' }, h('label', { for: 'au-user' }, 'Usuário'), username, userHint),
    nameField,
    h('div', { class: 'field' }, h('label', { for: 'au-pass' }, 'Senha'), password),
    error,
    submit
  );

  const chip = (name, text) => h('span', { class: 'chip' }, icon(name, 'xs'), text);

  root.replaceChildren(
    h(
      'div',
      { class: 'auth' },
      h(
        'div',
        { class: 'auth-card' },
        h('div', { class: 'brand' }, brandMark(), 'himitsu'),
        h('p', { class: 'auth-tagline' }, h('span', { class: 'kanji', lang: 'ja' }, '秘密'), 'Um lugar só seu e dos seus amigos.'),
        h('div', { class: 'seg' }, segLogin, segRegister),
        form,
        h(
          'div',
          { class: 'auth-features' },
          chip('image', 'Fotos'),
          chip('video', 'Vídeos'),
          chip('hourglass', 'Mensagens temporárias'),
          chip('users', 'Grupos'),
          chip('bell', 'Notificações')
        )
      )
    )
  );
  username.focus();
}
