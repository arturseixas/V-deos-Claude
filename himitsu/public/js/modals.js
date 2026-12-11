// Modais: perfil e configurações, novo grupo, detalhes da conversa,
// mensagens temporárias, confirmação e visualizador de fotos.
import { h, icon, avatar, durationLabel, lastSeen } from './util.js';
import { state, otherMember, upsertUser, isContact } from './store.js';
import { patch, post, del, upload } from './api.js';
import * as notify from './notify.js';
import { renderSidebar } from './sidebar.js';
import { openConversation } from './chat.js';

export function openModal({ title, body, footer = [], onClose }) {
  const close = () => {
    backdrop.remove();
    document.removeEventListener('keydown', onKey);
    if (onClose) onClose();
  };
  const onKey = (e) => {
    if (e.key === 'Escape') close();
  };
  const modal = h(
    'div',
    { class: 'modal', role: 'dialog', 'aria-modal': 'true', 'aria-label': title },
    h(
      'div',
      { class: 'modal-head' },
      h('h2', {}, title),
      h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Fechar', onclick: () => close() }, icon('x'))
    ),
    h('div', { class: 'modal-body' }, body),
    footer.length ? h('div', { class: 'modal-foot' }, footer) : null
  );
  const backdrop = h('div', { class: 'modal-backdrop', onmousedown: (e) => e.target === backdrop && close() }, modal);
  document.body.append(backdrop);
  document.addEventListener('keydown', onKey);
  const focusable = modal.querySelector('input, textarea, .modal-body button');
  if (focusable) setTimeout(() => focusable.focus(), 30);
  return { close, modal };
}

export function confirmDialog({ title, message, confirmLabel = 'Confirmar', danger = false }) {
  return new Promise((resolve) => {
    let done = false;
    const finish = (value) => {
      if (done) return;
      done = true;
      m.close();
      resolve(value);
    };
    const m = openModal({
      title,
      body: h('p', {}, message),
      footer: [
        h('button', { class: 'btn ghost', type: 'button', onclick: () => finish(false) }, 'Cancelar'),
        h('button', { class: `btn ${danger ? 'danger' : 'primary'}`, type: 'button', onclick: () => finish(true) }, confirmLabel),
      ],
      onClose: () => finish(false),
    });
  });
}

function switchRow({ iconName, title, desc, on, onToggle }) {
  const sw = h('button', { class: `switch${on ? ' on' : ''}`, type: 'button', role: 'switch', 'aria-checked': String(on), 'aria-label': title });
  sw.addEventListener('click', async () => {
    const next = !sw.classList.contains('on');
    const result = await onToggle(next);
    const final = result === undefined ? next : result;
    sw.classList.toggle('on', final);
    sw.setAttribute('aria-checked', String(final));
  });
  return h(
    'div',
    { class: 'setting-row' },
    h('span', { class: 's-icon' }, icon(iconName, 'sm')),
    h('div', { class: 's-text' }, h('div', { class: 's-title' }, title), desc ? h('div', { class: 's-desc' }, desc) : null),
    sw
  );
}

// ---------- Perfil e configurações ----------

