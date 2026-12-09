// Tests for Tuna Sync: merge/conflict decisions, debounce, blob encoding, and the Drive calls
// against a mocked fetch. Run: node sync/test/tuna-sync.test.mjs  (Node 18+, no dependencies)
import assert from 'node:assert/strict';
await import('../v1/tuna-sync.js');
const T = globalThis.TunaSync._test;
const { SCOPES } = globalThis.TunaSync;

let passed = 0, failed = 0;
async function test(name, fn) {
  try { await fn(); passed++; } catch (e) { failed++; console.error(`✗ ${name}\n  ${e.stack || e.message}`); }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/* ---------- A fake Google Drive (appDataFolder only) behind a mocked fetch ---------- */
function fakeDrive({ account = { permissionId: 'u1', emailAddress: 'ana@example.com', displayName: 'Ana' } } = {}) {
  const files = new Map(); let seq = 0;
  const drive = { files, calls: [], account, offline: false, failNext: [], validTokens: new Set(['tok-1']) };
  const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
  async function parseMultipart(body, headers) {
    const ct = headers['Content-Type']; const boundary = ct.split('boundary=')[1];
    const raw = Buffer.from(await body.arrayBuffer());
    const sep = Buffer.from(`--${boundary}\r\n`);
    const i1 = raw.indexOf(sep) + sep.length;
    const metaStart = raw.indexOf('\r\n\r\n', i1) + 4;
    const metaEnd = raw.indexOf(`\r\n--${boundary}\r\n`, metaStart);
    const meta = JSON.parse(raw.subarray(metaStart, metaEnd).toString());
    const p2 = metaEnd + `\r\n--${boundary}\r\n`.length;
    const typeLine = raw.subarray(p2, raw.indexOf('\r\n', p2)).toString();
    const contentStart = raw.indexOf('\r\n\r\n', p2) + 4;
    const contentEnd = raw.lastIndexOf(`\r\n--${boundary}--`);
    return { meta, type: typeLine.replace('Content-Type: ', ''), content: raw.subarray(contentStart, contentEnd) };
  }
  drive.fetch = async (url, init = {}) => {
    const u = new URL(url); const method = init.method || 'GET';
    drive.calls.push(`${method} ${u.pathname}${u.searchParams.get('uploadType') ? '?upload' : ''}${u.searchParams.get('alt') ? '?media' : ''}`);
    if (drive.offline) throw new TypeError('Failed to fetch');
    const fi = drive.failNext.findIndex((f) => !f.method || f.method === method);
    if (fi >= 0) { const [f] = drive.failNext.splice(fi, 1); return json(f.status, { error: { message: f.message || 'fail', errors: [{ reason: f.reason || '' }] } }); }
    const tok = (init.headers && init.headers.Authorization || '').replace('Bearer ', '');
    if (!drive.validTokens.has(tok)) return json(401, { error: { message: 'Invalid Credentials' } });
    if (u.pathname === '/drive/v3/about') return json(200, { user: drive.account });
    if (u.pathname === '/drive/v3/files' && method === 'GET') {
      assert.equal(u.searchParams.get('spaces'), 'appDataFolder');
      const app = /value='([^']+)'/.exec(u.searchParams.get('q'))[1];
      const list = [...files.values()].filter((f) => f.parents.includes('appDataFolder') && f.appProperties.tunaApp === app && (f.owner || 'u1') === drive.account.permissionId).map(({ content, parents, ...m }) => m);
      return json(200, { files: list });
    }
    const m = u.pathname.match(/^\/(upload\/)?drive\/v3\/files(?:\/([^/]+))?$/);
    if (m && method === 'POST' && m[1]) {
      const { meta, type, content } = await parseMultipart(init.body, init.headers);
      const id = 'f' + ++seq;
      const f = { id, owner: drive.account.permissionId, name: meta.name, parents: meta.parents, appProperties: meta.appProperties, version: '1', modifiedTime: new Date().toISOString(), size: String(content.length), mimeType: type, content };
      files.set(id, f);
      return json(200, { id, name: f.name, version: f.version, appProperties: f.appProperties });
    }
    if (m && method === 'PATCH' && m[1]) {
      const f = files.get(m[2]); if (!f) return json(404, { error: { message: 'File not found' } });
      assert.equal(init.body && 1, 1);
      const { meta, content } = await parseMultipart(init.body, init.headers);
      assert.ok(!meta.parents, 'update must not send parents');
      Object.assign(f, { appProperties: meta.appProperties, content, version: String(+f.version + 1) });
      return json(200, { id: f.id, version: f.version, appProperties: f.appProperties });
    }
    if (m && method === 'GET' && u.searchParams.get('alt') === 'media') {
      const f = files.get(m[2]); if (!f) return json(404, { error: { message: 'File not found' } });
      return new Response(f.content, { status: 200, headers: { 'Content-Type': f.mimeType } });
    }
    if (m && method === 'DELETE') {
      if (!files.delete(m[2])) return json(404, { error: { message: 'File not found' } });
      return new Response(null, { status: 204 });
    }
    return json(400, { error: { message: 'unexpected ' + method + ' ' + url } });
  };
  return drive;
}

