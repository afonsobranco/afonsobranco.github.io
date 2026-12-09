// Tuna Sync configuration, shared by every app that loads /sync/v1/tuna-sync.js.
// Paste the OAuth "Web application" client ID from Google Cloud Console here.
// While it's empty, every app shows "Sync isn't set up yet" and makes no network calls.
export const GOOGLE_CLIENT_ID = '';

// Where Google sends the browser back after a redirect sign-in (used on iPhone/iPad and for the
// automatic reconnect). Each URI here must also be listed under "Authorized redirect URIs".
// Origins not listed use the app's own page (origin + path) as the redirect URI.
export const REDIRECT_URIS = {
  'https://afonsobranco.github.io': 'https://afonsobranco.github.io/sync/v1/callback.html',
};