export function profileModal(onLogout) {
  const me = state.me;
  const avatarHolder = h('span', {}, avatar({ name: me.displayName, src: me.avatar, seed: me.id, size: 'l' }));
  const fileInput = h('input', { type: 'file', accept: 'image/jpeg,image/png,image/gif,image/webp', class: 'hidden' });
  fileInput.addEventListener('change', async () => {
    const file = fileInput.files[0];
    if (!file) return;
    try {
      const data = await upload('/me/avatar', { avatar: file });
      upsertUser(data.user);
      avatarHolder.replaceChildren(avatar({ name: data.user.displayName, src: data.user.avatar, seed: me.id, size: 'l' }));
      renderSidebar();
    } catch (err) {
      notify.errorToast(err);
    }
  });

  const name = h('input', { class: 'input', id: 'pf-name', maxlength: '40', value: me.displayName });
  const status = h('input', { class: 'input', id: 'pf-status', maxlength: '120', value: me.statusText, placeholder: 'Ex.: estudando para a prova 📚' });
  const error = h('div', { class: 'error-text' });

  const permission = notify.desktopPermission();
  const desktopDesc =
    permission === 'denied'
      ? 'Bloqueadas no navegador. Libere nas permissões do site.'
      : permission === 'unsupported'
        ? 'Seu navegador não suporta.'
        : 'Avisos do sistema quando o Himitsu estiver em segundo plano.';

  const isDark = document.documentElement.dataset.theme !== 'light';

  const body = h(
    'div',
    {},
    h(
      'div',
      { class: 'profile-top' },
      h(
        'button',
        { class: 'avatar-edit', type: 'button', 'aria-label': 'Trocar foto de perfil', onclick: () => fileInput.click() },
        avatarHolder,
        h('span', { class: 'cam' }, icon('camera', 'sm'))
      ),
      fileInput,
      h('div', { class: 'handle' }, `@${me.username}`)
    ),
    h('div', { class: 'field' }, h('label', { for: 'pf-name' }, 'Nome'), name),
    h('div', { class: 'field' }, h('label', { for: 'pf-status' }, 'Recado'), status),
    error,
    switchRow({
      iconName: 'monitor',
      title: 'Notificações do sistema',
      desc: desktopDesc,
      on: notify.settings.desktop && permission === 'granted',
      onToggle: async (next) => {
        if (next) {
          const result = await notify.requestDesktopPermission();
          if (result !== 'granted') {
            notify.toast({ title: 'Permissão não concedida', body: 'Libere as notificações nas configurações do navegador.', iconName: 'bellOff' });
            notify.saveSettings({ desktop: false });
            return false;
          }
        }
        notify.saveSettings({ desktop: next });
        return next;
      },
    }),
    switchRow({
      iconName: 'volume',
      title: 'Som de notificação',
      desc: 'Toca um aviso curto ao receber mensagens.',
      on: notify.settings.sound,
      onToggle: (next) => {
        notify.saveSettings({ sound: next });
        if (next) notify.playChime();
      },
    }),
    switchRow({
      iconName: 'lock',
      title: 'Mostrar conteúdo nos avisos',
      desc: 'Desative para esconder o texto das mensagens nas notificações.',
      on: notify.settings.previews,
      onToggle: (next) => notify.saveSettings({ previews: next }),
    }),
    switchRow({
      iconName: 'moon',
      title: 'Tema escuro',
      desc: 'Sumi (escuro) ou Washi (claro).',
      on: isDark,
      onToggle: (next) => {
        const theme = next ? 'dark' : 'light';
        document.documentElement.dataset.theme = theme;
        localStorage.setItem('himitsu:theme', theme);
        document.querySelector('meta[name="theme-color"]').content = next ? '#12111a' : '#f6f2ec';
      },
    })
  );

  const m = openModal({
    title: 'Perfil e configurações',
    body,
    footer: [
      h('button', { class: 'btn danger', type: 'button', onclick: () => (m.close(), onLogout()) }, icon('logout', 'sm'), 'Sair'),
      h(
        'button',
        {
          class: 'btn primary',
          type: 'button',
          onclick: async () => {
            try {
              const data = await patch('/me', { displayName: name.value, statusText: status.value });
              upsertUser(data.user);
              renderSidebar();
              m.close();
            } catch (err) {
              error.textContent = err.message;
            }
          },
        },
        'Salvar'
      ),
    ],
  });
}

// ---------- Seleção de contatos ----------

function contactPicker(candidates, selected) {
  if (candidates.length === 0) {
    return h('div', { class: 'empty' }, h('p', {}, 'Nenhum contato disponível. Adicione amigos na aba Contatos.'));
  }
  return h(
    'div',
    {},
    candidates.map((c) => {
      const item = h(
        'button',
        { class: 'check-item', type: 'button' },
        avatar({ name: c.displayName, src: c.avatar, seed: c.id, size: 's', online: c.online }),
        h('div', { class: 'li-main' }, h('div', { class: 'li-name' }, c.displayName), h('div', { class: 'li-sub' }, `@${c.username}`)),
        h('span', { class: 'box' }, icon('check', 'xs'))
      );
      item.addEventListener('click', () => {
        if (selected.has(c.id)) selected.delete(c.id);
        else selected.add(c.id);
        item.classList.toggle('on', selected.has(c.id));
      });
      return item;
    })
  );
}

