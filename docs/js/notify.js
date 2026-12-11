// Notificações: toasts no app, som, notificações do sistema (via service
// worker quando disponível) e contador no título da aba.
import { h, icon, avatar } from './util.js';

const APP_ICON = new URL('../icons/icon.svg', import.meta.url).href;
const SETTINGS_KEY = 'himitsu:notify';
const defaults = { sound: true, desktop: true, previews: true };

export const settings = { ...defaults, ...JSON.parse(localStorage.getItem(SETTINGS_KEY) || '{}') };

export function saveSettings(patch) {
  Object.assign(settings, patch);
  localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
}

let swRegistration = null;
let clickHandler = () => {};

export async function initNotifications(onClick) {
  clickHandler = onClick;
  if ('serviceWorker' in navigator) {
    try {
      swRegistration = await navigator.serviceWorker.register('./sw.js');
      navigator.serviceWorker.addEventListener('message', (event) => {
        if (event.data && event.data.type === 'notification-click') clickHandler(event.data.data || {});
      });
    } catch {
      swRegistration = null;
    }
  }
}

export function desktopSupported() {
  return 'Notification' in window;
}

export function desktopPermission() {
  return desktopSupported() ? Notification.permission : 'unsupported';
}

export async function requestDesktopPermission() {
  if (!desktopSupported()) return 'unsupported';
  if (Notification.permission === 'default') return Notification.requestPermission();
  return Notification.permission;
}

export function pageIsActive() {
  return document.visibilityState === 'visible' && document.hasFocus();
}

export async function showDesktop({ title, body, tag, data = {}, iconUrl }) {
  if (!settings.desktop || desktopPermission() !== 'granted') return;
  const options = { body, tag, data, icon: iconUrl || APP_ICON, badge: APP_ICON, renotify: !!tag };
  try {
    if (swRegistration) {
      await swRegistration.showNotification(title, options);
      return;
    }
  } catch {
    /* cai para a API direta */
  }
  try {
    const n = new Notification(title, options);
    n.onclick = () => {
      window.focus();
      clickHandler(data);
      n.close();
    };
  } catch {
    /* alguns navegadores móveis só aceitam via service worker */
  }
}

// Som curto gerado na hora (dois tons), sem arquivo de áudio.
let audioCtx = null;
export function playChime() {
  if (!settings.sound) return;
  try {
    audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)();
    const now = audioCtx.currentTime;
    [880, 1318.5].forEach((freq, i) => {
      const osc = audioCtx.createOscillator();
      const gain = audioCtx.createGain();
      osc.type = 'sine';
      osc.frequency.value = freq;
      const start = now + i * 0.11;
      gain.gain.setValueAtTime(0.0001, start);
      gain.gain.exponentialRampToValueAtTime(0.12, start + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.28);
      osc.connect(gain).connect(audioCtx.destination);
      osc.start(start);
      osc.stop(start + 0.3);
    });
  } catch {
    /* sem áudio disponível */
  }
}

export function toast({ title, body = '', onClick, user, iconName = 'bell', error = false, timeout = 5000 }) {
  const root = document.getElementById('toasts');
  const lead = user
    ? avatar({ name: user.displayName, src: user.avatar, seed: user.id, size: 's' })
    : h('span', { class: 'avatar s av-0' }, icon(iconName, 'sm'));
  const el = h(
    'button',
    { class: `toast${error ? ' error' : ''}`, type: 'button' },
    lead,
    h('div', { class: 't-main' }, h('div', { class: 't-title' }, title), body ? h('div', { class: 't-body' }, body) : null)
  );
  const close = () => {
    el.classList.add('leaving');
    setTimeout(() => el.remove(), 200);
  };
  el.addEventListener('click', () => {
    if (onClick) onClick();
    close();
  });
  root.append(el);
  while (root.children.length > 4) root.firstChild.remove();
  setTimeout(close, timeout);
}

export function errorToast(err) {
  toast({ title: 'Ops!', body: err?.message || String(err), iconName: 'info', error: true });
}

export function setTitleCount(count) {
  document.title = count > 0 ? `(${count}) Himitsu` : 'Himitsu';
}