function memStorage(init = {}) {
  const m = new Map(Object.entries(init));
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k), get length() { return m.size; }, _m: m };
}

/* One "device": its own storage, an app with some data, and an engine. */
function device(drive, { data = { items: [] }, account = { id: 'u1', email: 'ana@example.com' }, connected = true, token = 'tok-1', answers = [], online = () => true, schemaVersion = 1, debounceMs = 30 } = {}) {
  const store = T.makeStore(memStorage());
  const tokens = T.makeTokens(store, Date.now);
  if (token && account) tokens.put(account.id, { access_token: token, expires_at: Date.now() + 3600e3, scope: SCOPES.drive });
  if (connected) store.set(T.K.app('demo'), { connected: true, account });
  const appData = { current: data, imports: 0, cleared: 0 };
  const asked = [], switches = [];
  const engine = T.createEngine({
    app: 'demo', schemaVersion, debounceMs,
    exportData: async () => appData.current,
    importData: async (d) => { appData.imports++; appData.current = d; },
    clearData: async () => { appData.cleared++; appData.current = { items: [] }; },
    isEmpty: (d) => !d || !d.items || d.items.length === 0,
    summarize: (d) => `${d.items.length} items`,
  }, {
    fetch: drive.fetch, store, tokens, now: Date.now, online, configured: true, sleep: () => Promise.resolve(),
    ui: { askConflict: async (info) => { asked.push(info); return answers.shift() ?? null; }, confirmSwitch: async (info) => { switches.push(info); return answers.shift() ?? false; } },
    auth: { request: async () => null },
  });
  return { engine, store, tokens, appData, asked, switches };
}
const mainFile = (drive) => [...drive.files.values()].find((f) => f.appProperties.kind === 'data');
const remoteJSON = (drive) => JSON.parse(mainFile(drive).content.toString());

/* ---------- Pure helpers ---------- */
await test('stableStringify ignores key order and undefined', () => {
  assert.equal(T.stableStringify({ b: 1, a: [1, { d: 2, c: undefined }] }), T.stableStringify({ a: [1, { d: 2 }], b: 1 }));
});

await test('decide: all cases', () => {
  const base = { version: '3', hash: 'h1' };
  assert.equal(T.decide({ base: null, remote: null, localHash: 'x', localEmpty: true }), 'noop');
  assert.equal(T.decide({ base: null, remote: null, localHash: 'x', localEmpty: false }), 'push');
  assert.equal(T.decide({ base: null, remote: { version: 1 }, localHash: 'x', localEmpty: true }), 'pull');
  assert.equal(T.decide({ base: null, remote: { version: 1 }, localHash: 'x', localEmpty: false }), 'first');
  assert.equal(T.decide({ base, remote: { version: 3 }, localHash: 'h1', localEmpty: false }), 'noop');
  assert.equal(T.decide({ base, remote: { version: 3 }, localHash: 'h2', localEmpty: false }), 'push');
  assert.equal(T.decide({ base, remote: { version: 4 }, localHash: 'h1', localEmpty: false }), 'pull');
  assert.equal(T.decide({ base, remote: { version: 4 }, localHash: 'h2', localEmpty: false }), 'conflict');
  assert.equal(T.decide({ base, remote: null, localHash: 'h1', localEmpty: false }), 'push', 'Drive copy deleted elsewhere: upload again');
});