export function newGroupModal() {
  const selected = new Set();
  const name = h('input', { class: 'input', id: 'ng-name', maxlength: '50', placeholder: 'Ex.: Turma do vôlei 🏐' });
  const error = h('div', { class: 'error-text' });
  const m = openModal({
    title: 'Novo grupo',
    body: h(
      'div',
      {},
      h('div', { class: 'field' }, h('label', { for: 'ng-name' }, 'Nome do grupo'), name),
      h('div', { class: 'section-title' }, 'Participantes'),
      contactPicker(state.contacts.contacts, selected),
      error
    ),
    footer: [
      h('button', { class: 'btn ghost', type: 'button', onclick: () => m.close() }, 'Cancelar'),
      h(
        'button',
        {
          class: 'btn primary',
          type: 'button',
          onclick: async () => {
            try {
              const data = await post('/conversations/group', { name: name.value, memberIds: [...selected] });
              m.close();
              openConversation(data.conversation.id, data.conversation);
            } catch (err) {
              error.textContent = err.message;
            }
          },
        },
        'Criar grupo'
      ),
    ],
  });
}

// ---------- Mensagens temporárias ----------

export function disappearingModal(conv) {
  let current = conv.disappearingSeconds;
  const options = state.disappearingOptions.map((sec) => {
    const opt = h(
      'button',
      { class: `option${sec === current ? ' on' : ''}`, type: 'button', role: 'radio', 'aria-checked': String(sec === current) },
      h('span', { class: 'radio' }),
      durationLabel(sec)
    );
    opt.addEventListener('click', () => {
      current = sec;
      for (const o of list.children) {
        o.classList.remove('on');
        o.setAttribute('aria-checked', 'false');
      }
      opt.classList.add('on');
      opt.setAttribute('aria-checked', 'true');
    });
    return opt;
  });
  const list = h('div', { class: 'option-list', role: 'radiogroup' }, options);
  const m = openModal({
    title: 'Mensagens temporárias',
    body: h(
      'div',
      {},
      h(
        'div',
        { class: 'explain' },
        icon('hourglass'),
        h('div', {}, 'Novas mensagens desta conversa somem para todos depois do tempo escolhido, inclusive fotos e vídeos, que são apagados do servidor.')
      ),
      list
    ),
    footer: [
      h('button', { class: 'btn ghost', type: 'button', onclick: () => m.close() }, 'Cancelar'),
      h(
        'button',
        {
          class: 'btn primary',
          type: 'button',
          onclick: async () => {
            try {
              await patch(`/conversations/${conv.id}`, { disappearingSeconds: current });
              m.close();
            } catch (err) {
              notify.errorToast(err);
            }
          },
        },
        'Salvar'
      ),
    ],
  });
}

// ---------- Detalhes da conversa ----------

