# Tuna Sync

Tuna Sync keeps an app's saved data in the user's own Google Drive, in the hidden per-app folder (`appDataFolder`). It needs no server, no account system and no dependencies. Google's GIS script loads lazily, only when someone connects. The whole module is one classic script, `v1/tuna-sync.js`, about 1,000 lines.

- **Versioned URL:** `https://afonsobranco.github.io/sync/v1/tuna-sync.js`. Breaking changes will go to `v2/`; `v1/` only gets fixes.
- **Config:** `v1/config.js`. While `GOOGLE_CLIENT_ID` is empty, every chip and sheet says **"Sync isn't set up yet"** and the module makes no network calls. `REDIRECT_READY` is `true` (since 2026-12-09, once `https://afonsobranco.github.io/sync/v1/callback.html` was registered in the OAuth client). Set it back to `false` if that URI is ever removed: sign-in then always uses the popup (iPhone included) and there is no automatic reconnect, because a redirect to an unregistered URI would leave the user on Google's `redirect_uri_mismatch` page.
- **If the hub copy is unreachable** (offline on a first visit, or blocked), `window.TunaSync` is simply undefined. Apps must guard for that (`window.TunaSync?.changed()`) and then work exactly as before. Checked in headless Chrome with `/sync/v1/*` blocked.

## Add it to an app (≤10 lines)

```html
<span data-tuna-sync></span>  <!-- the chip; put it next to the "All tools" link -->
<script src="/sync/v1/tuna-sync.js" data-app="my-app" defer></script>
<script type="module">
  window.TunaSync?.register({ app: 'my-app', title: 'My App', schemaVersion: 1,
    exportData: () => loadEverything(),            // plain JSON; Blob/File values allowed anywhere
    importData: (d) => { replaceEverything(d); render(); } });
  // after every save:  window.TunaSync?.changed();
</script>
```

- **Script URL:** apps on `afonsobranco.github.io` use the path `/sync/v1/tuna-sync.js`. Apps on other origins (for example Ascent on Vercel) use the absolute URL `https://afonsobranco.github.io/sync/v1/tuna-sync.js`. GitHub Pages sends `Access-Control-Allow-Origin: *`, so the module can import `config.js` cross-origin.
- **Service worker:** add `/sync/v1/tuna-sync.js` and `/sync/v1/config.js` to the precache, best effort (`cache.add(...).catch(() => {})`). Also let the fetch handler serve `/sync/v1/` URLs network-first, except `.html`. `holidays-pt/sw.js` shows how.
- **Script order:** a `type="module"` script runs after `defer` scripts, so `TunaSync` already exists when the app's module runs.

## API

**`TunaSync.register(options)`** returns the engine. Options:

| option | required | meaning |
|---|---|---|
| `app` | ✓ | id, `[a-z0-9-]`. Becomes the Drive file `<app>.json` and the key `tuna-sync-app-<app>` |
| `exportData()` | ✓ | returns (or resolves to) the app's whole saved state. Any `Blob`/`File` inside is stored as a separate Drive file |
| `importData(data)` | ✓ | replaces local state with `data`, with the blobs already turned back into `Blob`s. Must **not** call `changed()` |
| `schemaVersion` | ✓ | integer. Data from a higher version is never imported; the user is asked to reload and update |
| `title` |  | shown in dialogs ("Holidays & Long Weekends already has data on this device…") |
| `summarize(data)` |  | one line for the conflict dialog, e.g. `"14 leave days · Lisboa"` |
| `isEmpty(data)` |  | true when the data is just defaults. Decides the first-connect flow (default: no non-empty arrays or objects) |
| `clearData()` |  | used after "switch account → clear this device". Default: `importData(null, { cleared: true })` |
| `debounceMs` |  | default `3000` |
| `locale` |  | `'pt-PT'` puts the chip, sheet, dialogs, errors and relative times in European Portuguese. Default English. The first `register()` call on the page decides |
| `strings` |  | `{ "English text": "replacement" }` to override single strings (keys are the English texts in `tuna-sync.js`, `{n}`-style placeholders kept). Wins over `locale` |

Other methods:

- **`TunaSync.changed(app?)`** marks the data as changed. One upload follows about 3 s after the last call. Pending changes flush when the page hides.
- **`TunaSync.syncNow(app?)`** runs a sync now and resolves to the result (`noop`, `push`, `pull`, `conflict`, `paused`, `offline`…).
- **`TunaSync.open(app?)`** opens the details sheet.
- **`TunaSync.status(app?)`** returns `{ state, account, lastSyncAt, error, … }`.
- **`TunaSync.on(fn, app?)`** subscribes to status changes and returns an unsubscribe function.
- **`TunaSync.ready()`** resolves to `true`/`false` once `config.js` has loaded, meaning whether sync is set up.
- **`TunaSync.mount()`** repaints chips added after `register`.
- **`TunaSync.getAccessToken(scopes, { interactive, app })`** is for other Google APIs (Holidays uses it for Calendar). It returns a token string for the synced account with the Drive scope plus `scopes`, asked for incrementally. With `interactive: false` it returns `null` instead of asking. On iPhone it may reload the page through Google; the app should pick the work up again on load.
- **`TunaSync.preload()`** loads Google's sign-in script ahead of time. Call it when you show your own Connect button (for example when a Settings screen opens), so the tap opens Google's window at once; Safari blocks popups that open after an async load. The sync sheet does this by itself.
- **`TunaSync.hasScopes(scopes, app?)`** reports whether a live token has those scopes.
- **`TunaSync.blobToBase64` / `base64ToBlob`** are helpers for apps that keep photos as data URLs.

Chips are any element with `data-tuna-sync` (or `data-tuna-sync="other-app"`). They are buttons with an `aria-label`, styled with the hub's shared CSS variables (`--accent`, `--surface`, `--text`, `--muted`, `--faint`, `--border-strong`, `--ok`, `--warn`, `--danger`, `--sans`), each with a fallback. Dialogs are native `<dialog>` elements with focus handling and Escape to close.

## States

| state | chip | meaning |
|---|---|---|
| `unconfigured` | "Sync" (label and sheet: "Sync isn't set up yet") | no Client ID in `config.js` |
| `off` | "Sync off" | not connected on this device |
| `connecting` / `syncing` | spinner | |
| `pending` | "Saving…" | a change is waiting for the debounce |
| `synced` / `idle` | ✓ "Synced" (label: "Synced 2 min ago") | |
| `offline` | "Offline" | changes are kept and pushed on `online` |
| `paused` | "Resume sync" | Google access expired (about 1 h). One tap resumes; changes stay queued |
| `conflict` | "Choose version" | both sides changed: a dialog shows dates, device and summary for each |
| `error` | "Sync error" | quota, newer schema, or a repeated HTTP error. The sheet shows the message |

## How it works

- **Drive files:**
  - Data: one file per app, `<app>.json`, in `appDataFolder`, containing `{ format: 'tuna-sync/1', app, schemaVersion, updatedAt, savedAt, deviceId, deviceName, summary, blobs, data }`.
  - Blobs: content-addressed (SHA-256) and stored as separate files tagged `appProperties {tunaApp, kind:'blob', h}`. A push uploads only the hashes Drive doesn't have yet. A pull downloads only the ones this device doesn't already hold, and deletes blobs nothing refers to. Changing one photo uploads one photo.
- **Deciding what to do:** the last-synced hash and Drive version are kept per app. Local changed and Drive unchanged → push. Drive changed and local unchanged → pull. Both changed → conflict, so the user picks; nothing is overwritten silently. First connect with data on both sides → the same dialog, worded for first connect.
- **Tokens:**
  - Stored per origin in `tuna-sync-tokens`, keyed by Google account. Every app on `afonsobranco.github.io` shares them, so connecting one app connects the others for that hour.
  - The account comes from `about.get`.
  - A 401 moves to `paused`; a 429 or 5xx is retried with backoff; offline → `offline`, keeping the queue.
- **Switching account:** if a different account signs in, a dialog asks whether to keep this device's data (it goes to the new account) or replace it with that account's copy. Nothing is cleared without that confirmation.
- **Disconnect:** the sheet offers "Disconnect" (data stays on the device and in Drive) and "Delete Drive copy". Disconnect forgets the token on this device but does **not** call Google's revoke endpoint: one client ID serves every tool, and revoking would disconnect all of them. To remove access entirely, the user goes to Google Account → Security → Third-party connections (the sheet says so).
- **Storage:** `navigator.storage.persist()` is called only when the app runs installed (`display-mode: standalone`).