await test('debounce: many calls -> one run after the quiet period; flush runs now', async () => {
  let n = 0; const d = T.debounce(() => n++, 40);
  d(); d(); d(); await sleep(20); d(); assert.equal(n, 0); await sleep(70); assert.equal(n, 1);
  d(); d.flush(); assert.equal(n, 2); await sleep(60); assert.equal(n, 2);
  d(); d.cancel(); await sleep(60); assert.equal(n, 2);
});

await test('blob encoding: round trip, dedupe, refs, nested in arrays', async () => {
  const a = new Blob(['photo-a'], { type: 'image/jpeg' }), b = new Blob(['photo-b'], { type: 'image/png' });
  const obj = { items: [{ id: 1, photo: a }, { id: 2, photos: [a, b] }], when: new Date('2026-12-09T10:00:00Z') };
  const { json, blobs } = await T.encodeBlobs(obj);
  assert.equal(blobs.size, 2, 'same photo stored once');
  assert.equal(json.items[0].photo.type, 'image/jpeg');
  assert.equal(json.items[0].photo.size, 7);
  assert.equal(json.when, '2026-12-09T10:00:00.000Z');
  assert.equal(T.blobRefs(json).size, 2);
  const back = await T.decodeBlobs(JSON.parse(JSON.stringify(json)), async (h) => blobs.get(h));
  assert.equal(await back.items[1].photos[1].text(), 'photo-b');
  assert.equal(back.items[1].photos[1].type, 'image/png');
  assert.equal(obj.items[0].photo, a, 'input untouched');
});

await test('base64 helpers round trip binary data', async () => {
  const bytes = new Uint8Array(70000).map((_, i) => i % 256);
  const b64 = await T.blobToBase64(new Blob([bytes]));
  const back = new Uint8Array(await T.base64ToBlob(b64, 'image/jpeg').arrayBuffer());
  assert.deepEqual(back, bytes);
});

await test('isEmptyDefault', () => {
  assert.equal(T.isEmptyDefault({ items: [], settings: { a: 1 } }), true);
  assert.equal(T.isEmptyDefault({ items: [1] }), false);
  assert.equal(T.isEmptyDefault({ settings: { a: 1 } }), false, 'no arrays: assume there is data');
  assert.equal(T.isEmptyDefault(null), true);
});

await test('parseAuthResponse', () => {
  assert.deepEqual(T.parseAuthResponse('#access_token=abc&token_type=Bearer&expires_in=3599&scope=x%20y&state=s1'), { access_token: 'abc', expires_in: 3599, scope: 'x y', state: 's1', error: null });
  assert.equal(T.parseAuthResponse('#error=interaction_required&state=s2').error, 'interaction_required');
  assert.equal(T.parseAuthResponse('#section-2'), null);
});

await test('token store: expiry, scopes, per account', () => {
  const store = T.makeStore(memStorage()); let now = 1e12;
  const tk = T.makeTokens(store, () => now);
  tk.put('u1', { access_token: 'a', expires_at: now + 3600e3, scope: SCOPES.drive });
  assert.equal(tk.get('u1', [SCOPES.drive]).access_token, 'a');
  assert.equal(tk.get('u1', [SCOPES.drive, SCOPES.calendar]), null, 'missing calendar scope');
  assert.equal(tk.get('u2', [SCOPES.drive]), null, 'other account');
  now += 3550e3; assert.equal(tk.get('u1', [SCOPES.drive]), null, 'treated as expired a minute early');
});

/* ---------- Drive calls + engine ---------- */
await test('first connect, no Drive copy: uploads one file to appDataFolder with metadata', async () => {
  const drive = fakeDrive();
  const A = device(drive, { data: { items: [1, 2] } });
  assert.equal(await A.engine.sync(), 'pushed');
  const f = mainFile(drive);
  assert.equal(f.name, 'demo.json');
  assert.deepEqual(f.parents, ['appDataFolder']);
  const env = remoteJSON(drive);
  assert.equal(env.format, 'tuna-sync/1'); assert.equal(env.schemaVersion, 1); assert.ok(env.deviceId); assert.ok(env.updatedAt);
  assert.deepEqual(env.data, { items: [1, 2] }); assert.equal(env.summary, '2 items');
  assert.equal(A.engine.status().state, 'synced');
  assert.equal(await A.engine.sync(), 'noop', 'nothing changed');
  assert.deepEqual(drive.calls.slice(-1), ['GET /drive/v3/files'], 'a no-op sync is a single list call');
});