export function conversationInfoModal(conv) {
  const isGroup = conv.type === 'group';
  const other = isGroup ? null : otherMember(conv);
  let m;

  const header = isGroup
    ? h(
        'div',
        { class: 'profile-top' },
        avatar({ name: conv.name, seed: `g${conv.id}`, size: 'l', group: true }),
        h('h3', {}, conv.name),
        h('div', { class: 'handle' }, `${conv.members.length} participantes`)
      )
    : h(
        'div',
        { class: 'profile-top' },
        avatar({ name: other.displayName, src: other.avatar, seed: other.id, size: 'l', online: other.online }),
        h('h3', {}, other.displayName),
        h('div', { class: 'handle' }, `@${other.username} · ${lastSeen(other)}`),
        other.statusText ? h('div', { class: 'bio' }, other.statusText) : null
      );

  const rows = h(
    'div',
    {},
    h(
      'div',
      { class: 'setting-row' },
      h('span', { class: 's-icon' }, icon('hourglass', 'sm')),
      h('div', { class: 's-text' }, h('div', { class: 's-title' }, 'Mensagens temporárias'), h('div', { class: 's-desc' }, durationLabel(conv.disappearingSeconds))),
      h('button', { class: 'btn sm ghost', type: 'button', onclick: () => (m.close(), disappearingModal(conv)) }, 'Alterar')
    ),
    switchRow({
      iconName: 'bellOff',
      title: 'Silenciar conversa',
      desc: 'Sem som, toasts ou avisos do sistema para esta conversa.',
      on: conv.muted,
      onToggle: async (next) => {
        try {
          await patch(`/conversations/${conv.id}`, { muted: next });
          return next;
        } catch (err) {
          notify.errorToast(err);
          return !next;
        }
      },
    })
  );

  let groupSection = null;
  if (isGroup) {
    const renameInput = h('input', { class: 'input', maxlength: '50', value: conv.name, 'aria-label': 'Nome do grupo' });
    const memberList = h(
      'div',
      {},
      conv.members.map((u) =>
        h(
          'div',
          { class: 'list-item' },
          avatar({ name: u.displayName, src: u.avatar, seed: u.id, size: 's', online: u.online }),
          h(
            'div',
            { class: 'li-main' },
            h('div', { class: 'li-name' }, u.id === state.me.id ? `${u.displayName} (você)` : u.displayName),
            h('div', { class: 'li-sub' }, u.statusText || `@${u.username}`)
          )
        )
      )
    );
    const addable = state.contacts.contacts.filter((c) => !conv.members.some((mm) => mm.id === c.id));
    groupSection = h(
      'div',
      {},
      h(
        'div',
        { class: 'setting-row' },
        h('span', { class: 's-icon' }, icon('pencil', 'sm')),
        h('div', { class: 's-text' }, renameInput),
        h(
          'button',
          {
            class: 'btn sm ghost',
            type: 'button',
            onclick: async () => {
              try {
                await patch(`/conversations/${conv.id}`, { name: renameInput.value });
                notify.toast({ title: 'Grupo renomeado', iconName: 'check', timeout: 2500 });
              } catch (err) {
                notify.errorToast(err);
              }
            },
          },
          'Renomear'
        )
      ),
      h('div', { class: 'section-title' }, 'Participantes'),
      memberList,
      addable.length
        ? h('button', { class: 'btn ghost sm', type: 'button', onclick: () => (m.close(), addMembersModal(conv, addable)) }, icon('userPlus', 'sm'), 'Adicionar pessoas')
        : null
    );
  }

  const dangerBtn = isGroup
    ? h(
        'button',
        {
          class: 'btn danger',
          type: 'button',
          onclick: async () => {
            const ok = await confirmDialog({ title: 'Sair do grupo?', message: `Você deixará de receber mensagens de “${conv.name}”.`, confirmLabel: 'Sair', danger: true });
            if (!ok) return;
            try {
              await del(`/conversations/${conv.id}/members/me`);
              m.close();
            } catch (err) {
              notify.errorToast(err);
            }
          },
        },
        icon('logout', 'sm'),
        'Sair do grupo'
      )
    : isContact(other.id)
      ? h(
          'button',
          {
            class: 'btn danger',
            type: 'button',
            onclick: async () => {
              const ok = await confirmDialog({
                title: 'Remover contato?',
                message: `${other.displayName} sairá dos seus contatos e vocês não poderão mais trocar mensagens até se adicionarem de novo.`,
                confirmLabel: 'Remover',
                danger: true,
              });
              if (!ok) return;
              try {
                await del(`/contacts/${other.id}`);
                m.close();
              } catch (err) {
                notify.errorToast(err);
              }
            },
          },
          icon('userMinus', 'sm'),
          'Remover contato'
        )
      : null;

  m = openModal({
    title: isGroup ? 'Dados do grupo' : 'Dados do contato',
    body: h('div', {}, header, rows, groupSection),
    footer: dangerBtn ? [dangerBtn] : [],
  });
}

function addMembersModal(conv, candidates) {
  const selected = new Set();
  const error = h('div', { class: 'error-text' });
  const m = openModal({
    title: `Adicionar a “${conv.name}”`,
    body: h('div', {}, contactPicker(candidates, selected), error),
    footer: [
      h('button', { class: 'btn ghost', type: 'button', onclick: () => m.close() }, 'Cancelar'),
      h(
        'button',
        {
          class: 'btn primary',
          type: 'button',
          onclick: async () => {
            try {
              await post(`/conversations/${conv.id}/members`, { userIds: [...selected] });
              m.close();
            } catch (err) {
              error.textContent = err.message;
            }
          },
        },
        'Adicionar'
      ),
    ],
  });
}

// ---------- Visualizador de fotos ----------

export function lightbox(src, caption) {
  const close = () => {
    box.remove();
    document.removeEventListener('keydown', onKey);
  };
  const onKey = (e) => e.key === 'Escape' && close();
  const box = h(
    'div',
    { class: 'lightbox', onclick: (e) => e.target === box && close() },
    h('img', { src, alt: caption || 'Foto' }),
    h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Fechar', onclick: close }, icon('x')),
    caption ? h('div', { class: 'caption' }, caption) : null
  );
  document.body.append(box);
  document.addEventListener('keydown', onKey);
}

