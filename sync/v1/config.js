// Tuna Sync configuration, shared by every app that loads /sync/v1/tuna-sync.js.
// Paste the OAuth "Web application" client ID from Google Cloud Console here.
// While it's empty, every app shows "Sync isn't set up yet" and makes no network calls.
export const GOOGLE_CLIENT_ID = '7167713348-tfa71086ejncmr8jh3ldo0fmsk0umn6p.apps.googleusercontent.com';

// Where Google sends the browser back after a redirect sign-in (used on iPhone/iPad and for the
// automatic reconnect). Each URI here must also be listed under "Authorized redirect URIs".
// Origins not listed use the app's own page (origin + path) as the redirect URI.
export const REDIRECT_URIS = {
  'https://afonsobranco.github.io': 'https://afonsobranco.github.io/sync/v1/callback.html',
};

// Set to true once every URI above (and each non-github.io app page) is under "Authorized redirect URIs".
// While false, sign-in always uses Google's popup (also on iPhone/iPad) and the automatic reconnect at
// start-up is off, so nobody is sent to a redirect URI Google doesn't know.
export const REDIRECT_READY = false;