await test('second device with no data pulls; later edits flow both ways; updates use PATCH', async () => {
  const drive = fakeDrive();
  const A = device(drive, { data: { items: ['a'] } }); await A.engine.sync();
  const B = device(drive); // empty
  assert.equal(await B.engine.sync(), 'pulled');
  assert.deepEqual(B.appData.current, { items: ['a'] });
  B.appData.current = { items: ['a', 'b'] }; B.engine.changed();
  assert.equal(B.engine.status().state, 'pending');
  await sleep(80); // debounce (30 ms in tests)
  assert.ok(drive.calls.some((c) => c === 'PATCH /upload/drive/v3/files/f1?upload'));
  assert.equal(await A.engine.sync(), 'pulled');
  assert.deepEqual(A.appData.current, { items: ['a', 'b'] });
});

await test('changed() many times -> one upload (debounced)', async () => {
  const drive = fakeDrive();
  const A = device(drive, { data: { items: [0] } }); await A.engine.sync();
  const before = drive.calls.length;
  for (let i = 1; i <= 5; i++) { A.appData.current = { items: [i] }; A.engine.changed(); await sleep(5); }
  await sleep(90);
  const uploads = drive.calls.slice(before).filter((c) => c.startsWith('PATCH'));
  assert.equal(uploads.length, 1);
  assert.deepEqual(remoteJSON(drive).data, { items: [5] });
});

await test('both changed -> asks; "keep this device" overwrites Drive; "keep Drive" imports', async () => {
  const drive = fakeDrive();
  const A = device(drive, { data: { items: ['base'] }, answers: ['local'] }); await A.engine.sync();
  const B = device(drive, { answers: ['remote'] }); await B.engine.sync();
  B.appData.current = { items: ['base', 'from B'] }; await B.engine.sync();
  A.appData.current = { items: ['base', 'from A'] }; A.engine.changed(); A.engine.flush && await A.engine.flush();
  assert.equal(A.asked.length, 1);
  assert.equal(A.asked[0].first, false);
  assert.equal(A.asked[0].remote.summary, '2 items');
  assert.ok(A.asked[0].remote.device);
  assert.deepEqual(remoteJSON(drive).data, { items: ['base', 'from A'] }, 'kept this device');
  B.appData.current = { items: ['base', 'from B', 'more'] };
  assert.equal(await B.engine.sync(), 'pulled', 'B chose the Drive version');
  assert.equal(B.asked.length, 1);
  assert.deepEqual(B.appData.current, { items: ['base', 'from A'] });
});

await test('conflict dismissed -> waits (nothing lost), then chooseConflict resolves', async () => {
  const drive = fakeDrive();
  const A = device(drive, { data: { items: [1] } }); await A.engine.sync();
  const B = device(drive); await B.engine.sync();
  B.appData.current = { items: [1, 'b'] }; await B.engine.sync();
  A.appData.current = { items: [1, 'a'] };
  assert.equal(await A.engine.sync(), 'conflict');
  assert.equal(A.engine.status().state, 'conflict');
  assert.deepEqual(A.appData.current, { items: [1, 'a'] });
  assert.deepEqual(remoteJSON(drive).data, { items: [1, 'b'] });
  assert.equal(await A.engine.chooseConflict('remote'), 'pulled');
  assert.deepEqual(A.appData.current, { items: [1, 'b'] });
});

await test('first connect with data on both sides: asks (first=true); identical data: no question', async () => {
  const drive = fakeDrive();
  const A = device(drive, { data: { items: ['x'] } }); await A.engine.sync();
  const B = device(drive, { data: { items: ['y'] } });
  assert.equal(await B.engine.sync(), 'conflict');
  assert.equal(B.asked[0].first, true);
  assert.equal(B.asked[0].local.summary, '1 items');
  const C = device(drive, { data: { items: ['x'] } });
  assert.equal(await C.engine.sync(), 'same');
  assert.equal(C.asked.length, 0);
});