## What syncs by itself, and what needs a tap

Google gives browser apps an access token that lasts about **1 hour**. There is **no refresh token** in the browser flows, and an interactive request must come from a user gesture. Tuna Sync works around this as follows:

`REDIRECT_READY` is now `true`. If it is ever set back to `false`, the redirect cells below behave like the popup (including on iPhone, where popups from an installed app may fail), and "next app start" needs a tap everywhere.

| Platform | Connect | Changes while the token is live | After the hour, app still open | Next app start |
|---|---|---|---|---|
| Desktop Chrome / Edge / Firefox / Safari | tap (popup) | automatic | changes queue, chip says **Resume sync**: one tap | **automatic**: a silent full-page redirect to Google and back (`prompt=none`), if still signed in to Google in that browser |
| Android Chrome, tab or installed | tap (popup) | automatic | one tap | automatic (silent redirect) |
| iPhone/iPad Safari tab | tap (redirect: the page reloads through Google) | automatic | one tap (redirect) | automatic (silent redirect) |
| iPhone/iPad installed to Home Screen | tap (redirect) | automatic | one tap (redirect) | automatic **if** the Google sign-in cookie lives in the installed app's own storage. iOS keeps that storage separate from Safari. Expect one tap now and then |

- The silent redirect runs only when `REDIRECT_READY` is `true` in `config.js`, the device is online, Google answers a quick probe, and "Reconnect automatically" is on (the default; toggle it in the sheet). It runs at most once per 10 minutes, and backs off for 6 hours after a failure, so it can never loop.
- When the silent redirect fails, the app simply shows **Resume sync**.
- Pulls happen at start-up, when the app comes back to the foreground (at most every 30 s), and on `online`.

## Limits

- **Data size:** the data file is one JSON upload; keep it well under 5 MB (multipart upload). There is no hard cap on blobs; each is uploaded once.
- **appDataFolder:** counts against the user's Drive quota. It is invisible in the Drive UI, but users can delete it from Drive → Settings → Manage apps. A full Drive → `error` with "Google Drive is full".
- **Sharing:** one Google account per app per device. No real-time merge: the conflict dialog picks a whole version, never a field-level merge.
- **Testing mode:** only accounts added as test users can connect. Google caps testing-mode test users (reported as 100; not confirmed on an official page).
- **Implicit flow:** the redirect flow (iOS and silent reconnect) uses OAuth's implicit grant. Google keeps it for "legacy support" and calls it less secure, but has announced no end date. If Google retires it, iOS falls back to the GIS popup (set `FLOW: 'popup'` in `config.js`).

## Google Cloud Console values

Use one OAuth client of type **Web application**.

**Authorised JavaScript origins**

```
https://afonsobranco.github.io
https://ascent-console.vercel.app
http://localhost:8116
http://localhost:8117
```

**Authorised redirect URIs.** They must match exactly, trailing slash included.

```
https://afonsobranco.github.io/sync/v1/callback.html
https://ascent-console.vercel.app/            ← the Ascent page that loads the script; use its exact path
http://localhost:8116/holidays-pt/
http://localhost:8117/
```

- Every app on github.io shares the first URI. `callback.html` checks the `state` value, stores the token and returns to the app page.
- On other origins the redirect goes back to the app page itself. That is the origin's root plus the app path, with any `index.html` stripped. To use a fixed callback there instead, add it to `REDIRECT_URIS` in `config.js`.

**Data Access (scopes)**

| scope | used by | category |
|---|---|---|
| `https://www.googleapis.com/auth/drive.appdata` | every app (Tuna Sync) | **Non-sensitive**: per Google's Drive scope table. No verification needed |
| `https://www.googleapis.com/auth/calendar.app.created` | Holidays (its own "Férias & Pontes" calendar) | not stated on Google's Calendar auth page. **Check the category shown in Console → Data Access after adding it.** If it shows as sensitive: fine in Testing for test users, who see the "Google hasn't verified this app" screen. Publishing to everyone would need sensitive-scope verification |

