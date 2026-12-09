/* Tuna Sync v1: keeps an app's saved data in the user's own Google Drive (hidden app folder).
   Load with one tag:  <script src="https://afonsobranco.github.io/sync/v1/tuna-sync.js" data-app="my-app" defer></script>
   Docs: https://github.com/afonsobranco/afonsobranco.github.io/tree/main/sync
   No dependencies; Google's GIS script is loaded only when the user connects (popup flow). */
(function (root) {
  'use strict';
  if (root.TunaSync && root.TunaSync.version) return;

  const VERSION = '1.0.0';
  const SCOPES = {
    drive: 'https://www.googleapis.com/auth/drive.appdata',
    calendar: 'https://www.googleapis.com/auth/calendar.app.created',
  };
  const API = 'https://www.googleapis.com/drive/v3';
  const UPLOAD = 'https://www.googleapis.com/upload/drive/v3';
  const AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
  const GIS_SRC = 'https://accounts.google.com/gsi/client';
  const DEBOUNCE_MS = 3000;
  const RESUME_CHECK_MS = 30000;
  const SILENT_GUARD_MS = 6 * 3600e3; // after a failed silent reconnect, don't try again for 6 h
  const K = { // localStorage keys (shared by all apps on the same origin, prefixed with the tool name)
    tokens: 'tuna-sync-tokens', device: 'tuna-sync-device', pending: 'tuna-sync-auth-pending',
    result: 'tuna-sync-auth-result', prefs: 'tuna-sync-prefs', app: (a) => 'tuna-sync-app-' + a,
  };

  /* ================= Pure helpers (exported for tests) ================= */

  function stableStringify(v) {
    if (v === null || typeof v !== 'object') return JSON.stringify(v === undefined ? null : v);
    if (Array.isArray(v)) return '[' + v.map((x) => (x === undefined ? 'null' : stableStringify(x))).join(',') + ']';
    const keys = Object.keys(v).filter((k) => v[k] !== undefined && typeof v[k] !== 'function').sort();
    return '{' + keys.map((k) => JSON.stringify(k) + ':' + stableStringify(v[k])).join(',') + '}';
  }

  const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
  async function sha256(data) {
    const bytes = typeof data === 'string' ? new TextEncoder().encode(data)
      : data instanceof ArrayBuffer ? data : await data.arrayBuffer();
    return hex(await crypto.subtle.digest('SHA-256', bytes));
  }

  function debounce(fn, ms) {
    let t = null;
    const d = (...args) => { clearTimeout(t); t = setTimeout(() => { t = null; fn(...args); }, ms); };
    d.flush = (...args) => { if (t !== null) { clearTimeout(t); t = null; fn(...args); } };
    d.cancel = () => { clearTimeout(t); t = null; };
    d.pending = () => t !== null;
    return d;
  }

  const isBlob = (v) => typeof Blob !== 'undefined' && v instanceof Blob;

  /* Replaces every Blob/File anywhere in the object with {$tunaBlob: sha256, type, size}.
     Returns { json, blobs: Map(hash -> Blob) }. The input isn't modified. */
  async function encodeBlobs(obj) {
    const blobs = new Map();
    async function walk(v) {
      if (isBlob(v)) {
        const h = await sha256(v);
        blobs.set(h, v);
        return { $tunaBlob: h, type: v.type || 'application/octet-stream', size: v.size };
      }
      if (Array.isArray(v)) { const out = []; for (const x of v) out.push(await walk(x)); return out; }
      if (v && typeof v === 'object' && !(v instanceof Date)) {
        const out = {};
        for (const k of Object.keys(v)) if (v[k] !== undefined && typeof v[k] !== 'function') out[k] = await walk(v[k]);
        return out;
      }
      return v instanceof Date ? v.toISOString() : v;
    }
    return { json: await walk(obj), blobs };
  }

  /* The reverse: getBlob(hash, ref) must return a Blob (from a local cache or a download). */
  async function decodeBlobs(obj, getBlob) {
    async function walk(v) {
      if (v && typeof v === 'object' && typeof v.$tunaBlob === 'string') {
        const b = await getBlob(v.$tunaBlob, v);
        return b && b.type !== v.type && v.type ? new Blob([b], { type: v.type }) : b;
      }
      if (Array.isArray(v)) { const out = []; for (const x of v) out.push(await walk(x)); return out; }
      if (v && typeof v === 'object') { const out = {}; for (const k of Object.keys(v)) out[k] = await walk(v[k]); return out; }
      return v;
    }
    return walk(obj);
  }

  function blobRefs(json, out = new Set()) {
    if (json && typeof json === 'object') {
      if (typeof json.$tunaBlob === 'string') out.add(json.$tunaBlob);
      else for (const k of Object.keys(json)) blobRefs(json[k], out);
    }
    return out;
  }

  async function blobToBase64(blob) {
    const bytes = new Uint8Array(await blob.arrayBuffer());
    let s = '';
    for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return btoa(s);
  }
  function base64ToBlob(b64, type = 'application/octet-stream') {
    const bin = atob(b64), bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return new Blob([bytes], { type });
  }

  /* Default "is there anything worth keeping?" check: true when every array is empty and there are no blobs.
     Apps with settings-only data should pass their own isEmpty(). */
  function isEmptyDefault(obj) {
    if (obj == null) return true;
    let arrays = 0, filled = false;
    (function walk(v) {
      if (filled) return;
      if (isBlob(v) || (v && typeof v.$tunaBlob === 'string')) { filled = true; return; }
      if (Array.isArray(v)) { arrays++; if (v.length) filled = true; return; }
      if (v && typeof v === 'object') for (const k of Object.keys(v)) walk(v[k]);
    })(obj);
    return arrays > 0 && !filled;
  }

  /* The sync decision. base = what this device last agreed with Drive ({version, hash}) or null.
     remote = Drive file metadata or null. Returns one of:
     'noop' | 'push' | 'pull' | 'conflict' | 'first' (first sync on this device with data on both sides: compare contents).
     A Drive copy that disappeared (deleted elsewhere) is simply pushed again. */
  function decide({ base, remote, localHash, localEmpty }) {
    if (!remote) {
      if (localEmpty && (!base || base.hash === localHash)) return 'noop';
      return 'push';
    }
    if (!base) return localEmpty ? 'pull' : 'first';
    const localChanged = base.hash !== localHash;
    const remoteChanged = String(remote.version) !== String(base.version);
    if (!localChanged && !remoteChanged) return 'noop';
    if (localChanged && !remoteChanged) return 'push';
    if (!localChanged && remoteChanged) return 'pull';
    return 'conflict';
  }

  function deviceLabel(ua = (root.navigator && navigator.userAgent) || '') {
    const os = /iPad/.test(ua) || (/Macintosh/.test(ua) && root.navigator && navigator.maxTouchPoints > 1) ? 'iPad'
      : /iPhone/.test(ua) ? 'iPhone' : /Android/.test(ua) ? (/Mobile/.test(ua) ? 'Android phone' : 'Android tablet')
      : /Macintosh/.test(ua) ? 'Mac' : /Windows/.test(ua) ? 'Windows PC' : /CrOS/.test(ua) ? 'Chromebook' : /Linux/.test(ua) ? 'Linux PC' : 'Device';
    const br = /Edg\//.test(ua) ? 'Edge' : /SamsungBrowser/.test(ua) ? 'Samsung Internet' : /Firefox|FxiOS/.test(ua) ? 'Firefox'
      : /Chrome|CriOS/.test(ua) ? 'Chrome' : /Safari/.test(ua) ? 'Safari' : '';
    return br ? os + ' · ' + br : os;
  }

  function isIOS() {
    if (!root.navigator) return false;
    const ua = navigator.userAgent || '';
    return /iPad|iPhone|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1);
  }
  function isStandalone() {
    try { return !!(root.navigator && navigator.standalone) || root.matchMedia('(display-mode: standalone)').matches || root.matchMedia('(display-mode: fullscreen)').matches; }
    catch (e) { return false; }
  }

  /* ---------- Strings: English by default; register({ locale: 'pt-PT' }) or register({ strings: { 'English text': '…' } }) ---------- */
  const LOCALES = {
    'pt-PT': {
      'Sync': 'Sincronizar', "Sync isn't set up yet": 'A sincronização ainda não está configurada',
      'Sync off': 'Sinc. desligada', 'Google Drive sync is off': 'A sincronização com o Google Drive está desligada',
      'Connecting…': 'A ligar…', 'Connecting to Google Drive…': 'A ligar ao Google Drive…',
      'Syncing…': 'A sincronizar…', 'Syncing with Google Drive…': 'A sincronizar com o Google Drive…',
      'Saving…': 'A guardar…', 'Changes will sync in a moment': 'As alterações vão ser sincronizadas daqui a pouco',
      'Offline': 'Sem ligação', "Offline: changes are kept and will sync when you're back online": 'Sem ligação: as alterações ficam guardadas e são sincronizadas quando voltar a ter rede',
      'Resume sync': 'Retomar sincronização', 'Sync paused: tap to resume (Google access expired)': 'Sincronização em pausa: toque para retomar (o acesso à Google expirou)',
      'Choose version': 'Escolher versão', 'Two different versions: tap to choose which to keep': 'Há duas versões diferentes: toque para escolher qual manter',
      'Sync error': 'Erro de sincronização', 'Sync error: {msg}': 'Erro de sincronização: {msg}', 'tap for details': 'toque para ver detalhes',
      'Synced': 'Sincronizado', 'Sync on': 'Sinc. ligada', 'Synced {ago}': 'Sincronizado {ago}', 'Google Drive sync is on': 'A sincronização com o Google Drive está ligada',
      'Close': 'Fechar', 'Cancel': 'Cancelar', 'This app': 'Esta app', "this app's": 'desta app', 'your Drive': 'o seu Drive', 'another device': 'outro dispositivo',
      'This device and Drive both have data': 'Este dispositivo e o Drive têm dados',
      'Changed in two places': 'Alterado em dois sítios',
      '{title} already has data on this device, and your Google Drive has a saved copy too. Which one should both keep?': '{title} já tem dados neste dispositivo e o seu Google Drive também tem uma cópia guardada. Qual quer manter nos dois?',
      'This device and your Google Drive were both changed since the last sync. Pick the version to keep; the other one is replaced.': 'Este dispositivo e o seu Google Drive foram alterados desde a última sincronização. Escolha a versão a manter; a outra é substituída.',
      "Keep this device's version": 'Manter a versão deste dispositivo', 'Keep the Drive version': 'Manter a versão do Drive',
      'changed {when}': 'alterado a {when}', 'From {device}': 'De {device}',
      'Not sure? Close this, export a backup from the app first, then choose. Sync waits until you decide.': 'Na dúvida? Feche isto, exporte primeiro uma cópia de segurança na app e depois escolha. A sincronização espera pela sua decisão.',
      'Switch Google account?': 'Mudar de conta Google?',
      '{title} on this device was synced with <b>{from}</b>. You signed in as <b>{to}</b>.': '{title} neste dispositivo estava sincronizada com <b>{from}</b>. Iniciou sessão como <b>{to}</b>.',
      "To keep two people's data apart, switching <b>removes this app's data from this device</b> and then loads {to}'s copy from Drive, if there is one. {from}'s Drive copy isn't touched.": 'Para não misturar os dados de duas pessoas, mudar de conta <b>apaga os dados desta app neste dispositivo</b> e depois carrega a cópia de {to} no Drive, se existir. A cópia de {from} no Drive não é alterada.',
      'Switch and clear this device': 'Mudar e limpar este dispositivo',
      'Google Drive sync': 'Sincronização com o Google Drive',
      "Once it's set up, you'll be able to keep a copy of this app's data in your own Google Drive, so it survives reinstalling the app, clearing the browser or changing phone.": 'Quando estiver configurada, vai poder guardar uma cópia dos dados desta app no seu Google Drive, para não os perder ao reinstalar a app, limpar o navegador ou mudar de telemóvel.',
      "Your data stays on this device until then. Use the app's backup export to move it by hand.": 'Até lá, os dados ficam neste dispositivo. Use a exportação de cópia de segurança da app para os passar à mão.',
      'Keep a copy of {title} data in your own Google Drive, in a hidden app folder only these tools can open. It survives reinstalling, clearing the browser or changing phone, and keeps your devices in step.': 'Guarde uma cópia dos dados {title} no seu Google Drive, numa pasta oculta que só estas ferramentas conseguem abrir. Não se perde ao reinstalar, limpar o navegador ou mudar de telemóvel, e mantém os seus dispositivos iguais.',
      'Nothing is sent anywhere else. You can disconnect at any time.': 'Nada é enviado para mais lado nenhum. Pode desligar quando quiser.',
      'Connect Google Drive': 'Ligar ao Google Drive', "You're offline": 'Está sem ligação',
      'Last sync': 'Última sincronização', 'Not yet': 'Ainda não', 'Drive copy': 'Cópia no Drive', 'from {device}': 'de {device}', 'This device': 'Este dispositivo',
      'Choose which version to keep': 'Escolher a versão a manter',
      'Google gives these tools access for about an hour at a time. Your changes are kept on this device and sync as soon as you resume.': 'A Google dá acesso a estas ferramentas durante cerca de uma hora de cada vez. As suas alterações ficam guardadas neste dispositivo e são sincronizadas assim que retomar.',
      'Sync now': 'Sincronizar agora',
      'Reconnect automatically when the app opens': 'Voltar a ligar automaticamente ao abrir a app',
      'When the hour-long Google access has run out, the app briefly visits Google and comes straight back. Turn off to tap “Resume sync” instead.': 'Quando a hora de acesso à Google acaba, a app passa rapidamente pela Google e volta logo. Desligue para tocar em “Retomar sincronização” em vez disso.',
      'Disconnect': 'Desligar', 'Delete Drive copy': 'Apagar cópia no Drive',
      'Stored in the hidden app folder of {account}. To revoke access entirely, remove it in your Google Account under Security → Third-party connections.': 'Guardado na pasta oculta de apps de {account}. Para retirar o acesso por completo, remova-o na sua Conta Google em Segurança → Ligações a terceiros.',
      'Disconnect sync?': 'Desligar a sincronização?',
      'This app stops syncing on this device. Your data stays here, and the copy in Drive stays there.': 'Esta app deixa de sincronizar neste dispositivo. Os dados ficam aqui e a cópia no Drive fica lá.',
      'Delete the Drive copy?': 'Apagar a cópia no Drive?',
      "This deletes this app's copy from your Google Drive and stops syncing here. The data on this device isn't touched, but other devices will no longer get updates.": 'Isto apaga a cópia desta app do seu Google Drive e deixa de sincronizar aqui. Os dados neste dispositivo não são alterados, mas os outros dispositivos deixam de receber atualizações.',
      'Could not delete: reconnect and try again': 'Não foi possível apagar: volte a ligar e tente de novo',
      'Google sign-in failed: {error}': 'O início de sessão na Google falhou: {error}',
      'just now': 'agora mesmo', '{n} min ago': 'há {n} min', '{n} h ago': 'há {n} h', 'yesterday': 'ontem', '{n} days ago': 'há {n} dias',
      // errors that reach the screen
      'Not signed in': 'Sessão não iniciada', 'No connection': 'Sem ligação', 'Google access expired': 'O acesso à Google expirou',
      'Your Google Drive is full': 'O seu Google Drive está cheio', 'The Drive copy is not readable': 'Não é possível ler a cópia no Drive',
      'Drive has data from a newer version of this app. Reload the app to update it, then sync again.': 'O Drive tem dados de uma versão mais recente desta app. Recarregue a app para a atualizar e sincronize de novo.',
      'A photo is missing from the Drive copy': 'Falta uma foto na cópia do Drive', 'Reconnect first': 'Volte a ligar primeiro',
      "Couldn't reach Google": 'Não foi possível contactar a Google', 'The Google window was blocked. Tap again.': 'A janela da Google foi bloqueada. Toque de novo.',
      'Google sign-in was closed': 'O início de sessão na Google foi fechado', 'Google sign-in failed': 'O início de sessão na Google falhou', 'Something went wrong': 'Algo correu mal',
      // device names
      'Android phone': 'Telemóvel Android', 'Android tablet': 'Tablet Android', 'Windows PC': 'PC Windows', 'Linux PC': 'PC Linux', 'Device': 'Dispositivo',
    },
  };
  let LOCALE = 'en', OVERRIDE = {};
  function t(str, vars) {
    let out = Object.prototype.hasOwnProperty.call(OVERRIDE, str) ? OVERRIDE[str] : (LOCALES[LOCALE] && LOCALES[LOCALE][str]) || str;
    if (vars) out = out.replace(/\{(\w+)\}/g, (m, k) => (vars[k] == null ? '' : String(vars[k])));
    return out;
  }
  // Device labels are stored in English ("Mac · Chrome"); translate the parts when shown.
  const tDevice = (name) => String(name || '').split(' · ').map((x) => t(x)).join(' · ');

  function ago(ms, now = Date.now()) {
    const s = Math.max(0, Math.round((now - ms) / 1000));
    if (s < 45) return t('just now');
    const m = Math.round(s / 60);
    if (m < 60) return t('{n} min ago', { n: m });
    const h = Math.round(m / 60);
    if (h < 24) return t('{n} h ago', { n: h });
    const d = Math.round(h / 24);
    return d === 1 ? t('yesterday') : t('{n} days ago', { n: d });
  }
  function fmtDateTime(ms) {
    if (!ms) return '—';
    try { return new Intl.DateTimeFormat(LOCALE === 'en' ? undefined : LOCALE, { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }).format(new Date(ms)); }
    catch (e) { return new Date(ms).toLocaleString(); }
  }

  /* ================= Errors ================= */
  class SyncError extends Error {
    constructor(kind, message, extra) { super(message); this.name = 'SyncError'; this.kind = kind; Object.assign(this, extra || {}); }
  }

  /* ================= Storage wrapper ================= */
  function makeStore(ls) {
    return {
      get(k, fb) { try { const v = ls.getItem(k); return v == null ? fb : JSON.parse(v); } catch (e) { return fb; } },
      set(k, v) { try { ls.setItem(k, JSON.stringify(v)); return true; } catch (e) { return false; } },
      del(k) { try { ls.removeItem(k); } catch (e) { /* ignore */ } },
      keys() { try { return Object.keys(ls); } catch (e) { return []; } },
    };
  }

  /* ================= Token store (shared by every app on this origin) ================= */
  function makeTokens(store, now) {
    const all = () => store.get(K.tokens, {}) || {};
    return {
      /* A valid token for this account (or the newest valid one when id is omitted) with every scope in `scopes`. */
      get(accountId, scopes = []) {
        const t = all(), cands = accountId ? [t[accountId]] : Object.values(t).sort((a, b) => b.expires_at - a.expires_at);
        for (const tok of cands) {
          if (!tok || !tok.access_token || tok.expires_at <= now() + 60e3) continue;
          const have = String(tok.scope || '').split(/\s+/);
          if (scopes.every((s) => have.includes(s))) return tok;
        }
        return null;
      },
      put(accountId, tok) { const t = all(); t[accountId || '_new'] = tok; store.set(K.tokens, t); },
      move(from, to) { const t = all(); if (t[from]) { t[to] = { ...t[from], account: to }; delete t[from]; store.set(K.tokens, t); } },
      drop(accountId, accessToken) {
        const t = all();
        for (const id of Object.keys(t)) if ((!accountId || id === accountId) && (!accessToken || t[id].access_token === accessToken)) delete t[id];
        store.set(K.tokens, t);
      },
      clear() { store.del(K.tokens); },
      raw: all,
    };
  }

  /* Parses "#access_token=…&expires_in=…&scope=…&state=…" (or ?error=…). */
  function parseAuthResponse(hash) {
    const p = new URLSearchParams(String(hash || '').replace(/^[#?]/, ''));
    if (!p.get('state') || (!p.get('access_token') && !p.get('error'))) return null;
    return { access_token: p.get('access_token'), expires_in: +p.get('expires_in') || 3600, scope: p.get('scope') || '', state: p.get('state'), error: p.get('error') };
  }

  /* ================= Drive client ================= */
  function makeDrive({ fetch: f, token, onUnauthorized, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), retries = 2 }) {
    async function call(url, init = {}, kind = 'json') {
      for (let attempt = 0; ; attempt++) {
        const tok = token();
        if (!tok) throw new SyncError('auth', 'Not signed in');
        let res;
        try {
          res = await f(url, { ...init, headers: { ...(init.headers || {}), Authorization: 'Bearer ' + tok } });
        } catch (e) {
          throw new SyncError('offline', 'No connection');
        }
        if (res.status === 401) { onUnauthorized && onUnauthorized(tok); throw new SyncError('auth', 'Google access expired', { status: 401 }); }
        if (res.ok) {
          if (kind === 'none' || res.status === 204) return null;
          return kind === 'blob' ? res.blob() : kind === 'text' ? res.text() : res.json();
        }
        let reason = '', message = '';
        try { const j = await res.json(); reason = j.error && j.error.errors && j.error.errors[0] && j.error.errors[0].reason || ''; message = j.error && j.error.message || ''; } catch (e) { /* not JSON */ }
        if (res.status === 404) throw new SyncError('notfound', message || 'Not found', { status: 404 });
        if (reason === 'storageQuotaExceeded') throw new SyncError('quota', 'Your Google Drive is full', { status: res.status });
        const transient = res.status === 429 || res.status >= 500 || /rateLimitExceeded|userRateLimitExceeded|backendError/.test(reason);
        if (transient && attempt < retries) { await sleep(1000 * 2 ** attempt + Math.floor(Math.random() * 400)); continue; }
        throw new SyncError(transient ? 'transient' : 'http', message || ('Google Drive error ' + res.status), { status: res.status, reason });
      }
    }
    function multipart(meta, body, type) {
      const b = 'tuna' + Math.random().toString(36).slice(2);
      const blob = new Blob([
        `--${b}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(meta)}\r\n--${b}\r\nContent-Type: ${type}\r\n\r\n`,
        body, `\r\n--${b}--`,
      ]);
      return { body: blob, headers: { 'Content-Type': 'multipart/related; boundary=' + b } };
    }
    const FIELDS = 'id,name,version,modifiedTime,size,appProperties';
    return {
      async about() {
        const j = await call(`${API}/about?fields=${encodeURIComponent('user(displayName,emailAddress,permissionId)')}`);
        const u = j.user || {};
        return { id: u.permissionId || u.emailAddress, email: u.emailAddress || '', name: u.displayName || '' };
      },
      async list(app) {
        const q = `'appDataFolder' in parents and trashed = false and appProperties has { key='tunaApp' and value='${String(app).replace(/'/g, "\\'")}' }`;
        let files = [], pageToken = '';
        do {
          const url = `${API}/files?spaces=appDataFolder&pageSize=1000&q=${encodeURIComponent(q)}&fields=${encodeURIComponent('nextPageToken,files(' + FIELDS + ')')}` + (pageToken ? '&pageToken=' + encodeURIComponent(pageToken) : '');
          const j = await call(url);
          files = files.concat(j.files || []);
          pageToken = j.nextPageToken || '';
        } while (pageToken);
        return files;
      },
      download(id, kind = 'json') { return call(`${API}/files/${encodeURIComponent(id)}?alt=media`, {}, kind); },
      create(meta, body, type = 'application/json') {
        const m = multipart({ ...meta, parents: ['appDataFolder'] }, body, type);
        return call(`${UPLOAD}/files?uploadType=multipart&fields=${FIELDS}`, { method: 'POST', body: m.body, headers: m.headers });
      },
      update(id, meta, body, type = 'application/json') {
        const m = multipart(meta, body, type);
        return call(`${UPLOAD}/files/${encodeURIComponent(id)}?uploadType=multipart&fields=${FIELDS}`, { method: 'PATCH', body: m.body, headers: m.headers });
      },
      async remove(id) {
        try { await call(`${API}/files/${encodeURIComponent(id)}`, { method: 'DELETE' }, 'none'); }
        catch (e) { if (e.kind !== 'notfound') throw e; }
      },
    };
  }

  async function pool(items, n, fn) {
    const queue = items.slice(); const workers = [];
    for (let i = 0; i < Math.min(n, queue.length); i++) workers.push((async () => { while (queue.length) await fn(queue.shift()); })());
    await Promise.all(workers);
  }

  /* ================= Sync engine (one per registered app) =================
     deps: { fetch, store, tokens, now, online(), ui: { askConflict(info), confirmSwitch(info) }, auth: { request(scopes, opts) } } */
  function createEngine(opts, deps) {
    const app = opts.app;
    const store = deps.store, tokens = deps.tokens, now = deps.now || Date.now;
    const listeners = new Set();
    let state = Object.assign({ connected: false, account: null, base: null, fileId: null, localChangedAt: 0, lastSyncAt: 0, lastError: '' }, store.get(K.app(app), {}));
    let status = { state: deps.configured ? (state.connected ? 'idle' : 'off') : 'unconfigured' };
    let running = null, again = false, retryTimer = null, lastCheck = 0, conflictInfo = null;

    const save = () => store.set(K.app(app), state);
    function setStatus(s, extra) {
      status = { state: s, ...(extra || {}) };
      for (const fn of listeners) { try { fn(api.status()); } catch (e) { /* listener errors don't break sync */ } }
    }
    const deviceId = () => { let d = store.get(K.device, null); if (!d) { d = { id: Math.random().toString(36).slice(2) + now().toString(36), name: deviceLabel() }; store.set(K.device, d); } return d; };
    const token = () => { const t = tokens.get(state.account && state.account.id, [SCOPES.drive]); return t && t.access_token; };
    const drive = makeDrive({
      fetch: deps.fetch, token, sleep: deps.sleep,
      onUnauthorized: (tok) => tokens.drop(null, tok),
    });

    const summarize = (data) => { try { return opts.summarize ? String(opts.summarize(data) || '') : ''; } catch (e) { return ''; } };
    const emptyCheck = (data) => { try { return opts.isEmpty ? !!opts.isEmpty(data) : isEmptyDefault(data); } catch (e) { return false; } };

    async function readLocal() {
      const data = await opts.exportData();
      const enc = await encodeBlobs(data);
      return { data, enc, hash: await sha256(stableStringify(enc.json)), empty: emptyCheck(data) };
    }

    async function fetchRemote(files) {
      const main = files.find((f) => f.appProperties && f.appProperties.kind === 'data');
      return main || null;
    }

    async function push(local, files, remoteMain) {
      const remoteBlobs = new Map(files.filter((f) => f.appProperties && f.appProperties.kind === 'blob').map((f) => [f.appProperties.h, f]));
      const missing = [...local.enc.blobs.keys()].filter((h) => !remoteBlobs.has(h));
      await pool(missing, 3, async (h) => {
        const b = local.enc.blobs.get(h);
        const f = await drive.create({ name: `${app}.blob.${h.slice(0, 16)}`, appProperties: { tunaApp: app, kind: 'blob', h } }, b, b.type || 'application/octet-stream');
        remoteBlobs.set(h, f);
      });
      const dev = deviceId();
      const updatedAt = new Date(state.localChangedAt || now()).toISOString();
      const envelope = {
        format: 'tuna-sync/1', app, schemaVersion: opts.schemaVersion || 1, updatedAt, savedAt: new Date(now()).toISOString(),
        deviceId: dev.id, deviceName: dev.name, summary: summarize(local.data), blobs: [...local.enc.blobs.keys()], data: local.enc.json,
      };
      const meta = { name: `${app}.json`, appProperties: { tunaApp: app, kind: 'data', updatedAt, device: dev.name.slice(0, 60) } };
      const body = JSON.stringify(envelope);
      const res = remoteMain ? await drive.update(remoteMain.id, meta, body) : await drive.create(meta, body);
      // Remove photos/blobs that nothing refers to any more.
      const keep = new Set(local.enc.blobs.keys());
      const stale = [...remoteBlobs.entries()].filter(([h]) => !keep.has(h)).map(([, f]) => f);
      await pool(stale, 3, (f) => drive.remove(f.id).catch(() => {}));
      state.fileId = res.id;
      state.localChangedAt = 0;
      state.base = { version: String(res.version), hash: local.hash, updatedAt, device: dev.name };
      state.lastSyncAt = now();
      save();
      return 'pushed';
    }

    async function downloadEnvelope(remoteMain) {
      const env = await drive.download(remoteMain.id, 'json');
      if (!env || env.format !== 'tuna-sync/1' || env.app !== app) throw new SyncError('http', 'The Drive copy is not readable');
      return env;
    }

    async function pull(local, files, remoteMain, env) {
      env = env || await downloadEnvelope(remoteMain);
      if ((env.schemaVersion || 1) > (opts.schemaVersion || 1)) {
        throw new SyncError('newer', 'Drive has data from a newer version of this app. Reload the app to update it, then sync again.');
      }
      const blobFiles = new Map(files.filter((f) => f.appProperties && f.appProperties.kind === 'blob').map((f) => [f.appProperties.h, f]));
      const data = await decodeBlobs(env.data, async (h) => {
        if (local && local.enc.blobs.has(h)) return local.enc.blobs.get(h); // unchanged photo: reuse, don't download
        const f = blobFiles.get(h);
        if (!f) throw new SyncError('http', 'A photo is missing from the Drive copy');
        return drive.download(f.id, 'blob');
      });
      await opts.importData(data, { schemaVersion: env.schemaVersion || 1, updatedAt: env.updatedAt, deviceName: env.deviceName });
      const after = await readLocal(); // re-read: the app may normalise what it imported
      state.fileId = remoteMain.id;
      state.base = { version: String(remoteMain.version), hash: after.hash, updatedAt: env.updatedAt, device: env.deviceName };
      state.localChangedAt = 0;
      state.lastSyncAt = now();
      save();
      return 'pulled';
    }

    async function resolveConflict(kind, local, files, remoteMain) {
      const env = await downloadEnvelope(remoteMain);
      const remoteHash = await sha256(stableStringify(env.data));
      if (remoteHash === local.hash) { // same content on both sides: nothing to choose
        state.base = { version: String(remoteMain.version), hash: local.hash, updatedAt: env.updatedAt, device: env.deviceName };
        state.lastSyncAt = now(); save();
        return 'same';
      }
      conflictInfo = {
        first: kind === 'first',
        local: { changedAt: state.localChangedAt || null, summary: summarize(local.data), device: deviceId().name },
        remote: { changedAt: Date.parse(env.updatedAt) || null, savedAt: Date.parse(env.savedAt) || null, summary: env.summary || '', device: env.deviceName || t('another device') },
        account: state.account,
      };
      setStatus('conflict', { conflict: conflictInfo });
      const choice = deps.ui && deps.ui.askConflict ? await deps.ui.askConflict(conflictInfo, opts) : null;
      if (choice === 'local') { conflictInfo = null; return push(local, files, remoteMain); }
      if (choice === 'remote') { conflictInfo = null; return pull(local, files, remoteMain, env); }
      return 'conflict';
    }

    async function runOnce(reason) {
      if (!deps.configured) { setStatus('unconfigured'); return 'unconfigured'; }
      if (!state.connected) { setStatus('off'); return 'off'; }
      if (!deps.online()) { setStatus('offline'); return 'offline'; }
      if (!token()) { setStatus('paused', { reason: 'expired' }); return 'paused'; }
      setStatus('syncing');
      const files = await drive.list(app);
      const remoteMain = await fetchRemote(files);
      const local = await readLocal();
      const action = decide({ base: state.base, remote: remoteMain, localHash: local.hash, localEmpty: local.empty });
      let result = 'noop';
      if (action === 'push') result = await push(local, files, remoteMain);
      else if (action === 'pull') result = await pull(local, files, remoteMain);
      else if (action === 'conflict' || action === 'first') result = await resolveConflict(action, local, files, remoteMain);
      else { state.lastSyncAt = now(); if (!state.base) state.base = { version: null, hash: local.hash }; save(); }
      lastCheck = now();
      if (result !== 'conflict') { state.lastError = ''; save(); setStatus('synced', { result }); }
      return result;
    }

    async function sync(reason = 'manual') {
      if (running) { again = true; return running; }
      clearTimeout(retryTimer);
      running = (async () => {
        let result;
        try {
          do { again = false; result = await runOnce(reason); } while (again && result !== 'conflict' && result !== 'paused');
        } catch (e) {
          result = handleError(e);
        } finally {
          running = null;
        }
        return result;
      })();
      return running;
    }

    function handleError(e) {
      const kind = e && e.kind;
      if (kind === 'offline') { setStatus('offline'); return 'offline'; }
      if (kind === 'auth') { setStatus('paused', { reason: 'expired' }); return 'paused'; }
      const msg = (e && e.message) || 'Something went wrong';
      state.lastError = msg; save();
      setStatus('error', { error: msg, kind });
      if (kind === 'transient' || kind === 'notfound') retryTimer = setTimeout(() => sync('retry'), 60e3);
      return 'error';
    }

    const debounced = debounce(() => sync('changed'), opts.debounceMs ?? DEBOUNCE_MS);

    async function connect({ interactive = true } = {}) {
      if (!deps.configured) { setStatus('unconfigured'); return 'unconfigured'; }
      setStatus('connecting');
      let tok;
      try {
        tok = await deps.auth.request([SCOPES.drive], { interactive, app, hint: state.account && state.account.email, connect: true, purpose: 'sync' });
      } catch (e) {
        setStatus(state.connected ? 'paused' : 'off', { error: e && e.message });
        return 'cancelled';
      }
      if (!tok) { setStatus(state.connected ? 'paused' : 'off'); return 'cancelled'; }
      return afterToken(tok);
    }

    /* Called with a fresh token from the popup or a redirect return. Works out the account, handles switching. */
    async function afterToken(tok, { connect = true } = {}) {
      let account;
      try {
        const temp = makeDrive({ fetch: deps.fetch, token: () => tok.access_token, sleep: deps.sleep });
        account = await temp.about();
      } catch (e) {
        return handleError(e);
      }
      tokens.put(account.id, { ...tok, account: account.id });
      tokens.drop('_new');
      if (state.account && state.account.id !== account.id && (state.base || state.connected)) {
        const ok = deps.ui && deps.ui.confirmSwitch ? await deps.ui.confirmSwitch({ from: state.account, to: account }, opts) : false;
        if (!ok) { setStatus(state.connected ? 'paused' : 'off'); return 'cancelled'; }
        if (opts.clearData) await opts.clearData(); else await opts.importData(null, { cleared: true });
        state = { connected: false, account: null, base: null, fileId: null, localChangedAt: 0, lastSyncAt: 0, lastError: '' };
      }
      state.account = account;
      if (connect) state.connected = true;
      save();
      return state.connected ? sync('connect') : 'ok';
    }

    const api = {
      app,
      status() {
        return { ...status, app, connected: state.connected, account: state.account, lastSyncAt: state.lastSyncAt, base: state.base, lastError: state.lastError, conflict: conflictInfo };
      },
      on(fn) { listeners.add(fn); return () => listeners.delete(fn); },
      changed() {
        state.localChangedAt = now(); save();
        if (!state.connected || !deps.configured) return;
        if (!deps.online()) { setStatus('offline'); return; }
        if (status.state !== 'paused' && status.state !== 'conflict') setStatus('pending');
        debounced();
      },
      sync, connect, afterToken,
      flush() { if (debounced.pending()) { debounced.cancel(); return sync('flush'); } return null; },
      maybeResume() { if (state.connected && now() - lastCheck > RESUME_CHECK_MS && status.state !== 'conflict') return sync('resume'); return null; },
      async disconnect({ deleteRemote = false } = {}) {
        debounced.cancel();
        if (deleteRemote && token()) {
          const files = await drive.list(app);
          await pool(files, 3, (f) => drive.remove(f.id));
        }
        state.connected = false;
        if (deleteRemote) { state.base = null; state.fileId = null; }
        save();
        setStatus('off');
      },
      async deleteRemote() {
        if (!token()) throw new SyncError('auth', 'Reconnect first');
        const files = await drive.list(app);
        await pool(files, 3, (f) => drive.remove(f.id));
        state.base = null; state.fileId = null; save();
        return files.length;
      },
      async chooseConflict(choice) { // from the chip, after the dialog was dismissed
        if (!conflictInfo) return sync('manual');
        conflictInfo = null;
        const files = await drive.list(app);
        const remoteMain = await fetchRemote(files);
        const local = await readLocal();
        try {
          const r = choice === 'local' ? await push(local, files, remoteMain) : await pull(local, files, remoteMain);
          setStatus('synced', { result: r });
          return r;
        } catch (e) { return handleError(e); }
      },
      _state: () => state,
      _drive: drive,
    };
    return api;
  }

  /* ================= Browser runtime: config, auth, UI ================= */
  if (typeof document === 'undefined') {
    root.TunaSync = { version: VERSION, SCOPES, _test: { stableStringify, sha256, debounce, encodeBlobs, decodeBlobs, blobRefs, blobToBase64, base64ToBlob, isEmptyDefault, decide, deviceLabel, parseAuthResponse, makeDrive, makeTokens, makeStore, createEngine, SyncError, K } };
    return;
  }

  const script = document.currentScript;
  const BASE = script && script.src ? new URL('.', script.src).href : new URL('/sync/v1/', location.href).href;
  const store = makeStore(root.localStorage);
  const tokens = makeTokens(store, Date.now);
  const online = () => navigator.onLine !== false;
  let config = { GOOGLE_CLIENT_ID: '', REDIRECT_URIS: {} };
  const configReady = import(BASE + 'config.js').then((m) => { config = { ...config, ...m }; }, () => { /* offline and not cached: sync stays off */ });
  const configured = () => !!config.GOOGLE_CLIENT_ID;
  const prefs = () => ({ autoResume: true, ...store.get(K.prefs, {}) });
  const engines = new Map();
  let primary = null;

  function redirectUri() {
    const fixed = config.REDIRECT_URIS && config.REDIRECT_URIS[location.origin];
    return fixed || location.origin + location.pathname.replace(/index\.html$/, '');
  }

  /* ---------- Redirect flow (iPhone/iPad, and the silent reconnect) ---------- */
  function startRedirect(scopes, { silent = false, hint = '', app = '', purpose = 'sync' } = {}) {
    const state = Math.random().toString(36).slice(2) + Date.now().toString(36);
    const ret = location.href.replace(/#.*$/, '');
    store.set(K.pending, { state, return: ret, app, scopes, silent, purpose, at: Date.now() });
    const p = new URLSearchParams({
      client_id: config.GOOGLE_CLIENT_ID, redirect_uri: redirectUri(), response_type: 'token',
      scope: scopes.join(' '), include_granted_scopes: 'true', state,
    });
    if (silent) p.set('prompt', 'none');
    if (hint) p.set('login_hint', hint);
    location.assign(AUTH_URL + '?' + p.toString());
    return new Promise(() => {}); // the page is leaving
  }

  /* Picks up the result of a redirect: either this page is the redirect URI (#access_token=… in the URL),
     or callback.html stored it and sent us back. Returns { ok, token, pending } or null. */
  function takeRedirectResult() {
    const pending = store.get(K.pending, null);
    const fromUrl = parseAuthResponse(location.hash);
    let r = null;
    if (fromUrl && pending && fromUrl.state === pending.state) {
      history.replaceState(null, '', location.href.replace(/#.*$/, ''));
      r = fromUrl.error ? { ok: false, error: fromUrl.error } : { ok: true, token: { access_token: fromUrl.access_token, expires_at: Date.now() + fromUrl.expires_in * 1000, scope: fromUrl.scope } };
      if (r.ok) tokens.put('_new', r.token);
    } else {
      const saved = store.get(K.result, null);
      if (saved && pending && saved.state === pending.state && Date.now() - saved.at < 5 * 60e3) {
        r = saved.ok ? { ok: true, token: tokens.raw()._new || null } : { ok: false, error: saved.error };
      }
    }
    if (!r) return null;
    store.del(K.result); store.del(K.pending);
    r.pending = pending;
    if (!r.ok && pending && pending.silent) store.set(K.prefs, { ...store.get(K.prefs, {}), silentGuardUntil: Date.now() + SILENT_GUARD_MS });
    return r;
  }
  const redirectResult = takeRedirectResult();

  /* ---------- Popup flow (GIS token client) ---------- */
  let gisPromise = null;
  function loadGIS() {
    if (root.google && google.accounts && google.accounts.oauth2) return Promise.resolve();
    if (!gisPromise) {
      gisPromise = new Promise((resolve, reject) => {
        const s = document.createElement('script');
        s.src = GIS_SRC; s.async = true;
        s.onload = () => resolve(); s.onerror = () => { gisPromise = null; reject(new SyncError('offline', "Couldn't reach Google")); };
        document.head.appendChild(s);
      });
    }
    return gisPromise;
  }
  // Until the redirect URIs are registered in the OAuth client (config.REDIRECT_READY), never leave the page:
  // a redirect to an unregistered URI strands the user on Google's redirect_uri_mismatch error page.
  const redirectReady = () => config.REDIRECT_READY === true;
  const usePopup = () => !redirectReady() || (config.FLOW || 'auto') === 'popup' || ((config.FLOW || 'auto') === 'auto' && !isIOS());

  function popupToken(scopes, hint) {
    return new Promise((resolve, reject) => {
      const client = google.accounts.oauth2.initTokenClient({
        client_id: config.GOOGLE_CLIENT_ID, scope: scopes.join(' '), include_granted_scopes: true, prompt: '',
        ...(hint ? { login_hint: hint } : {}),
        callback: (r) => {
          if (r && r.access_token) resolve({ access_token: r.access_token, expires_at: Date.now() + (+r.expires_in || 3600) * 1000, scope: r.scope || scopes.join(' ') });
          else reject(new SyncError('auth', (r && (r.error_description || r.error)) || 'Google sign-in failed'));
        },
        error_callback: (e) => reject(new SyncError('auth', e && e.type === 'popup_failed_to_open' ? 'The Google window was blocked. Tap again.' : 'Google sign-in was closed')),
      });
      client.requestAccessToken();
    });
  }

  /* Get a token with these scopes. interactive=false only returns a stored one. */
  async function requestToken(scopes, { interactive = true, hint = '', app = '', connect = false, accountId = null, purpose = 'sync' } = {}) {
    await configReady;
    if (!configured()) return null;
    const have = tokens.get(accountId, scopes);
    if (have && !connect) return have;
    if (!interactive) return null;
    if (!online()) throw new SyncError('offline', "You're offline");
    if (usePopup()) {
      await loadGIS();
      return popupToken(scopes, hint);
    }
    return startRedirect(scopes, { hint, app, purpose });
  }

  /* Silent reconnect: a full-page hop to Google with prompt=none. Only at start-up, when online, at most once per guard window. */
  async function maybeSilentReconnect(engine) {
    await configReady;
    if (!configured() || !redirectReady()) return false;
    const st = engine._state();
    const p = prefs();
    if (!st.connected || !st.account || !p.autoResume || (p.silentGuardUntil || 0) > Date.now() || redirectResult) return false;
    if (tokens.get(st.account.id, [SCOPES.drive])) return false;
    if (!online()) return false;
    try { // make sure Google is reachable, so an installed app never lands on a browser error page
      const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), 2500);
      await fetch('https://accounts.google.com/generate_204', { mode: 'no-cors', cache: 'no-store', signal: ctl.signal });
      clearTimeout(t);
    } catch (e) { return false; }
    store.set(K.prefs, { ...store.get(K.prefs, {}), silentGuardUntil: Date.now() + 10 * 60e3 }); // never loop
    startRedirect([SCOPES.drive], { silent: true, hint: st.account.email, app: engine.app, purpose: 'sync' });
    return true;
  }

  /* ---------- UI ---------- */
  const ICONS = {
    cloud: '<path d="M17.5 19a4.5 4.5 0 1 0-1.4-8.8A6 6 0 0 0 4.5 12.5 3.5 3.5 0 0 0 6.5 19z"/>',
    check: '<path d="M17.5 19a4.5 4.5 0 1 0-1.4-8.8A6 6 0 0 0 4.5 12.5 3.5 3.5 0 0 0 6.5 19z"/><path d="m9 14.5 2 2 4-4"/>',
    off: '<path d="M17.5 19H6.5a3.5 3.5 0 0 1-2-6.4 6 6 0 0 1 2.3-4.4"/><path d="M10.4 6.6a6 6 0 0 1 5.7 3.6 4.5 4.5 0 0 1 4.7 7"/><path d="m3 3 18 18"/>',
    sync: '<path d="M20 11a8 8 0 0 0-14.9-3.5M4 4v3.5h3.5"/><path d="M4 13a8 8 0 0 0 14.9 3.5M20 20v-3.5h-3.5"/>',
    alert: '<path d="M17.5 19a4.5 4.5 0 1 0-1.4-8.8A6 6 0 0 0 4.5 12.5 3.5 3.5 0 0 0 6.5 19z"/><path d="M12 11v3M12 16.5v.01"/>',
    x: '<path d="M18 6 6 18M6 6l12 12"/>',
  };
  const svg = (name, cls = 'ts-i') => `<svg class="${cls}" viewBox="0 0 24 24" aria-hidden="true">${ICONS[name]}</svg>`;
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  function describe(s) {
    const last = s.lastSyncAt ? ago(s.lastSyncAt) : '';
    switch (s.state) {
      case 'unconfigured': return { icon: 'off', tone: 'muted', short: t('Sync'), label: t("Sync isn't set up yet") };
      case 'off': return { icon: 'off', tone: 'muted', short: t('Sync off'), label: t('Google Drive sync is off') };
      case 'connecting': return { icon: 'sync', tone: 'busy', short: t('Connecting…'), label: t('Connecting to Google Drive…') };
      case 'syncing': return { icon: 'sync', tone: 'busy', short: t('Syncing…'), label: t('Syncing with Google Drive…') };
      case 'pending': return { icon: 'sync', tone: 'busy', short: t('Saving…'), label: t('Changes will sync in a moment') };
      case 'offline': return { icon: 'off', tone: 'warn', short: t('Offline'), label: t("Offline: changes are kept and will sync when you're back online") };
      case 'paused': return { icon: 'alert', tone: 'warn', short: t('Resume sync'), label: t('Sync paused: tap to resume (Google access expired)') };
      case 'conflict': return { icon: 'alert', tone: 'warn', short: t('Choose version'), label: t('Two different versions: tap to choose which to keep') };
      case 'error': return { icon: 'alert', tone: 'err', short: t('Sync error'), label: t('Sync error: {msg}', { msg: t(s.error || s.lastError || 'tap for details') }) };
      case 'synced': case 'idle': default:
        return s.connected ? { icon: 'check', tone: 'ok', short: last ? t('Synced') : t('Sync on'), label: last ? t('Synced {ago}', { ago: last }) : t('Google Drive sync is on') } : { icon: 'off', tone: 'muted', short: t('Sync off'), label: t('Google Drive sync is off') };
    }
  }

  let cssDone = false;
  function injectCSS() {
    if (cssDone) return; cssDone = true;
    const st = document.createElement('style');
    st.id = 'tuna-sync-css';
    st.textContent = `
.ts-chip{--ts-dot:var(--faint,#8a94a0);position:relative;display:inline-flex;align-items:center;justify-content:center;gap:7px;height:44px;min-width:44px;padding:0 11px;border-radius:12px;flex:none;border:1px solid var(--border,#d7dde3);background:var(--surface,#fff);color:var(--muted,#4b5563);box-shadow:var(--shadow,none);font:600 14px/1 var(--sans,system-ui,sans-serif);cursor:pointer}
.ts-chip:hover{color:var(--text,#111);border-color:var(--border-strong,#b8c2cc)}
.ts-chip .ts-i{width:20px;height:20px}
.ts-chip .ts-lbl{display:none;white-space:nowrap}
.ts-chip::after{content:"";position:absolute;top:8px;right:8px;width:8px;height:8px;border-radius:50%;background:var(--ts-dot);box-shadow:0 0 0 2px var(--surface,#fff)}
.ts-chip[data-tone=ok]{--ts-dot:var(--ok,#059669)}.ts-chip[data-tone=warn]{--ts-dot:var(--warn,#d97706);color:var(--warn,#b45309)}.ts-chip[data-tone=err]{--ts-dot:var(--danger,#dc2626);color:var(--danger,#b91c1c)}.ts-chip[data-tone=busy]{--ts-dot:var(--accent,#2563eb)}.ts-chip[data-tone=muted]::after{display:none}
.ts-chip[data-tone=busy] .ts-i{animation:ts-spin 1.1s linear infinite}
@media (prefers-reduced-motion:reduce){.ts-chip[data-tone=busy] .ts-i{animation:none}}
@keyframes ts-spin{to{transform:rotate(360deg)}}
@media (min-width:900px){.ts-chip .ts-lbl{display:inline}.ts-chip::after{position:static;order:-1;box-shadow:none;width:7px;height:7px}.ts-chip[data-tone=muted]::after{display:none}}
.ts-i{width:20px;height:20px;flex:none;fill:none;stroke:currentColor;stroke-width:2;stroke-linecap:round;stroke-linejoin:round}
dialog.ts-dlg{border:0;padding:0;margin:auto auto 0;width:100%;max-width:100%;height:fit-content;max-height:calc(100% - 24px);border-radius:22px 22px 0 0;background:var(--surface,#fff);color:var(--text,#111);box-shadow:var(--shadow-lg,0 14px 40px rgba(0,0,0,.25));overflow:hidden;font:15px/1.45 var(--sans,system-ui,sans-serif)}
dialog.ts-dlg[open]{display:flex;flex-direction:column}
dialog.ts-dlg::backdrop{background:rgba(6,14,22,.55)}
.ts-head{display:flex;align-items:center;gap:10px;padding:14px 12px 10px 18px;border-bottom:1px solid var(--border,#e5e7eb)}
.ts-head h2{flex:1;margin:0;font-size:18px;letter-spacing:-.01em}
.ts-x{display:inline-grid;place-items:center;width:44px;height:44px;border-radius:12px;border:0;background:transparent;color:var(--muted,#555);cursor:pointer}
.ts-body{padding:16px 18px calc(18px + env(safe-area-inset-bottom));overflow-y:auto}
.ts-status{display:flex;gap:12px;align-items:center;padding:12px 14px;border-radius:14px;background:var(--surface-2,#f1f4f7);margin-bottom:14px}
.ts-status .ts-i{width:26px;height:26px}
.ts-status[data-tone=ok]{color:var(--ok,#047857)}.ts-status[data-tone=warn]{color:var(--warn,#b45309)}.ts-status[data-tone=err]{color:var(--danger,#b91c1c)}.ts-status[data-tone=busy]{color:var(--accent,#2563eb)}
.ts-status b{display:block;color:var(--text,#111)}.ts-status span{font-size:13px;color:var(--muted,#555)}
.ts-facts{display:grid;grid-template-columns:auto 1fr;gap:6px 14px;margin:0 0 14px;font-size:14px}
.ts-facts dt{color:var(--faint,#6b7280);font-weight:600}.ts-facts dd{margin:0;overflow-wrap:anywhere}
.ts-p{margin:0 0 12px;color:var(--muted,#555);font-size:14px}
.ts-btns{display:flex;flex-wrap:wrap;gap:8px;margin-top:6px}
.ts-btn{display:inline-flex;align-items:center;justify-content:center;gap:7px;min-height:44px;padding:0 15px;border-radius:12px;border:1px solid var(--border-strong,#c3cfda);background:var(--surface,#fff);color:var(--text,#111);font:600 15px/1 var(--sans,system-ui,sans-serif);cursor:pointer;flex:1 1 140px}
.ts-btn:hover{background:var(--surface-2,#f1f4f7)}
.ts-btn.ts-primary{background:var(--accent,#2563eb);border-color:var(--accent,#2563eb);color:var(--accent-ink,#fff)}
.ts-btn.ts-danger{color:var(--danger,#b91c1c)}
.ts-btn[disabled]{opacity:.55;cursor:default}
.ts-switch{display:flex;align-items:flex-start;gap:12px;margin:14px 0 4px;cursor:pointer;font-size:14px}
.ts-switch input{width:20px;height:20px;margin:1px 0 0;accent-color:var(--accent,#2563eb);flex:none}
.ts-switch small{display:block;color:var(--faint,#6b7280);font-size:12.5px}
.ts-choice{display:grid;gap:10px;margin:4px 0 12px}
.ts-opt{display:block;text-align:left;width:100%;padding:12px 14px;border-radius:14px;border:1px solid var(--border-strong,#c3cfda);background:var(--surface,#fff);color:var(--text,#111);font:inherit;cursor:pointer}
.ts-opt:hover{border-color:var(--accent,#2563eb);background:var(--accent-soft,rgba(37,99,235,.08))}
.ts-opt b{display:block;font-size:15px}.ts-opt span{display:block;font-size:13px;color:var(--muted,#555)}
.ts-note{font-size:12.5px;color:var(--faint,#6b7280);margin:12px 0 0}
@media (min-width:900px){dialog.ts-dlg{max-width:480px;margin:auto;border-radius:20px}}
:focus-visible.ts-btn,:focus-visible.ts-chip,:focus-visible.ts-opt,:focus-visible.ts-x{outline:2px solid var(--accent,#2563eb);outline-offset:2px}`;
    document.head.appendChild(st);
  }

  function makeDialog(id, title) {
    injectCSS();
    let d = document.getElementById(id);
    if (!d) {
      d = document.createElement('dialog');
      d.id = id; d.className = 'ts-dlg';
      d.setAttribute('aria-labelledby', id + '-h');
      d.innerHTML = `<div class="ts-head"><h2 id="${id}-h"></h2><button type="button" class="ts-x" data-ts-close aria-label="${esc(t('Close'))}">${svg('x')}</button></div><div class="ts-body"></div>`;
      d.addEventListener('click', (e) => { if (e.target === d || e.target.closest('[data-ts-close]')) d.close(''); });
      document.body.appendChild(d);
    }
    d.querySelector('h2').textContent = title;
    return d;
  }

  function askConflict(info, opts) {
    return new Promise((resolve) => {
      const d = makeDialog('ts-conflict', info.first ? t('This device and Drive both have data') : t('Changed in two places'));
      const L = info.local, R = info.remote;
      d.querySelector('.ts-body').innerHTML = `
        <p class="ts-p">${info.first ? t('{title} already has data on this device, and your Google Drive has a saved copy too. Which one should both keep?', { title: esc(opts.title || t('This app')) }) : t('This device and your Google Drive were both changed since the last sync. Pick the version to keep; the other one is replaced.')}</p>
        <div class="ts-choice">
          <button type="button" class="ts-opt" data-v="local"><b>${t("Keep this device's version")}</b><span>${esc(tDevice(L.device))}${L.changedAt ? ' · ' + t('changed {when}', { when: esc(fmtDateTime(L.changedAt)) }) : ''}</span>${L.summary ? `<span>${esc(L.summary)}</span>` : ''}</button>
          <button type="button" class="ts-opt" data-v="remote"><b>${t('Keep the Drive version')}</b><span>${t('From {device}', { device: esc(tDevice(R.device)) })}${R.changedAt ? ' · ' + t('changed {when}', { when: esc(fmtDateTime(R.changedAt)) }) : ''}</span>${R.summary ? `<span>${esc(R.summary)}</span>` : ''}</button>
        </div>
        <p class="ts-note">${t('Not sure? Close this, export a backup from the app first, then choose. Sync waits until you decide.')}</p>`;
      const done = (v) => { d.removeEventListener('close', onClose); resolve(v); };
      const onClose = () => done(d.returnValue === 'local' || d.returnValue === 'remote' ? d.returnValue : null);
      d.querySelectorAll('[data-v]').forEach((b) => b.addEventListener('click', () => d.close(b.dataset.v)));
      d.addEventListener('close', onClose);
      d.returnValue = '';
      if (!d.open) d.showModal();
    });
  }

  function confirmSwitch(info, opts) {
    return new Promise((resolve) => {
      const d = makeDialog('ts-switch', t('Switch Google account?'));
      d.querySelector('.ts-body').innerHTML = `
        <p class="ts-p">${t('{title} on this device was synced with <b>{from}</b>. You signed in as <b>{to}</b>.', { title: esc(opts.title || t('This app')), from: esc(info.from.email), to: esc(info.to.email) })}</p>
        <p class="ts-p">${t("To keep two people's data apart, switching <b>removes this app's data from this device</b> and then loads {to}'s copy from Drive, if there is one. {from}'s Drive copy isn't touched.", { from: esc(info.from.email), to: esc(info.to.email) })}</p>
        <div class="ts-btns"><button type="button" class="ts-btn" data-v="no">${t('Cancel')}</button><button type="button" class="ts-btn ts-danger" data-v="yes">${t('Switch and clear this device')}</button></div>`;
      const onClose = () => { d.removeEventListener('close', onClose); resolve(d.returnValue === 'yes'); };
      d.querySelectorAll('[data-v]').forEach((b) => b.addEventListener('click', () => d.close(b.dataset.v)));
      d.addEventListener('close', onClose);
      d.returnValue = '';
      if (!d.open) d.showModal();
    });
  }

  function confirmBox(title, text, yes) {
    return new Promise((resolve) => {
      const d = makeDialog('ts-confirm', title);
      d.querySelector('.ts-body').innerHTML = `<p class="ts-p">${text}</p><div class="ts-btns"><button type="button" class="ts-btn" data-v="no">${t('Cancel')}</button><button type="button" class="ts-btn ts-danger" data-v="yes">${esc(yes)}</button></div>`;
      const onClose = () => { d.removeEventListener('close', onClose); resolve(d.returnValue === 'yes'); };
      d.querySelectorAll('[data-v]').forEach((b) => b.addEventListener('click', () => d.close(b.dataset.v)));
      d.addEventListener('close', onClose);
      d.returnValue = '';
      d.showModal();
    });
  }

  function renderSheet(engine) {
    const d = makeDialog('ts-sheet', t('Google Drive sync'));
    const s = engine.status();
    const info = describe(s);
    const dev = store.get(K.device, null);
    const body = d.querySelector('.ts-body');
    const p = prefs();
    let html = `<div class="ts-status" data-tone="${info.tone}">${svg(info.icon)}<div><b>${esc(info.label)}</b>${s.account ? `<span>${esc(s.account.email)}</span>` : ''}</div></div>`;
    if (s.state === 'unconfigured') {
      html += `<p class="ts-p">${t("Once it's set up, you'll be able to keep a copy of this app's data in your own Google Drive, so it survives reinstalling the app, clearing the browser or changing phone.")}</p><p class="ts-note">${t("Your data stays on this device until then. Use the app's backup export to move it by hand.")}</p>`;
    } else if (!s.connected) {
      html += `<p class="ts-p">${t('Keep a copy of {title} data in your own Google Drive, in a hidden app folder only these tools can open. It survives reinstalling, clearing the browser or changing phone, and keeps your devices in step.', { title: esc(engine.title || t("this app's")) })}</p>
        <p class="ts-p">${t('Nothing is sent anywhere else. You can disconnect at any time.')}</p>
        <div class="ts-btns"><button type="button" class="ts-btn ts-primary" data-act="connect"${online() ? '' : ' disabled'}>${online() ? t('Connect Google Drive') : t("You're offline")}</button></div>`;
    } else {
      html += `<dl class="ts-facts">
        <dt>${t('Last sync')}</dt><dd>${s.lastSyncAt ? esc(fmtDateTime(s.lastSyncAt)) + ' (' + esc(ago(s.lastSyncAt)) + ')' : t('Not yet')}</dd>
        ${s.base && s.base.device ? `<dt>${t('Drive copy')}</dt><dd>${t('from {device}', { device: esc(tDevice(s.base.device)) })}</dd>` : ''}
        <dt>${t('This device')}</dt><dd>${esc(tDevice(dev ? dev.name : deviceLabel()))}</dd></dl>`;
      if (s.state === 'conflict') html += `<div class="ts-btns"><button type="button" class="ts-btn ts-primary" data-act="conflict">${t('Choose which version to keep')}</button></div>`;
      else if (s.state === 'paused') html += `<p class="ts-p">${t('Google gives these tools access for about an hour at a time. Your changes are kept on this device and sync as soon as you resume.')}</p><div class="ts-btns"><button type="button" class="ts-btn ts-primary" data-act="resume">${t('Resume sync')}</button></div>`;
      else html += `<div class="ts-btns"><button type="button" class="ts-btn ts-primary" data-act="sync"${online() && s.state !== 'syncing' ? '' : ' disabled'}>${t('Sync now')}</button></div>`;
      if (s.state === 'error' && (s.error || s.lastError)) html += `<p class="ts-note">${esc(t(s.error || s.lastError))}</p>`;
      html += (redirectReady() ? `<label class="ts-switch"><input type="checkbox" data-act="auto"${p.autoResume ? ' checked' : ''}><span>${t('Reconnect automatically when the app opens')}<small>${t('When the hour-long Google access has run out, the app briefly visits Google and comes straight back. Turn off to tap “Resume sync” instead.')}</small></span></label>` : '') + `
        <div class="ts-btns" style="margin-top:14px"><button type="button" class="ts-btn" data-act="disconnect">${t('Disconnect')}</button><button type="button" class="ts-btn ts-danger" data-act="delete">${t('Delete Drive copy')}</button></div>
        <p class="ts-note">${t('Stored in the hidden app folder of {account}. To revoke access entirely, remove it in your Google Account under Security → Third-party connections.', { account: esc(s.account ? s.account.email : t('your Drive')) })}</p>`;
    }
    body.innerHTML = html;
    body.querySelectorAll('[data-act]').forEach((el) => el.addEventListener(el.type === 'checkbox' ? 'change' : 'click', () => onAct(engine, el.dataset.act, el)));
    return d;
  }

  async function onAct(engine, act, el) {
    if (act === 'connect' || act === 'resume') {
      const r = await engine.connect({ interactive: true });
      if (r === 'cancelled') { const s = engine.status(); if (s.error) toastInSheet(t(s.error)); }
    } else if (act === 'sync') engine.sync('manual');
    else if (act === 'conflict') { closeSheet(); const c = await askConflict(engine.status().conflict, engine.opts); if (c) engine.chooseConflict(c); }
    else if (act === 'auto') store.set(K.prefs, { ...store.get(K.prefs, {}), autoResume: el.checked, silentGuardUntil: 0 });
    else if (act === 'disconnect') {
      if (await confirmBox(t('Disconnect sync?'), t('This app stops syncing on this device. Your data stays here, and the copy in Drive stays there.'), t('Disconnect'))) { await engine.disconnect(); dropUnusedTokens(); }
    } else if (act === 'delete') {
      if (await confirmBox(t('Delete the Drive copy?'), t("This deletes this app's copy from your Google Drive and stops syncing here. The data on this device isn't touched, but other devices will no longer get updates."), t('Delete Drive copy'))) {
        try { await engine.disconnect({ deleteRemote: true }); } catch (e) { toastInSheet(t(e.message || 'Could not delete: reconnect and try again')); }
      }
    }
    const d = document.getElementById('ts-sheet');
    if (d && d.open) renderSheet(engine);
  }
  function toastInSheet(msg) {
    const d = document.getElementById('ts-sheet');
    if (!d || !d.open) return;
    let n = d.querySelector('.ts-note.ts-msg');
    if (!n) { n = document.createElement('p'); n.className = 'ts-note ts-msg'; n.setAttribute('role', 'status'); d.querySelector('.ts-body').prepend(n); }
    n.textContent = msg;
  }
  function closeSheet() { const d = document.getElementById('ts-sheet'); if (d && d.open) d.close(); }
  function dropUnusedTokens() {
    const used = new Set(store.keys().filter((k) => k.startsWith('tuna-sync-app-')).map((k) => store.get(k, {})).filter((s) => s && s.connected && s.account).map((s) => s.account.id));
    for (const id of Object.keys(tokens.raw())) if (!used.has(id)) tokens.drop(id);
  }

  function openSheet(engine) {
    engine = engine || primary;
    if (!engine) return;
    const d = renderSheet(engine);
    if (!d.open) d.showModal();
    // Warm up GIS so the Connect/Resume tap can open Google's window straight away (popup blockers need that).
    if (configured() && usePopup() && online()) loadGIS().catch(() => {});
  }

  function paintChips(engine) {
    const s = engine.status(), info = describe(s);
    document.querySelectorAll('[data-tuna-sync]').forEach((host) => {
      let b = host.querySelector('.ts-chip');
      if (!b) {
        injectCSS();
        b = document.createElement('button');
        b.type = 'button'; b.className = 'ts-chip';
        b.addEventListener('click', () => onChip(engine));
        host.appendChild(b);
      }
      b.dataset.tone = info.tone;
      b.dataset.state = s.state;
      b.innerHTML = svg(info.icon) + `<span class="ts-lbl">${esc(info.short)}</span>`;
      b.setAttribute('aria-label', info.label);
      b.title = info.label;
    });
  }

  async function onChip(engine) {
    const s = engine.status();
    if (s.state === 'paused' && online()) { // one tap resumes: no sheet in between, so the popup keeps the tap's user activation
      const r = await engine.connect({ interactive: true });
      if (r === 'cancelled') openSheet(engine);
      return;
    }
    if (s.state === 'conflict' && s.conflict) { const c = await askConflict(s.conflict, engine.opts); if (c) engine.chooseConflict(c); return; }
    openSheet(engine);
  }

  /* ---------- Public API ---------- */
  function register(opts) {
    if (!opts || !opts.app || typeof opts.exportData !== 'function' || typeof opts.importData !== 'function') {
      throw new Error('TunaSync.register needs { app, exportData, importData }');
    }
    if (engines.has(opts.app)) return engines.get(opts.app);
    if (!primary) { // one app per page: its language is the sheet's language
      if (opts.locale && LOCALES[opts.locale]) LOCALE = opts.locale;
      if (opts.strings && typeof opts.strings === 'object') OVERRIDE = { ...opts.strings };
    }
    const deps = {
      fetch: (...a) => root.fetch(...a), store, tokens, now: Date.now, online,
      get configured() { return configured(); },
      ui: { askConflict, confirmSwitch },
      auth: { request: (scopes, o) => requestToken(scopes, o) },
    };
    const engine = createEngine(opts, deps);
    engine.opts = opts; engine.title = opts.title;
    engines.set(opts.app, engine);
    if (!primary) primary = engine;
    engine.on(() => { paintChips(engine); const d = document.getElementById('ts-sheet'); if (d && d.open) renderSheet(engine); });
    paintChips(engine);

    // Installed apps: ask the browser not to evict our storage (skipped in a tab to avoid Firefox's prompt).
    if (isStandalone() && navigator.storage && navigator.storage.persist) navigator.storage.persisted().then((p) => p || navigator.storage.persist()).catch(() => {});

    configReady.then(async () => {
      paintChips(engine);
      if (!configured()) { engine.sync('init'); return; }
      if (redirectResult && redirectResult.pending && (!redirectResult.pending.app || redirectResult.pending.app === opts.app)) {
        if (redirectResult.ok && redirectResult.token) {
          const pend = redirectResult.pending;
          const st = engine._state();
          if (!pend.silent || st.connected) { await engine.afterToken(redirectResult.token, { connect: pend.purpose === 'sync' }); if (pend.purpose !== 'sync') engine.sync('init'); return; }
        } else if (!redirectResult.pending.silent && redirectResult.error && redirectResult.error !== 'access_denied') {
          engine.sync('init'); setTimeout(() => { openSheet(engine); toastInSheet(t('Google sign-in failed: {error}', { error: redirectResult.error })); }, 50);
          return;
        }
      }
      const st = engine._state();
      if (st.connected && !tokens.get(st.account && st.account.id, [SCOPES.drive])) {
        if (await maybeSilentReconnect(engine)) return;
        if (usePopup() && online()) loadGIS().catch(() => {}); // ready for a one-tap resume
      }
      engine.sync('init');
    });

    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') engine.flush();
      else engine.maybeResume();
    });
    root.addEventListener('online', () => engine.sync('online'));
    root.addEventListener('offline', () => { if (engine._state().connected) engine.sync('offline'); });
    root.addEventListener('pagehide', () => engine.flush());
    setInterval(() => { if (document.visibilityState === 'visible') paintChips(engine); }, 30e3); // keeps "2 min ago" fresh
    return engine;
  }

  const TunaSync = {
    version: VERSION,
    SCOPES,
    register,
    changed(app) { const e = app ? engines.get(app) : primary; if (e) e.changed(); },
    syncNow(app) { const e = app ? engines.get(app) : primary; return e ? e.sync('manual') : Promise.resolve('off'); },
    open(app) { openSheet(app ? engines.get(app) : primary); },
    status(app) { const e = app ? engines.get(app) : primary; return e ? e.status() : { state: 'off' }; },
    on(fn, app) { const e = app ? engines.get(app) : primary; return e ? e.on(fn) : () => {}; },
    mount() { for (const e of engines.values()) paintChips(e); },
    ready: () => configReady.then(() => configured()),
    isConfigured: configured,
    /* For extra Google APIs (e.g. Calendar): returns a token string with these scopes, asking the user if
       interactive and needed (popup, or a redirect that reloads the page). Uses the account this app syncs with. */
    async getAccessToken(scopes, { interactive = false, app } = {}) {
      const e = app ? engines.get(app) : primary;
      const st = e && e._state();
      const account = st && st.account;
      const all = Array.from(new Set([SCOPES.drive].concat(scopes || [])));
      const have = tokens.get(account && account.id, all);
      if (have) return have.access_token;
      if (!interactive) return null;
      const tok = await requestToken(all, { interactive: true, hint: account && account.email, app: e && e.app, connect: true, purpose: 'scopes' });
      if (!tok) return null;
      if (e) {
        const r = await e.afterToken(tok, { connect: false });
        if (r === 'cancelled') return null;
        const again = tokens.get(e._state().account && e._state().account.id, all);
        return again ? again.access_token : null;
      }
      return tok.access_token;
    },
    hasScopes(scopes, app) {
      const e = app ? engines.get(app) : primary; const st = e && e._state();
      return !!tokens.get(st && st.account && st.account.id, scopes);
    },
    /* Loads Google's sign-in script ahead of a Connect button the app shows itself (e.g. Calendar), so the tap
       opens Google's window at once; Safari blocks popups opened after an async load. No-op if not needed. */
    preload() { configReady.then(() => { if (configured() && usePopup() && online()) loadGIS().catch(() => {}); }); },
    redirectResult: () => redirectResult,
    blobToBase64, base64ToBlob,
  };
  root.TunaSync = TunaSync;
})(typeof globalThis !== 'undefined' ? globalThis : this);