await test('photos: separate Drive files, only new ones uploaded, unchanged reused on pull, stale ones deleted', async () => {
  const drive = fakeDrive();
  const p1 = new Blob(['jpeg-1'], { type: 'image/jpeg' }), p2 = new Blob(['jpeg-2'], { type: 'image/jpeg' }), p3 = new Blob(['jpeg-3'], { type: 'image/jpeg' });
  const A = device(drive, { data: { items: [{ id: 1, photo: p1 }, { id: 2, photo: p2 }] } });
  await A.engine.sync();
  const blobFiles = () => [...drive.files.values()].filter((f) => f.appProperties.kind === 'blob');
  assert.equal(blobFiles().length, 2);
  const B = device(drive); await B.engine.sync();
  assert.equal(await B.appData.current.items[0].photo.text(), 'jpeg-1');
  assert.equal(B.appData.current.items[0].photo.type, 'image/jpeg');
  // A adds a third photo and edits a note: only one new blob is uploaded
  let n = drive.calls.length;
  A.appData.current = { items: [{ id: 1, photo: p1, note: 'hi' }, { id: 2, photo: p2 }, { id: 3, photo: p3 }] };
  await A.engine.sync();
  assert.equal(drive.calls.slice(n).filter((c) => c === 'POST /upload/drive/v3/files?upload').length, 1);
  // B pulls: downloads the data file and only the new photo
  n = drive.calls.length;
  await B.engine.sync();
  assert.equal(drive.calls.slice(n).filter((c) => c.endsWith('?media')).length, 2, 'data file + 1 new photo');
  assert.equal(await B.appData.current.items[2].photo.text(), 'jpeg-3');
  // A removes photo 2: its Drive file is deleted after the upload
  A.appData.current = { items: [{ id: 1, photo: p1, note: 'hi' }, { id: 3, photo: p3 }] };
  await A.engine.sync();
  assert.equal(blobFiles().length, 2);
  assert.ok(!blobFiles().some((f) => f.content.toString() === 'jpeg-2'));
});

await test('401 -> token dropped, status "paused" (needs a tap), local changes kept', async () => {
  const drive = fakeDrive();
  const A = device(drive, { data: { items: [1] } }); await A.engine.sync();
  drive.validTokens.clear(); // token expired / revoked server-side
  A.appData.current = { items: [1, 2] };
  assert.equal(await A.engine.sync(), 'paused');
  assert.equal(A.engine.status().state, 'paused');
  assert.equal(A.tokens.get('u1', [SCOPES.drive]), null);
  assert.equal(await A.engine.sync(), 'paused', 'no token: does not call Drive');
  // user taps "Resume": a new token arrives, the change is uploaded
  drive.validTokens.add('tok-2');
  A.tokens.put('u1', { access_token: 'tok-2', expires_at: Date.now() + 3600e3, scope: SCOPES.drive });
  assert.equal(await A.engine.sync(), 'pushed');
  assert.deepEqual(remoteJSON(drive).data, { items: [1, 2] });
});

await test('afterToken: works out the account via about(), then syncs', async () => {
  const drive = fakeDrive();
  const A = device(drive, { data: { items: [1] }, connected: false, token: null, account: null });
  const r = await A.engine.afterToken({ access_token: 'tok-1', expires_at: Date.now() + 3600e3, scope: SCOPES.drive });
  assert.equal(r, 'pushed');
  assert.equal(A.engine.status().account.email, 'ana@example.com');
  assert.ok(A.tokens.get('u1', [SCOPES.drive]));
});

await test('offline: queued, then uploads when back online; navigator offline skips fetch', async () => {
  const drive = fakeDrive();
  let isOnline = true;
  const A = device(drive, { data: { items: [1] }, online: () => isOnline }); await A.engine.sync();
  drive.offline = true;
  A.appData.current = { items: [1, 2] };
  assert.equal(await A.engine.sync(), 'offline');
  assert.equal(A.engine.status().state, 'offline');
  isOnline = false; const n = drive.calls.length;
  A.appData.current = { items: [1, 2, 3] }; A.engine.changed();
  assert.equal(A.engine.status().state, 'offline'); assert.equal(drive.calls.length, n);
  drive.offline = false; isOnline = true;
  assert.equal(await A.engine.sync(), 'pushed');
  assert.deepEqual(remoteJSON(drive).data, { items: [1, 2, 3] });
});