**Audience:** keep **Testing**, and add each person's Google account under **Test users**.

**Config:** the Client ID is in `sync/v1/config.js` (`GOOGLE_CLIENT_ID`, added 2026-12-09). The redirect URI above is saved in the client and `REDIRECT_READY = true` (2026-12-09). Apps pick up config changes on their next network-first load.

### End-to-end check once the Client ID is in

1. Open https://afonsobranco.github.io/holidays-pt/ → Settings → **Sync with Google Drive** → Connect. Pick a test account. The chip should read "Synced".
2. Book a day, wait 5 s, then open the same URL in another browser or profile and connect with the same account. The day should appear.
3. Change something in both before syncing. The conflict dialog should show both versions with dates.
4. On iPhone: Add to Home Screen, connect (the page goes through Google and comes back), close the app, and reopen it after more than an hour.
5. Settings → **Google Calendar** → Connect. A "Férias & Pontes" calendar should appear in Google Calendar with the booked leave and holidays.

## Research (checked 2026-12-09)

- **Token model:** GIS `initTokenClient` + `requestAccessToken()`. "A user gesture triggers the token flow". Tokens expire after about an hour, and a new one must be requested "from a user-driven event". There is no refresh token. `login_hint` skips the account chooser. The errors are `popup_failed_to_open`, `popup_closed` and `immediate_failed`.
  Sources: [Using the token model](https://developers.google.com/identity/oauth2/web/guides/use-token-model), [GIS JS reference](https://developers.google.com/identity/oauth2/web/reference/js-reference).
- **Implicit redirect flow:** `accounts.google.com/o/oauth2/v2/auth` with `response_type=token` supports `prompt=none`, `login_hint` and `include_granted_scopes=true` (incremental scopes). The redirect URI must match exactly. Google labels the flow legacy and less secure, with no deprecation date. Revoke at `oauth2.googleapis.com/revoke`.
  Source: [OAuth 2.0 for client-side web apps](https://developers.google.com/identity/protocols/oauth2/javascript-implicit-flow).
- **iOS installed apps:** popups opened from Home-Screen web apps are often blocked, or lose `window.opener`, so the popup never reports back. The redirect flow is the usual fix. Hence Tuna Sync uses redirect on iOS.
  Sources: [Progressier: Google OAuth in iOS PWAs](https://intercom.help/progressier/en/articles/9519381-google-oauth2-is-not-working-in-my-pwa-on-ios-why), [Entra ID popup failure in iOS PWAs](https://www.wps.com/office-quick-solution/login-account-issues/how-to-fix-microsoft-entra-id-login-popup-failure-in-ios-pwas/), [web3auth: Google auth in PWA](https://web3auth.io/community/t/web3auth-not-linking-to-google-auth-in-pwa/7064). These are community reports, not Apple documentation.
- **Scope categories:** `drive.appdata` is listed as non-sensitive in the [Drive scopes table](https://developers.google.com/workspace/drive/api/guides/api-specific-auth). `calendar.app.created` ("Make secondary Google calendars, and see, create, change, and delete events on them") is on the [Calendar scopes page](https://developers.google.com/workspace/calendar/api/auth) without a category.
  Verification rules: [OAuth App Verification Help Center](https://support.google.com/cloud/answer/13463073), [Sensitive scope verification](https://developers.google.com/identity/protocols/oauth2/production-readiness/sensitive-scope-verification), [Requesting minimum scopes](https://support.google.com/cloud/answer/13807380). Not read: [Manage app audience](https://support.google.com/cloud/answer/10311615), where the test-user limit is said to be.

## Tests

```
node sync/test/tuna-sync.test.mjs
```

There are 24 tests, run against a fake Drive behind a mocked `fetch`. They cover:

- the merge decision and debounce
- blob encoding and base64
- token storage
- push and pull
- photo efficiency (only changed blobs move)
- conflict choices and first connect
- 401 → paused, the offline queue, 503 retry and quota
- account switch (cancel and confirm)
- newer schema
- disconnect with delete
- the unconfigured state

`scripts/build.mjs` copies `sync/` into the site without the `test/` folder.
