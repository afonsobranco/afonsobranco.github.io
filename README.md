# Tuna's Utility Tools

One link for all my web tools: **https://afonsobranco.github.io/**

Plain HTML, CSS and JS with no dependencies. A GitHub Actions workflow ([`deploy.yml`](.github/workflows/deploy.yml)) builds and deploys it to GitHub Pages on every push to `main`, and again once a day.

## Add a new project

Add an entry to [`projects.json`](projects.json), then commit and push. The page updates in about a minute.

```json
{
  "name": "My New Tool",
  "url": "https://afonsobranco.github.io/my-new-tool/",
  "repo": "https://github.com/afonsobranco/my-new-tool",
  "description": "One short sentence about what it does.",
  "category": "Developer",
  "icon": "code",
  "accent": "#6366f1"
}
```

| Field | Required | Notes |
|---|---|---|
| `name` | yes | Card title |
| `url` | yes | Live page (https) |
| `description` | yes | One line works best |
| `category` | no | Any text. A new category gets its own section and filter chip on its own. Defaults to "Other". |
| `repo` | no | Shows a "Code" link, and gives the card its New/Updated badge |
| `private` | no | `true` hides the Code link (private repos get no New/Updated badge) |
| `icon` | no | One of `weather`, `mountain`, `ball`, `translate`, `teleport`, `pdf`, `record`, `compress`, `code`, `regex`, `contrast`, `path`, `glass`, `ratio`, `forge`, `colors`, `timezone`, `wod`, `diff`, `subs`, `trip`, `car`, `fuel`, `scale`, `receipt`, `energy`, `salary`, `mortgage`, `cards`, `homecheck`, `recipe`, `scan`, `holidays`, `paw`, `book`, `watch`, `tool`. Anything else shows the first letter of the name. To add a new icon, add an SVG to `ICONS` in `app.js`. |
| `accent` | no | Hex color for the icon tile |
| `keywords` | no | Extra words for search |
| `shortcut` | no | `true` adds the tool to the app icon's long-press menu on Android (first 4 only) |
| `added` | no | Date (`"2026-12-03"`). Shows a "New" badge for 30 days. Useful for tools without a public repo. |
| `id` | no | Overrides the short name used in shortcut links (`/go/?to=<id>`). The default comes from `name`. |
| `hidden` | no | `true` keeps the entry in the file but hides its card |

Order in the file sets the order on the page, for both categories and cards.

## What runs on its own

The daily job (06:17 UTC, plus every push) runs [`scripts/build.mjs`](scripts/build.mjs). It does four things:

- **Checks that every tool is online.** Each card gets a green or red dot. If a tool fails 3 tries, the job opens a *Tool down: <name>* issue, and GitHub emails you. The issue closes itself once the tool is back. For Netlify sites, it also catches the "Site not available" page shown when the free plan runs out of credits.
- **Shows New and Updated badges.** "New" means the repo was created in the last 30 days. "Updated" means it was pushed in the last 14 days. These come from the GitHub API and work for public repos only.
- **Flags projects missing from the hub.** Any of your public repos with a GitHub Pages site or a website link, that isn't in `projects.json`, is listed in one *Not on the hub yet* issue. To silence a repo, add its name to [`.github/hub-ignore.txt`](.github/hub-ignore.txt).
- **Builds the home-screen shortcuts.** It adds the tools marked `"shortcut": true` to the app manifest. The icons live in `icons/tools/<id>.png` (192×192). A tool without an icon file gets the hub's icon.

To run it by hand, open the repo's **Actions** tab, choose **Build and deploy**, then **Run workflow**.

GitHub turns off scheduled jobs after 60 days without any commits to the repo, and emails you before it does. Any push turns it back on.

## Favorites and Recent

Tap the star on a card to pin it to a **Favorites** row at the top. The last few tools you opened appear under **Recent**. Both are saved on each device and are never uploaded.

## Use it as a phone app

- **iPhone:** open the link in Safari, tap Share, then Add to Home Screen.
- **Android:** open the link in Chrome, then tap Install app (or ⋮ → Add to Home screen). Long-press the app icon to jump straight to a shortcut tool.

The hub opens full-screen and works offline. The tools themselves still need a connection unless they cache themselves.

## Run locally

```bash
node scripts/build.mjs --dry
node scripts/serve.mjs _site
```

Then open http://localhost:8090. `--dry` runs the real checks but doesn't touch any issues. To preview without building, run `node scripts/serve.mjs` instead. That serves the files as they are, without status dots or shortcuts.