await test('transient 503 is retried; quota error is reported', async () => {
  const drive = fakeDrive();
  const A = device(drive, { data: { items: [1] } });
  drive.failNext.push({ status: 503 });
  assert.equal(await A.engine.sync(), 'pushed', 'retried after 503');
  drive.failNext.push({ method: 'PATCH', status: 403, reason: 'storageQuotaExceeded', message: 'quota exceeded' });
  A.appData.current = { items: [1, 2] };
  assert.equal(await A.engine.sync(), 'error');
  assert.equal(A.engine.status().state, 'error');
  assert.match(A.engine.status().error, /full/);
});

await test('account switch asks first; Cancel keeps data, Switch clears it and loads the new account', async () => {
  const drive = fakeDrive();
  const A = device(drive, { data: { items: ['ana'] }, answers: [false] });
  await A.engine.sync();
  drive.account = { permissionId: 'u2', emailAddress: 'rui@example.com', displayName: 'Rui' };
  drive.validTokens.add('tok-rui');
  const tok = { access_token: 'tok-rui', expires_at: Date.now() + 3600e3, scope: SCOPES.drive };
  assert.equal(await A.engine.afterToken(tok), 'cancelled');
  assert.equal(A.switches.length, 1);
  assert.equal(A.switches[0].from.email, 'ana@example.com'); assert.equal(A.switches[0].to.email, 'rui@example.com');
  assert.deepEqual(A.appData.current, { items: ['ana'] });
  assert.equal(A.engine.status().account.email, 'ana@example.com');
  // second attempt, confirmed
  const A2 = device(drive, { data: { items: ['ana'] }, answers: [true] });
  A2.store.set(T.K.app('demo'), A.store.get(T.K.app('demo')));
  const eng = T.createEngine({ app: 'demo', exportData: async () => A2.appData.current, importData: async (d) => { A2.appData.current = d; }, clearData: async () => { A2.appData.cleared++; A2.appData.current = { items: [] }; }, isEmpty: (d) => !d.items.length }, {
    fetch: drive.fetch, store: A2.store, tokens: A2.tokens, now: Date.now, online: () => true, configured: true, sleep: () => Promise.resolve(),
    ui: { confirmSwitch: async () => true }, auth: {},
  });
  const r = await eng.afterToken(tok);
  assert.equal(A2.appData.cleared, 1);
  assert.equal(eng.status().account.email, 'rui@example.com');
  assert.equal(r, 'noop', "Rui has no Drive copy and the cleared device has nothing to upload");
  assert.deepEqual(A2.appData.current, { items: [] });
});

await test('Drive copy from a newer app version is not imported', async () => {
  const drive = fakeDrive();
  const A = device(drive, { data: { items: [1] }, schemaVersion: 2 }); await A.engine.sync();
  const B = device(drive, { schemaVersion: 1 });
  assert.equal(await B.engine.sync(), 'error');
  assert.match(B.engine.status().error, /newer version/);
  assert.equal(B.appData.imports, 0);
});

await test('disconnect with deleteRemote removes every file of this app only', async () => {
  const drive = fakeDrive();
  const A = device(drive, { data: { items: [{ p: new Blob(['x']) }] } }); await A.engine.sync();
  drive.files.set('other', { id: 'other', name: 'garage.json', parents: ['appDataFolder'], appProperties: { tunaApp: 'garage', kind: 'data' }, version: '1', content: Buffer.from('{}') });
  await A.engine.disconnect({ deleteRemote: true });
  assert.deepEqual([...drive.files.keys()], ['other']);
  assert.equal(A.engine.status().state, 'off');
  assert.equal(await A.engine.sync(), 'off');
});

await test('not configured: does nothing', async () => {
  const drive = fakeDrive();
  const eng = T.createEngine({ app: 'demo', exportData: async () => ({}), importData: async () => {} }, { fetch: drive.fetch, store: T.makeStore(memStorage()), tokens: T.makeTokens(T.makeStore(memStorage()), Date.now), online: () => true, configured: false, ui: {}, auth: {} });
  assert.equal(eng.status().state, 'unconfigured');
  assert.equal(await eng.sync(), 'unconfigured');
  eng.changed();
  assert.equal(drive.calls.length, 0);
});

await test('deviceLabel', () => {
  assert.equal(T.deviceLabel('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1'), 'iPhone · Safari');
  assert.equal(T.deviceLabel('Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36'), 'Android phone · Chrome');
});

console.log(`${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
